import type { ActiveVoiceInteractionSummary } from '../../services/api/robotMapService';

type Voice = ActiveVoiceInteractionSummary;
const EMPTY_GRACE_MS = 1_200;
const COMPLETED_HOLD_MS = 5_500;

function utteranceKey(voice: Voice): string {
  return `${voice.voiceInteractionId}:${voice.latestCommandId ?? ''}`;
}

function commandReceivedAt(voice: Voice): number {
  return Date.parse(voice.latestCommandReceivedAt ?? voice.lastCommandAt ?? '');
}

/** One owner for the caption. Empty polls and late history cannot replay a turn. */
export class VoiceCaptionState {
  private robotId: string | null = null;
  private current: Voice | null = null;
  private emptySince: number | null = null;
  private completedSince: number | null = null;
  private newestCommandAt = 0;
  private dismissed = new Set<string>();

  bindRobot(robotId: string): void {
    if (this.robotId === robotId.toLowerCase()) return;
    this.robotId = robotId.toLowerCase();
    this.current = null;
    this.emptySince = null;
    this.completedSince = null;
    this.newestCommandAt = 0;
    this.dismissed.clear();
  }

  hide(): void {
    if (this.current?.lastAnswerText) this.retire(this.current);
    this.current = null;
    this.emptySince = null;
    this.completedSince = null;
  }

  private retire(voice: Voice): void {
    this.dismissed.add(utteranceKey(voice));
    if (this.dismissed.size > 100) this.dismissed.delete(this.dismissed.values().next().value!);
  }

  update(incoming: Voice | null, now: number): Voice | null {
    if (incoming && incoming.robotId.toLowerCase() !== this.robotId) return this.current;
    if (incoming && this.dismissed.has(utteranceKey(incoming))) incoming = null;
    const current = this.current;
    const sameTurn = Boolean(current && incoming && utteranceKey(current) === utteranceKey(incoming));
    if (incoming) {
      const commandAt = commandReceivedAt(incoming);
      // After an arrival announcement, a slower history read must not bring
      // back the earlier confirmation from before the robot started moving.
      if (!sameTurn && Number.isFinite(commandAt) && commandAt < this.newestCommandAt) incoming = null;
    }
    if (!incoming) {
      if (!current) return null;
      this.emptySince ??= now;
      const expiry = this.completedSince !== null
        ? this.completedSince + COMPLETED_HOLD_MS : this.emptySince + EMPTY_GRACE_MS;
      if (now < expiry) return current;
      if (current.lastAnswerText || current.status === 'COMPLETED') this.retire(current);
      this.current = null;
      this.completedSince = null;
      return null;
    }
    if (sameTurn && current) {
      incoming = {
        ...incoming,
        latestCommandReceivedAt: incoming.latestCommandReceivedAt ?? current.latestCommandReceivedAt,
        lastCommandAt: Date.parse(current.lastCommandAt ?? '') > Date.parse(incoming.lastCommandAt ?? '')
          ? current.lastCommandAt : incoming.lastCommandAt,
        lastAnswerText: incoming.lastAnswerText || current.lastAnswerText,
        lastUserText: incoming.lastUserText || current.lastUserText,
        status: current.status === 'COMPLETED' ? 'COMPLETED' : incoming.status,
        latestCommandStatus: incoming.latestCommandStatus === 'RECEIVED' && current.lastAnswerText
          ? current.latestCommandStatus : incoming.latestCommandStatus,
        speechPlaybackCompleted: current.speechPlaybackCompleted === true ? true : incoming.speechPlaybackCompleted,
      };
    } else {
      if (current?.lastAnswerText) this.retire(current);
      this.completedSince = null;
    }
    this.emptySince = null;
    const commandAt = commandReceivedAt(incoming);
    if (Number.isFinite(commandAt)) this.newestCommandAt = Math.max(this.newestCommandAt, commandAt);
    if (incoming.status === 'COMPLETED') {
      this.completedSince ??= now;
      if (now - this.completedSince >= COMPLETED_HOLD_MS) {
        this.retire(incoming);
        this.current = null;
        return null;
      }
    }
    this.current = incoming;
    return incoming;
  }
}
