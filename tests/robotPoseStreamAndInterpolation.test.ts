import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-constants', () => ({
  default: {
    expoConfig: {
      hostUri: '127.0.0.1:8081',
    },
  },
}));

import { resolveSosLocationFromRuntime } from '../src/features/emergency/sosPoseValidation';
import {
  PoseInterpolator,
  interpolateAngleRad,
  normalizeAngleRad,
  parseFiniteCoord,
  shortestAngleDeltaRad,
} from '../src/features/navigation/poseInterpolation';
import {
  RobotPoseOrderingGuard,
  RobotRealtimeStreamController,
  parseRobotRealtimeSseChunk,
  type RobotPoseSsePayload,
} from '../src/features/navigation/robotPoseStream';
import { buildSnapshotSummary } from '../src/services/api/robotMapService';
import { resetServerClock } from '../src/services/api/serverClock';

const ROBOT_ID = '0e3f1083-2546-4f45-8004-5eda5cb75a6f';
const OTHER_ROBOT_ID = '99999999-9999-4999-8999-999999999999';
const MAP_A = 'f5448b68-db7c-4240-8215-d3de3c8d2934';
const MAP_B = 'bdf6503a-d38e-4bde-9a67-763e91668593';
const HASH_A = '512cd1beb287002c61d4dc417e3f8fb1387549969d75719a743a7b8700c4e544';
const HASH_OTHER = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NAV_SESSION_1 = '3012a7aa-a466-4d83-9f7a-d13fb2717287';
const NAV_SESSION_2 = 'fc876d44-dfb2-4b16-aca4-341a9a51f10f';

function makeRobotStateRaw(overrides: {
  xM?: unknown;
  yM?: unknown;
  yawRad?: unknown;
  mapId?: string;
  poseFresh?: boolean;
  mqttConnected?: boolean;
  heartbeatFresh?: boolean;
  capturedAt?: string;
  observedAt?: string;
  navSessionId?: string;
  navSessionState?: string;
  initRev?: number;
  activeJobId?: string | null;
  status?: string;
}) {
  const hasPose = overrides.xM !== undefined || overrides.yM !== undefined;
  return {
    observedAt: overrides.observedAt ?? '2026-11-21T08:10:00.000Z',
    mqttConnected: overrides.mqttConnected ?? true,
    heartbeatFresh: overrides.heartbeatFresh ?? true,
    dispatchReady: true,
    activeJobId: overrides.activeJobId ?? null,
    selectedJobStepId: null,
    selectedStepType: null,
    selectedStepCode: null,
    robot: {
      robotId: ROBOT_ID,
      robotCode: 'mar-v1',
      status: overrides.status ?? 'BUSY',
      batteryRaw: 7900,
      currentMapId: overrides.mapId ?? MAP_A,
      mapAssetHash: HASH_A,
    },
    navigationSession: {
      sessionId: overrides.navSessionId ?? NAV_SESSION_1,
      mapId: overrides.mapId ?? MAP_A,
      mapAssetHash: HASH_A,
      state: overrides.navSessionState ?? 'READY',
      initialization: {
        mode: 'MANUAL',
        revision: overrides.initRev ?? 1,
      },
    },
    latestPose: hasPose
      ? {
          robotId: ROBOT_ID,
          mapId: overrides.mapId ?? MAP_A,
          xM: overrides.xM,
          yM: overrides.yM,
          yawRad: overrides.yawRad ?? 0,
          fresh: overrides.poseFresh ?? true,
          capturedAt: overrides.capturedAt ?? '2026-11-21T08:10:00.000Z',
        }
      : null,
  };
}

describe('Robot real-time SSE pose stream, ordering guard & display interpolation', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-21T08:10:05.000Z'));
    resetServerClock();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    resetServerClock();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('parses SSE robot-pose and robot-state chunks incrementally across splits and CRLF', () => {
    const posePayload: RobotPoseSsePayload = {
      messageType: 'NAVIGATION_POSE',
      robotId: ROBOT_ID,
      navigationSessionId: NAV_SESSION_1,
      mapId: MAP_A,
      mapAssetHash: HASH_A,
      initializationRevision: 1,
      sequenceNo: 7,
      capturedAt: '2026-11-21T08:10:04.800Z',
      pose: { xM: 1.42, yM: 1.75, yawRad: -2.01 },
    };
    const statePayload = makeRobotStateRaw({ xM: 1.4, yM: 1.7, yawRad: -2.0 });

    const part1 =
      `: keepalive\r\nevent: robot-state\r\ndata: ${JSON.stringify(statePayload)}\r\n\r\n` +
      `event: robot-pose\r\ndata: ${JSON.stringify(posePayload).slice(0, 45)}`;
    const part2 = `${JSON.stringify(posePayload).slice(45)}\r\n\r\n`;

    const first = parseRobotRealtimeSseChunk(part1);
    expect(first.events).toHaveLength(1);
    expect(first.events[0]?.eventName).toBe('robot-state');
    expect(first.remainder).toContain('event: robot-pose');

    const second = parseRobotRealtimeSseChunk(first.remainder + part2);
    expect(second.events).toHaveLength(1);
    expect(second.events[0]).toEqual({
      eventName: 'robot-pose',
      data: posePayload,
    });
    expect(second.remainder).toBe('');
  });

  it('rejects missing/null coordinates without turning them into (0, 0) and enforces monotonic sequence & anti-overwrite ordering', () => {
    expect(parseFiniteCoord(null)).toBeNull();
    expect(parseFiniteCoord(undefined)).toBeNull();
    expect(parseFiniteCoord('')).toBeNull();
    expect(parseFiniteCoord(false)).toBeNull();
    expect(parseFiniteCoord(0)).toBe(0);

    // buildSnapshotSummary must yield pose = null for null/empty coordinates (never (0, 0))
    const emptyCoordSummary = buildSnapshotSummary(
      makeRobotStateRaw({ xM: null, yM: '' }),
      null,
    );
    expect(emptyCoordSummary.pose).toBeNull();
    expect(emptyCoordSummary.isPoseLive).toBe(false);

    const guard = new RobotPoseOrderingGuard(ROBOT_ID);

    // 1. Seed initial state via HTTP snapshot at t = 1000
    const httpReqStartedAt = 1_000;
    const initialSnap = buildSnapshotSummary(
      makeRobotStateRaw({
        xM: 1.0,
        yM: 1.0,
        yawRad: 0.1,
        capturedAt: '2026-11-21T08:10:01.000Z',
      }),
      null,
    );
    const seedRes = guard.applyStateOrSnapshot(initialSnap, {
      source: 'http-snapshot',
      requestStartedAtMs: httpReqStartedAt - 100,
      nowMs: 950,
    });
    expect(seedRes.state?.summary.pose).toEqual(
      expect.objectContaining({ xM: 1.0, yM: 1.0 }),
    );

    // 2. Suppose an old slow HTTP snapshot starts at t = 1_000
    // While it's in flight, SSE delivers sequenceNo = 10 at t = 1_200 and sequenceNo = 14 (BE coalesced jump) at t = 1_400
    const slowHttpStartAt = 1_000;
    const sse10 = guard.applySsePose(
      {
        robotId: ROBOT_ID,
        navigationSessionId: NAV_SESSION_1,
        mapId: MAP_A,
        mapAssetHash: HASH_A,
        initializationRevision: 1,
        sequenceNo: 10,
        capturedAt: '2026-11-21T08:10:04.200Z',
        pose: { xM: 1.5, yM: 1.2, yawRad: 0.3 },
      },
      1_200,
    );
    expect(sse10.accepted).toBe(true);

    // Coalesced forward jump 10 -> 14 must be accepted
    const sse14 = guard.applySsePose(
      {
        robotId: ROBOT_ID,
        navigationSessionId: NAV_SESSION_1,
        mapId: MAP_A,
        mapAssetHash: HASH_A,
        initializationRevision: 1,
        sequenceNo: 14,
        capturedAt: '2026-11-21T08:10:04.600Z',
        pose: { xM: 2.1, yM: 1.6, yawRad: 0.5 },
      },
      1_400,
    );
    expect(sse14.accepted).toBe(true);
    expect(sse14.state?.summary.pose).toEqual(expect.objectContaining({ xM: 2.1, yM: 1.6 }));

    // Out-of-order regression sequenceNo = 12 in same session/revision MUST be rejected
    const sseRegress = guard.applySsePose(
      {
        robotId: ROBOT_ID,
        navigationSessionId: NAV_SESSION_1,
        mapId: MAP_A,
        mapAssetHash: HASH_A,
        initializationRevision: 1,
        sequenceNo: 12,
        capturedAt: '2026-11-21T08:10:04.400Z',
        pose: { xM: 1.7, yM: 1.3, yawRad: 0.4 },
      },
      1_450,
    );
    expect(sseRegress.accepted).toBe(false);
    expect(sseRegress.reason).toBe('sequence_regression');
    expect(guard.getState()?.summary.pose?.xM).toBe(2.1);

    // Wrong robotId / mismatched mapAssetHash / null coords MUST be rejected
    expect(
      guard.applySsePose(
        {
          robotId: OTHER_ROBOT_ID,
          navigationSessionId: NAV_SESSION_1,
          mapId: MAP_A,
          mapAssetHash: HASH_A,
          initializationRevision: 1,
          sequenceNo: 15,
          pose: { xM: 9, yM: 9, yawRad: 0 },
        },
        1_500,
      ).reason,
    ).toBe('robot_mismatch');

    expect(
      guard.applySsePose(
        {
          robotId: ROBOT_ID,
          navigationSessionId: NAV_SESSION_1,
          mapId: MAP_A,
          mapAssetHash: HASH_OTHER,
          initializationRevision: 1,
          sequenceNo: 16,
          pose: { xM: 9, yM: 9, yawRad: 0 },
        },
        1_510,
      ).reason,
    ).toBe('map_hash_mismatch');

    expect(
      guard.applySsePose(
        {
          robotId: ROBOT_ID,
          navigationSessionId: NAV_SESSION_1,
          mapId: MAP_A,
          mapAssetHash: HASH_A,
          initializationRevision: 1,
          sequenceNo: 17,
          pose: { xM: null as any, yM: 1.0, yawRad: 0 },
        },
        1_520,
      ).reason,
    ).toBe('missing_coords');

    // Late HTTP snapshot that started at t = 1_000 resolves at t = 1_600 with stale pose (1.1, 1.0)
    // MUST NOT overwrite newer SSE pose (2.1, 1.6)!
    const staleSnapSummary = buildSnapshotSummary(
      makeRobotStateRaw({
        xM: 1.1,
        yM: 1.0,
        yawRad: 0.15,
        capturedAt: '2026-11-21T08:10:01.500Z',
        activeJobId: 'job-in-progress',
      }),
      null,
    );
    const lateApply = guard.applyStateOrSnapshot(staleSnapSummary, {
      source: 'http-snapshot',
      requestStartedAtMs: slowHttpStartAt,
      nowMs: 1_600,
    });
    expect(lateApply.state?.summary.pose).toEqual(
      expect.objectContaining({ xM: 2.1, yM: 1.6 }),
    );
    // Still merges non-pose metadata cleanly!
    expect(lateApply.state?.summary.activeJobId).toBe('job-in-progress');

    // Changing navigationSessionId or initializationRevision increments poseEpoch cleanly and accepts sequenceNo = 1
    const epochBefore = guard.getState()!.poseEpoch;
    const newRev = guard.applySsePose(
      {
        robotId: ROBOT_ID,
        navigationSessionId: NAV_SESSION_2,
        mapId: MAP_B,
        mapAssetHash: HASH_A,
        initializationRevision: 2,
        sequenceNo: 1,
        capturedAt: '2026-11-21T08:10:05.000Z',
        pose: { xM: 0.62, yM: 3.14, yawRad: 2.98 },
      },
      1_700,
    );
    expect(newRev.accepted).toBe(true);
    expect(newRev.state?.poseEpoch).toBeGreaterThan(epochBefore);
  });

  it('interpolates translation smoothly, wraps shortest rotation across +/-pi, halts on stale/offline, and snaps on session/map change', () => {
    // Shortest angular delta across +/-pi: +179 deg to -179 deg is +2 deg, NOT -358 deg
    const plus179 = (179 * Math.PI) / 180;
    const minus179 = (-179 * Math.PI) / 180;
    const delta = shortestAngleDeltaRad(plus179, minus179);
    expect(delta).toBeCloseTo((2 * Math.PI) / 180, 5);
    const midAngle = interpolateAngleRad(plus179, minus179, 0.5);
    expect(Math.abs(normalizeAngleRad(midAngle))).toBeCloseTo(Math.PI, 4);

    // Opposite direction -179 deg -> +179 deg rotates -2 deg through pi
    expect(shortestAngleDeltaRad(minus179, plus179)).toBeCloseTo((-2 * Math.PI) / 180, 5);

    const interp = new PoseInterpolator();

    // 1. Stationary robot -> no animation (zero CPU idle loop)
    interp.pushSample(
      { xM: 1.0, yM: 2.0, yawRad: plus179, mapId: MAP_A },
      { isPoseLive: true, nowMs: 1_000, navigationSessionId: NAV_SESSION_1, initializationRevision: 1 },
    );
    expect(interp.isAnimating(1_000)).toBe(false);
    interp.pushSample(
      { xM: 1.0, yM: 2.0, yawRad: plus179, mapId: MAP_A },
      { isPoseLive: true, nowMs: 1_200, navigationSessionId: NAV_SESSION_1, initializationRevision: 1 },
    );
    expect(interp.isAnimating(1_200)).toBe(false);

    // 2. Smooth motion + crossing +/-pi seam over 200ms sample gap (duration = 220ms)
    interp.pushSample(
      { xM: 1.2, yM: 2.4, yawRad: minus179, mapId: MAP_A },
      { isPoseLive: true, nowMs: 1_400, navigationSessionId: NAV_SESSION_1, initializationRevision: 1 },
    );
    expect(interp.isAnimating(1_400)).toBe(true);
    const mid = interp.sampleAt(1_510);
    expect(mid?.xM).toBeCloseTo(1.1, 3);
    expect(mid?.yM).toBeCloseTo(2.2, 3);
    expect(Math.abs(mid!.yawRad)).toBeGreaterThan(3.1); // Passes through pi, never through 0!
    expect(interp.isAnimating(1_630)).toBe(false);
    expect(interp.sampleAt(1_630)?.xM).toBeCloseTo(1.2, 4);

    // 3. Signal goes offline (isPoseLive = false) -> halts interpolation immediately
    interp.pushSample(
      { xM: 1.4, yM: 2.8, yawRad: 0.2, mapId: MAP_A },
      { isPoseLive: true, nowMs: 1_800, navigationSessionId: NAV_SESSION_1, initializationRevision: 1 },
    );
    expect(interp.isAnimating(1_800)).toBe(true);
    const staleSnap = interp.pushSample(
      { xM: 1.25, yM: 2.5, yawRad: 0.1, mapId: MAP_A },
      { isPoseLive: false, nowMs: 1_850, navigationSessionId: NAV_SESSION_1, initializationRevision: 1 },
    );
    expect(interp.isAnimating(1_850)).toBe(false);
    expect(staleSnap?.xM).toBe(1.25);

    // 4. Map / revision / session switch snaps immediately without sliding
    const resetsBefore = interp.resetCount;
    const liveAgain = interp.pushSample(
      { xM: 1.25, yM: 2.5, yawRad: 0.1, mapId: MAP_A },
      { isPoseLive: true, nowMs: 1_900, navigationSessionId: NAV_SESSION_1, initializationRevision: 1 },
    );
    expect(liveAgain?.xM).toBe(1.25);
    const switchedMap = interp.pushSample(
      { xM: 2.8, yM: 0.4, yawRad: 1.0, mapId: MAP_B },
      { isPoseLive: true, nowMs: 2_000, navigationSessionId: NAV_SESSION_2, initializationRevision: 2 },
    );
    expect(interp.resetCount).toBeGreaterThan(resetsBefore);
    expect(interp.isAnimating(2_000)).toBe(false);
    expect(switchedMap?.xM).toBe(2.8);
    expect(switchedMap?.yM).toBe(0.4);
  });

  it('streams SSE with low sample age & minimal HTTP requests, keeps SOS coords un-interpolated, recovers across reconnect & camera->map return', async () => {
    const encoder = new TextEncoder();
    let sseController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let sseConnectCount = 0;
    let snapshotCallCount = 0;

    global.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith(`/robots/${ROBOT_ID}/stream`)) {
        sseConnectCount += 1;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            sseController = controller;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      if (url.endsWith(`/robots/${ROBOT_ID}/snapshot`)) {
        snapshotCallCount += 1;
        return new Response(
          JSON.stringify(
            makeRobotStateRaw({
              xM: 1.0,
              yM: 1.0,
              capturedAt: new Date(Date.now() - 2_200).toISOString(),
            }),
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const receivedStates: Array<{ xM?: number; yM?: number; poseEpoch: number }> = [];
    let latestSummary: any = null;

    const controller = new RobotRealtimeStreamController({
      robotId: ROBOT_ID,
      baseUrl: 'https://mediassistrover.duckdns.org/api/v1',
      getViewerToken: async () => 'viewer-token',
      loadSnapshotOnly: async (id) => {
        const res = await fetch(`https://mediassistrover.duckdns.org/api/v1/robots/${id}/snapshot`);
        return buildSnapshotSummary(await res.json(), null);
      },
      onState: (next) => {
        latestSummary = next.summary;
        receivedStates.push({
          xM: next.summary.pose?.xM,
          yM: next.summary.pose?.yM,
          poseEpoch: next.poseEpoch,
        });
      },
    });

    const seedSnap = buildSnapshotSummary(
      makeRobotStateRaw({
        xM: 1.0,
        yM: 1.0,
        yawRad: 0,
        capturedAt: new Date(Date.now() - 1_800).toISOString(),
      }),
      null,
    );
    controller.start(seedSnap);
    await Promise.resolve();
    await Promise.resolve();
    expect(sseConnectCount).toBe(1);
    expect(snapshotCallCount).toBe(0); // Seeded -> zero extra snapshot call needed initially!

    // Push 5 Hz real SSE robot-pose frames for 2s (10 samples)
    for (let seq = 1; seq <= 10; seq++) {
      await vi.advanceTimersByTimeAsync(200);
      const evtPayload: RobotPoseSsePayload = {
        robotId: ROBOT_ID,
        navigationSessionId: NAV_SESSION_1,
        mapId: MAP_A,
        mapAssetHash: HASH_A,
        initializationRevision: 1,
        sequenceNo: seq,
        capturedAt: new Date(Date.now() - 35).toISOString(),
        receivedAt: new Date().toISOString(),
        pose: { xM: 1.0 + seq * 0.05, yM: 1.0 + seq * 0.02, yawRad: 0.2 },
      };
      sseController!.enqueue(
        encoder.encode(`event: robot-pose\ndata: ${JSON.stringify(evtPayload)}\n\n`),
      );
      await Promise.resolve();
      await Promise.resolve();
    }

    // Also advance fallback timer across 10s while SSE stays alive -> fallback MUST NOT poll HTTP snapshot!
    const snapshotCallsWhileSseLive = snapshotCallCount;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(snapshotCallCount).toBe(snapshotCallsWhileSseLive);

    // Camera overlay open -> close returns immediately to live SSE pose (0ms wait)
    controller.notifyOverlayOpened();
    controller.notifyReturnedToMap();

    const metrics = controller.getMetrics();
    expect(metrics.ssePoseEvents).toBe(10);
    expect(metrics.poseSampleAgeP50Ms).not.toBeNull();
    expect(metrics.poseSampleAgeP50Ms!).toBeLessThanOrEqual(150);
    expect(metrics.poseSampleAgeP95Ms!).toBeLessThanOrEqual(150);
    expect(metrics.lastReturnToMapFreshPoseMs).toBe(0);
    expect(metrics.httpSnapshotRequests).toBe(0);

    // Authoritative raw pose for SOS must equal exact last BE/Pi SSE sample (1.50, 1.20), NOT any interpolated midpoint
    const sosLoc = resolveSosLocationFromRuntime({
      robotPose: latestSummary.pose,
      isPoseLive: latestSummary.isPoseLive,
      activeMapId: MAP_A,
      robotCurrentMapId: latestSummary.currentMapId,
      sessionMapId: latestSummary.sessionMapId,
      mapAssetHash: latestSummary.mapAssetHash,
      sessionMapAssetHash: latestSummary.sessionMapAssetHash,
      observedAt: latestSummary.observedAt,
    });
    expect(sosLoc.hasValidPose).toBe(true);
    expect(sosLoc.xM).toBeCloseTo(1.5, 4);
    expect(sosLoc.yM).toBeCloseTo(1.2, 4);

    // Simulate Wi-Fi / SSE stream drop -> SSE reconnects cleanly and fallback snapshot kicks in when SSE is idle
    sseController!.close();
    await vi.advanceTimersByTimeAsync(500);
    expect(sseConnectCount).toBeGreaterThanOrEqual(2);

    controller.stop();
  });

  it('keeps lastEventSource accurate when sse-state/http-snapshot arrives after sse-pose during AUTHENTICATE step', () => {
    const guard = new RobotPoseOrderingGuard(ROBOT_ID);

    const ssePoseRes = guard.applySsePose(
      {
        robotId: ROBOT_ID,
        navigationSessionId: NAV_SESSION_1,
        mapId: MAP_A,
        mapAssetHash: HASH_A,
        initializationRevision: 1,
        sequenceNo: 21,
        capturedAt: '2026-11-21T08:10:04.900Z',
        pose: { xM: 1.45, yM: 1.8, yawRad: -2.07 },
      },
      2_000,
    );
    expect(ssePoseRes.accepted).toBe(true);
    expect(ssePoseRes.state?.lastPoseSource).toBe('sse-pose');
    expect(ssePoseRes.state?.lastEventSource).toBe('sse-pose');

    // sse-state brings step transition to AUTHENTICATE while its DB latestPose is slightly older than sse-pose
    const rawAuthState = {
      ...makeRobotStateRaw({
        xM: 1.4,
        yM: 1.75,
        yawRad: -2.0,
        capturedAt: '2026-11-21T08:10:02.000Z',
        activeJobId: '2a5db690-54e9-4bb9-9a18-e004824425bb',
      }),
      selectedJobStepId: '73b01eb5-c126-4c1e-a7ae-1bba2c1db0e4',
      selectedStepType: 'AUTHENTICATE',
      selectedStepCode: 'AUTH_RECEIVER',
    };
    const sseAuthRes = guard.applyStateOrSnapshot(buildSnapshotSummary(rawAuthState, null), {
      source: 'sse-state',
      nowMs: 2_300,
    });
    expect(sseAuthRes.accepted).toBe(true);
    expect(sseAuthRes.state?.lastPoseSource).toBe('sse-pose');
    expect(sseAuthRes.state?.lastEventSource).toBe('sse-state');
    expect(sseAuthRes.state?.summary.pose).toEqual(expect.objectContaining({ xM: 1.45, yM: 1.8 }));
    expect(sseAuthRes.state?.summary.selectedStepType).toBe('AUTHENTICATE');
    expect(sseAuthRes.state?.summary.selectedStepCode).toBe('AUTH_RECEIVER');

    // A stale http-snapshot that started before sse-state (1_900 < 2_300) is rejected cleanly
    const staleHttpAuthRes = guard.applyStateOrSnapshot(buildSnapshotSummary(rawAuthState, null), {
      source: 'http-snapshot',
      requestStartedAtMs: 1_900,
      nowMs: 2_400,
    });
    expect(staleHttpAuthRes.accepted).toBe(false);

    // A fresh http-snapshot starting after sse-state (2_450 > 2_300) protects newer SSE pose while keeping lastEventSource === 'http-snapshot'
    const httpAuthRes = guard.applyStateOrSnapshot(buildSnapshotSummary(rawAuthState, null), {
      source: 'http-snapshot',
      requestStartedAtMs: 2_450,
      nowMs: 2_500,
    });
    expect(httpAuthRes.accepted).toBe(true);
    expect(httpAuthRes.state?.lastPoseSource).toBe('sse-pose');
    expect(httpAuthRes.state?.lastEventSource).toBe('http-snapshot');
    expect(httpAuthRes.state?.summary.pose).toEqual(expect.objectContaining({ xM: 1.45, yM: 1.8 }));
  });
});
