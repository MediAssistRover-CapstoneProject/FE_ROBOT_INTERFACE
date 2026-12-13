import { legacyViewerLogin, requiresBrowserPairing } from './kioskDefaults';
import {
  MapResponse,
  ZoneDto,
  EndpointResponse,
  MapRobotPose,
  MapPlanPoint,
} from '../../components/map/BackendHospitalMap';
import { NavigationGuidanceResult } from '../../features/navigation/navigationGuidance';
import {
  parseFiniteCoord,
  parseFiniteYaw,
} from '../../features/navigation/poseInterpolation';
import { DEFAULT_ROBOT_CODE, getConfiguredRobotId, generateUuid } from './config';
import { apiClient, parseDeviceJwtClaims } from './client';
import { robotApiService } from './robotApiService';
import {
  getServerNowMs,
  recordServerTime,
  recordServerTimeFromHeaders,
} from './serverClock';
import type { DeliveryAuthMethod, DeliveryAuthPurpose } from './types';
import defaultPresentationData from './defaultPresentationMap.json';
import type { DeliverySosView } from '../../features/logistics/deliverySosHandover';
import { parseRejectedAuthAttempt, type RejectedAuthAttempt } from '../../features/logistics/authScanFeedback';

export interface PresentationPoint {
  x: number;
  y: number;
}

export interface PresentationFeature {
  id: string;
  type: 'ROOM' | 'WALL' | 'CORRIDOR' | 'DOOR' | 'LABEL' | 'LANDMARK' | string;
  label?: string;
  color?: string;
  points: PresentationPoint[];
  lineWidthM?: number;
  fontSizeM?: number;
  endpointId?: string | null;
  endpointName?: string | null;
  roomId?: string | null;
  roomCode?: string | null;
  roomName?: string | null;
  roomType?: string | null;
  departmentCode?: string | null;
  roomDescription?: string | null;
  roomPublicVisible?: boolean | null;
}

export interface PresentationSource {
  mapId?: string;
  assetHash?: string;
  widthM?: number;
  heightM?: number;
  resolutionMPerPixel?: number;
  originXM?: number;
  originYM?: number;
  originYawRad?: number;
  frameId?: string;
  widthPx?: number;
  heightPx?: number;
}

export interface PresentationDocument {
  schemaVersion?: number;
  backgroundColor?: string;
  rotationDegrees?: number;
  features: PresentationFeature[];
  source?: PresentationSource | null;
}

export interface PresentationPublishedResponse {
  source?: PresentationSource | null;
  revision?: number;
  document?: PresentationDocument | null;
  publishedAt?: string;
}

const rawDefaultPresentation =
  (defaultPresentationData as any).published ||
  (defaultPresentationData as any).draft ||
  defaultPresentationData;

export const DEFAULT_PRESENTATION_DOC: PresentationDocument = {
  ...(rawDefaultPresentation as PresentationDocument),
  source: (defaultPresentationData as any).source ?? null,
};

export const REMOTE_API_BASE = 'https://mediassistrover.duckdns.org/api/v1';

// Cấu hình chuẩn của map bệnh viện ('map mới nhất' - bdf6503a-d38e-4bde-9a67-763e91668593)
export const DEFAULT_HOSPITAL_MAP: MapResponse = {
  mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
  floorId: '9584bf02-e008-11f1-8dbe-06ffc22cc223',
  mapCode: 'MAP_4e42fdd9259247879813b0e0ae05091a',
  versionNo: 1,
  mapName: 'map mới nhất',
  widthM: 3.85,
  heightM: 4.225,
  resolutionMPerPixel: 0.025,
  originXM: -0.513023376450729,
  originYM: -0.6450063744738561,
  originYawRad: 0,
};

export const DEFAULT_MAP_METADATA = {
  width_px: 154,
  height_px: 169,
  resolution_m_per_pixel: 0.02500000037252903,
  width_m: 3.8500000573694706,
  height_m: 4.225000062957406,
  origin_x_m: -0.513023376450729,
  origin_y_m: -0.6450063744738561,
  origin_yaw_rad: 0,
  frame_id: 'map',
  map_id: 'bdf6503a-d38e-4bde-9a67-763e91668593',
  image_url:
    'https://mediassistrover-media-2026-179897609252.s3.ap-southeast-1.amazonaws.com/images/maps/bdf6503a-d38e-4bde-9a67-763e91668593.png',
};

// 2 Vùng phân khu giao thông thực tế trên map bệnh viện: Vùng giảm tốc (SPEED) và Vùng cấm (KEEP_OUT)
export const DEFAULT_HOSPITAL_ZONES: ZoneDto[] = [
  {
    zoneId: '51b5a5d3-44e0-4283-b4d7-6723edd4f47e',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    zoneCode: 'ZONE_001',
    zoneName: 'giảm tốc',
    zoneType: 'SPEED',
    speedLimitMps: 0.1,
    active: true,
    polygonJson: {
      points: [
        [0.349477, 0.542494],
        [0.299477, -0.007506],
        [1.499477, -0.082506],
        [1.499477, 0.292494],
        [0.824477, 0.467494],
        [0.824477, 0.867494],
        [0.299477, 1.017494],
      ],
    },
  },
  {
    zoneId: '0d9a837b-9f49-4a56-a4f6-d28fcadf3820',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    zoneCode: 'ZONE_002',
    zoneName: 'cấm',
    zoneType: 'KEEP_OUT',
    active: true,
    polygonJson: {
      points: [
        [2.649477, 3.267494],
        [2.674477, 2.667494],
        [3.174477, 2.692494],
        [3.224477, 3.142494],
      ],
    },
  },
];

// 11 Điểm đến (Endpoints) thực tế đã hiệu chuẩn trên map bệnh viện ('map mới nhất')
export const DEFAULT_HOSPITAL_ENDPOINTS: EndpointResponse[] = [
  {
    endpointId: 'cb9cf2d2-e7aa-4c17-9f02-8de24503cdc6',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'Letan',
    endpointName: 'lễ tân',
    endpointType: 'WAYPOINT',
    xM: 0.6245,
    yM: 3.1425,
    yawRad: 2.982299,
    active: true,
  },
  {
    endpointId: 'de5a11cc-6c26-41b7-b21b-ce5eca33ee9a',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'phong01',
    endpointName: 'Phòng 01',
    endpointType: 'WAYPOINT',
    xM: 0.5745,
    yM: 2.2425,
    yawRad: 3.01691,
    active: true,
  },
  {
    endpointId: '045a65ee-6658-45c6-89d8-6d26dd230679',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'phong02',
    endpointName: 'Phòng 02',
    endpointType: 'WAYPOINT',
    xM: 0.4495,
    yM: 1.1925,
    yawRad: 3.045026,
    active: true,
  },
  {
    endpointId: '390ca660-06a4-4945-b70f-d06d337ad0be',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'phong03',
    endpointName: 'Phòng 03',
    endpointType: 'WAYPOINT',
    xM: 0.4495,
    yM: 0.7925,
    yawRad: 3.141593,
    active: true,
  },
  {
    endpointId: '5c1fd2e2-7573-4054-bda7-464eb297d567',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'capcuu',
    endpointName: 'Phòng cấp cứu',
    endpointType: 'WAYPOINT',
    xM: 0.5245,
    yM: 0.1925,
    yawRad: -2.391101,
    active: true,
  },
  {
    endpointId: '0b4ad195-a8c6-4f97-9be7-b00a073b789f',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'Nhikhoa',
    endpointName: 'Phòng nhi khoa',
    endpointType: 'WAYPOINT',
    xM: 1.2245,
    yM: 1.7925,
    yawRad: 1.385751,
    active: true,
  },
  {
    endpointId: '99a00b7c-23fc-41ac-ad92-40a05e026ec7',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'quaythuoc',
    endpointName: 'Quầy Thuốc',
    endpointType: 'WAYPOINT',
    xM: 1.5745,
    yM: 1.3175,
    yawRad: -1.703421,
    active: true,
  },
  {
    endpointId: '75f1ea74-744f-45e1-bf16-cc1b9c95cb20',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'PHONGXETNGHIEM',
    endpointName: 'phòng xét nghiệm',
    endpointType: 'WAYPOINT',
    xM: 2.2245,
    yM: 1.3925,
    yawRad: -0.05593,
    active: true,
  },
  {
    endpointId: '0921e125-37fa-4437-a6c3-51cf34eadcaf',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'PHONGCHANTHUONG',
    endpointName: 'phòng chấn thương chỉnh hình',
    endpointType: 'WAYPOINT',
    xM: 2.1995,
    yM: 0.3925,
    yawRad: -0.221002,
    active: true,
  },
  {
    endpointId: '53890882-a955-4c76-8ff8-c58405b231ea',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'PHONG SOS',
    endpointName: 'phòng sos',
    endpointType: 'WAYPOINT',
    xM: 2.3495,
    yM: 2.0925,
    yawRad: -0.050969,
    active: true,
  },
  {
    endpointId: '7aad633d-a0b9-4d08-80e7-9a8a5a4a1c79',
    mapId: 'bdf6503a-d38e-4bde-9a67-763e91668593',
    endpointCode: 'Vesinh',
    endpointName: 'nhà vệ sinh',
    endpointType: 'WAYPOINT',
    xM: 2.1745,
    yM: -0.3325,
    yawRad: 0.05236,
    active: true,
  },
];

const VIEWER_LOGIN_COOLDOWN_MS = 20_000;
const ROBOT_LOOKUP_COOLDOWN_MS = 30_000;

let cachedViewerToken: string | null = null;
let viewerRefreshToken: string | null = null;
let cachedViewerAccountId: string | null = null;
let tokenExpiresAt = 0;
let viewerTokenPromise: Promise<string | null> | null = null;
let viewerLoginCooldownUntil = 0;
let cachedActiveRobotId: string = '0e3f1083-2546-4f45-8004-5eda5cb75a6f';
let hasResolvedRobotId = false;
let robotLookupCooldownUntil = 0;
interface CachedVoiceCommandEntry {
  detail: any;
  status: string | null;
  processedAt: string | null;
  cachedAt: number;
}

interface VoiceCommandMetadata {
  voiceCommandId: string;
  voiceInteractionId?: string;
  receivedAt?: string | null;
  processedAt?: string | null;
  status?: string | null;
  intentCode?: string | null;
  rawDataAvailable?: boolean;
}

interface CachedJobInteractSpeechEntry {
  summary: ActiveVoiceInteractionSummary | null;
  settled: boolean;
  cachedAt: number;
}

const deliveryRequestCache = new Map<string, any>();
const voiceCommandDetailCache = new Map<string, CachedVoiceCommandEntry>();
const jobInteractSpeechCache = new Map<string, CachedJobInteractSpeechEntry>();
const staffNameCache = new Map<string, string>();
let staffDirectoryLoaded = false;

export interface ActiveVoiceInteractionSummary {
  voiceInteractionId: string;
  robotId: string;
  status: 'ACTIVE' | 'COMPLETED';
  startedAt: string | null;
  endedAt?: string | null;
  detectedIntent: string | null;
  latestCommandId: string | null;
  latestCommandStatus?: string | null;
  lastUserText: string | null;
  lastAnswerText: string | null;
  lastIntentCode: string | null;
  lastCommandAt: string | null;
  latestCommandReceivedAt?: string | null;
  speechPlaybackCompleted?: boolean | null;
  source?: 'voice_interaction' | 'job_interact';
}

export interface RobotSnapshotSummary {
  robotId?: string | null;
  robotName?: string | null;
  currentMapId?: string | null;
  mapAssetHash?: string | null;
  observedAt?: string | null;
  pose: MapRobotPose | null;
  isPoseLive: boolean;
  heartbeatFresh?: boolean;
  status: string;
  batteryRaw: number;
  batteryPercent?: number | null;
  batteryUnit?: string | null;
  mqttConnected: boolean;
  navigationPlan: MapPlanPoint[] | null;
  planEndpointId?: string | null;
  planEndpointName?: string | null;
  backendGuidance?: NavigationGuidanceResult | null;
  sessionMapId?: string | null;
  sessionMapAssetHash?: string | null;
  sessionId?: string | null;
  sessionState?: string | null;
  navigationSessionId?: string | null;
  initializationRevision?: number | null;
  activeJobId?: string | null;
  selectedJobStepId?: string | null;
  selectedStepType?: string | null;
  selectedStepCode?: string | null;
  dispatchReady?: boolean;
  snapshotReachable?: boolean;
}

export interface JobCameraPreviewFrame {
  status: number;
  dataUri: string | null;
  capturedAt: string | null;
  revision: string | null;
  authJobStepId?: string | null;
  receivedAtMs?: number;
  errorMessage?: string;
}

export interface JobQrStepStatusResult {
  lastRejectedAuthAttempt?: RejectedAuthAttempt | null;
  verificationReason?: string | null;
  jobStatus: string;
  stepStatus: string | null;
  verified: boolean;
  jobId?: string;
  robotId?: string | null;
  jobCode?: string | null;
  cancelRequestedAt?: string | null;
  selectedJobStepId?: string | null;
  authJobStepId?: string | null;
  stepCode?: string | null;
  stepStartedAt?: string | null;
  authMethod?: DeliveryAuthMethod | null;
  purpose?: DeliveryAuthPurpose | null;
  expiresAt?: string | null;
  interruptionRequestedAt?: string | null;
  serviceRequestId?: string | null;
  requestCode?: string | null;
  expectedAccountId?: string | null;
  expectedPersonName?: string | null;
  pickupLocationLabel?: string | null;
  deliveryLocationLabel?: string | null;
  verifiedActorAccountId?: string | null;
  verifiedPurpose?: DeliveryAuthPurpose | null;
}

export interface DeliveryAuthPartyInfo {
  requestCode: string | null;
  expectedPersonName: string | null;
  expectedAccountId: string | null;
  pickupLocationLabel: string | null;
  deliveryLocationLabel: string | null;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b1 = bytes[i] ?? 0;
    const b2 = i + 1 < len ? (bytes[i + 1] ?? 0) : 0;
    const b3 = i + 2 < len ? (bytes[i + 2] ?? 0) : 0;
    result += chars[b1 >> 2] ?? '';
    result += chars[((b1 & 3) << 4) | (b2 >> 4)] ?? '';
    result += i + 1 < len ? (chars[((b2 & 15) << 2) | (b3 >> 6)] ?? '') : '=';
    result += i + 2 < len ? (chars[b3 & 63] ?? '') : '=';
  }
  return result;
}

export function parseNavigationPlanPoints(rawPlan: any): MapPlanPoint[] | null {
  const rawPoints = rawPlan?.points;
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) {
    return null;
  }
  const pts = rawPoints
    .map((pt: any) => {
      const xM = parseFiniteCoord(pt?.xM ?? pt?.x_m ?? pt?.x);
      const yM = parseFiniteCoord(pt?.yM ?? pt?.y_m ?? pt?.y);
      return xM !== null && yM !== null ? { xM, yM } : null;
    })
    .filter((pt): pt is MapPlanPoint => pt !== null);
  return pts.length >= 2 ? pts : null;
}

const ACTIVE_GUIDANCE_STATES = new Set(['TRACKING', 'WAITING_FOR_POSE', 'ARRIVED']);

export interface NavigationGuidanceScope {
  activeJobId?: string | null;
  selectedJobStepId?: string | null;
}

function planMatchesExpectedScope(
  rawPlan: any,
  expectedScope?: NavigationGuidanceScope | null,
): boolean {
  if (!rawPlan || typeof rawPlan !== 'object' || !expectedScope) {
    return true;
  }
  const expectedJobId =
    typeof expectedScope.activeJobId === 'string' && expectedScope.activeJobId.trim()
      ? expectedScope.activeJobId.trim().toLowerCase()
      : null;
  const planJobId =
    typeof rawPlan.jobId === 'string' && rawPlan.jobId.trim()
      ? rawPlan.jobId.trim().toLowerCase()
      : null;
  if (expectedJobId && planJobId && expectedJobId !== planJobId) {
    return false;
  }

  const expectedStepId =
    typeof expectedScope.selectedJobStepId === 'string' && expectedScope.selectedJobStepId.trim()
      ? expectedScope.selectedJobStepId.trim().toLowerCase()
      : null;
  const planStepId =
    typeof rawPlan.jobStepId === 'string' && rawPlan.jobStepId.trim()
      ? rawPlan.jobStepId.trim().toLowerCase()
      : null;
  if (expectedStepId && planStepId && expectedStepId !== planStepId) {
    return false;
  }

  return true;
}

export function buildNavigationGuidanceFromRaw(
  rawPlanInput: any,
  guidData: any,
  expectedScope?: NavigationGuidanceScope | null,
): { navigationPlan: MapPlanPoint[] | null; planEndpointId: string | null; planEndpointName: string | null; backendGuidance: NavigationGuidanceResult | null } {
  const emptyResult = {
    navigationPlan: null,
    planEndpointId: null,
    planEndpointName: null,
    backendGuidance: null,
  };
  const guidState =
    typeof guidData?.state === 'string' ? guidData.state.trim().toUpperCase() : null;
  if (
    guidData &&
    typeof guidData === 'object' &&
    (guidState === 'IDLE' || guidState === 'STOPPED')
  ) {
    return emptyResult;
  }

  const guidPlanMatchesScope =
    !guidData?.plan || planMatchesExpectedScope(guidData.plan, expectedScope);
  const safeGuidData = guidPlanMatchesScope ? guidData : null;
  const safeGuidState =
    typeof safeGuidData?.state === 'string' ? safeGuidData.state.trim().toUpperCase() : null;

  const canUseFallbackPlan =
    safeGuidData == null || (safeGuidState !== null && ACTIVE_GUIDANCE_STATES.has(safeGuidState));
  const fallbackCandidate =
    canUseFallbackPlan && planMatchesExpectedScope(rawPlanInput, expectedScope)
      ? rawPlanInput
      : null;
  const rawPlan = safeGuidData?.plan || fallbackCandidate;
  if (rawPlan && !planMatchesExpectedScope(rawPlan, expectedScope)) {
    return emptyResult;
  }
  const navigationPlan = parseNavigationPlanPoints(rawPlan);
  let backendGuidance: NavigationGuidanceResult | null = null;
  if (
    safeGuidData &&
    safeGuidState !== null &&
    ACTIVE_GUIDANCE_STATES.has(safeGuidState) &&
    navigationPlan &&
    navigationPlan.length >= 2
  ) {
    const epName = rawPlan?.endpointName || 'Điểm đến';
    const remCm =
      typeof safeGuidData.remainingCm === 'number' ? Math.round(safeGuidData.remainingCm) : undefined;
    const interactionParams = safeGuidData?.interaction?.params;
    const speechText =
      interactionParams?.action === 'SPEAK' &&
      typeof interactionParams?.data?.text === 'string' &&
      interactionParams.data.text.trim()
        ? interactionParams.data.text.trim()
        : null;
    const promptKey =
      interactionParams?.action === 'SPEAK' &&
      typeof interactionParams?.prompt_key === 'string' &&
      interactionParams.prompt_key.trim()
        ? interactionParams.prompt_key.trim()
        : null;
    backendGuidance = {
      state: safeGuidData.state,
      direction: safeGuidData.direction,
      distanceCm:
        typeof safeGuidData.distanceCm === 'number' ? Math.round(safeGuidData.distanceCm) : remCm,
      remainingCm: remCm,
      turn:
        safeGuidData.turn &&
        parseFiniteCoord(safeGuidData.turn.xM) !== null &&
        parseFiniteCoord(safeGuidData.turn.yM) !== null
          ? { xM: Number(safeGuidData.turn.xM), yM: Number(safeGuidData.turn.yM) }
          : undefined,
      projection:
        safeGuidData.projection &&
        parseFiniteCoord(safeGuidData.projection.xM) !== null &&
        parseFiniteCoord(safeGuidData.projection.yM) !== null
          ? { xM: Number(safeGuidData.projection.xM), yM: Number(safeGuidData.projection.yM) }
          : undefined,
      segmentIndex:
        typeof safeGuidData.segmentIndex === 'number' ? safeGuidData.segmentIndex : undefined,
      primaryText: safeGuidData.text || 'Đang chờ vị trí robot',
      secondaryText:
        safeGuidData.state === 'TRACKING' && typeof remCm === 'number'
          ? `${epName} · Còn ${remCm} cm`
          : epName,
      speechText,
      promptKey,
      observedAt: safeGuidData.observedAt,
    };
  }
  return {
    navigationPlan: navigationPlan && navigationPlan.length >= 2 ? navigationPlan : null,
    planEndpointId: rawPlan?.endpointId || null,
    planEndpointName: rawPlan?.endpointName || null,
    backendGuidance,
  };
}

function parseOptionalFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function resolveRobotBatteryPercent(
  summary?: Pick<
    RobotSnapshotSummary,
    'batteryPercent' | 'batteryRaw' | 'batteryUnit' | 'snapshotReachable'
  > | null,
): number | null {
  if (!summary || summary.snapshotReachable === false) {
    return null;
  }
  const directPercent = parseOptionalFiniteNumber(summary.batteryPercent);
  if (directPercent !== null) {
    return Math.max(0, Math.min(100, Math.round(directPercent)));
  }
  const unit =
    typeof summary.batteryUnit === 'string'
      ? summary.batteryUnit.trim().toUpperCase()
      : '';
  if (unit === 'MILLIVOLT' || unit === 'MV' || unit === 'RAW_ADC') {
    return null;
  }
  const rawVal = parseOptionalFiniteNumber(summary.batteryRaw);
  if (rawVal !== null && rawVal >= 0 && rawVal <= 100) {
    return Math.round(rawVal);
  }
  return null;
}

export function buildSnapshotSummary(snapshot: any, guidData: any): RobotSnapshotSummary {
  const rawSnap =
    snapshot &&
    typeof snapshot === 'object' &&
    snapshot.data &&
    snapshot.robot === undefined &&
    snapshot.latestPose === undefined
      ? snapshot.data
      : snapshot;

  recordServerTime(typeof rawSnap?.observedAt === 'string' ? rawSnap.observedAt : null);
  recordServerTime(typeof guidData?.observedAt === 'string' ? guidData.observedAt : null);
  const p = rawSnap?.latestPose;
  const parsedXM = parseFiniteCoord(p?.xM);
  const parsedYM = parseFiniteCoord(p?.yM);
  const poseMapId =
    typeof p?.mapId === 'string' && p.mapId.trim().length > 0 ? p.mapId.trim() : undefined;
  const navigationSessionId =
    typeof rawSnap?.navigationSession?.sessionId === 'string' &&
    rawSnap.navigationSession.sessionId.trim().length > 0
      ? rawSnap.navigationSession.sessionId.trim()
      : null;
  const initializationRevision = parseFiniteCoord(
    rawSnap?.navigationSession?.initialization?.revision,
  );
  const poseRobotId =
    typeof rawSnap?.robot?.robotId === 'string' && rawSnap.robot.robotId.trim().length > 0
      ? rawSnap.robot.robotId.trim()
      : typeof p?.robotId === 'string' && p.robotId.trim().length > 0
        ? p.robotId.trim()
        : undefined;
  const pose: MapRobotPose | null =
    p && parsedXM !== null && parsedYM !== null
      ? {
          robotId: poseRobotId,
          xM: parsedXM,
          yM: parsedYM,
          yawRad: parseFiniteYaw(p.yawRad, 0),
          fresh: Boolean(p.fresh),
          capturedAt: typeof p.capturedAt === 'string' ? p.capturedAt : null,
          receivedAt: typeof p.receivedAt === 'string' ? p.receivedAt : null,
          mapId: poseMapId,
          navigationSessionId,
          initializationRevision,
        }
      : null;

  const {
    navigationPlan,
    planEndpointId,
    planEndpointName,
    backendGuidance,
  } = buildNavigationGuidanceFromRaw(rawSnap?.navigationPlan, guidData, {
    activeJobId: rawSnap?.activeJobId ?? null,
    selectedJobStepId: rawSnap?.selectedJobStepId ?? null,
  });

  const parsedBatteryPercent = parseOptionalFiniteNumber(rawSnap?.robot?.batteryPercent);
  const batteryPercent =
    parsedBatteryPercent !== null
      ? Math.max(0, Math.min(100, Math.round(parsedBatteryPercent)))
      : null;
  const batteryUnit =
    typeof rawSnap?.robot?.batteryUnit === 'string' && rawSnap.robot.batteryUnit.trim()
      ? rawSnap.robot.batteryUnit.trim().toUpperCase()
      : null;
  const parsedBatteryRaw = parseOptionalFiniteNumber(rawSnap?.robot?.batteryRaw);

  return {
    robotId: rawSnap?.robot?.robotId || null,
    robotName: rawSnap?.robot?.robotName || rawSnap?.robot?.robotCode || null,
    currentMapId: rawSnap?.robot?.currentMapId || null,
    mapAssetHash: rawSnap?.robot?.mapAssetHash || null,
    observedAt: typeof rawSnap?.observedAt === 'string' ? rawSnap.observedAt : null,
    pose,
    isPoseLive: Boolean(
      rawSnap?.mqttConnected && rawSnap?.heartbeatFresh && p?.fresh === true && pose !== null
    ),
    heartbeatFresh: Boolean(rawSnap?.heartbeatFresh),
    status: rawSnap?.robot?.status || 'IDLE',
    batteryRaw: parsedBatteryRaw ?? 7850,
    batteryPercent,
    batteryUnit,
    mqttConnected: Boolean(rawSnap?.mqttConnected),
    navigationPlan:
      navigationPlan && navigationPlan.length >= 2 ? navigationPlan : null,
    planEndpointId,
    planEndpointName,
    backendGuidance,
    sessionMapId: rawSnap?.navigationSession?.mapId || null,
    sessionMapAssetHash: rawSnap?.navigationSession?.mapAssetHash || null,
    sessionId: rawSnap?.navigationSession?.sessionId || null,
    sessionState: rawSnap?.navigationSession?.state || null,
    navigationSessionId,
    initializationRevision,
    activeJobId: rawSnap?.activeJobId || null,
    selectedJobStepId: rawSnap?.selectedJobStepId || null,
    selectedStepType: rawSnap?.selectedStepType || null,
    selectedStepCode: rawSnap?.selectedStepCode || null,
    dispatchReady: Boolean(rawSnap?.dispatchReady),
    snapshotReachable: true,
  };
}

function isMapActive(map: MapResponse): boolean {
  return !map.status || String(map.status).trim().toUpperCase() === 'ACTIVE';
}

function isExplicitActiveMap(map: MapResponse): boolean {
  return Boolean(map.status && String(map.status).trim().toUpperCase() === 'ACTIVE');
}

export function selectBestHospitalMap(params: {
  maps: MapResponse[];
  endpoints: EndpointResponse[];
  preferredMapId?: string | null;
  liveSessionMapId?: string | null;
  robotCurrentMapId?: string | null;
  poseMapId?: string | null;
}): MapResponse {
  const { maps, endpoints, preferredMapId, liveSessionMapId, robotCurrentMapId, poseMapId } = params;
  if (!Array.isArray(maps) || maps.length === 0) {
    return DEFAULT_HOSPITAL_MAP;
  }

  const endpointCountByMap = new Map<string, number>();
  for (const ep of endpoints) {
    if (ep.mapId) {
      endpointCountByMap.set(ep.mapId, (endpointCountByMap.get(ep.mapId) || 0) + 1);
    }
  }

  const findById = (id?: string | null) =>
    id ? maps.find((m) => m.mapId === id) ?? null : null;

  const byPreferred = findById(preferredMapId);
  if (byPreferred) return byPreferred;

  const liveSessionMap = findById(liveSessionMapId);
  if (
    liveSessionMap &&
    (isMapActive(liveSessionMap) || (endpointCountByMap.get(liveSessionMap.mapId) || 0) > 0)
  ) {
    return liveSessionMap;
  }

  const activeMaps = maps.filter(isMapActive);

  if (robotCurrentMapId) {
    const activeRobotMap = activeMaps.find((m) => m.mapId === robotCurrentMapId);
    if (activeRobotMap) return activeRobotMap;
    const anyRobotMap = findById(robotCurrentMapId);
    if (anyRobotMap) return anyRobotMap;
  }

  if (poseMapId) {
    const activePoseMap = activeMaps.find((m) => m.mapId === poseMapId);
    if (activePoseMap) return activePoseMap;
  }

  const byEndpointCountDesc = (a: MapResponse, b: MapResponse) =>
    (endpointCountByMap.get(b.mapId) || 0) - (endpointCountByMap.get(a.mapId) || 0);

  const explicitActiveMaps = maps.filter(isExplicitActiveMap);
  if (explicitActiveMaps.length > 0) {
    return (
      [...explicitActiveMaps].sort(byEndpointCountDesc)[0] ||
      explicitActiveMaps[0] ||
      DEFAULT_HOSPITAL_MAP
    );
  }

  if (activeMaps.length > 0) {
    return [...activeMaps].sort(byEndpointCountDesc)[0] || activeMaps[0] || DEFAULT_HOSPITAL_MAP;
  }

  return [...maps].sort(byEndpointCountDesc)[0] || maps[0] || DEFAULT_HOSPITAL_MAP;
}

export const POLL_INTERVAL_ACTIVE_MS = 2_500;
export const POLL_INTERVAL_IDLE_MS = 8_000;
export const POLL_INTERVAL_OFFLINE_MS = 10_000;

/**
 * Chu kỳ poll thích ứng theo trạng thái hoạt động của robot:
 * - 2.5s khi robot đang chạy / có job / có lộ trình
 * - 8s khi IDLE không có job
 * - 10s khi mất kết nối tạm thời
 */
export function getAdaptivePollDelayMs(
  summary: RobotSnapshotSummary | null | undefined,
  hasActiveVoice = false
): number {
  if (!summary || summary.snapshotReachable === false) {
    return POLL_INTERVAL_OFFLINE_MS;
  }
  const hasPlan = Boolean(summary.navigationPlan && summary.navigationPlan.length >= 2);
  const isActive = Boolean(
    hasActiveVoice || summary.activeJobId || hasPlan || summary.status !== 'IDLE'
  );
  return isActive ? POLL_INTERVAL_ACTIVE_MS : POLL_INTERVAL_IDLE_MS;
}

class RobotMapService {
  /**
   * Xóa cache phiên viewer (phục vụ kiểm thử hoặc làm mới kết nối)
   */
  public resetViewerCache() {
    cachedViewerToken = null;
    viewerRefreshToken = null;
    cachedViewerAccountId = null;
    tokenExpiresAt = 0;
    viewerTokenPromise = null;
    viewerLoginCooldownUntil = 0;
    hasResolvedRobotId = false;
    robotLookupCooldownUntil = 0;
    deliveryRequestCache.clear();
    voiceCommandDetailCache.clear();
    jobInteractSpeechCache.clear();
    staffNameCache.clear();
    staffDirectoryLoaded = false;
  }

  /**
   * Lấy token đọc dữ liệu hệ thống (viewer/admin) với single-flight dedup và backoff khi lỗi
   */
  private applyViewerSession(data: { accessToken?: string; refreshToken?: string; accessTokenExpiresAt?: string }) {
    if (!data.accessToken) throw new Error('Máy chủ chưa cấp phiên đăng nhập.');
    const claims = parseDeviceJwtClaims(data.accessToken);
    tokenExpiresAt = (claims?.exp ? claims.exp * 1000 : Date.parse(data.accessTokenExpiresAt || '')) || Date.now() + 3600000;
    cachedViewerToken = data.accessToken;
    if (data.refreshToken) viewerRefreshToken = data.refreshToken;
    cachedViewerAccountId = null;
    viewerLoginCooldownUntil = 0;
    return cachedViewerToken;
  }

  public async signInViewer(username: string, password: string, robotId: string): Promise<void> {
    this.resetViewerCache();
    const res = await fetch(`${REMOTE_API_BASE}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, deviceInfo: 'RobotScreen-LiveMonitor' }),
    });
    if (!res.ok) throw new Error('Đăng nhập tài khoản vận hành thất bại. Kiểm tra tài khoản và mật khẩu.');
    const data = await res.json();
    if (data.mustChangePassword) throw new Error('Hãy đổi mật khẩu tạm trên Mobile Staff trước khi ghép robot.');
    if (!data.refreshToken) throw new Error('Máy chủ chưa cấp phiên vận hành đầy đủ.');
    const snapshot = await fetch(`${REMOTE_API_BASE}/robots/${encodeURIComponent(robotId)}/snapshot`, {
      headers: { Authorization: `Bearer ${data.accessToken}` },
    });
    if (!snapshot.ok) throw new Error('Tài khoản chưa đọc được trạng thái của robot đã chọn. Kiểm tra quyền truy cập trên máy chủ.');
    this.applyViewerSession(data);
    cachedActiveRobotId = robotId;
    hasResolvedRobotId = true;
  }

  public async getViewerToken(): Promise<string | null> {
    if (process.env.EXPO_PUBLIC_CI_PREVIEW === 'true') return null;

    const now = Date.now();
    if (cachedViewerToken && tokenExpiresAt > now + 60_000) {
      return cachedViewerToken;
    }

    if (now < viewerLoginCooldownUntil) {
      return cachedViewerToken;
    }

    if (viewerTokenPromise) {
      return viewerTokenPromise;
    }

    const login = legacyViewerLogin();
    if (!login && !viewerRefreshToken) return null;
    viewerTokenPromise = (async () => {
      try {
        const refresh = requiresBrowserPairing && viewerRefreshToken;
        const res = await fetch(`${REMOTE_API_BASE}/auth/${refresh ? 'refresh' : 'login'}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(refresh ? { refreshToken: refresh } : login),
            deviceInfo: 'RobotScreen-LiveMonitor',
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.accessToken) {
            return this.applyViewerSession(data);
          }
        }
        if (refresh && (res.status === 401 || res.status === 403)) {
          this.resetViewerCache();
          window.location.reload();
          return null;
        }
        viewerLoginCooldownUntil = Date.now() + VIEWER_LOGIN_COOLDOWN_MS;
      } catch {
        viewerLoginCooldownUntil = Date.now() + VIEWER_LOGIN_COOLDOWN_MS;
      } finally {
        viewerTokenPromise = null;
      }
      return cachedViewerToken;
    })();

    return viewerTokenPromise;
  }

  /**
   * Lấy token và accountId của phiên viewer hiện tại để mở luồng camera MONITOR
   * scoped đúng tài khoản đang xem, tuyệt đối không chạm phiên SOS/ASSIST của người khác.
   */
  public async getViewerSession(): Promise<{ token: string; accountId: string | null } | null> {
    const token = await this.getViewerToken();
    if (!token) return null;
    if (cachedViewerAccountId) {
      return { token, accountId: cachedViewerAccountId };
    }
    try {
      const res = await fetch(`${REMOTE_API_BASE}/auth/me`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (res.status === 401) {
        cachedViewerToken = null;
        cachedViewerAccountId = null;
        tokenExpiresAt = 0;
        const refreshed = await this.getViewerToken();
        if (!refreshed) return null;
        const retryRes = await fetch(`${REMOTE_API_BASE}/auth/me`, {
          headers: { Authorization: `Bearer ${refreshed}`, Accept: 'application/json' },
        }).catch(() => null);
        if (retryRes?.ok) {
          const retryRaw = await retryRes.json().catch(() => null);
          const retryMe = retryRaw?.data ?? retryRaw;
          const retryId = retryMe?.accountId ?? retryMe?.id;
          if (typeof retryId === 'string' && retryId.trim()) {
            cachedViewerAccountId = retryId.trim();
          }
        }
        return { token: refreshed, accountId: cachedViewerAccountId };
      }
      if (res.ok) {
        const raw = await res.json().catch(() => null);
        const me = raw?.data ?? raw;
        const id = me?.accountId ?? me?.id;
        if (typeof id === 'string' && id.trim()) {
          cachedViewerAccountId = id.trim();
        }
      }
    } catch {
      // Bỏ qua lỗi mạng khi tra cứu accountId, vẫn trả token để tạo phiên mới an toàn
    }
    return { token, accountId: cachedViewerAccountId };
  }

  /**
   * Đọc đúng giao diện bản đồ đã áp dụng, kể cả khi mapId vẫn giữ nguyên.
   * null: không có bản đã áp dụng. undefined: chưa xác minh được trạng thái.
   */
  private async fetchPublishedMapPresentation(
    mapId: string,
    token: string | null,
    signal?: AbortSignal,
  ): Promise<PresentationDocument | null | undefined> {
    const response = await fetch(
      `${REMOTE_API_BASE}/maps/${encodeURIComponent(mapId)}/presentation/published`,
      {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: 'no-store',
        signal,
      },
    );
    if (response.status === 401) {
      await this.invalidateViewerTokenIfUnauthorized();
      return undefined;
    }
    if (response.status === 404 || response.status === 409) return null;
    if (!response.ok) return undefined;

    const { source, document } = (await response.json()) as PresentationPublishedResponse;
    const mapSource = source ?? document?.source ?? null;
    if (!Array.isArray(document?.features)) return undefined;
    if (mapSource?.mapId && mapSource.mapId.toLowerCase() !== mapId.toLowerCase()) return undefined;
    return document.features.length > 0 ? { ...document, source: mapSource } : null;
  }

  public async loadPublishedMapPresentation(mapId: string, signal: AbortSignal) {
    const token = await this.getViewerToken();
    if (!token || signal.aborted) return undefined;
    return this.fetchPublishedMapPresentation(mapId, token, signal);
  }

  private async fetchAllPagedItems<T>(
    resourcePath: string,
    headers: Record<string, string>,
    options?: {
      pageSize?: number;
      maxPages?: number;
      signal?: AbortSignal;
    },
  ): Promise<{ items: T[]; ok: boolean; status: number }> {
    const pageSize = options?.pageSize ?? 100;
    const maxPages = options?.maxPages ?? 10;
    const items: T[] = [];

    const firstRes = await fetch(
      `${REMOTE_API_BASE}/${resourcePath}?page=0&size=${pageSize}`,
      { headers, cache: 'no-store', signal: options?.signal },
    ).catch(() => null);

    if (!firstRes) {
      return { items, ok: false, status: 0 };
    }
    if (firstRes.status === 401) {
      await this.invalidateViewerTokenIfUnauthorized();
      return { items, ok: false, status: 401 };
    }
    if (!firstRes.ok) {
      return { items, ok: false, status: firstRes.status };
    }

    const firstData = await firstRes.json().catch(() => null);
    if (Array.isArray(firstData?.content)) {
      items.push(...firstData.content);
    }

    const totalPages =
      typeof firstData?.totalPages === 'number' && Number.isFinite(firstData.totalPages)
        ? Math.min(Math.floor(firstData.totalPages), maxPages)
        : 1;

    if (totalPages > 1 && firstData?.last !== true && !options?.signal?.aborted) {
      const pagePromises = [];
      for (let page = 1; page < totalPages; page += 1) {
        pagePromises.push(
          fetch(`${REMOTE_API_BASE}/${resourcePath}?page=${page}&size=${pageSize}`, {
            headers,
            cache: 'no-store',
            signal: options?.signal,
          }).catch(() => null),
        );
      }
      const pageResponses = await Promise.all(pagePromises);
      for (const pageRes of pageResponses) {
        if (!pageRes?.ok) continue;
        const pageData = await pageRes.json().catch(() => null);
        if (Array.isArray(pageData?.content)) {
          items.push(...pageData.content);
        }
      }
    }

    return { items, ok: true, status: firstRes.status };
  }

  public async loadServerActiveMapId(signal?: AbortSignal): Promise<string | null> {
    const token = await this.getViewerToken();
    if (!token || signal?.aborted) return null;
    const { items: maps, ok } = await this.fetchAllPagedItems<MapResponse>(
      'maps',
      { Authorization: `Bearer ${token}` },
      { pageSize: 100, signal },
    );
    if (!ok || maps.length === 0) return null;
    const explicitActive = maps.filter(isExplicitActiveMap);
    if (explicitActive.length === 0) return null;
    if (explicitActive.length === 1) return explicitActive[0]?.mapId ?? null;
    const sorted = [...explicitActive].sort((a, b) => {
      const tsA = Date.parse(a.updatedAt || a.createdAt || '') || 0;
      const tsB = Date.parse(b.updatedAt || b.createdAt || '') || 0;
      return tsB - tsA;
    });
    return sorted[0]?.mapId ?? null;
  }

  /** Tải toàn bộ cấu hình Map, Zones, Endpoints từ Backend. */
  public async loadMapPackage(preferredMapId?: string) {
    const token = await this.getViewerToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

    let activeMap: MapResponse = DEFAULT_HOSPITAL_MAP;
    let metadata: Record<string, any> = DEFAULT_MAP_METADATA;
    let zones: ZoneDto[] = DEFAULT_HOSPITAL_ZONES;
    let endpoints: EndpointResponse[] = DEFAULT_HOSPITAL_ENDPOINTS;
    let presentation: PresentationDocument | null = null;
    let availableMaps: MapResponse[] = [DEFAULT_HOSPITAL_MAP];

    // 1. Lấy song song danh sách maps, endpoints, zones và snapshot hiện tại từ backend
    let mapsList: MapResponse[] = [];
    let allEndpoints: EndpointResponse[] = [];
    let allZones: ZoneDto[] = [];
    let liveSessionMapId: string | null = null;
    let initialSnapshot: RobotSnapshotSummary | null = null;

    const configuredRobotId = getConfiguredRobotId() || apiClient.getRobotId();
    if (configuredRobotId) {
      cachedActiveRobotId = configuredRobotId;
    }

    try {
      const [mapsRes, epRes, zonesRes, snapRes] = await Promise.all([
        this.fetchAllPagedItems<MapResponse>('maps', headers, { pageSize: 100 }),
        this.fetchAllPagedItems<any>('endpoints', headers, { pageSize: 100 }),
        this.fetchAllPagedItems<ZoneDto>('zones', headers, { pageSize: 100 }),
        fetch(`${REMOTE_API_BASE}/robots/${cachedActiveRobotId}/snapshot`, {
          headers,
          cache: 'no-store',
        }).catch(() => null),
      ]);

      if (mapsRes.ok) {
        mapsList = mapsRes.items;
      }

      if (epRes.ok) {
        allEndpoints = epRes.items.filter(
          (e: any) =>
            e.active !== false &&
            Number.isFinite(Number(e.xM)) &&
            Number.isFinite(Number(e.yM))
        );
      }

      if (zonesRes.ok) {
        allZones = zonesRes.items;
      }

      if (snapRes?.ok) {
        recordServerTimeFromHeaders(snapRes.headers);
        const snapData = await snapRes.json();
        initialSnapshot = buildSnapshotSummary(snapData, null);
        const sess = snapData?.navigationSession;
        const planMapId = snapData?.navigationPlan?.mapId;
        if (planMapId) {
          liveSessionMapId = planMapId;
        } else if (
          sess?.mapId &&
          ['WAITING_FOR_PI', 'LOCALIZING', 'READY'].includes(sess.state)
        ) {
          liveSessionMapId = sess.mapId;
        }
      }
    } catch {}

    // 2. Chọn map tối ưu nhất từ danh sách maps của BE (ưu tiên map ACTIVE & map hiện tại của robot)
    if (mapsList.length > 0) {
      availableMaps = mapsList;
      activeMap = selectBestHospitalMap({
        maps: mapsList,
        endpoints: allEndpoints,
        preferredMapId,
        liveSessionMapId,
        robotCurrentMapId: initialSnapshot?.currentMapId,
        poseMapId: initialSnapshot?.isPoseLive ? initialSnapshot?.pose?.mapId : null,
      });
    }

    const isDefaultHospitalMap = activeMap.mapId === DEFAULT_HOSPITAL_MAP.mapId;
    if (!isDefaultHospitalMap) {
      metadata = {
        map_id: activeMap.mapId,
        frame_id: 'map',
        resolution_m_per_pixel: activeMap.resolutionMPerPixel || 0.025,
        width_m: activeMap.widthM,
        height_m: activeMap.heightM,
        origin_x_m: activeMap.originXM ?? 0,
        origin_y_m: activeMap.originYM ?? 0,
        origin_yaw_rad: activeMap.originYawRad ?? 0,
      };
      zones = [];
      endpoints = [];
    }

    // 3. Lấy metadata của ảnh map đã chọn
    try {
      const metaRes = await fetch(`${REMOTE_API_BASE}/maps/${activeMap.mapId}/image-metadata`, {
        headers,
        cache: 'no-store',
      });
      if (metaRes.ok) {
        const metaData = await metaRes.json();
        if (metaData?.width_px) {
          metadata = metaData;
        }
      }
    } catch {}

    // 4. Lọc phân khu zones thuộc map đã chọn
    if (allZones.length > 0) {
      zones = allZones.filter((z: any) => z.mapId === activeMap.mapId && z.active !== false);
    }

    // 5. Lọc danh sách endpoints thuộc map đã chọn (giữ nguyên tên và mã endpoint từ API)
    if (allEndpoints.length > 0) {
      const filtered = allEndpoints.filter((e: any) => e.mapId === activeMap.mapId);
      if (filtered.length > 0 || !isDefaultHospitalMap) {
        endpoints = filtered.map((ep: any) => ({
          ...ep,
          endpointName: (ep.endpointName || ep.endpointCode || '').trim(),
          endpointCode: (ep.endpointCode || ep.endpointName || '').trim(),
        }));
      }
    }

    // 6. Ở chế độ thật, chỉ dùng bản đã áp dụng hoặc bản đồ gốc.
    try {
      presentation = (await this.fetchPublishedMapPresentation(activeMap.mapId, token)) ?? null;
    } catch {}

    const defaultPresentationMapId = (defaultPresentationData as any)?.source?.mapId;
    if (
      !presentation &&
      !token &&
      defaultPresentationMapId &&
      activeMap.mapId === defaultPresentationMapId
    ) {
      presentation = DEFAULT_PRESENTATION_DOC;
    }

    return {
      activeMap,
      availableMaps,
      metadata,
      zones,
      endpoints,
      presentation,
      token,
      initialSnapshot,
    };
  }

  /**
   * Nhận diện ID robot theo cấu hình (chỉ khớp đúng robotCode/robotId, tuyệt đối không fallback sang robot đầu tiên list[0])
   */
  public async resolveActiveRobotId(existingToken?: string | null): Promise<string> {
    const configuredRobotId = getConfiguredRobotId() || apiClient.getRobotId();
    if (configuredRobotId) {
      cachedActiveRobotId = configuredRobotId;
      hasResolvedRobotId = true;
      return cachedActiveRobotId;
    }

    if (!hasResolvedRobotId && Date.now() >= robotLookupCooldownUntil) {
      const token = existingToken !== undefined ? existingToken : await this.getViewerToken();
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      try {
        const robotsRes = await fetch(`${REMOTE_API_BASE}/robots`, { headers });
        if (robotsRes.ok) {
          const robotsData = await robotsRes.json();
          const list = robotsData?.content || robotsData;
          if (Array.isArray(list) && list.length > 0) {
            const matching = list.find(
              (r: any) => r.robotCode === DEFAULT_ROBOT_CODE || r.robotId === cachedActiveRobotId
            );
            if (matching?.robotId) {
              cachedActiveRobotId = matching.robotId;
            }
          }
          hasResolvedRobotId = true;
        } else {
          robotLookupCooldownUntil = Date.now() + ROBOT_LOOKUP_COOLDOWN_MS;
        }
      } catch {
        robotLookupCooldownUntil = Date.now() + ROBOT_LOOKUP_COOLDOWN_MS;
      }
    }

    return cachedActiveRobotId;
  }

  public getCachedActiveRobotId(): string {
    return getConfiguredRobotId() || apiClient.getRobotId() || cachedActiveRobotId;
  }

  public async invalidateViewerTokenIfUnauthorized(): Promise<void> {
    cachedViewerToken = null;
    cachedViewerAccountId = null;
    tokenExpiresAt = 0;
  }

  /**
   * Tải độc lập chỉ dẫn điều hướng GET /api/v1/robots/{id}/navigation-guidance
   * để không làm nghẽn luồng cập nhật vị trí robot.
   */
  public async fetchNavigationGuidance(
    robotId?: string | null,
    fallbackPlan?: any,
    signal?: AbortSignal,
    expectedScope?: NavigationGuidanceScope | null,
  ): Promise<{
    navigationPlan: MapPlanPoint[] | null;
    planEndpointId: string | null;
    planEndpointName: string | null;
    backendGuidance: NavigationGuidanceResult | null;
  } | null> {
    const targetId = (robotId || this.getCachedActiveRobotId()).trim();
    if (!targetId) return null;
    const token = await this.getViewerToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const guidRes = await fetch(
      `${REMOTE_API_BASE}/robots/${encodeURIComponent(targetId)}/navigation-guidance`,
      { headers, signal }
    ).catch(() => null);
    if (!guidRes) return null;
    if (guidRes.status === 401) {
      await this.invalidateViewerTokenIfUnauthorized();
      return null;
    }
    if (!guidRes.ok) return null;
    recordServerTimeFromHeaders(guidRes.headers);
    const guidData = await guidRes.json().catch(() => null);
    if (!guidData) return null;
    return buildNavigationGuidanceFromRaw(fallbackPlan, guidData, expectedScope);
  }

  /**
   * Tải riêng snapshot vị trí & trạng thái (không chờ /navigation-guidance).
   */
  public async loadRobotSnapshotOnly(options?: {
    robotId?: string | null;
    signal?: AbortSignal;
  }): Promise<RobotSnapshotSummary> {
    const token = await this.getViewerToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const targetId =
      (options?.robotId || '').trim() || (await this.resolveActiveRobotId(token));

    try {
      const snapRes = await fetch(`${REMOTE_API_BASE}/robots/${encodeURIComponent(targetId)}/snapshot`, {
        headers,
        signal: options?.signal,
      });

      if (snapRes.status === 401) {
        await this.invalidateViewerTokenIfUnauthorized();
      }

      if (snapRes.ok) {
        recordServerTimeFromHeaders(snapRes.headers);
        const snapshot = await snapRes.json();
        return buildSnapshotSummary(snapshot, null);
      }
    } catch {}

    return {
      robotId: null,
      robotName: null,
      pose: null,
      isPoseLive: false,
      status: 'IDLE',
      batteryRaw: 7850,
      batteryPercent: null,
      batteryUnit: null,
      mqttConnected: false,
      navigationPlan: null,
      backendGuidance: null,
      activeJobId: null,
      selectedJobStepId: null,
      selectedStepType: null,
      selectedStepCode: null,
      dispatchReady: false,
      snapshotReachable: false,
    };
  }

  /**
   * Tải snapshot, vị trí thời gian thực và chỉ dẫn điều hướng (chỉ gọi navigation-guidance khi đang có hoạt động)
   */
  public async loadRobotSnapshot(options?: {
    includeGuidance?: boolean;
  }): Promise<RobotSnapshotSummary> {
    const token = await this.getViewerToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const targetId = await this.resolveActiveRobotId(token);

    // 2. Lấy snapshot trước; chỉ gọi navigation-guidance khi robot không IDLE hoặc đang có job/plan
    try {
      const snapRes = await fetch(`${REMOTE_API_BASE}/robots/${encodeURIComponent(targetId)}/snapshot`, {
        headers,
      });

      if (snapRes.status === 401) {
        await this.invalidateViewerTokenIfUnauthorized();
      }

      if (snapRes.ok) {
        recordServerTimeFromHeaders(snapRes.headers);
        const snapshot = await snapRes.json();
        const robotState = snapshot?.robot?.status || 'IDLE';
        const hasPlanPoints =
          Array.isArray(snapshot?.navigationPlan?.points) &&
          snapshot.navigationPlan.points.length >= 2;
        const shouldFetchGuidance =
          options?.includeGuidance !== false &&
          Boolean(snapshot?.activeJobId || hasPlanPoints || robotState !== 'IDLE');

        let guidData: any = null;
        if (shouldFetchGuidance) {
          const guidRes = await fetch(
            `${REMOTE_API_BASE}/robots/${encodeURIComponent(targetId)}/navigation-guidance`,
            { headers }
          ).catch(() => null);
          guidData = guidRes?.ok ? await guidRes.json().catch(() => null) : null;
        }

        return buildSnapshotSummary(snapshot, guidData);
      }
    } catch {}

    // Dự phòng khi mất kết nối mạng
    return {
      robotId: null,
      robotName: null,
      pose: null,
      isPoseLive: false,
      status: 'IDLE',
      batteryRaw: 7850,
      batteryPercent: null,
      batteryUnit: null,
      mqttConnected: false,
      navigationPlan: null,
      backendGuidance: null,
      activeJobId: null,
      selectedJobStepId: null,
      selectedStepType: null,
      selectedStepCode: null,
      dispatchReady: false,
      snapshotReachable: false,
    };
  }

  private async parseCameraPreviewResponse(
    res: Response,
    expectedStepId: string | null
  ): Promise<JobCameraPreviewFrame> {
    recordServerTimeFromHeaders(res.headers);

    if (res.status === 200) {
      const contentType = (
        res.headers.get('Content-Type') ??
        res.headers.get('content-type') ??
        ''
      ).toLowerCase();
      if (
        contentType &&
        !contentType.includes('image/jpeg') &&
        !contentType.includes('image/jpg')
      ) {
        return {
          status: 200,
          dataUri: null,
          capturedAt: null,
          revision: null,
          authJobStepId: null,
          receivedAtMs: getServerNowMs(),
          errorMessage: 'Định dạng phản hồi camera không phải JPEG.',
        };
      }
      const buffer = await res.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const hasJpegMagic =
        bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      if (!hasJpegMagic) {
        return {
          status: 200,
          dataUri: null,
          capturedAt: null,
          revision: null,
          authJobStepId: null,
          receivedAtMs: getServerNowMs(),
          errorMessage: 'Khung hình JPEG không hợp lệ.',
        };
      }
      const responseStepId =
        res.headers.get('X-Auth-Job-Step-Id') || res.headers.get('x-auth-job-step-id');
      if (
        expectedStepId &&
        responseStepId &&
        expectedStepId.toLowerCase() !== responseStepId.toLowerCase()
      ) {
        return {
          status: 204,
          dataUri: null,
          capturedAt: null,
          revision: null,
          authJobStepId: responseStepId,
          receivedAtMs: getServerNowMs(),
          errorMessage: 'Khung hình camera không khớp bước xác thực hiện tại.',
        };
      }
      const b64 = arrayBufferToBase64(buffer);
      return {
        status: 200,
        dataUri: b64 ? `data:image/jpeg;base64,${b64}` : null,
        capturedAt: res.headers.get('X-Captured-At') || res.headers.get('x-captured-at'),
        revision: res.headers.get('X-Frame-Revision') || res.headers.get('x-frame-revision'),
        authJobStepId: responseStepId,
        receivedAtMs: getServerNowMs(),
      };
    }

    if (res.status === 204) {
      return {
        status: 204,
        dataUri: null,
        capturedAt: null,
        revision: null,
        authJobStepId: null,
        receivedAtMs: getServerNowMs(),
        errorMessage: 'Đang chờ khung hình camera mới từ robot...',
      };
    }

    const text = await res.text().catch(() => '');
    return {
      status: res.status,
      dataUri: null,
      capturedAt: null,
      revision: null,
      authJobStepId: null,
      receivedAtMs: getServerNowMs(),
      errorMessage:
        res.status === 404
          ? 'Server chưa bật luồng /camera-preview.jpg cho Job giao nhận (HTTP 404).'
          : text || `HTTP ${res.status}`,
    };
  }

  /**
   * Lấy khung hình camera mới nhất của robot từ server: GET /api/v1/jobs/{jobId}/camera-preview.jpg
   */
  public async fetchJobCameraPreview(
    jobId: string,
    externalSignal?: AbortSignal
  ): Promise<JobCameraPreviewFrame> {
    const token = await this.getViewerToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), 4_000);

    try {
      const res = await fetch(
        `${REMOTE_API_BASE}/jobs/${encodeURIComponent(jobId)}/camera-preview.jpg`,
        {
          headers: { ...headers, Accept: 'image/jpeg' },
          signal: controller.signal,
        }
      );

      if (res.status === 401) {
        cachedViewerToken = null;
        cachedViewerAccountId = null;
        tokenExpiresAt = 0;
      }

      return await this.parseCameraPreviewResponse(res, null);
    } catch (err: unknown) {
      return {
        status: 0,
        dataUri: null,
        capturedAt: null,
        revision: null,
        authJobStepId: null,
        receivedAtMs: getServerNowMs(),
        errorMessage: err instanceof Error ? err.message : 'Lỗi kết nối camera server.',
      };
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  /**
   * Kiểm tra xác thực bước AUTHENTICATE (QR hoặc Khuôn mặt) trên Job qua GET /api/v1/jobs/{jobId}.
   * Nếu truyền stepId, chỉ đọc đúng bước đó — không bao giờ fallback sang bước AUTHENTICATE của chặng khác.
   */
  public async getDeliverySosView(jobId: string, robotId: string, signal: AbortSignal): Promise<DeliverySosView | null> {
    const token = await this.getViewerToken();
    if (!token || signal.aborted) return null;
    const res = await fetch(`${REMOTE_API_BASE}/jobs/${encodeURIComponent(jobId)}/delivery-sos-handover`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal,
    });
    recordServerTimeFromHeaders(res.headers);
    if (!res.ok) return null;
    const raw = await res.json();
    const view = raw?.data ?? raw;
    return view?.jobId === jobId && view.robotId === robotId && typeof view.status === 'string' ? view : null;
  }

  public async checkJobQrStepStatus(
    jobId: string,
    stepId?: string | null
  ): Promise<JobQrStepStatusResult | null> {
    const token = await this.getViewerToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

    try {
      const res = await fetch(`${REMOTE_API_BASE}/jobs/${encodeURIComponent(jobId)}`, {
        headers: { ...headers, Accept: 'application/json' },
      });
      recordServerTimeFromHeaders(res.headers);
      if (res.status === 401) {
        cachedViewerToken = null;
        cachedViewerAccountId = null;
        tokenExpiresAt = 0;
      }
      if (!res.ok) return null;

      const raw = await res.json();
      const detail = raw?.data ?? raw;
      const job = detail?.job ?? {};
      const jobStatus = String(job?.status || '');
      const selectedJobStepId = job?.selectedJobStepId ? String(job.selectedJobStepId) : null;
      const steps: any[] = Array.isArray(detail?.steps) ? detail.steps : [];

      const hasExplicitStepId = typeof stepId === 'string' && stepId.trim().length > 0;
      const targetStep = hasExplicitStepId
        ? steps.find((s) => s?.jobStepId === stepId)
        : (selectedJobStepId ? steps.find((s) => s?.jobStepId === selectedJobStepId) : undefined) ||
          steps.find((s) => s?.stepTypeSnapshot === 'AUTHENTICATE' && s?.status === 'RUNNING') ||
          steps.find((s) => s?.stepTypeSnapshot === 'AUTHENTICATE');

      const stepStatus = targetStep?.status ? String(targetStep.status) : null;
      const resolvedInputs =
        targetStep?.resolvedInputsJson && typeof targetStep.resolvedInputsJson === 'object'
          ? targetStep.resolvedInputsJson
          : {};
      const resultJson =
        targetStep?.resultJson && typeof targetStep.resultJson === 'object'
          ? targetStep.resultJson
          : null;

      const inferPurposeFromStepCode = (code: unknown): DeliveryAuthPurpose | null => {
        if (typeof code !== 'string') return null;
        const upper = code.toUpperCase();
        if (upper.endsWith('_SENDER') || upper.includes('SENDER')) return 'DELIVERY_SENDER';
        if (upper.endsWith('_RECEIVER') || upper.includes('RECEIVER')) return 'DELIVERY_RECEIVER';
        return null;
      };

      const inputPurpose: DeliveryAuthPurpose | null =
        resolvedInputs?.purpose === 'DELIVERY_SENDER' ||
        resolvedInputs?.purpose === 'DELIVERY_RECEIVER'
          ? resolvedInputs.purpose
          : inferPurposeFromStepCode(targetStep?.stepCodeSnapshot);
      const resultPurpose: DeliveryAuthPurpose | null =
        resultJson?.purpose === 'DELIVERY_SENDER' || resultJson?.purpose === 'DELIVERY_RECEIVER'
          ? resultJson.purpose
          : null;
      const purpose: DeliveryAuthPurpose | null = inputPurpose ?? resultPurpose;

      // BE DeliveryAuthenticationPolicy: người gửi luôn dùng QR_CODE; chỉ người nhận mới có thể dùng FACE_VERIFICATION.
      const jobAuthMethod =
        purpose === 'DELIVERY_RECEIVER'
          ? job?.inputJson?.authentication_method
          : purpose === 'DELIVERY_SENDER' &&
              (job?.inputJson?.authentication_method === 'QR_CODE' ||
                job?.inputJson?.authentication_method === 'FACE_VERIFICATION')
            ? 'QR_CODE'
            : null;
      const rawMethod =
        resolvedInputs?.method ??
        (resultJson?.action === 'AWAIT_FACE_VERIFICATION'
          ? 'FACE_VERIFICATION'
          : resultJson?.action === 'AWAIT_STAFF_VERIFICATION'
            ? 'QR_CODE'
            : null) ??
        jobAuthMethod;
      const authMethod: DeliveryAuthMethod | null =
        rawMethod === 'QR_CODE' ||
        rawMethod === 'FACE_VERIFICATION' ||
        rawMethod === 'STAFF_CONFIRMATION'
          ? rawMethod
          : null;

      const inputJson =
        job?.inputJson && typeof job.inputJson === 'object' ? job.inputJson : {};
      const serviceRequestId =
        (typeof job?.serviceRequestId === 'string' && job.serviceRequestId) ||
        (typeof resolvedInputs?.service_request_id === 'string' && resolvedInputs.service_request_id) ||
        (typeof inputJson?.service_request_id === 'string' && inputJson.service_request_id) ||
        null;

      const expectedAccountId =
        purpose === 'DELIVERY_SENDER'
          ? (typeof inputJson?.expected_sender_account_id === 'string'
              ? inputJson.expected_sender_account_id
              : null)
          : purpose === 'DELIVERY_RECEIVER'
            ? (typeof inputJson?.expected_receiver_account_id === 'string'
                ? inputJson.expected_receiver_account_id
                : null)
            : null;

      const resultActorAccountId =
        typeof resultJson?.actor_account_id === 'string'
          ? resultJson.actor_account_id
          : typeof resultJson?.actor_user_id === 'string'
            ? resultJson.actor_user_id
            : null;

      const purposeMismatch = Boolean(
        inputPurpose && resultPurpose && inputPurpose !== resultPurpose
      );
      const actorMismatch = Boolean(
        expectedAccountId &&
          resultActorAccountId &&
          expectedAccountId.toLowerCase() !== resultActorAccountId.toLowerCase()
      );
      const explicitRejected = resultJson?.verified === false;
      const verifiedByResult = Boolean(
        resultJson && (resultJson.verified === true || resultJson.authenticated === true)
      );
      const verified =
        !explicitRejected &&
        !purposeMismatch &&
        !actorMismatch &&
        Boolean(targetStep) &&
        (stepStatus === 'SUCCEEDED' || verifiedByResult);

      let expiresAt: string | null =
        typeof resultJson?.expires_at === 'string' ? resultJson.expires_at : null;
      if (
        !expiresAt &&
        typeof targetStep?.startedAt === 'string' &&
        typeof targetStep?.timeoutSecSnapshot === 'number' &&
        Number.isFinite(targetStep.timeoutSecSnapshot)
      ) {
        const startedMs = Date.parse(targetStep.startedAt);
        if (Number.isFinite(startedMs)) {
          expiresAt = new Date(startedMs + targetStep.timeoutSecSnapshot * 1000).toISOString();
        }
      }

      const expectedPersonName =
        purpose === 'DELIVERY_SENDER'
          ? (typeof inputJson?.expected_sender_name === 'string'
              ? inputJson.expected_sender_name
              : typeof inputJson?.sender_name === 'string'
                ? inputJson.sender_name
                : null)
          : purpose === 'DELIVERY_RECEIVER'
            ? (typeof inputJson?.expected_receiver_name === 'string'
                ? inputJson.expected_receiver_name
                : typeof inputJson?.receiver_name === 'string'
                  ? inputJson.receiver_name
                  : typeof inputJson?.recipient_name === 'string'
                    ? inputJson.recipient_name
                    : null)
            : null;

      return {
        jobStatus,
        stepStatus,
        verified,
        lastRejectedAuthAttempt: !verified && jobStatus === 'RUNNING' && stepStatus === 'RUNNING' &&
          targetStep?.stepTypeSnapshot === 'AUTHENTICATE' && selectedJobStepId === targetStep.jobStepId
          ? parseRejectedAuthAttempt(targetStep.lastRejectedAuthAttempt) : null,
        verificationReason: !verified && targetStep?.stepTypeSnapshot === 'AUTHENTICATE'
          ? [resultJson?.reason, resultJson?.error_code, targetStep?.errorDetailsJson?.reason, targetStep?.errorDetailsJson?.message,
              targetStep?.errorCode].find(value => typeof value === 'string' && value.trim()) ?? null
          : null,
        jobId: typeof job?.jobId === 'string' ? job.jobId : jobId,
        robotId: typeof job?.robotId === 'string' ? job.robotId : null,
        jobCode: typeof job?.jobCode === 'string' ? job.jobCode : null,
        cancelRequestedAt:
          typeof job?.cancelRequestedAt === 'string' ? job.cancelRequestedAt : null,
        selectedJobStepId,
        authJobStepId:
          typeof targetStep?.jobStepId === 'string' ? targetStep.jobStepId : null,
        stepCode:
          typeof targetStep?.stepCodeSnapshot === 'string'
            ? targetStep.stepCodeSnapshot
            : null,
        stepStartedAt:
          typeof targetStep?.startedAt === 'string' ? targetStep.startedAt : null,
        authMethod,
        purpose,
        expiresAt,
        interruptionRequestedAt:
          typeof targetStep?.interruptionRequestedAt === 'string'
            ? targetStep.interruptionRequestedAt
            : null,
        serviceRequestId,
        requestCode:
          typeof inputJson?.request_code === 'string' ? inputJson.request_code : null,
        expectedAccountId,
        expectedPersonName,
        pickupLocationLabel:
          typeof inputJson?.pickup_room_code === 'string' ? inputJson.pickup_room_code : null,
        deliveryLocationLabel:
          typeof inputJson?.delivery_room_code === 'string'
            ? inputJson.delivery_room_code
            : null,
        verifiedActorAccountId: resultActorAccountId,
        verifiedPurpose: resultPurpose,
      };
    } catch {
      return null;
    }
  }

  /**
   * Tải thông tin người cần xác thực (Sender/Receiver) và địa điểm từ dữ liệu BE cho phép.
   * Không bao giờ throw lỗi để không làm gián đoạn màn hình xác thực.
   */
  public async loadDeliveryAuthPartyInfo(
    serviceRequestId: string | null | undefined,
    purpose: DeliveryAuthPurpose,
    fallbackAccountId?: string | null
  ): Promise<DeliveryAuthPartyInfo> {
    let requestCode: string | null = null;
    let expectedPersonName: string | null = null;
    let expectedAccountId: string | null = fallbackAccountId ?? null;
    let pickupLocationLabel: string | null = null;
    let deliveryLocationLabel: string | null = null;

    const token = await this.getViewerToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

    if (serviceRequestId) {
      let delivery = deliveryRequestCache.get(serviceRequestId);
      if (!delivery) {
        try {
          const res = await fetch(
            `${REMOTE_API_BASE}/delivery-requests/${encodeURIComponent(serviceRequestId)}`,
            { headers: { ...headers, Accept: 'application/json' } }
          );
          if (res.ok) {
            const raw = await res.json();
            delivery = raw?.data ?? raw;
            if (delivery && typeof delivery === 'object') {
              deliveryRequestCache.set(serviceRequestId, delivery);
            }
          }
        } catch {}
      }

      if (delivery && typeof delivery === 'object') {
        requestCode =
          typeof delivery?.request?.requestCode === 'string'
            ? delivery.request.requestCode
            : null;
        if (purpose === 'DELIVERY_SENDER') {
          expectedAccountId =
            typeof delivery?.expectedSenderAccountId === 'string'
              ? delivery.expectedSenderAccountId
              : expectedAccountId;
        } else {
          expectedAccountId =
            typeof delivery?.expectedReceiverAccountId === 'string'
              ? delivery.expectedReceiverAccountId
              : expectedAccountId;
          if (typeof delivery?.recipientName === 'string' && delivery.recipientName.trim()) {
            expectedPersonName = delivery.recipientName.trim();
          }
        }
      }
    }

    if (expectedAccountId && !expectedPersonName) {
      const cached = staffNameCache.get(expectedAccountId.toLowerCase());
      if (cached) {
        expectedPersonName = cached;
      } else if (!staffDirectoryLoaded && token) {
        staffDirectoryLoaded = true;
        try {
          const staffRes = await fetch(`${REMOTE_API_BASE}/admin/staff?page=0&size=100`, {
            headers: { ...headers, Accept: 'application/json' },
          });
          if (staffRes.ok) {
            const raw = await staffRes.json();
            const list: any[] = Array.isArray(raw?.content) ? raw.content : [];
            for (const row of list) {
              const accId = row?.account?.accountId;
              const name = row?.account?.fullName || row?.account?.username || row?.staffCode;
              if (typeof accId === 'string' && typeof name === 'string' && name.trim()) {
                staffNameCache.set(accId.toLowerCase(), name.trim());
              }
            }
          }
        } catch {}

        if (!staffNameCache.has(expectedAccountId.toLowerCase())) {
          try {
            const dutyRes = await fetch(`${REMOTE_API_BASE}/staff/on-duty?page=0&size=100`, {
              headers: { ...headers, Accept: 'application/json' },
            });
            if (dutyRes.ok) {
              const raw = await dutyRes.json();
              const list: any[] = Array.isArray(raw?.content) ? raw.content : [];
              for (const row of list) {
                const accId = row?.accountId;
                const name = row?.fullName;
                if (typeof accId === 'string' && typeof name === 'string' && name.trim()) {
                  staffNameCache.set(accId.toLowerCase(), name.trim());
                }
              }
            }
          } catch {}
        }

        expectedPersonName = staffNameCache.get(expectedAccountId.toLowerCase()) ?? null;
      }
    }

    return {
      requestCode,
      expectedPersonName,
      expectedAccountId,
      pickupLocationLabel,
      deliveryLocationLabel,
    };
  }

  /**
   * Tạo job dẫn đường trong workflow NAVIGATION đã publish sẵn (không tạo workflow mới),
   * chỉ gửi khi robot ở trạng thái IDLE và không có job nào đang chạy.
   */
  public async dispatchMoveWorkflow(
    endpointId: string,
    mapId: string,
    sessionId?: string | null
  ): Promise<{ ok: boolean; serviceRequestId?: string; workflowId?: string; reason?: string }> {
    const snapshot = await this.loadRobotSnapshot({ includeGuidance: false });
    if (snapshot.snapshotReachable && snapshot.status !== 'IDLE') {
      return {
        ok: false,
        reason: `Robot đang ở trạng thái ${snapshot.status}, cần IDLE để nhận lệnh mới.`,
      };
    }
    if (snapshot.activeJobId) {
      return {
        ok: false,
        reason: 'Robot đang có job hoạt động, không thể gửi thêm lệnh đè.',
      };
    }

    try {
      const workflowId = await robotApiService.resolveNavigationWorkflowId('NAVIGATION');
      const useSessionId =
        sessionId && snapshot.sessionState === 'READY' && snapshot.sessionMapId === mapId
          ? sessionId
          : undefined;
      const res = await robotApiService.requestNavigation(
        {
          mapId,
          workflowId,
          destinationEndpointId: endpointId,
          targetMode: 'ENDPOINT',
          navigationMode: 'STANDARD',
          passengerCount: 1,
          priority: 80,
          navigationSessionId: useSessionId,
          note: 'Bệnh nhân chọn điểm đến trên bản đồ robot',
        },
        generateUuid(),
      );
      return {
        ok: true,
        serviceRequestId: res?.request?.serviceRequestId,
        workflowId: res?.workflowId || workflowId,
      };
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : 'Không thể tạo yêu cầu dẫn đường.',
      };
    }
  }

  /**
   * Đọc phiên giao tiếp giọng nói đang ACTIVE (hoặc vừa kết thúc trong vài giây cuối để không mất câu trả lời chốt)
   * kèm câu hỏi / câu trả lời mới nhất để cập nhật biểu cảm khuôn mặt robot theo thời gian thực.
   */
  public async loadActiveVoiceInteraction(
    robotId?: string | null,
    options?: {
      includeRecentCompletedMs?: number;
      signal?: AbortSignal;
      throwOnError?: boolean;
      onUpdate?: (summary: ActiveVoiceInteractionSummary) => void;
      commandHint?: ActiveVoiceInteractionSummary | null;
    },
  ): Promise<ActiveVoiceInteractionSummary | null> {
    const targetRobotId = (robotId || cachedActiveRobotId || '').trim();
    if (!targetRobotId) {
      return null;
    }

    const token = await this.getViewerToken();
    if (!token) {
      if (options?.throwOnError) throw new Error('Voice authentication unavailable');
      return null;
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Cache-Control': 'no-cache',
    };
    const recentCompletedMs =
      typeof options?.includeRecentCompletedMs === 'number' &&
      Number.isFinite(options.includeRecentCompletedMs) &&
      options.includeRecentCompletedMs > 0
        ? options.includeRecentCompletedMs
        : 0;

    // All reads belong to this poll. A superseded detail must not hold up the
    // following turn or publish into it, even if the transport aborts slowly.
    const parentSignal = options?.signal;
    const pollController = new AbortController();
    const abortPoll = () => pollController.abort();
    if (parentSignal?.aborted) abortPoll();
    else parentSignal?.addEventListener('abort', abortPoll);
    const signal = pollController.signal;
    const candidate = options?.commandHint;
    const hint = candidate?.status === 'ACTIVE' && candidate.source !== 'job_interact' &&
      candidate.robotId.toLowerCase() === targetRobotId.toLowerCase() ? candidate : null;
    const detailRequests = new Map<string, Promise<any>>();
    const readingDetails = new Set<string>();
    const readDetail = (interactionId: string, commandId: string, refresh = false) => {
      const previous = detailRequests.get(commandId);
      if (previous && (!refresh || readingDetails.has(commandId))) return previous;
      readingDetails.add(commandId);
      const request = this.readVoiceCommandDetail(interactionId, commandId, headers, signal)
        .finally(() => { readingDetails.delete(commandId); });
      detailRequests.set(commandId, request);
      return request;
    };

    let canPublishKnownInteraction = true;
    let interactionPending = true;
    let knownCommandId = hint?.latestCommandId;
    let finishedCommandId = hint?.lastAnswerText && hint.speechPlaybackCompleted ? hint.latestCommandId : null;
    const statusFilter = recentCompletedMs > 0 ? '' : '&status=ACTIVE';
    const interactionPath = `/interactions?robotId=${encodeURIComponent(targetRobotId)}${statusFilter}&page=0&size=1`;

    // Start requests for known IDs while the server confirms the current interaction.
    // The server's inclusive "from" applies to startedAt. A confirmed session
    // and all newer sessions fit this range without scanning the robot's history.
    const since = hint?.startedAt;
    const scopedPath = since && Number.isFinite(Date.parse(since))
      ? `${interactionPath}&from=${encodeURIComponent(since)}` : interactionPath;
    const interactionRequest = this.readVoiceHistory(scopedPath, headers, signal);
    let knownCommands: Promise<VoiceCommandMetadata | null> | null = null;
    let commandTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshKnownSession = async (repeat = false) => {
      if (!hint || !interactionPending || signal.aborted) return;
      knownCommands = this.readLatestVoiceCommand(hint.voiceInteractionId, headers, signal);
      const latest = await knownCommands;
      if (!interactionPending || signal.aborted) return;
      if (latest) {
        const needsDetail = latest.voiceCommandId !== finishedCommandId &&
          (repeat || !detailRequests.has(latest.voiceCommandId));
        knownCommandId = latest.voiceCommandId;
        if (latest.rawDataAvailable === true && needsDetail) {
          const detail = await readDetail(hint.voiceInteractionId, latest.voiceCommandId, repeat);
          if (!interactionPending || signal.aborted) return;
          if (detail) {
            const next = this.mergeVoiceCommandDetail(this.withVoiceCommandMetadata(hint, latest), detail);
            if (next.lastAnswerText && next.speechPlaybackCompleted) finishedCommandId = latest.voiceCommandId;
            if (next.lastAnswerText || next.lastUserText) options?.onUpdate?.(next);
          }
        }
      }
      // Pi can record a new reply after the first command read, while the
      // slower robot history query is still running. Only follow this session.
      if (options?.onUpdate) {
        commandTimer = setTimeout(() => { void refreshKnownSession(true).catch(() => {}); }, 250);
      }
    };
    if (hint) void refreshKnownSession().catch(() => {});
    if (hint?.latestCommandId && (hint.lastUserText || hint.lastAnswerText) &&
        !(hint.lastAnswerText && hint.speechPlaybackCompleted)) {
      void readDetail(hint.voiceInteractionId, hint.latestCommandId).then((detail) => {
        if (detail && canPublishKnownInteraction && knownCommandId === hint.latestCommandId && !signal.aborted) {
          const next = this.mergeVoiceCommandDetail(hint, detail);
          if (next.lastAnswerText && next.speechPlaybackCompleted) finishedCommandId = hint.latestCommandId;
          options?.onUpdate?.(next);
        }
      }).catch(() => {});
    }

    try {
      let intRaw = await interactionRequest;
      if (scopedPath !== interactionPath && intRaw?.content?.length === 0 && !signal.aborted) {
        // A withdrawn session can expose an older session again.
        canPublishKnownInteraction = false;
        interactionPending = false;
        intRaw = await this.readVoiceHistory(interactionPath, headers, signal);
      }
      interactionPending = false;
      const rows: any[] = Array.isArray(intRaw?.content) ? intRaw.content : [];
      const nowServerMs = getServerNowMs();
      const matchedRow = rows.find((row) => {
        if (typeof row?.voiceInteractionId !== 'string') return false;
        if (row.robotId && String(row.robotId).toLowerCase() !== targetRobotId.toLowerCase()) return false;
        if (row.status === 'ACTIVE') return true;
        return recentCompletedMs > 0 && row.status === 'COMPLETED' &&
          typeof row.endedAt === 'string' && nowServerMs - Date.parse(row.endedAt) <= recentCompletedMs;
      });
      if (!matchedRow) {
        canPublishKnownInteraction = false;
        return null;
      }

      const interactionId: string = matchedRow.voiceInteractionId;
      const matchesHint = interactionId === hint?.voiceInteractionId;
      if (!matchesHint) canPublishKnownInteraction = false;
      let summary: ActiveVoiceInteractionSummary = {
        voiceInteractionId: interactionId,
        robotId: String(matchedRow.robotId || targetRobotId),
        status: matchedRow.status,
        startedAt: typeof matchedRow.startedAt === 'string' ? matchedRow.startedAt : null,
        detectedIntent: typeof matchedRow.detectedIntent === 'string' ? matchedRow.detectedIntent : null,
        latestCommandId: null,
        lastUserText: null,
        lastAnswerText: null,
        lastIntentCode: null,
        lastCommandAt: null,
      };
      if (summary.status === 'COMPLETED' && typeof matchedRow.endedAt === 'string') {
        summary.endedAt = matchedRow.endedAt;
      }

      try {
        const latest = await (matchesHint && knownCommands
          ? knownCommands
          : this.readLatestVoiceCommand(interactionId, headers, signal));
        if (latest) {
          const commandId: string = latest.voiceCommandId;
          const processedAt = typeof latest.processedAt === 'string' ? latest.processedAt : null;
          summary = this.withVoiceCommandMetadata(summary, latest);

          if (latest.rawDataAvailable === true) {
            const cached = voiceCommandDetailCache.get(commandId);
            const canUseCache = cached?.detail.parameters?.speech_playback_completed === true &&
              typeof cached.detail.parameters.answer_text === 'string' && cached.detail.parameters.answer_text.trim() &&
              (!summary.latestCommandStatus || !cached.status || cached.status === summary.latestCommandStatus) &&
              (!processedAt || cached.processedAt === processedAt) && Date.now() - cached.cachedAt < 2_000;
            const startedEarly = detailRequests.has(commandId);
            let detail = canUseCache ? cached.detail : await readDetail(interactionId, commandId);
            if (startedEarly && detail && processedAt && !signal?.aborted) {
              const detailAt = Date.parse(detail.processedAt ?? '');
              if (!Number.isFinite(detailAt) || detailAt < Date.parse(processedAt)) {
                // The list can observe a result committed after the early detail read.
                detail = await readDetail(interactionId, commandId, true);
              }
            }
            if (detail) summary = this.mergeVoiceCommandDetail(summary, detail);
          }
        } else if (matchesHint && hint.latestCommandId) {
          // A temporarily empty list should not replace the current turn.
          const detail = await detailRequests.get(hint.latestCommandId)?.catch(() => null);
          summary = { ...hint, status: summary.status, endedAt: summary.endedAt };
          if (detail) summary = this.mergeVoiceCommandDetail(summary, detail);
        }
      } catch (error) {
        if (options?.throwOnError) throw error;
      }

      canPublishKnownInteraction = false;
      if (summary.status === 'COMPLETED' && !summary.lastAnswerText) return null;
      if (!signal?.aborted) options?.onUpdate?.(summary);
      return summary;
    } catch (error) {
      if (options?.throwOnError) throw error;
      return null;
    } finally {
      canPublishKnownInteraction = false;
      interactionPending = false;
      clearTimeout(commandTimer);
      parentSignal?.removeEventListener('abort', abortPoll);
      abortPoll();
    }
  }

  private async readVoiceHistory(path: string, headers: Record<string, string>, signal?: AbortSignal) {
    const res = await fetch(`${REMOTE_API_BASE}/voice${path}`, { headers, signal });
    if (signal?.aborted) throw new Error('Voice read cancelled');
    recordServerTimeFromHeaders(res.headers);
    if (res.status === 401) {
      await this.invalidateViewerTokenIfUnauthorized();
      throw new Error('Voice session expired');
    }
    if (!res.ok) throw new Error('Voice history unavailable');
    return res.json();
  }

  private async readLatestVoiceCommand(interactionId: string, headers: Record<string, string>, signal?: AbortSignal): Promise<VoiceCommandMetadata | null> {
    const path = `/commands?interactionId=${encodeURIComponent(interactionId)}&page=0&size=1`;
    const data = await this.readVoiceHistory(path, headers, signal);
    const latest = Array.isArray(data?.content) ? data.content[0] : null;
    return typeof latest?.voiceCommandId === 'string' &&
      (!latest.voiceInteractionId || latest.voiceInteractionId === interactionId) ? latest : null;
  }

  private async readVoiceCommandDetail(
    interactionId: string,
    commandId: string,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ) {
    const detail = await this.readVoiceHistory(`/commands/${encodeURIComponent(commandId)}`, headers, signal);
    if (detail?.voiceCommandId !== commandId ||
        (detail.voiceInteractionId && detail.voiceInteractionId !== interactionId) || signal?.aborted) return null;

    if (voiceCommandDetailCache.size >= 120 && !voiceCommandDetailCache.has(commandId)) {
      const oldest = voiceCommandDetailCache.keys().next().value;
      if (oldest) voiceCommandDetailCache.delete(oldest);
    }
    voiceCommandDetailCache.set(commandId, {
      detail,
      status: typeof detail.status === 'string' ? detail.status.trim().toUpperCase() : null,
      processedAt: typeof detail.processedAt === 'string' ? detail.processedAt : null,
      cachedAt: Date.now(),
    });
    return detail;
  }

  private withVoiceCommandMetadata(summary: ActiveVoiceInteractionSummary, command: VoiceCommandMetadata): ActiveVoiceInteractionSummary {
    const receivedAt = typeof command.receivedAt === 'string' ? command.receivedAt : undefined;
    const status = typeof command.status === 'string' ? command.status.trim().toUpperCase() : undefined;
    return {
      ...summary,
      latestCommandId: command.voiceCommandId,
      latestCommandStatus: status || undefined,
      latestCommandReceivedAt: receivedAt,
      lastUserText: null,
      lastAnswerText: null,
      lastIntentCode: typeof command.intentCode === 'string' ? command.intentCode : null,
      lastCommandAt: typeof command.processedAt === 'string' ? command.processedAt : receivedAt ?? null,
      speechPlaybackCompleted: undefined,
    };
  }

  private mergeVoiceCommandDetail(summary: ActiveVoiceInteractionSummary, detail: any): ActiveVoiceInteractionSummary {
    const parameters = detail.parameters;
    const status = typeof detail.status === 'string' ? detail.status.trim().toUpperCase() : null;
    const receivedAt = typeof detail.receivedAt === 'string' ? detail.receivedAt : summary.latestCommandReceivedAt;
    const processedAt = typeof detail.processedAt === 'string' ? detail.processedAt : null;
    const merged: ActiveVoiceInteractionSummary = {
      ...summary,
      lastUserText: (typeof detail.rawText === 'string' && detail.rawText.trim()) || summary.lastUserText,
      lastAnswerText: (typeof parameters?.answer_text === 'string' && parameters.answer_text.trim()) || summary.lastAnswerText,
      lastIntentCode: (typeof detail.intentCode === 'string' && detail.intentCode) || summary.lastIntentCode,
      lastCommandAt: processedAt && Date.parse(processedAt) >= Date.parse(summary.lastCommandAt ?? processedAt)
        ? processedAt : summary.lastCommandAt ?? receivedAt ?? null,
    };
    if (status && (status !== 'RECEIVED' || !summary.latestCommandStatus)) merged.latestCommandStatus = status;
    if (receivedAt) merged.latestCommandReceivedAt = receivedAt;
    if (typeof parameters?.speech_playback_completed === 'boolean') {
      merged.speechPlaybackCompleted = parameters.speech_playback_completed;
    }
    return merged;
  }

  /**
   * Đọc lời thoại thực tế của bước INTERACT trong Job đang chạy (ví dụ ANNOUNCE_INVITATION:
   * "Mời bạn đi theo tôi.", ANNOUNCE_ARRIVAL: "Đã đến lễ tân rồi ạ.") để khuôn mặt robot
   * nhép miệng và hiện đúng câu nói theo thời gian thực.
   */
  public async loadActiveJobInteractSpeech(params: {
    jobId?: string | null;
    selectedJobStepId?: string | null;
    selectedStepCode?: string | null;
    robotId?: string | null;
    signal?: AbortSignal;
    throwOnError?: boolean;
  }): Promise<ActiveVoiceInteractionSummary | null> {
    const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : '';
    if (!jobId) {
      return null;
    }
    const stepId =
      typeof params.selectedJobStepId === 'string' && params.selectedJobStepId.trim()
        ? params.selectedJobStepId.trim()
        : '';
    const stepCodeUpper =
      typeof params.selectedStepCode === 'string' && params.selectedStepCode.trim()
        ? params.selectedStepCode.trim().toUpperCase()
        : '';
    const cacheKey = `${jobId.toLowerCase()}:${stepId.toLowerCase() || stepCodeUpper}`;
    const now = Date.now();
    const cached = jobInteractSpeechCache.get(cacheKey);
    if (cached && (cached.settled || now - cached.cachedAt < 200)) {
      return cached.summary;
    }

    const token = await this.getViewerToken();
    if (!token) {
      if (params.throwOnError) throw new Error('Job speech authentication unavailable');
      return cached?.summary ?? null;
    }

    try {
      const res = await fetch(`${REMOTE_API_BASE}/jobs/${encodeURIComponent(jobId)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: params.signal,
      });
      recordServerTimeFromHeaders(res.headers);
      if (res.status === 401) {
        cachedViewerToken = null;
        tokenExpiresAt = 0;
        if (params.throwOnError) throw new Error('Job speech session expired');
        return null;
      }
      if (!res.ok) {
        if (params.throwOnError) throw new Error('Job speech unavailable');
        return cached?.summary ?? null;
      }

      const raw = await res.json();
      const data = raw?.data ?? raw;
      const job = data?.job ?? data;
      const steps: any[] = Array.isArray(data?.steps) ? data.steps : [];
      const targetStep =
        (stepId
          ? steps.find(
              (s) =>
                typeof s?.jobStepId === 'string' &&
                s.jobStepId.toLowerCase() === stepId.toLowerCase(),
            )
          : null) ??
        (stepCodeUpper
          ? steps.find(
              (s) =>
                typeof s?.stepCodeSnapshot === 'string' &&
                s.stepCodeSnapshot.trim().toUpperCase() === stepCodeUpper,
            )
          : null) ??
        null;

      const resolvedText =
        typeof targetStep?.resolvedInputsJson?.data?.text === 'string' &&
        targetStep.resolvedInputsJson.data.text.trim()
          ? targetStep.resolvedInputsJson.data.text.trim()
          : null;
      const jobInput = job?.inputJson && typeof job.inputJson === 'object' ? job.inputJson : {};
      const fallbackText =
        stepCodeUpper.includes('ARRIVAL') &&
        typeof jobInput.arrival_text === 'string' &&
        jobInput.arrival_text.trim()
          ? jobInput.arrival_text.trim()
          : typeof jobInput.announcement_text === 'string' && jobInput.announcement_text.trim()
            ? jobInput.announcement_text.trim()
            : null;
      const spokenText = resolvedText ?? fallbackText;
      if (!spokenText) {
        jobInteractSpeechCache.set(cacheKey, { summary: null, settled: false, cachedAt: now });
        return null;
      }

      const stepStatus =
        typeof targetStep?.status === 'string' ? targetStep.status.trim().toUpperCase() : null;
      const playbackCompleted =
        stepStatus === 'SUCCEEDED' ||
        targetStep?.resultJson?.completed === true ||
        targetStep?.resultJson?.values?.playback_completed === true;
      const startedAt =
        (typeof targetStep?.startedAt === 'string' && targetStep.startedAt) ||
        (typeof targetStep?.selectedAt === 'string' && targetStep.selectedAt) ||
        cached?.summary?.startedAt ||
        new Date(getServerNowMs()).toISOString();
      const promptKey =
        typeof targetStep?.resolvedInputsJson?.prompt_key === 'string'
          ? targetStep.resolvedInputsJson.prompt_key.trim().toUpperCase()
          : stepCodeUpper;
      const summary: ActiveVoiceInteractionSummary = {
        voiceInteractionId: `job-interact:${jobId}:${stepId || stepCodeUpper}`,
        robotId: String(params.robotId || job?.robotId || cachedActiveRobotId || ''),
        status: playbackCompleted ? 'COMPLETED' : 'ACTIVE',
        startedAt,
        detectedIntent: promptKey || null,
        latestCommandId: stepId || null,
        latestCommandStatus: stepStatus ?? 'RUNNING',
        lastUserText: null,
        lastAnswerText: spokenText,
        lastIntentCode: stepCodeUpper.includes('ARRIVAL') ? 'ARRIVAL_SPEECH' : 'INVITATION_SPEECH',
        lastCommandAt: startedAt,
        speechPlaybackCompleted: playbackCompleted,
        source: 'job_interact',
      };

      if (jobInteractSpeechCache.size > 60) {
        const oldestKey = jobInteractSpeechCache.keys().next().value;
        if (oldestKey) jobInteractSpeechCache.delete(oldestKey);
      }
      jobInteractSpeechCache.set(cacheKey, {
        summary,
        settled: playbackCompleted,
        cachedAt: now,
      });
      return summary;
    } catch (error) {
      if (params.throwOnError) throw error;
      return cached?.summary ?? null;
    }
  }
}

export const robotMapService = new RobotMapService();
