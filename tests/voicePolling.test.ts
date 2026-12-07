import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('expo-constants', () => ({ default: { expoConfig: { hostUri: '127.0.0.1:8081' } } }));
import { robotMapService, type ActiveVoiceInteractionSummary } from '../src/services/api/robotMapService';
import { VoiceCaptionState } from '../src/features/patient/voiceCaptionState';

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
const interaction = { voiceInteractionId: 'session', robotId: 'robot-a', status: 'ACTIVE' };
const command = { voiceCommandId: 'command', status: 'RESOLVED', rawDataAvailable: true, processedAt: detail(false).processedAt };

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

  it('publishes the next command while the interaction list is pending and suppresses a late previous answer', async () => {
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    let releaseInteractions!: (value: Response) => void;
    let releaseOldDetail!: (value: Response) => void;
    const interactions = new Promise<Response>((resolve) => { releaseInteractions = resolve; });
    const oldDetail = new Promise<Response>((resolve) => { releaseOldDetail = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes('/voice/interactions?')) return interactions;
      if (path.includes('/voice/commands?')) return Promise.resolve(response({ content: [{ ...command, voiceCommandId: 'next' }] }));
      if (path.endsWith('/commands/command')) return oldDetail;
      if (path.endsWith('/commands/next')) return Promise.resolve(response({ ...detail(false), voiceCommandId: 'next' }));
      throw new Error('Unexpected request');
    });
    vi.stubGlobal('fetch', fetchMock);
    const onUpdate = vi.fn();
    const pending = robotMapService.loadActiveVoiceInteraction('robot-a', { commandHint: hint, onUpdate });
    try {
      await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
        latestCommandId: 'next',
        lastAnswerText: 'Tôi đang hỗ trợ bạn.',
      })));
    } finally {
      releaseInteractions(response({ content: [interaction] }));
      releaseOldDetail(response(detail(false)));
      await pending;
    }
    expect(onUpdate.mock.calls.map(([voice]) => voice.latestCommandId)).not.toContain('command');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/commands/next'))).toHaveLength(1);
  });

  it('notices a Pi reply recorded during a slow session lookup, before that lookup finishes', async () => {
    vi.useFakeTimers();
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    let release!: (value: Response) => void;
    const interactions = new Promise<Response>((resolve) => { release = resolve; });
    let published = false;
    let commandReads = 0;
    let detailReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/interactions')) return interactions;
      if (url.pathname.endsWith('/commands') && url.searchParams.get('interactionId') === 'session') {
        commandReads++;
        return response({ content: published ? [command] : [] });
      }
      if (url.pathname.endsWith('/commands/command')) {
        detailReads++;
        return response(detail(true));
      }
      throw new Error('Unexpected request');
    }));
    const onUpdate = vi.fn();
    const pending = robotMapService.loadActiveVoiceInteraction('robot-a', {
      commandHint: { ...hint, latestCommandId: null, lastUserText: null }, onUpdate,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(commandReads).toBe(1);
      expect(onUpdate).not.toHaveBeenCalled();
      published = true;
      await vi.advanceTimersByTimeAsync(250);
      expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
        latestCommandId: 'command', lastAnswerText: detail(true).parameters.answer_text,
        speechPlaybackCompleted: true,
      }));
      release(response({ content: [interaction] }));
      await pending;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(commandReads).toBe(2);
      expect(detailReads).toBe(1);
    } finally {
      release(response({ content: [] }));
      await pending;
      vi.useRealTimers();
    }
  });

  it('renders an answer added to the current command while interaction discovery is delayed', async () => {
    vi.useFakeTimers();
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    let release!: (value: Response) => void;
    const interactions = new Promise<Response>((resolve) => { release = resolve; });
    let hasAnswer = false;
    let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/interactions')) return interactions;
      if (url.pathname.endsWith('/commands')) return response({ content: [command] });
      if (url.pathname.endsWith('/commands/command')) {
        reads++;
        return response(hasAnswer ? detail(true) : { ...detail(false), parameters: {} });
      }
      throw new Error('Unexpected request');
    }));
    const onUpdate = vi.fn();
    const pending = robotMapService.loadActiveVoiceInteraction('robot-a', { commandHint: hint, onUpdate });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(1);
      expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ lastAnswerText: null }));
      hasAnswer = true;
      await vi.advanceTimersByTimeAsync(250);
      expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
        lastAnswerText: detail(true).parameters.answer_text, speechPlaybackCompleted: true,
      }));
      await vi.advanceTimersByTimeAsync(500);
      expect(reads).toBe(2);
    } finally {
      release(response({ content: [interaction] }));
      await pending;
      vi.useRealTimers();
    }
  });

  it('limits the history scan to the confirmed start time and recovers when that session disappears', async () => {
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    const startedAt = '2026-12-02T08:00:00.123456Z';
    const filters: (string | null)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/interactions')) {
        expect(url.searchParams.get('robotId')).toBe('robot-a');
        const from = url.searchParams.get('from');
        filters.push(from);
        return response({ content: from ? [] : [{ ...interaction, voiceInteractionId: 'remaining' }] });
      }
      if (url.pathname.endsWith('/commands')) return response({ content: [] });
      throw new Error('Unexpected request');
    }));
    const active = await robotMapService.loadActiveVoiceInteraction('robot-a', {
      commandHint: { ...hint, startedAt, latestCommandId: null },
    });
    expect(filters).toEqual([startedAt, null]);
    expect(active?.voiceInteractionId).toBe('remaining');
  });

  it('finishes the poll and cancels obsolete reads when the server identifies a different session', async () => {
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    let releaseInteractions!: (value: Response) => void;
    let releaseLateDetail!: (value: Response) => void;
    let didRequestLateDetail!: () => void;
    const interactions = new Promise<Response>((resolve) => { releaseInteractions = resolve; });
    const lateDetail = new Promise<Response>((resolve) => { releaseLateDetail = resolve; });
    const lateDetailRequested = new Promise<void>((resolve) => { didRequestLateDetail = resolve; });
    const recentSession = { ...interaction, voiceInteractionId: 'recent' };
    let obsoleteSignal: AbortSignal | null | undefined;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/voice/interactions?')) return interactions;
      if (url.includes('interactionId=session')) return response({ content: [{ ...command, voiceCommandId: 'late' }] });
      if (url.includes('interactionId=recent')) return response({ content: [] });
      if (url.endsWith('/commands/late')) {
        obsoleteSignal = init?.signal;
        didRequestLateDetail();
        return lateDetail;
      }
      throw new Error('Unexpected request');
    }));
    const onUpdate = vi.fn();
    const pending = robotMapService.loadActiveVoiceInteraction('robot-a', {
      commandHint: { ...hint, lastAnswerText: 'Câu trước', speechPlaybackCompleted: true },
      onUpdate,
    });
    try {
      await lateDetailRequested;
      releaseInteractions(response({ content: [recentSession] }));
      await vi.waitFor(() => expect(obsoleteSignal?.aborted).toBe(true));
      expect((await pending)?.voiceInteractionId).toBe('recent');
    } finally {
      releaseInteractions(response({ content: [recentSession] }));
      releaseLateDetail(response({ ...detail(false), voiceCommandId: 'late' }));
      await pending;
    }
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('reuses the early detail unless the command list has a newer result', async () => {
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    let detailReads = 0;
    let stale = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes('/voice/interactions?')) return response({ content: [interaction] });
      if (path.includes('/voice/commands?')) return response({ content: [command] });
      if (path.endsWith('/commands/command')) {
        detailReads += 1;
        if (stale && detailReads === 2) {
          return response({ ...detail(false), status: 'RECEIVED', parameters: {}, processedAt: null });
        }
        return response(detail(false));
      }
      throw new Error('Unexpected request');
    }));
    const first = await robotMapService.loadActiveVoiceInteraction('robot-a', { commandHint: hint });
    expect(detailReads).toBe(1);
    stale = true;
    const second = await robotMapService.loadActiveVoiceInteraction('robot-a', { commandHint: hint });
    expect(detailReads).toBe(3);
    expect(second?.lastAnswerText).toBe(first?.lastAnswerText);
    expect(second?.lastAnswerText).toBe('Tôi đang hỗ trợ bạn.');
  });

  it('accepts a follow-up received before the previous turn finished processing', () => {
    const captions = new VoiceCaptionState();
    captions.bindRobot('robot-a');
    const first = { ...hint, lastAnswerText: 'Câu trước', latestCommandReceivedAt: hint.lastCommandAt, lastCommandAt: detail(false).processedAt };
    const second = { ...hint, latestCommandId: 'next', lastUserText: 'Câu tiếp theo', latestCommandReceivedAt: '2026-12-02T08:00:00.500Z', lastCommandAt: '2026-12-02T08:00:00.500Z' };
    captions.update(first, 1);
    expect(captions.update(second, 2)?.lastUserText).toBe(second.lastUserText);
    expect(captions.update(first, 3)?.latestCommandId).toBe('next');
  });

  it('distinguishes transient failure from an empty conversation', async () => {
    vi.spyOn(robotMapService, 'getViewerToken').mockResolvedValue('test-only');
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 503)));
    await expect(robotMapService.loadActiveVoiceInteraction('robot-a', { throwOnError: true })).rejects.toThrow();
    expect(await robotMapService.loadActiveVoiceInteraction('robot-a')).toBeNull();
  });
});
