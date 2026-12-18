import type { MapPlanPoint } from '../../components/map/BackendHospitalMap';
import type { GuidanceDirection } from '../../features/navigation/navigationGuidance';
import { parseFiniteCoord } from '../../features/navigation/poseInterpolation';
import { getServerNowMs } from './serverClock';

export type VoiceDirectionKind = GuidanceDirection | 'ARRIVED';

export interface VoiceDirectionStep {
  stepIndex: number;
  direction: VoiceDirectionKind;
  text: string;
  distanceM: number | null;
}

export interface VoiceWalkingDirections {
  routeKey: string;
  interactionId: string | null;
  mapId: string | null;
  endpointId: string | null;
  endpointCode: string | null;
  roomId: string | null;
  destinationLabel: string;
  spokenAnswer: string | null;
  staffName: string | null;
  pathPoints: MapPlanPoint[] | null;
  steps: VoiceDirectionStep[];
  totalDistanceM: number | null;
  updatedAt: string | null;
  expiresAt: string | null;
}

const INACTIVE_STATUSES = new Set([
  'CLEARED',
  'EXPIRED',
  'CANCELLED',
  'NONE',
  'EMPTY',
  'NOT_READY',
  'MAP_CHANGED',
  'DESTINATION_UNAVAILABLE',
  'NOT_LOCALIZED',
  'MAP_UNAVAILABLE',
  'ORIGIN_BLOCKED',
  'NO_PATH',
  'UNAVAILABLE',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStr(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readFiniteNonNegative(value: unknown): number | null {
  const num = parseFiniteCoord(value);
  return num !== null && num >= 0 ? num : null;
}

function unwrapPayload(raw: unknown): Record<string, unknown> | null {
  if (!isPlainObject(raw)) return null;
  const hasTopLevelData =
    raw.endpointId !== undefined ||
    raw.destinationLabel !== undefined ||
    raw.destinationName !== undefined ||
    raw.destination !== undefined ||
    raw.totalDistanceCm !== undefined ||
    raw.points !== undefined ||
    raw.path !== undefined ||
    raw.steps !== undefined ||
    raw.answer !== undefined;
  if (!hasTopLevelData) {
    const nested = raw.data ?? raw.current ?? raw.directions;
    if (isPlainObject(nested)) {
      return nested;
    }
  }
  return raw;
}

function inferDirectionFromText(text: string): VoiceDirectionKind {
  const lower = text.toLowerCase();
  if (lower.includes('rẽ trái') || lower.includes('quẹo trái') || lower.includes('bên trái')) {
    return 'LEFT';
  }
  if (lower.includes('rẽ phải') || lower.includes('quẹo phải') || lower.includes('bên phải')) {
    return 'RIGHT';
  }
  if (lower.includes('quay lại') || lower.includes('quay đầu')) {
    return 'UTURN';
  }
  if (lower.includes('đến nơi') || lower.includes('tới đích') || lower.includes('đã tới')) {
    return 'ARRIVED';
  }
  return 'STRAIGHT';
}

const DIRECTION_TOKEN_MAP: Record<string, VoiceDirectionKind> = {
  LEFT: 'LEFT',
  TURN_LEFT: 'LEFT',
  SLIGHT_LEFT: 'LEFT',
  RIGHT: 'RIGHT',
  TURN_RIGHT: 'RIGHT',
  SLIGHT_RIGHT: 'RIGHT',
  TURN_AROUND: 'UTURN',
  UTURN: 'UTURN',
  U_TURN: 'UTURN',
  ARRIVED: 'ARRIVED',
  DESTINATION: 'ARRIVED',
  FINISH: 'ARRIVED',
  STRAIGHT: 'STRAIGHT',
  FORWARD: 'STRAIGHT',
  CONTINUE: 'STRAIGHT',
};

const STEP_TURN_PREFIX: Record<VoiceDirectionKind, string> = {
  STRAIGHT: 'Đi thẳng',
  LEFT: 'Rẽ trái',
  RIGHT: 'Rẽ phải',
  UTURN: 'Quay lại, đi tiếp',
  ARRIVED: 'Đã đến nơi',
};

function parseDirectionToken(rawDir: unknown): VoiceDirectionKind | null {
  const token = readStr(rawDir)?.toUpperCase();
  return token ? (DIRECTION_TOKEN_MAP[token] ?? null) : null;
}

function normalizeDirectionToken(rawDir: unknown, text: string): VoiceDirectionKind {
  return parseDirectionToken(rawDir) ?? inferDirectionFromText(text);
}

function synthesizeStepText(
  direction: VoiceDirectionKind,
  turnDegrees: number | null,
  distCm: number | null,
  directM: number | null,
): string {
  let label = STEP_TURN_PREFIX[direction];
  if (direction === 'LEFT' || direction === 'RIGHT') {
    if (turnDegrees !== null && Math.abs(turnDegrees - 90) > 5) {
      label += ` khoảng ${Math.round(turnDegrees)} độ`;
    }
    label += ', đi tiếp';
  }
  if (distCm !== null && distCm > 0) {
    return `${label} khoảng ${Math.round(distCm)} cm`;
  }
  if (directM !== null && directM > 0) {
    return `${label} khoảng ${directM} m`;
  }
  return label;
}

function extractPathPoints(obj: Record<string, unknown>): MapPlanPoint[] | null {
  const nestedPath = isPlainObject(obj.path) ? obj.path : null;
  const nestedRoute = isPlainObject(obj.route) ? obj.route : null;
  const nestedNavPlan = isPlainObject(obj.navigationPlan) ? obj.navigationPlan : null;

  const candidate =
    obj.points ??
    obj.pathPoints ??
    obj.routePoints ??
    obj.polyline ??
    nestedPath?.points ??
    nestedRoute?.points ??
    nestedNavPlan?.points ??
    (Array.isArray(obj.path) ? obj.path : null);

  if (!Array.isArray(candidate)) return null;

  const parsed: MapPlanPoint[] = [];
  for (const item of candidate) {
    if (Array.isArray(item) && item.length >= 2) {
      const xM = parseFiniteCoord(item[0]);
      const yM = parseFiniteCoord(item[1]);
      if (xM !== null && yM !== null) {
        parsed.push({ xM, yM });
      }
      continue;
    }
    if (isPlainObject(item)) {
      const xM = parseFiniteCoord(item.xM ?? item.x_m ?? item.x);
      const yM = parseFiniteCoord(item.yM ?? item.y_m ?? item.y);
      if (xM !== null && yM !== null) {
        parsed.push({ xM, yM });
      }
    }
  }

  return parsed.length >= 2 ? parsed : null;
}

function extractSteps(obj: Record<string, unknown>): VoiceDirectionStep[] {
  const nestedRoute = isPlainObject(obj.route) ? obj.route : null;
  const candidate =
    obj.steps ??
    obj.instructions ??
    obj.maneuvers ??
    obj.segments ??
    obj.turnByTurn ??
    nestedRoute?.steps;

  if (!Array.isArray(candidate)) return [];

  const steps: VoiceDirectionStep[] = [];
  for (const item of candidate) {
    if (typeof item === 'string') {
      const text = item.trim();
      if (!text) continue;
      steps.push({
        stepIndex: steps.length,
        direction: inferDirectionFromText(text),
        text,
        distanceM: null,
      });
      continue;
    }

    if (isPlainObject(item)) {
      const explicitText = readStr(
        item.text ?? item.instruction ?? item.description ?? item.label ?? item.speechText,
      );
      const rawDir = item.direction ?? item.turn ?? item.maneuver;
      const parsedDir = parseDirectionToken(rawDir);
      if (!explicitText && !parsedDir) continue;

      const directM = readFiniteNonNegative(item.distanceM ?? item.distance_m ?? item.lengthM);
      const distCm = readFiniteNonNegative(item.distanceCm ?? item.distance_cm);
      const distanceM = directM !== null ? directM : distCm !== null ? distCm / 100 : null;
      const direction = explicitText ? normalizeDirectionToken(rawDir, explicitText) : parsedDir!;
      const turnDegrees = readFiniteNonNegative(item.turnDegrees ?? item.turn_degrees);
      const text = explicitText ?? synthesizeStepText(direction, turnDegrees, distCm, directM);

      steps.push({
        stepIndex: steps.length,
        direction,
        text,
        distanceM,
      });
    }
  }

  return steps;
}

function computePathLengthM(points: ReadonlyArray<MapPlanPoint>): number {
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if (!prev || !curr) continue;
    sum += Math.hypot(curr.xM - prev.xM, curr.yM - prev.yM);
  }
  return Math.round(sum * 10) / 10;
}

export function normalizeVoiceDirectionsPayload(
  raw: unknown,
  fallbackInteractionId?: string | null,
  nowMs: number = getServerNowMs(),
): VoiceWalkingDirections | null {
  const obj = unwrapPayload(raw);
  if (!obj) return null;

  if (obj.recognized === false || obj.active === false || obj.cleared === true) {
    return null;
  }

  const statusToken = readStr(obj.status)?.toUpperCase();
  if (statusToken && INACTIVE_STATUSES.has(statusToken)) {
    return null;
  }

  const expiresAt = readStr(obj.expiresAt ?? obj.displayExpiresAt);
  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return null;
    }
  }

  const nestedRoute = isPlainObject(obj.route) ? obj.route : null;
  const nestedPlan = isPlainObject(obj.plan) ? obj.plan : null;
  const nestedNavPlan = isPlainObject(obj.navigationPlan) ? obj.navigationPlan : null;
  const nestedDest = isPlainObject(obj.destination) ? obj.destination : null;

  const interactionId =
    readStr(obj.interactionId ?? obj.voiceInteractionId) ?? readStr(fallbackInteractionId);
  const mapId = readStr(
    obj.mapId ?? nestedRoute?.mapId ?? nestedPlan?.mapId ?? nestedNavPlan?.mapId,
  );
  const endpointId = readStr(
    obj.endpointId ??
      obj.destinationEndpointId ??
      nestedDest?.endpointId ??
      nestedRoute?.endpointId ??
      nestedNavPlan?.endpointId,
  );
  const endpointCode = readStr(
    obj.endpointCode ??
      obj.destinationEndpointCode ??
      nestedDest?.endpointCode ??
      nestedDest?.code,
  );
  const roomId = readStr(obj.roomId ?? obj.destinationRoomId ?? nestedDest?.roomId);
  const staffName = readStr(obj.staffName);
  const rawSpokenAnswer = readStr(
    obj.answer ??
      obj.spokenText ??
      obj.speechText ??
      obj.summaryText ??
      obj.summary ??
      obj.instruction,
  );

  const pathPoints = extractPathPoints(obj);
  const steps = extractSteps(obj);

  const directTotalM = readFiniteNonNegative(
    obj.totalDistanceM ?? obj.distanceM ?? obj.routeDistanceM ?? nestedRoute?.distanceM,
  );
  const totalCm = readFiniteNonNegative(obj.totalDistanceCm ?? obj.distanceCm);
  const totalDistanceM =
    directTotalM !== null
      ? directTotalM
      : totalCm !== null
        ? totalCm / 100
        : pathPoints && pathPoints.length >= 2
          ? computePathLengthM(pathPoints)
          : null;

  const rawDestLabel =
    readStr(obj.destinationLabel) ??
    (typeof obj.destination === 'string' ? readStr(obj.destination) : null) ??
    readStr(
      obj.destinationName ??
        obj.endpointName ??
        obj.roomName ??
        nestedDest?.name ??
        nestedDest?.label ??
        nestedRoute?.endpointName ??
        nestedNavPlan?.endpointName,
    );

  if (!endpointId && !endpointCode && !roomId && !rawDestLabel && !pathPoints && steps.length === 0) {
    return null;
  }

  const destinationLabel = rawDestLabel ?? endpointCode ?? 'Điểm đến được chỉ dẫn';
  const spokenAnswer =
    rawSpokenAnswer ??
    (statusToken === 'AT_DESTINATION' ? `Bạn đang ở ngay ${destinationLabel} rồi ạ.` : null);
  const updatedAt = readStr(obj.updatedAt ?? obj.checkedAt ?? obj.createdAt ?? obj.computedAt);
  const routeKey = [
    interactionId ?? '',
    mapId ?? '',
    endpointId ?? endpointCode ?? roomId ?? '',
    destinationLabel,
    updatedAt ?? '',
    pathPoints ? pathPoints.length : 0,
    steps.length,
  ].join('|');

  return {
    routeKey,
    interactionId,
    mapId,
    endpointId,
    endpointCode,
    roomId,
    destinationLabel,
    spokenAnswer,
    staffName,
    pathPoints,
    steps,
    totalDistanceM,
    updatedAt,
    expiresAt,
  };
}

const ACTIVE_VOICE_DIRECTIONS_INTENTS = new Set([
  'DIRECTIONS_REQUEST',
  'DIRECTIONS_REPEAT',
]);

export interface VoiceDirectionsRetentionContext {
  route: VoiceWalkingDirections | null;
  activeVoice: {
    voiceInteractionId?: string | null;
    status?: string | null;
    latestCommandId?: string | null;
    lastIntentCode?: string | null;
  } | null;
  anchorCommandId: string | null;
  robotStatus?: string | null;
  activeJobId?: string | null;
  activeMapId?: string | null;
  isNavigationActive?: boolean;
  dismissedRouteKey?: string | null;
  nowMs?: number;
}

/**
 * Giữ tuyến chỉ đường tại chỗ đang hiển thị trên tablet nếu BE trả 204 do dao động
 * định vị thoáng qua lúc robot đang đọc loa, nhưng tắt ngay khi đổi lượt/kết thúc phiên.
 */
export function canRetainVoiceDirectionsOnEmpty(
  ctx: VoiceDirectionsRetentionContext,
): boolean {
  if (!ctx.route || ctx.isNavigationActive === true) {
    return false;
  }
  if (ctx.dismissedRouteKey && ctx.dismissedRouteKey === ctx.route.routeKey) {
    return false;
  }
  const statusUpper =
    typeof ctx.robotStatus === 'string' ? ctx.robotStatus.trim().toUpperCase() : '';
  if (statusUpper && statusUpper !== 'IDLE') {
    return false;
  }
  if (typeof ctx.activeJobId === 'string' && ctx.activeJobId.trim().length > 0) {
    return false;
  }
  const nowMs = ctx.nowMs ?? getServerNowMs();
  if (ctx.route.expiresAt) {
    const expMs = Date.parse(ctx.route.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return false;
    }
  }
  if (
    ctx.route.mapId &&
    typeof ctx.activeMapId === 'string' &&
    ctx.activeMapId.trim().length > 0 &&
    ctx.route.mapId.toLowerCase() !== ctx.activeMapId.trim().toLowerCase()
  ) {
    return false;
  }
  if (!ctx.activeVoice || ctx.activeVoice.status?.trim().toUpperCase() !== 'ACTIVE') {
    return false;
  }
  const routeIntId = ctx.route.interactionId?.trim().toLowerCase() ?? '';
  const activeIntId = ctx.activeVoice.voiceInteractionId?.trim().toLowerCase() ?? '';
  if (!routeIntId || !activeIntId || routeIntId !== activeIntId) {
    return false;
  }
  const latestCmd = ctx.activeVoice.latestCommandId?.trim() || null;
  const anchorCmd = ctx.anchorCommandId?.trim() || null;
  if (latestCmd && latestCmd !== anchorCmd) {
    const intentUpper = ctx.activeVoice.lastIntentCode?.trim().toUpperCase() ?? '';
    if (!ACTIVE_VOICE_DIRECTIONS_INTENTS.has(intentUpper)) {
      return false;
    }
  }
  return true;
}
