import type { MapRobotPose } from '../../components/map/BackendHospitalMap';

export interface ValidatedPoseInput {
  xM: number;
  yM: number;
  yawRad: number;
  mapId?: string | null;
  navigationSessionId?: string | null;
  initializationRevision?: number | null;
  poseEpoch?: number;
}

export interface RenderedPoseState {
  xM: number;
  yM: number;
  yawRad: number;
  mapId?: string;
}

export function parseFiniteCoord(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean') {
    return null;
  }
  if (typeof value === 'string' && value.trim().length === 0) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function parseFiniteYaw(value: unknown, fallback = 0): number {
  const parsed = parseFiniteCoord(value);
  return parsed === null ? fallback : parsed;
}

export function normalizeAngleRad(angleRad: number): number {
  if (!Number.isFinite(angleRad)) return 0;
  let wrapped = (angleRad + Math.PI) % (2 * Math.PI);
  if (wrapped < 0) {
    wrapped += 2 * Math.PI;
  }
  const normalized = wrapped - Math.PI;
  return normalized === -Math.PI ? Math.PI : normalized;
}

export function shortestAngleDeltaRad(fromRad: number, toRad: number): number {
  const from = normalizeAngleRad(fromRad);
  const to = normalizeAngleRad(toRad);
  let delta = to - from;
  if (delta > Math.PI) {
    delta -= 2 * Math.PI;
  } else if (delta < -Math.PI) {
    delta += 2 * Math.PI;
  }
  return delta;
}

export function interpolateAngleRad(fromRad: number, toRad: number, t: number): number {
  const clampedT = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 1));
  const delta = shortestAngleDeltaRad(fromRad, toRad);
  return normalizeAngleRad(fromRad + delta * clampedT);
}

const MIN_INTERPOLATION_MS = 120;
const MAX_INTERPOLATION_MS = 450;
const DEFAULT_INTERPOLATION_MS = 220;
const MAX_SAMPLE_GAP_FOR_INTERP_MS = 2_000;
const RELOCALIZATION_JUMP_THRESHOLD_M = 1.5;
const POSITION_EPSILON_M = 0.0005;
const ANGLE_EPSILON_RAD = 0.001;

function normalizeId(val?: string | null): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Pure display-only pose interpolator for map marker rendering.
 * Never mutates or replaces authoritative raw pose used for SOS or navigation logic.
 */
export class PoseInterpolator {
  private fromPose: { xM: number; yM: number; yawRad: number } | null = null;
  private toPose: { xM: number; yM: number; yawRad: number } | null = null;
  private mapId: string | null = null;
  private rawMapId: string | undefined = undefined;
  private navigationSessionId: string | null = null;
  private initializationRevision: number | null = null;
  private poseEpoch: number | null = null;
  private wasLive = false;

  private startTimeMs = 0;
  private durationMs = 0;
  private lastSampleAtMs = 0;
  private _resetCount = 0;

  public get resetCount(): number {
    return this._resetCount;
  }

  public reset(): void {
    this.fromPose = null;
    this.toPose = null;
    this.mapId = null;
    this.rawMapId = undefined;
    this.navigationSessionId = null;
    this.initializationRevision = null;
    this.poseEpoch = null;
    this.wasLive = false;
    this.startTimeMs = 0;
    this.durationMs = 0;
    this.lastSampleAtMs = 0;
  }

  public pushSample(
    pose: MapRobotPose | ValidatedPoseInput | null | undefined,
    options: {
      isPoseLive: boolean;
      nowMs?: number;
      poseEpoch?: number;
      navigationSessionId?: string | null;
      initializationRevision?: number | null;
    },
  ): RenderedPoseState | null {
    const nowMs = options.nowMs ?? Date.now();
    if (!pose) {
      if (this.toPose !== null) {
        this._resetCount += 1;
      }
      this.reset();
      return null;
    }

    const xM = parseFiniteCoord(pose.xM);
    const yM = parseFiniteCoord(pose.yM);
    if (xM === null || yM === null) {
      if (this.toPose !== null) {
        this._resetCount += 1;
      }
      this.reset();
      return null;
    }
    const yawRad = normalizeAngleRad(parseFiniteYaw(pose.yawRad, 0));
    const nextMapId = normalizeId(pose.mapId);
    const nextRawMapId = typeof pose.mapId === 'string' && pose.mapId.trim() ? pose.mapId.trim() : undefined;
    const anyPose = pose as ValidatedPoseInput;
    const nextNavSessionId = normalizeId(options.navigationSessionId ?? anyPose.navigationSessionId);
    const nextInitRev =
      options.initializationRevision ?? anyPose.initializationRevision ?? null;
    const nextEpoch = options.poseEpoch ?? anyPose.poseEpoch ?? null;

    if (!options.isPoseLive) {
      // Signal stale or offline: stop interpolating immediately and snap to raw sample.
      this.fromPose = { xM, yM, yawRad };
      this.toPose = { xM, yM, yawRad };
      this.mapId = nextMapId;
      this.rawMapId = nextRawMapId;
      this.navigationSessionId = nextNavSessionId;
      this.initializationRevision = nextInitRev;
      this.poseEpoch = nextEpoch;
      this.wasLive = false;
      this.startTimeMs = nowMs;
      this.durationMs = 0;
      this.lastSampleAtMs = nowMs;
      return { xM, yM, yawRad, mapId: nextRawMapId };
    }

    const currentVisual = this.sampleAt(nowMs);
    const mapChanged = this.mapId !== null && nextMapId !== null && this.mapId !== nextMapId;
    const sessionChanged =
      this.navigationSessionId !== null &&
      nextNavSessionId !== null &&
      this.navigationSessionId !== nextNavSessionId;
    const revisionChanged =
      this.initializationRevision !== null &&
      nextInitRev !== null &&
      this.initializationRevision !== nextInitRev;
    const epochChanged =
      this.poseEpoch !== null && nextEpoch !== null && this.poseEpoch !== nextEpoch;
    const gapMs = this.lastSampleAtMs > 0 ? Math.max(0, nowMs - this.lastSampleAtMs) : 0;
    const tooOldGap = this.lastSampleAtMs > 0 && gapMs > MAX_SAMPLE_GAP_FOR_INTERP_MS;
    const distFromCurrent = currentVisual
      ? Math.hypot(xM - currentVisual.xM, yM - currentVisual.yM)
      : 0;
    const relocalizedJump = distFromCurrent > RELOCALIZATION_JUMP_THRESHOLD_M;

    const mustSnap =
      !this.toPose ||
      !this.wasLive ||
      !currentVisual ||
      mapChanged ||
      sessionChanged ||
      revisionChanged ||
      epochChanged ||
      tooOldGap ||
      relocalizedJump;

    this.mapId = nextMapId ?? this.mapId;
    if (nextRawMapId !== undefined) this.rawMapId = nextRawMapId;
    if (nextNavSessionId !== null) this.navigationSessionId = nextNavSessionId;
    if (nextInitRev !== null) this.initializationRevision = nextInitRev;
    if (nextEpoch !== null) this.poseEpoch = nextEpoch;
    this.wasLive = true;

    if (mustSnap) {
      if (this.toPose !== null || mapChanged || sessionChanged || revisionChanged || epochChanged || relocalizedJump) {
        this._resetCount += 1;
      }
      this.fromPose = { xM, yM, yawRad };
      this.toPose = { xM, yM, yawRad };
      this.startTimeMs = nowMs;
      this.durationMs = 0;
      this.lastSampleAtMs = nowMs;
      return { xM, yM, yawRad, mapId: nextRawMapId };
    }

    const moved =
      Math.hypot(xM - currentVisual.xM, yM - currentVisual.yM) >= POSITION_EPSILON_M;
    const rotated =
      Math.abs(shortestAngleDeltaRad(currentVisual.yawRad, yawRad)) >= ANGLE_EPSILON_RAD;

    if (!moved && !rotated) {
      this.fromPose = { xM, yM, yawRad };
      this.toPose = { xM, yM, yawRad };
      this.startTimeMs = nowMs;
      this.durationMs = 0;
      this.lastSampleAtMs = nowMs;
      return { xM, yM, yawRad, mapId: nextRawMapId };
    }

    const adaptiveDuration =
      gapMs > 0
        ? Math.max(MIN_INTERPOLATION_MS, Math.min(MAX_INTERPOLATION_MS, gapMs * 1.1))
        : DEFAULT_INTERPOLATION_MS;

    this.fromPose = {
      xM: currentVisual.xM,
      yM: currentVisual.yM,
      yawRad: currentVisual.yawRad,
    };
    this.toPose = { xM, yM, yawRad };
    this.startTimeMs = nowMs;
    this.durationMs = adaptiveDuration;
    this.lastSampleAtMs = nowMs;

    return {
      xM: this.fromPose.xM,
      yM: this.fromPose.yM,
      yawRad: this.fromPose.yawRad,
      mapId: nextRawMapId,
    };
  }

  public isAnimating(nowMs = Date.now()): boolean {
    if (!this.wasLive || !this.fromPose || !this.toPose || this.durationMs <= 0) {
      return false;
    }
    return nowMs < this.startTimeMs + this.durationMs;
  }

  public sampleAt(nowMs = Date.now()): RenderedPoseState | null {
    if (!this.toPose) return null;
    if (!this.wasLive || !this.fromPose || this.durationMs <= 0) {
      return {
        xM: this.toPose.xM,
        yM: this.toPose.yM,
        yawRad: this.toPose.yawRad,
        mapId: this.rawMapId,
      };
    }
    const elapsed = nowMs - this.startTimeMs;
    if (elapsed >= this.durationMs) {
      return {
        xM: this.toPose.xM,
        yM: this.toPose.yM,
        yawRad: this.toPose.yawRad,
        mapId: this.rawMapId,
      };
    }
    const t = Math.max(0, Math.min(1, elapsed / this.durationMs));
    return {
      xM: this.fromPose.xM + (this.toPose.xM - this.fromPose.xM) * t,
      yM: this.fromPose.yM + (this.toPose.yM - this.fromPose.yM) * t,
      yawRad: interpolateAngleRad(this.fromPose.yawRad, this.toPose.yawRad, t),
      mapId: this.rawMapId,
    };
  }
}
