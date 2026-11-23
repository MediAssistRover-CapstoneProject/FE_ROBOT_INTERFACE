import type { MapRobotPose } from '../../components/map/BackendHospitalMap';

export const DEFAULT_MAX_SOS_POSE_AGE_MS = 15_000;

export type SosPoseRejectionReason =
  | 'VALID_LIVE_POSE'
  | 'NO_POSE'
  | 'INVALID_COORDS'
  | 'POSE_NOT_LIVE'
  | 'POSE_STALE'
  | 'POSE_MAP_MISSING'
  | 'POSE_MAP_MISMATCH_ACTIVE'
  | 'POSE_MAP_MISMATCH_ROBOT'
  | 'POSE_MAP_MISMATCH_SESSION'
  | 'MAP_ASSET_HASH_MISMATCH';

export interface SosLocationResolutionInput {
  robotPose: MapRobotPose | null | undefined;
  isPoseLive: boolean;
  activeMapId?: string | null;
  robotCurrentMapId?: string | null;
  sessionMapId?: string | null;
  mapAssetHash?: string | null;
  sessionMapAssetHash?: string | null;
  observedAt?: string | null;
  nowMs?: number;
  maxPoseAgeMs?: number;
}

export interface SosLocationResolution {
  hasValidPose: boolean;
  mapId: string | undefined;
  xM: number | undefined;
  yM: number | undefined;
  reason: SosPoseRejectionReason;
  poseAgeMs: number | null;
}

function cleanStr(value?: string | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

function invalidResolution(
  reason: Exclude<SosPoseRejectionReason, 'VALID_LIVE_POSE'>,
  poseAgeMs: number | null = null,
): SosLocationResolution {
  return {
    hasValidPose: false,
    mapId: undefined,
    xM: undefined,
    yM: undefined,
    reason,
    poseAgeMs,
  };
}

/**
 * Validates whether the robot's current pose is fresh, finite, and strictly bound
 * to the same active map / navigation session before attaching coordinates to SOS.
 * Never pairs coordinates from Map A with mapId of Map B or coerces missing coords to (0, 0).
 */
export function resolveSosLocationFromRuntime(
  input: SosLocationResolutionInput,
): SosLocationResolution {
  const { robotPose, isPoseLive } = input;
  if (!robotPose) {
    return invalidResolution('NO_POSE');
  }

  if (
    typeof robotPose.xM !== 'number' ||
    !Number.isFinite(robotPose.xM) ||
    typeof robotPose.yM !== 'number' ||
    !Number.isFinite(robotPose.yM)
  ) {
    return invalidResolution('INVALID_COORDS');
  }

  const capturedAtMs =
    typeof robotPose.capturedAt === 'string' && robotPose.capturedAt.trim().length > 0
      ? Date.parse(robotPose.capturedAt)
      : NaN;
  const observedAtMs =
    typeof input.observedAt === 'string' && input.observedAt.trim().length > 0
      ? Date.parse(input.observedAt)
      : NaN;
  const refNowMs = Number.isFinite(observedAtMs)
    ? observedAtMs
    : typeof input.nowMs === 'number' && Number.isFinite(input.nowMs)
      ? input.nowMs
      : Date.now();
  const poseAgeMs = Number.isFinite(capturedAtMs) ? Math.max(0, refNowMs - capturedAtMs) : null;

  if (isPoseLive !== true || robotPose.fresh !== true) {
    return invalidResolution('POSE_NOT_LIVE', poseAgeMs);
  }

  const maxAge =
    typeof input.maxPoseAgeMs === 'number' && Number.isFinite(input.maxPoseAgeMs)
      ? input.maxPoseAgeMs
      : DEFAULT_MAX_SOS_POSE_AGE_MS;
  if (poseAgeMs !== null && poseAgeMs > maxAge) {
    return invalidResolution('POSE_STALE', poseAgeMs);
  }

  const poseMapId = cleanStr(robotPose.mapId);
  if (!poseMapId) {
    return invalidResolution('POSE_MAP_MISSING', poseAgeMs);
  }

  const activeMapId = cleanStr(input.activeMapId);
  if (activeMapId && poseMapId.toLowerCase() !== activeMapId.toLowerCase()) {
    return invalidResolution('POSE_MAP_MISMATCH_ACTIVE', poseAgeMs);
  }

  const robotCurrentMapId = cleanStr(input.robotCurrentMapId);
  if (robotCurrentMapId && poseMapId.toLowerCase() !== robotCurrentMapId.toLowerCase()) {
    return invalidResolution('POSE_MAP_MISMATCH_ROBOT', poseAgeMs);
  }

  const sessionMapId = cleanStr(input.sessionMapId);
  if (sessionMapId && poseMapId.toLowerCase() !== sessionMapId.toLowerCase()) {
    return invalidResolution('POSE_MAP_MISMATCH_SESSION', poseAgeMs);
  }

  const mapAssetHash = cleanStr(input.mapAssetHash);
  const sessionMapAssetHash = cleanStr(input.sessionMapAssetHash);
  if (
    mapAssetHash &&
    sessionMapAssetHash &&
    mapAssetHash.toLowerCase() !== sessionMapAssetHash.toLowerCase()
  ) {
    return invalidResolution('MAP_ASSET_HASH_MISMATCH', poseAgeMs);
  }

  return {
    hasValidPose: true,
    mapId: poseMapId,
    xM: robotPose.xM,
    yM: robotPose.yM,
    reason: 'VALID_LIVE_POSE',
    poseAgeMs,
  };
}
