import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('expo-constants', () => ({ default: { expoConfig: { hostUri: '127.0.0.1:8081' } } }));
import { robotMapService, type ActiveVoiceInteractionSummary } from '../src/services/api/robotMapService';

const hint: ActiveVoiceInteractionSummary = {
  voiceInteractionId: 'session', robotId: 'robot-a', status: 'ACTIVE', startedAt: null,
  detectedIntent: null, latestCommandId: 'command', latestCommandStatus: 'RECEIVED',
  lastUserText: 'Xin chào', lastAnswerText: null, lastIntentCode: null,
  lastCommandAt: '2026-12-02T08:00:00Z',
};
const detail = (completed: boolean) => ({
  voiceCommandId: 'command', voiceInteractionId: 'session', status: 'RESOLVED',
  rawText: 'Xin chào', processedAt: '2026-12-02T08:00:01Z',
  parameters: { answer_text: 'Tôi đang hỗ trợ bạn.', speech_playback_completed: completed },
});
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); robotMapService.resetViewerCache(); });

describe('voice polling latency regressions', () => {
  it('publishes known command text without waiting for interaction/list round trips', async () => {
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    let release!: (value: Response) => void;
    const waiting = new Promise<Response>((resolve) => { release = resolve; });
    let sawEarly!: () => void;
    const early = new Promise<void>((resolve) => { sawEarly = resolve; });
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith('/voice/commands/command')) return Promise.resolve(response(detail(false)));
      if (path.includes('/voice/interactions?')) return waiting;
      throw new Error('Unexpected request');
    }));
    const onUpdate = vi.fn(() => sawEarly());
    const pending = robotMapService.loadActiveVoiceInteraction('robot-a', { commandHint: hint, onUpdate });
    await early;
    expect(onUpdate.mock.calls).toHaveLength(1);
    expect(onUpdate.mock.calls[0]?.length).toBe(1);
    release(response({ content: [] }));
    await pending;
  });

  it('refreshes playback completion even when command status and processedAt have not changed', async () => {
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    let complete = false;
    let details = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes('/voice/interactions?')) return response({ content: [{ voiceInteractionId: 'session', robotId: 'robot-a', status: 'ACTIVE' }] });
      if (path.includes('/voice/commands?')) return response({ content: [{ voiceCommandId: 'command', status: 'RESOLVED', rawDataAvailable: true, processedAt: '2026-12-02T08:00:01Z' }] });
      if (path.endsWith('/voice/commands/command')) { details++; return response(detail(complete)); }
      throw new Error('Unexpected request');
    }));
    const first = await robotMapService.loadActiveVoiceInteraction('robot-a');
    expect(first?.speechPlaybackCompleted).toBe(false);
    complete = true;
    const second = await robotMapService.loadActiveVoiceInteraction('robot-a');
    expect(second?.speechPlaybackCompleted).toBe(true);
    expect(details).toBe(2);
    await robotMapService.loadActiveVoiceInteraction('robot-a');
    expect(details).toBe(2); // Terminal detail remains briefly cacheable.
  });

  it('distinguishes transient failure from an empty conversation', async () => {
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 503)));
    await expect(robotMapService.loadActiveVoiceInteraction('robot-a', { throwOnError: true })).rejects.toThrow();
    expect(await robotMapService.loadActiveVoiceInteraction('robot-a')).toBeNull();
  });
});
