import type { MapRobotPose } from '../../components/map/BackendHospitalMap';
import {
  buildSnapshotSummary,
  REMOTE_API_BASE,
  type RobotSnapshotSummary,
} from '../../services/api/robotMapService';
import { getServerNowMs, recordServerTime } from '../../services/api/serverClock';
import { parseFiniteCoord, parseFiniteYaw } from './poseInterpolation';

export interface RobotPoseSsePayload {
  messageType?: string;
  robotId: string;
  transportSessionId?: string;
  producerSessionId?: string;
  navigationSessionId?: string;
  mapId: string;
  mapAssetHash?: string;
  initializationRevision?: number;
  sequenceNo?: number;
  capturedAt?: string;
  receivedAt?: string;
  pose: {
    xM: number;
    yM: number;
    yawRad: number;
  };
}

export type ParsedRobotRealtimeSseEvent =
  | { eventName: 'robot-pose'; data: RobotPoseSsePayload }
  | { eventName: 'robot-state'; data: any }
  | { eventName: string; data: any };

export interface PoseStreamDiagnosticsMetrics {
  sseConnected: boolean;
  sseReconnectCount: number;
  ssePoseEvents: number;
  sseStateEvents: number;
  httpSnapshotRequests: number;
  acceptedPoseCount: number;
  rejectedStalePoseCount: number;
  poseSampleAgeP50Ms: number | null;
  poseSampleAgeP95Ms: number | null;
  lastReturnToMapFreshPoseMs: number | null;
  httpRequestsPerMinute: number;
}

export interface CoordinatedRobotRealtimeState {
  summary: RobotSnapshotSummary;
  poseEpoch: number;
  navigationSessionId: string | null;
  initializationRevision: number | null;
  sequenceNo: number | null;
  lastPoseSource: 'sse-pose' | 'sse-state' | 'http-snapshot' | null;
  lastEventSource?: 'sse-pose' | 'sse-state' | 'http-snapshot' | null;
}

function normalizeUuid(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.toLowerCase() : null;
}

function parseIsoMs(iso?: string | null): number | null {
  if (typeof iso !== 'string' || !iso.trim()) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function percentile(values: number[], pct: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1),
  );
  return Math.round(sorted[index] ?? 0);
}

/**
 * Incrementally parses text/event-stream frames from GET /api/v1/robots/{id}/stream.
 * Supports `event: robot-pose`, `event: robot-state`, multi-line `data:` blocks, and keepalive comments.
 */
export function parseRobotRealtimeSseChunk(rawChunk: string): {
  events: ParsedRobotRealtimeSseEvent[];
  remainder: string;
} {
  const normalized = rawChunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events: ParsedRobotRealtimeSseEvent[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) continue;
    const rawJson = dataLines.join('\n').trim();
    if (!rawJson) continue;

    try {
      const parsed = JSON.parse(rawJson);
      if (eventName === 'robot-pose') {
        events.push({ eventName: 'robot-pose', data: parsed as RobotPoseSsePayload });
      } else if (eventName === 'robot-state') {
        events.push({ eventName: 'robot-state', data: parsed });
      } else {
        events.push({ eventName, data: parsed });
      }
    } catch {
      // Ignore malformed chunk without breaking the live stream
    }
  }

  return { events, remainder };
}

/**
 * Coordinates SSE `robot-pose`, SSE `robot-state`, and HTTP `/snapshot` into one ordered state.
 * Guarantees:
 * 1. Late HTTP snapshots NEVER overwrite newer SSE `robot-pose` or `robot-state`.
 * 2. Accepts `sequenceNo` forward jumps (BE coalesces live poses) while rejecting out-of-order regressions
 *    within the same `(navigationSessionId, initializationRevision)`.
 * 3. Validates `robotId`, `mapId`, `mapAssetHash`, finite coords (never turns missing coords into `(0,0)`).
 */
export class RobotPoseOrderingGuard {
  private readonly expectedRobotId: string | null;
  private currentState: CoordinatedRobotRealtimeState | null = null;
  private poseEpoch = 0;

  private lastAcceptedNavSessionId: string | null = null;
  private lastAcceptedInitRevision: number | null = null;
  private lastAcceptedSequenceNo: number | null = null;
  private lastAcceptedPoseMapId: string | null = null;
  private lastAcceptedPoseCapturedAtMs: number | null = null;
  private lastSsePoseReceivedAtMs = 0;
  private lastSseStateReceivedAtMs = 0;

  private sampleAgesMs: number[] = [];
  private acceptedPoseCount = 0;
  private rejectedStalePoseCount = 0;

  constructor(expectedRobotId?: string | null) {
    this.expectedRobotId = normalizeUuid(expectedRobotId);
  }

  public getState(): CoordinatedRobotRealtimeState | null {
    return this.currentState;
  }

  public getDiagnostics() {
    return {
      acceptedPoseCount: this.acceptedPoseCount,
      rejectedStalePoseCount: this.rejectedStalePoseCount,
      poseSampleAgeP50Ms: percentile(this.sampleAgesMs, 50),
      poseSampleAgeP95Ms: percentile(this.sampleAgesMs, 95),
    };
  }

  private recordSampleAge(capturedAt: string | null | undefined, serverNowMs: number) {
    const capturedMs = parseIsoMs(capturedAt);
    if (capturedMs === null) return;
    const age = Math.max(0, serverNowMs - capturedMs);
    this.sampleAgesMs.push(age);
    if (this.sampleAgesMs.length > 200) {
      this.sampleAgesMs.shift();
    }
  }

  public applySsePose(
    rawPayload: RobotPoseSsePayload | null | undefined,
    nowMs = Date.now(),
    serverNowMs = getServerNowMs(),
  ): { accepted: boolean; state: CoordinatedRobotRealtimeState | null; reason?: string } {
    if (!rawPayload || typeof rawPayload !== 'object') {
      return { accepted: false, state: this.currentState, reason: 'invalid_payload' };
    }

    const payloadRobotId = normalizeUuid(rawPayload.robotId);
    if (this.expectedRobotId && payloadRobotId && payloadRobotId !== this.expectedRobotId) {
      this.rejectedStalePoseCount += 1;
      return { accepted: false, state: this.currentState, reason: 'robot_mismatch' };
    }

    const xM = parseFiniteCoord(rawPayload.pose?.xM);
    const yM = parseFiniteCoord(rawPayload.pose?.yM);
    if (xM === null || yM === null) {
      this.rejectedStalePoseCount += 1;
      return { accepted: false, state: this.currentState, reason: 'missing_coords' };
    }

    const rawMapId = typeof rawPayload.mapId === 'string' ? rawPayload.mapId.trim() : '';
    const mapIdNorm = normalizeUuid(rawMapId);
    if (!mapIdNorm) {
      this.rejectedStalePoseCount += 1;
      return { accepted: false, state: this.currentState, reason: 'missing_map_id' };
    }

    const hashNorm =
      typeof rawPayload.mapAssetHash === 'string' && rawPayload.mapAssetHash.trim()
        ? rawPayload.mapAssetHash.trim().toLowerCase()
        : null;

    const navSessionNorm = normalizeUuid(rawPayload.navigationSessionId);
    const currentNavNorm = normalizeUuid(this.currentState?.summary.navigationSessionId);
    const currentMapNorm = normalizeUuid(
      this.currentState?.summary.currentMapId ?? this.currentState?.summary.sessionMapId,
    );
    const currentHashNorm = (
      this.currentState?.summary.sessionMapAssetHash ??
      this.currentState?.summary.mapAssetHash ??
      ''
    )
      .trim()
      .toLowerCase();
    // Reject if mapAssetHash mismatches the pinned session/map hash for the same navigation session
    if (
      hashNorm &&
      currentHashNorm &&
      currentMapNorm === mapIdNorm &&
      hashNorm !== currentHashNorm &&
      (!navSessionNorm || !currentNavNorm || navSessionNorm === currentNavNorm)
    ) {
      this.rejectedStalePoseCount += 1;
      return { accepted: false, state: this.currentState, reason: 'map_hash_mismatch' };
    }

    const initRev = parseFiniteCoord(rawPayload.initializationRevision);
    const sequenceNo = parseFiniteCoord(rawPayload.sequenceNo);
    const capturedAt = typeof rawPayload.capturedAt === 'string' ? rawPayload.capturedAt : null;
    const capturedAtMs = parseIsoMs(capturedAt);
    const receivedAt = typeof rawPayload.receivedAt === 'string' ? rawPayload.receivedAt : null;
    recordServerTime(receivedAt ?? capturedAt);

    const sameSession =
      navSessionNorm !== null &&
      this.lastAcceptedNavSessionId !== null &&
      navSessionNorm === this.lastAcceptedNavSessionId &&
      (initRev === null ||
        this.lastAcceptedInitRevision === null ||
        initRev === this.lastAcceptedInitRevision);

    const sessionOrMapChanged =
      (this.lastAcceptedPoseMapId !== null && this.lastAcceptedPoseMapId !== mapIdNorm) ||
      (navSessionNorm !== null &&
        this.lastAcceptedNavSessionId !== null &&
        navSessionNorm !== this.lastAcceptedNavSessionId) ||
      (initRev !== null &&
        this.lastAcceptedInitRevision !== null &&
        initRev !== this.lastAcceptedInitRevision);

    if (!sessionOrMapChanged && sameSession && sequenceNo !== null && this.lastAcceptedSequenceNo !== null) {
      if (sequenceNo <= this.lastAcceptedSequenceNo) {
        this.rejectedStalePoseCount += 1;
        return { accepted: false, state: this.currentState, reason: 'sequence_regression' };
      }
    } else if (
      !sessionOrMapChanged &&
      capturedAtMs !== null &&
      this.lastAcceptedPoseCapturedAtMs !== null &&
      capturedAtMs < this.lastAcceptedPoseCapturedAtMs
    ) {
      this.rejectedStalePoseCount += 1;
      return { accepted: false, state: this.currentState, reason: 'timestamp_regression' };
    }

    if (sessionOrMapChanged || this.poseEpoch === 0) {
      this.poseEpoch += 1;
    }

    this.lastAcceptedPoseMapId = mapIdNorm;
    if (navSessionNorm !== null) this.lastAcceptedNavSessionId = navSessionNorm;
    if (initRev !== null) this.lastAcceptedInitRevision = initRev;
    if (sequenceNo !== null) this.lastAcceptedSequenceNo = sequenceNo;
    if (capturedAtMs !== null) this.lastAcceptedPoseCapturedAtMs = capturedAtMs;
    this.lastSsePoseReceivedAtMs = nowMs;

    this.acceptedPoseCount += 1;
    this.recordSampleAge(capturedAt, serverNowMs);

    const nextPose: MapRobotPose = {
      robotId: rawPayload.robotId || this.currentState?.summary.robotId || undefined,
      mapId: rawMapId,
      xM,
      yM,
      yawRad: parseFiniteYaw(rawPayload.pose?.yawRad, 0),
      fresh: true,
      capturedAt,
      receivedAt,
      navigationSessionId: rawPayload.navigationSessionId ?? this.currentState?.navigationSessionId ?? null,
      initializationRevision: initRev ?? this.currentState?.initializationRevision ?? null,
    };

    const baseSummary: RobotSnapshotSummary = this.currentState?.summary ?? {
      robotId: rawPayload.robotId || null,
      robotName: null,
      currentMapId: rawMapId,
      mapAssetHash: rawPayload.mapAssetHash ?? null,
      observedAt: receivedAt ?? capturedAt,
      pose: nextPose,
      isPoseLive: true,
      heartbeatFresh: true,
      status: 'BUSY',
      batteryRaw: 7850,
      batteryPercent: null,
      batteryUnit: null,
      mqttConnected: true,
      navigationPlan: null,
      backendGuidance: null,
      sessionMapId: rawMapId,
      sessionMapAssetHash: rawPayload.mapAssetHash ?? null,
      sessionId: rawPayload.navigationSessionId ?? null,
      sessionState: 'READY',
      navigationSessionId: rawPayload.navigationSessionId ?? null,
      initializationRevision: initRev,
      activeJobId: null,
      selectedJobStepId: null,
      selectedStepType: null,
      selectedStepCode: null,
      dispatchReady: true,
      snapshotReachable: true,
    };

    const nextSummary: RobotSnapshotSummary = {
      ...baseSummary,
      pose: nextPose,
      isPoseLive: true,
      mqttConnected: true,
      heartbeatFresh: true,
      currentMapId: baseSummary.currentMapId || rawMapId,
      mapAssetHash: baseSummary.mapAssetHash || rawPayload.mapAssetHash || null,
      sessionMapId: baseSummary.sessionMapId || rawMapId,
      sessionMapAssetHash: baseSummary.sessionMapAssetHash || rawPayload.mapAssetHash || null,
      navigationSessionId: rawPayload.navigationSessionId ?? baseSummary.navigationSessionId ?? null,
      initializationRevision: initRev ?? baseSummary.initializationRevision ?? null,
      observedAt: receivedAt ?? capturedAt ?? baseSummary.observedAt ?? null,
    };

    this.currentState = {
      summary: nextSummary,
      poseEpoch: this.poseEpoch,
      navigationSessionId: nextSummary.navigationSessionId ?? null,
      initializationRevision: nextSummary.initializationRevision ?? null,
      sequenceNo: this.lastAcceptedSequenceNo,
      lastPoseSource: 'sse-pose',
      lastEventSource: 'sse-pose',
    };

    return { accepted: true, state: this.currentState };
  }

  public applyStateOrSnapshot(
    summary: RobotSnapshotSummary,
    options: {
      source: 'sse-state' | 'http-snapshot';
      requestStartedAtMs?: number;
      nowMs?: number;
      serverNowMs?: number;
    },
  ): { accepted: boolean; state: CoordinatedRobotRealtimeState | null } {
    const nowMs = options.nowMs ?? Date.now();
    const serverNowMs = options.serverNowMs ?? getServerNowMs();

    if (!summary.snapshotReachable) {
      if (this.currentState) {
        this.currentState = {
          ...this.currentState,
          lastEventSource: options.source,
          summary: {
            ...this.currentState.summary,
            snapshotReachable: false,
            isPoseLive: false,
          },
        };
      }
      return { accepted: true, state: this.currentState };
    }

    const incomingRobotId = normalizeUuid(summary.robotId);
    if (this.expectedRobotId && incomingRobotId && incomingRobotId !== this.expectedRobotId) {
      this.rejectedStalePoseCount += 1;
      return { accepted: false, state: this.currentState };
    }

    // Reject a late HTTP snapshot if newer SSE state already arrived after this HTTP request started
    if (
      options.source === 'http-snapshot' &&
      typeof options.requestStartedAtMs === 'number' &&
      this.lastSseStateReceivedAtMs > options.requestStartedAtMs
    ) {
      this.rejectedStalePoseCount += 1;
      return { accepted: false, state: this.currentState };
    }

    if (options.source === 'sse-state') {
      this.lastSseStateReceivedAtMs = nowMs;
    }

    const prevState = this.currentState;
    const incomingPose = summary.pose;
    const incomingCapturedMs = parseIsoMs(incomingPose?.capturedAt);
    const incomingNavSession = normalizeUuid(summary.navigationSessionId);
    const incomingInitRev = summary.initializationRevision ?? null;
    const incomingMapNorm = normalizeUuid(incomingPose?.mapId ?? summary.currentMapId);

    const hasRecentSsePose =
      this.lastSsePoseReceivedAtMs > 0 && nowMs - this.lastSsePoseReceivedAtMs <= 3_500;

    const requestPredatesSsePose =
      options.source === 'http-snapshot' &&
      typeof options.requestStartedAtMs === 'number' &&
      this.lastSsePoseReceivedAtMs > options.requestStartedAtMs;

    const incomingPoseOlderThanCurrent =
      incomingCapturedMs !== null &&
      this.lastAcceptedPoseCapturedAtMs !== null &&
      incomingCapturedMs < this.lastAcceptedPoseCapturedAtMs;

    const sessionStillLive =
      !summary.sessionState || ['READY', 'LOCALIZING'].includes(summary.sessionState);

    const ssePoseIsNewerInSameSession =
      prevState?.summary.pose != null &&
      prevState.lastPoseSource === 'sse-pose' &&
      hasRecentSsePose &&
      summary.mqttConnected &&
      summary.heartbeatFresh &&
      sessionStillLive &&
      (this.lastAcceptedPoseMapId === null ||
        incomingMapNorm === null ||
        this.lastAcceptedPoseMapId === incomingMapNorm) &&
      (requestPredatesSsePose ||
        incomingPoseOlderThanCurrent ||
        incomingPose === null ||
        incomingPose.fresh === false);

    // If mqttConnected or heartbeatFresh is explicitly false, mark pose offline immediately.
    const transportAlive = Boolean(summary.mqttConnected && summary.heartbeatFresh);

    let chosenPose: MapRobotPose | null = incomingPose;
    let chosenIsPoseLive = Boolean(summary.isPoseLive);
    let chosenPoseSource: 'sse-pose' | 'sse-state' | 'http-snapshot' = options.source;

    if (ssePoseIsNewerInSameSession) {
      chosenPose = prevState!.summary.pose;
      chosenIsPoseLive = transportAlive;
      chosenPoseSource = 'sse-pose';
      if (incomingPose) {
        this.rejectedStalePoseCount += 1;
      }
    } else if (incomingPose) {
      const mapChanged =
        this.lastAcceptedPoseMapId !== null &&
        incomingMapNorm !== null &&
        this.lastAcceptedPoseMapId !== incomingMapNorm;
      const sessionChanged =
        this.lastAcceptedNavSessionId !== null &&
        incomingNavSession !== null &&
        this.lastAcceptedNavSessionId !== incomingNavSession;
      const revChanged =
        this.lastAcceptedInitRevision !== null &&
        incomingInitRev !== null &&
        this.lastAcceptedInitRevision !== incomingInitRev;

      if (mapChanged || sessionChanged || revChanged || this.poseEpoch === 0) {
        this.poseEpoch += 1;
        this.lastAcceptedSequenceNo = null;
      }
      if (incomingMapNorm) this.lastAcceptedPoseMapId = incomingMapNorm;
      if (incomingNavSession !== null) this.lastAcceptedNavSessionId = incomingNavSession;
      if (incomingInitRev !== null) this.lastAcceptedInitRevision = incomingInitRev;
      if (incomingCapturedMs !== null) {
        this.lastAcceptedPoseCapturedAtMs = incomingCapturedMs;
      }
      this.acceptedPoseCount += 1;
      this.recordSampleAge(incomingPose.capturedAt, serverNowMs);
      chosenIsPoseLive = Boolean(transportAlive && incomingPose.fresh === true);
    } else {
      chosenPose = null;
      chosenIsPoseLive = false;
    }

    // Preserve previous guidance if the state update did not bundle guidance yet and the plan is unchanged
    const preservedGuidance =
      summary.backendGuidance !== undefined && summary.backendGuidance !== null
        ? summary.backendGuidance
        : prevState &&
            summary.activeJobId &&
            summary.activeJobId === prevState.summary.activeJobId &&
            summary.navigationPlan &&
            summary.navigationPlan.length >= 2
          ? prevState.summary.backendGuidance ?? null
          : null;

    const preservedBatteryPercent =
      summary.batteryPercent !== undefined && summary.batteryPercent !== null
        ? summary.batteryPercent
        : prevState?.summary.batteryPercent ?? null;
    const preservedBatteryUnit =
      summary.batteryUnit !== undefined && summary.batteryUnit !== null
        ? summary.batteryUnit
        : prevState?.summary.batteryUnit ?? null;

    const mergedSummary: RobotSnapshotSummary = {
      ...summary,
      pose: chosenPose,
      isPoseLive: chosenIsPoseLive,
      batteryPercent: preservedBatteryPercent,
      batteryUnit: preservedBatteryUnit,
      backendGuidance: preservedGuidance,
    };

    this.currentState = {
      summary: mergedSummary,
      poseEpoch: this.poseEpoch,
      navigationSessionId: mergedSummary.navigationSessionId ?? null,
      initializationRevision: mergedSummary.initializationRevision ?? null,
      sequenceNo: this.lastAcceptedSequenceNo,
      lastPoseSource: chosenPoseSource,
      lastEventSource: options.source,
    };

    return { accepted: true, state: this.currentState };
  }
}

export interface RobotRealtimeStreamControllerOptions {
  robotId: string;
  baseUrl?: string;
  getViewerToken: () => Promise<string | null>;
  onUnauthorizedToken?: () => Promise<void>;
  loadSnapshotOnly: (robotId: string, signal?: AbortSignal) => Promise<RobotSnapshotSummary>;
  onState: (state: CoordinatedRobotRealtimeState) => void;
  fallbackActiveIntervalMs?: number;
  fallbackIdleIntervalMs?: number;
  sseIdleStaleMs?: number;
}

/**
 * Single coordinated real-time stream controller per watched robot:
 * - Connects to `GET /api/v1/robots/{id}/stream` (SSE: `robot-pose` + `robot-state`)
 * - Performs initial `GET /api/v1/robots/{id}/snapshot` only at start / recovery / when SSE is down
 * - Ensures controlled backoff reconnects and zero duplicate streams
 */
export class RobotRealtimeStreamController {
  private readonly options: RobotRealtimeStreamControllerOptions;
  private readonly guard: RobotPoseOrderingGuard;
  private readonly apiBase: string;
  private readonly sseIdleStaleMs: number;
  private readonly fallbackActiveMs: number;
  private readonly fallbackIdleMs: number;

  private started = false;
  private disposed = false;
  private sseConnected = false;
  private sseLastActivityAtMs = 0;
  private sseReconnectAttempts = 0;
  private sseReconnectCount = 0;
  private ssePoseEvents = 0;
  private sseStateEvents = 0;
  private httpSnapshotRequests = 0;
  private startedAtMs = Date.now();
  private overlayClosedAtMs: number | null = null;
  private lastReturnToMapFreshPoseMs: number | null = null;

  private activeAbortController: AbortController | null = null;
  private activeXhr: XMLHttpRequest | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private snapshotInFlight = false;

  constructor(options: RobotRealtimeStreamControllerOptions) {
    this.options = options;
    this.guard = new RobotPoseOrderingGuard(options.robotId);
    this.apiBase = (options.baseUrl || REMOTE_API_BASE).replace(/\/+$/, '');
    this.sseIdleStaleMs = options.sseIdleStaleMs ?? 7_000;
    this.fallbackActiveMs = options.fallbackActiveIntervalMs ?? 2_500;
    this.fallbackIdleMs = options.fallbackIdleIntervalMs ?? 8_000;
  }

  public start(seedSnapshot?: RobotSnapshotSummary | null): void {
    if (this.disposed || this.started) return;
    this.started = true;
    this.startedAtMs = Date.now();

    if (seedSnapshot && seedSnapshot.snapshotReachable) {
      const res = this.guard.applyStateOrSnapshot(seedSnapshot, {
        source: 'http-snapshot',
        requestStartedAtMs: Date.now(),
      });
      if (res.accepted && res.state) {
        this.options.onState(res.state);
      }
    } else {
      void this.triggerFallbackSnapshot('initial');
    }

    this.connectSse();
    this.scheduleFallbackCheck();
  }

  public stop(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.started = false;
    this.teardownActiveTransport();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  public notifyOverlayOpened(): void {
    this.overlayClosedAtMs = null;
  }

  public notifyReturnedToMap(): void {
    if (this.disposed || !this.started) return;
    this.overlayClosedAtMs = Date.now();
    const current = this.guard.getState();
    const sseHealthy =
      this.sseConnected && Date.now() - this.sseLastActivityAtMs <= this.sseIdleStaleMs;
    if (current?.summary.isPoseLive && sseHealthy) {
      this.lastReturnToMapFreshPoseMs = 0;
      this.overlayClosedAtMs = null;
      this.options.onState(current);
      return;
    }
    if (!this.sseConnected) {
      this.scheduleReconnect(50);
    }
    void this.triggerFallbackSnapshot('return_to_map', true);
  }

  public refreshSnapshotNow(reason = 'manual_refresh'): void {
    if (this.disposed || !this.started) return;
    void this.triggerFallbackSnapshot(reason, true);
  }

  public getMetrics(): PoseStreamDiagnosticsMetrics {
    const diag = this.guard.getDiagnostics();
    const elapsedMinutes = Math.max(1 / 60, (Date.now() - this.startedAtMs) / 60_000);
    return {
      sseConnected: this.sseConnected,
      sseReconnectCount: this.sseReconnectCount,
      ssePoseEvents: this.ssePoseEvents,
      sseStateEvents: this.sseStateEvents,
      httpSnapshotRequests: this.httpSnapshotRequests,
      acceptedPoseCount: diag.acceptedPoseCount,
      rejectedStalePoseCount: diag.rejectedStalePoseCount,
      poseSampleAgeP50Ms: diag.poseSampleAgeP50Ms,
      poseSampleAgeP95Ms: diag.poseSampleAgeP95Ms,
      lastReturnToMapFreshPoseMs: this.lastReturnToMapFreshPoseMs,
      httpRequestsPerMinute: Math.round((this.httpSnapshotRequests / elapsedMinutes) * 10) / 10,
    };
  }

  private recordFreshPoseArrival(): void {
    if (this.overlayClosedAtMs !== null) {
      this.lastReturnToMapFreshPoseMs = Math.max(0, Date.now() - this.overlayClosedAtMs);
      this.overlayClosedAtMs = null;
    }
  }

  private teardownActiveTransport(): void {
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {}
      this.activeAbortController = null;
    }
    if (this.activeXhr) {
      const xhr = this.activeXhr;
      this.activeXhr = null;
      xhr.onreadystatechange = null;
      xhr.onprogress = null;
      xhr.onerror = null;
      try {
        xhr.abort();
      } catch {}
    }
    this.sseConnected = false;
  }

  private handleParsedEvents(events: ParsedRobotRealtimeSseEvent[]): void {
    if (this.disposed) return;
    if (events.length > 0) {
      this.sseConnected = true;
      this.sseLastActivityAtMs = Date.now();
      this.sseReconnectAttempts = 0;
    }

    for (const evt of events) {
      if (this.disposed) break;
      if (evt.eventName === 'robot-pose') {
        this.ssePoseEvents += 1;
        const result = this.guard.applySsePose(evt.data as RobotPoseSsePayload);
        if (result.accepted && result.state) {
          this.recordFreshPoseArrival();
          this.options.onState(result.state);
        }
      } else if (evt.eventName === 'robot-state') {
        this.sseStateEvents += 1;
        const summary = buildSnapshotSummary(evt.data, null);
        const result = this.guard.applyStateOrSnapshot(summary, {
          source: 'sse-state',
        });
        if (result.accepted && result.state) {
          if (result.state.summary.isPoseLive) {
            this.recordFreshPoseArrival();
          }
          this.options.onState(result.state);
        }
      }
    }
  }

  private scheduleReconnect(delayMs?: number): void {
    if (this.disposed || !this.started) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    const waitMs =
      delayMs ??
      Math.min(8_000, 1_000 * Math.pow(2, Math.min(3, this.sseReconnectAttempts)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed && this.started) {
        this.sseReconnectCount += 1;
        this.connectSse();
      }
    }, waitMs);
  }

  private scheduleFallbackCheck(): void {
    if (this.disposed || !this.started) return;
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
    }
    const current = this.guard.getState()?.summary;
    const isActiveRobot = Boolean(
      current?.activeJobId ||
        (current?.navigationPlan && current.navigationPlan.length >= 2) ||
        (current?.status && current.status !== 'IDLE'),
    );
    const delayMs = isActiveRobot ? this.fallbackActiveMs : this.fallbackIdleMs;

    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null;
      if (this.disposed || !this.started) return;
      const sseHealthy =
        this.sseConnected && Date.now() - this.sseLastActivityAtMs <= this.sseIdleStaleMs;
      if (!sseHealthy) {
        void this.triggerFallbackSnapshot('sse_unavailable_fallback').finally(() => {
          this.scheduleFallbackCheck();
        });
      } else {
        this.scheduleFallbackCheck();
      }
    }, delayMs);
  }

  private async triggerFallbackSnapshot(
    _reason: string,
    forceBypassInFlight = false,
  ): Promise<void> {
    if (this.disposed || (!forceBypassInFlight && this.snapshotInFlight)) return;
    this.snapshotInFlight = true;
    const requestStartedAtMs = Date.now();
    this.httpSnapshotRequests += 1;
    try {
      const snap = await this.options.loadSnapshotOnly(this.options.robotId);
      if (this.disposed) return;
      const result = this.guard.applyStateOrSnapshot(snap, {
        source: 'http-snapshot',
        requestStartedAtMs,
      });
      if (result.accepted && result.state) {
        if (result.state.summary.isPoseLive) {
          this.recordFreshPoseArrival();
        }
        this.options.onState(result.state);
      }
    } catch {
      // Controlled fallback keeps trying via scheduled timer
    } finally {
      this.snapshotInFlight = false;
    }
  }

  private connectSse(): void {
    if (this.disposed || !this.started) return;
    this.teardownActiveTransport();

    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.activeAbortController = abortController;

    void (async () => {
      try {
        const token = await this.options.getViewerToken();
        if (this.disposed || !this.started || abortController?.signal.aborted) return;
        if (!token) {
          this.sseReconnectAttempts += 1;
          this.scheduleReconnect();
          return;
        }

        const streamUrl = `${this.apiBase}/robots/${encodeURIComponent(this.options.robotId)}/stream`;
        const isReactNative =
          typeof navigator !== 'undefined' && navigator.product === 'ReactNative';

        if (isReactNative && typeof XMLHttpRequest !== 'undefined') {
          this.startXhrSse(streamUrl, token);
          return;
        }
        if (typeof fetch === 'function') {
          await this.startFetchSse(streamUrl, token, abortController?.signal);
          return;
        }
        if (typeof XMLHttpRequest !== 'undefined') {
          this.startXhrSse(streamUrl, token);
        }
      } catch {
        if (!this.disposed && this.started) {
          this.sseConnected = false;
          this.sseReconnectAttempts += 1;
          this.scheduleReconnect();
        }
      }
    })();
  }

  private startXhrSse(url: string, token: string): void {
    const xhr = new XMLHttpRequest();
    this.activeXhr = xhr;
    let offset = 0;
    let buffer = '';

    const drain = () => {
      if (this.disposed || this.activeXhr !== xhr) return;
      const text = xhr.responseText || '';
      if (text.length <= offset) return;
      const slice = text.slice(offset);
      offset = text.length;
      const { events, remainder } = parseRobotRealtimeSseChunk(buffer + slice);
      buffer = remainder;
      this.handleParsedEvents(events);
    };

    const cleanupHandlers = () => {
      xhr.onreadystatechange = null;
      xhr.onprogress = null;
      xhr.onerror = null;
      if (this.activeXhr === xhr) {
        this.activeXhr = null;
      }
    };

    xhr.open('GET', url, true);
    xhr.setRequestHeader('Accept', 'text/event-stream');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Cache-Control', 'no-cache');

    xhr.onprogress = drain;
    xhr.onreadystatechange = () => {
      if (this.disposed || this.activeXhr !== xhr) return;
      if (xhr.readyState === 2 || xhr.readyState === 3) {
        if (xhr.status >= 200 && xhr.status < 300) {
          this.sseConnected = true;
          this.sseLastActivityAtMs = Date.now();
        }
      }
      if (xhr.readyState === 3 || xhr.readyState === 4) {
        if (xhr.status === 401) {
          cleanupHandlers();
          this.sseConnected = false;
          this.sseReconnectAttempts += 1;
          void this.options.onUnauthorizedToken?.().finally(() => {
            this.scheduleReconnect(500);
          });
          return;
        }
        if (xhr.readyState === 4 && xhr.status >= 400) {
          cleanupHandlers();
          this.sseConnected = false;
          this.sseReconnectAttempts += 1;
          this.scheduleReconnect();
          return;
        }
        drain();
        if (xhr.readyState === 4) {
          if (buffer.trim()) {
            const { events } = parseRobotRealtimeSseChunk(`${buffer}\n\n`);
            buffer = '';
            this.handleParsedEvents(events);
          }
          cleanupHandlers();
          this.sseConnected = false;
          this.sseReconnectAttempts = 0;
          // Clean stream end (e.g. BE 300s SSE TTL): reconnect promptly
          this.scheduleReconnect(400);
        }
      }
    };
    xhr.onerror = () => {
      cleanupHandlers();
      if (!this.disposed && this.started) {
        this.sseConnected = false;
        this.sseReconnectAttempts += 1;
        this.scheduleReconnect();
      }
    };

    try {
      xhr.send();
    } catch {
      cleanupHandlers();
      if (!this.disposed && this.started) {
        this.sseConnected = false;
        this.sseReconnectAttempts += 1;
        this.scheduleReconnect();
      }
    }
  }

  private async startFetchSse(
    url: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        Authorization: `Bearer ${token}`,
        'Cache-Control': 'no-cache',
      },
      signal,
    });

    if (this.disposed || signal?.aborted) return;

    if (res.status === 401) {
      this.sseConnected = false;
      this.sseReconnectAttempts += 1;
      await this.options.onUnauthorizedToken?.();
      this.scheduleReconnect(500);
      return;
    }

    if (!res.ok) {
      this.sseConnected = false;
      this.sseReconnectAttempts += 1;
      this.scheduleReconnect();
      return;
    }

    this.sseConnected = true;
    this.sseLastActivityAtMs = Date.now();
    this.sseReconnectAttempts = 0;

    const reader = res.body?.getReader?.();
    if (!reader) {
      const fullText = await res.text();
      if (!this.disposed && fullText) {
        const { events } = parseRobotRealtimeSseChunk(`${fullText}\n\n`);
        this.handleParsedEvents(events);
      }
      this.sseConnected = false;
      this.scheduleReconnect(400);
      return;
    }

    const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
    let buffer = '';
    while (!this.disposed && !signal?.aborted) {
      const { done, value } = await reader.read();
      if (this.disposed || signal?.aborted) {
        void reader.cancel().catch(() => undefined);
        break;
      }
      if (done) break;
      const chunk = value
        ? decoder
          ? decoder.decode(value, { stream: true })
          : String.fromCharCode(...value)
        : '';
      const parsed = parseRobotRealtimeSseChunk(buffer + chunk);
      buffer = parsed.remainder;
      this.handleParsedEvents(parsed.events);
    }

    if (!this.disposed && !signal?.aborted) {
      if (decoder) {
        const flushed = parseRobotRealtimeSseChunk(buffer + decoder.decode());
        buffer = flushed.remainder;
        this.handleParsedEvents(flushed.events);
      }
      if (buffer.trim()) {
        const flushed = parseRobotRealtimeSseChunk(`${buffer}\n\n`);
        this.handleParsedEvents(flushed.events);
      }
      this.sseConnected = false;
      this.sseReconnectAttempts = 0;
      this.scheduleReconnect(400);
    }
  }
}
