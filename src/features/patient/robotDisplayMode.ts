import type { ActiveVoiceInteractionSummary } from '../../services/api/robotMapService';
import { getServerNowMs } from '../../services/api/serverClock';
import type { NavigationGuidanceResult } from '../navigation/navigationGuidance';

export type RobotDisplayMode =
  | 'auth_overlay'
  | 'navigation_map'
  | 'idle_map'
  | 'robot_face';

export type RobotFaceExpression =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'happy';

export interface RobotDisplayModeInput {
  hasAuthOverlay: boolean;
  hasPlannedPath: boolean;
  guidance: NavigationGuidanceResult | null;
  selectedStepType?: string | null;
  selectedStepCode?: string | null;
  activeJobId?: string | null;
  selectedJobStepId?: string | null;
  robotStatus?: string | null;
  hasArrivedAtDestination?: boolean;
  hasVoiceDirections?: boolean;
  activeVoice: ActiveVoiceInteractionSummary | null;
  manualMapPreference?: boolean;
}

const SOS_RETURN_MAP_STEPS = new Set([
  'PREPARE_SOS',
  'ANNOUNCE_RETURN_SOS',
  'MOVE_SOS',
  'ARRIVAL_SOS',
]);

export function isSosReturnMapStep(stepCode?: string | null): boolean {
  const normalized = normalizeUpper(stepCode);
  return normalized !== null && SOS_RETURN_MAP_STEPS.has(normalized);
}

export interface NavigationLegKeyInput {
  activeJobId?: string | null;
  selectedJobStepId?: string | null;
  selectedStepType?: string | null;
  planEndpointId?: string | null;
  planEndpointName?: string | null;
  plannedPath?: ReadonlyArray<{ xM: number; yM: number }> | null;
}

export const VOICE_SPEAKING_WINDOW_MS = 12_000;
export const MIN_VOICE_SPEAKING_WINDOW_MS = 4_200;
const VOICE_FUTURE_SKEW_MS = 5_000;

/**
 * Ước lượng thời lượng nhép miệng tự nhiên theo độ dài câu trả lời tiếng Việt
 * (~95ms/ký tự + đệm 1.8s), giới hạn trong [4.2s, 12s] để không nhép miệng quá lâu sau khi nói câu ngắn.
 */
export function computeVoiceSpeakingWindowMs(answerText?: string | null): number {
  const len = typeof answerText === 'string' ? answerText.trim().length : 0;
  if (len <= 0) {
    return MIN_VOICE_SPEAKING_WINDOW_MS;
  }
  return Math.min(
    VOICE_SPEAKING_WINDOW_MS,
    Math.max(MIN_VOICE_SPEAKING_WINDOW_MS, Math.round(len * 95 + 1_800)),
  );
}

function normalizeUpper(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.toUpperCase() : null;
}

function normalizeLower(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.toLowerCase() : null;
}

/**
 * Tạo khóa định danh ổn định cho một chặng dẫn đường để chốt trạng thái đã đến đích,
 * tránh dao động SLAM quanh vùng đích làm nhấp nháy giữa bản đồ và khuôn mặt robot.
 */
export function buildNavigationLegKey(input: NavigationLegKeyInput): string | null {
  const stepType = normalizeUpper(input.selectedStepType);
  const jobId = normalizeLower(input.activeJobId);
  const stepId = normalizeLower(input.selectedJobStepId);
  const epId = normalizeLower(input.planEndpointId);
  const epName = normalizeLower(input.planEndpointName);
  const lastPt =
    input.plannedPath && input.plannedPath.length >= 2
      ? input.plannedPath[input.plannedPath.length - 1]
      : null;
  const targetCoord =
    lastPt && Number.isFinite(lastPt.xM) && Number.isFinite(lastPt.yM)
      ? `${lastPt.xM.toFixed(1)},${lastPt.yM.toFixed(1)}`
      : null;

  if (stepType === 'MOVE') {
    if (stepId) {
      return `JOB_STEP:${jobId ?? ''}:${stepId}`;
    }
    return `JOB_MOVE:${jobId ?? ''}:${epId ?? epName ?? targetCoord ?? ''}`;
  }

  if (stepType !== null) {
    return null;
  }

  if (epId) {
    return `NAV_EP:${epId}`;
  }
  if (epName) {
    return `NAV_NAME:${epName}`;
  }
  if (targetCoord) {
    return `NAV_PT:${targetCoord}`;
  }
  return null;
}

/**
 * Xác định robot đang ở luồng chỉ đường / dẫn đường hay không.
 * Khi đang chỉ đường (bước MOVE hoặc điều hướng độc lập đang TRACKING/WAITING_FOR_POSE)
 * màn hình chỉ hiện bản đồ. Ngay khi đã đến nơi (ARRIVED / hasArrivedAtDestination) hoặc
 * chuyển sang bước giao tiếp (INTERACT), luôn trả về false để hiện lại khuôn mặt robot.
 */
export function isNavigationGuidanceActive(
  input: Pick<
    RobotDisplayModeInput,
    | 'hasPlannedPath'
    | 'guidance'
    | 'selectedStepType'
    | 'selectedStepCode'
    | 'robotStatus'
    | 'hasArrivedAtDestination'
  >,
): boolean {
  if (input.hasArrivedAtDestination === true || input.guidance?.state === 'ARRIVED') {
    return false;
  }

  const stepType = normalizeUpper(input.selectedStepType);
  const stepCode = normalizeUpper(input.selectedStepCode);
  if (stepType === 'MOVE' || stepCode === 'MOVE_SOS') {
    return true;
  }
  if (stepType !== null) {
    return false;
  }

  const robotStatus = normalizeUpper(input.robotStatus);
  if (robotStatus === 'IDLE' || robotStatus === 'OFFLINE') {
    return false;
  }

  if (
    input.guidance?.state === 'TRACKING' ||
    input.guidance?.state === 'WAITING_FOR_POSE'
  ) {
    return true;
  }

  return Boolean(
    input.hasPlannedPath === true && input.guidance?.state !== 'STOPPED',
  );
}

/**
 * Phân giải chế độ hiển thị chính trên tablet:
 * 1. Xác thực QR/Khuôn mặt (cao nhất)
 * 2. Bản đồ dẫn đường + chỉ đường rẽ trái/phải (chỉ khi đang chỉ đường và chưa đến đích)
 * 3. Khuôn mặt robot bị khóa cứng khi đang giao tiếp giọng nói / bước INTERACT
 * 4. Bản đồ xem tự do nếu người dùng chủ động bấm "Xem bản đồ" lúc hoàn toàn nhàn rỗi
 * 5. Khuôn mặt robot mặc định (và ngay khi đến địa điểm)
 */
export function resolveRobotDisplayMode(
  input: RobotDisplayModeInput,
): RobotDisplayMode {
  if (input.hasAuthOverlay) {
    return 'auth_overlay';
  }
  if (isNavigationGuidanceActive(input)) {
    return 'navigation_map';
  }
  if (isSosReturnMapStep(input.selectedStepCode)) {
    return 'idle_map';
  }
  const stepType = normalizeUpper(input.selectedStepType);
  const isActiveJobInteract = stepType === 'INTERACT' && Boolean(normalizeLower(input.activeJobId));
  if (input.hasVoiceDirections === true && !isActiveJobInteract) {
    return 'navigation_map';
  }
  if (input.activeVoice !== null || stepType === 'INTERACT') {
    return 'robot_face';
  }
  if (input.manualMapPreference) {
    return 'idle_map';
  }
  return 'robot_face';
}

/**
 * Biểu cảm khuôn mặt robot theo phiên giao tiếp giọng nói cơ bản và lời thoại bước INTERACT.
 */
export function resolveRobotFaceExpression(
  activeVoice: ActiveVoiceInteractionSummary | null,
  nowMs: number = getServerNowMs(),
): RobotFaceExpression {
  if (!activeVoice) {
    return 'idle';
  }
  // Honor playback completion already supplied by the existing API.
  if (activeVoice.speechPlaybackCompleted === true) {
    return activeVoice.lastIntentCode === 'ARRIVAL_SPEECH' || ['GREETING', 'FAREWELL'].includes(activeVoice.lastIntentCode ?? '') ? 'happy'
      : activeVoice.status === 'COMPLETED' ? 'idle' : 'listening';
  }
  if (activeVoice.source === 'job_interact') {
    if (activeVoice.lastAnswerText && activeVoice.lastCommandAt) {
      const cmdMs = Date.parse(activeVoice.lastCommandAt);
      const windowMs = computeVoiceSpeakingWindowMs(activeVoice.lastAnswerText);
      if (
        Number.isFinite(cmdMs) &&
        cmdMs <= nowMs + VOICE_FUTURE_SKEW_MS &&
        nowMs - cmdMs <= windowMs
      ) {
        return 'speaking';
      }
    }
    return 'idle';
  }
  const intent = activeVoice.lastIntentCode?.toUpperCase() ?? null;
  if (intent === 'GREETING' || intent === 'FAREWELL') {
    return 'happy';
  }
  if (
    activeVoice.latestCommandStatus?.toUpperCase() === 'RECEIVED' &&
    !activeVoice.lastAnswerText
  ) {
    return 'thinking';
  }
  if (activeVoice.lastAnswerText && activeVoice.lastCommandAt) {
    const cmdMs = Date.parse(activeVoice.lastCommandAt);
    const windowMs = computeVoiceSpeakingWindowMs(activeVoice.lastAnswerText);
    if (
      Number.isFinite(cmdMs) &&
      cmdMs <= nowMs + VOICE_FUTURE_SKEW_MS &&
      nowMs - cmdMs <= windowMs
    ) {
      return 'speaking';
    }
  }
  if (activeVoice.status === 'COMPLETED') {
    return 'idle';
  }
  return 'listening';
}
