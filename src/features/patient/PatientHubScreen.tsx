import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as ScreenOrientation from 'expo-screen-orientation';
import { RootStackParamList } from '../../app/navigation';
import { AppText } from '../../components/ui';
import { DraggableSosButton } from '../../components/DraggableSosButton';
import { QrStaffCameraOverlay } from '../../components/QrStaffCameraOverlay';
import { useRobotConnectionPrompt } from '../home/RobotConnection';
import { RobotFaceView } from './components/RobotFaceView';
import { VoiceCaptionState } from './voiceCaptionState';
import {
  buildNavigationLegKey,
  computeVoiceSpeakingWindowMs,
  isNavigationGuidanceActive,
  isSosReturnMapStep,
  resolveRobotDisplayMode,
  resolveRobotFaceExpression,
} from './robotDisplayMode';
import { FaceVerificationScreen } from '../logistics/FaceVerificationScreen';
import { DeliverySosBanner } from '../logistics/DeliverySosBanner';
import { isDeliverySosStep } from '../logistics/deliverySosHandover';
import {
  ActiveAuthOverlayState,
  resolveAuthenticateOverlayForSnapshot,
  shouldOpenAuthOverlay,
} from '../logistics/faceAuthController';
import {
  BackendHospitalMap,
  MapResponse,
  ZoneDto,
  EndpointResponse,
  MapRobotPose,
  MapPlanPoint,
} from '../../components/map/BackendHospitalMap';
import {
  apiClient,
  canRetainVoiceDirectionsOnEmpty,
  robotApiService,
  type VoiceWalkingDirections,
} from '../../services/api';
import { getServerNowMs } from '../../services/api/serverClock';
import { resolveSosLocationFromRuntime } from '../emergency/sosPoseValidation';
import {
  computeGuidance,
  formatDistance,
  guidanceSymbol,
  NavigationGuidanceResult,
} from '../navigation/navigationGuidance';
import {
  RobotRealtimeStreamController,
  type CoordinatedRobotRealtimeState,
} from '../navigation/robotPoseStream';
import {
  robotMapService,
  resolveRobotBatteryPercent,
  ActiveVoiceInteractionSummary,
  DEFAULT_HOSPITAL_MAP,
  DEFAULT_MAP_METADATA,
  DEFAULT_HOSPITAL_ZONES,
  DEFAULT_HOSPITAL_ENDPOINTS,
  PresentationDocument,
  RobotSnapshotSummary,
} from '../../services/api/robotMapService';
import { colors, radii, spacing } from '../../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Home'>;
const MAP_PRESENTATION_REFRESH_MS = 15_000;
const MAP_PRESENTATION_TIMEOUT_MS = 5_000;

export function PatientHubScreen({ route, navigation }: Props) {
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const requestConnection = useRobotConnectionPrompt();
  const connectionReady = !requestConnection;
  const [rootBounds, setRootBounds] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  // Theo dõi trạng thái foreground của ứng dụng để tạm dừng poll khi xuống nền và làm mới Device JWT khi quay lại
  const [isAppActive, setIsAppActive] = useState<boolean>(AppState.currentState === 'active');
  useEffect(() => {
    if (connectionReady) void apiClient.refreshDeviceTokenIfNeeded();
    const subscription = AppState.addEventListener('change', (nextState) => {
      const active = nextState === 'active';
      setIsAppActive(active);
      if (active && connectionReady) {
        void apiClient.refreshDeviceTokenIfNeeded();
      }
    });
    return () => subscription.remove();
  }, [connectionReady]);

  // Khóa cứng màn hình xoay ngang (Landscape HMI)
  useEffect(() => {
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
  }, []);

  // 1. Dữ liệu Bản đồ Backend (chỉ đọc từ /api/v1/maps & /endpoints)
  const [activeMap, setActiveMap] = useState<MapResponse>(DEFAULT_HOSPITAL_MAP);
  const activeMapIdRef = useRef<string>(activeMap.mapId);
  activeMapIdRef.current = activeMap.mapId;
  const [mapMetadata, setMapMetadata] = useState<Record<string, any>>(DEFAULT_MAP_METADATA);
  const [zones, setZones] = useState<ZoneDto[]>(DEFAULT_HOSPITAL_ZONES);
  const [endpoints, setEndpoints] = useState<EndpointResponse[]>(DEFAULT_HOSPITAL_ENDPOINTS);
  const [presentationDoc, setPresentationDoc] = useState<PresentationDocument | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [isMapLoaded, setIsMapLoaded] = useState<boolean>(false);
  const [watchedRobotId, setWatchedRobotId] = useState<string | null>(null);

  // 2. Vị trí Robot AMR từ Backend (luôn giữ mẫu tọa độ THỰC chưa nội suy để vẽ & dùng cho SOS)
  const [robotPose, setRobotPose] = useState<MapRobotPose | null>(null);
  const [isPoseLive, setIsPoseLive] = useState<boolean>(false);
  const [poseEpoch, setPoseEpoch] = useState<number>(0);
  const [robotBatteryPercent, setRobotBatteryPercent] = useState<number | null>(null);
  const snapshotMetaRef = useRef<{
    robotId: string | null;
    robotCurrentMapId: string | null;
    sessionMapId: string | null;
    sessionState: string | null;
    mapAssetHash: string | null;
    sessionMapAssetHash: string | null;
    observedAt: string | null;
  }>({
    robotId: null,
    robotCurrentMapId: null,
    sessionMapId: null,
    sessionState: null,
    mapAssetHash: null,
    sessionMapAssetHash: null,
    observedAt: null,
  });
  const mapReloadAttemptRef = useRef<{ mapId: string; at: number } | null>(null);
  const mapReloadInFlightRef = useRef<boolean>(false);

  // 3. Lộ trình & Chỉ dẫn Nav2 thật từ Backend (chỉ vẽ khi server có lộ trình)
  const [liveNavPlan, setLiveNavPlan] = useState<MapPlanPoint[] | null>(null);
  const [planEndpointId, setPlanEndpointId] = useState<string | null>(null);
  const [planEndpointName, setPlanEndpointName] = useState<string | null>(null);
  const [backendGuidance, setBackendGuidance] = useState<NavigationGuidanceResult | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [selectedJobStepId, setSelectedJobStepId] = useState<string | null>(null);
  const [selectedStepType, setSelectedStepType] = useState<string | null>(null);
  const [selectedStepCode, setSelectedStepCode] = useState<string | null>(null);
  const [robotStatus, setRobotStatus] = useState<string>('IDLE');
  const [arrivedLegKey, setArrivedLegKey] = useState<string | null>(null);
  const arrivedLegKeyRef = useRef<string | null>(null);
  const guidanceReqSeqRef = useRef<number>(0);
  const activeNavStepRef = useRef<{
    activeJobId: string | null;
    selectedJobStepId: string | null;
    selectedStepType: string | null;
    selectedStepCode: string | null;
    robotStatus: string;
    legKey: string | null;
  }>({
    activeJobId: null,
    selectedJobStepId: null,
    selectedStepType: null,
    selectedStepCode: null,
    robotStatus: 'IDLE',
    legKey: null,
  });
  const liveNavPlanRef = useRef<MapPlanPoint[] | null>(null);
  liveNavPlanRef.current = liveNavPlan;
  const planEndpointIdRef = useRef<string | null>(null);
  planEndpointIdRef.current = planEndpointId;
  const planEndpointNameRef = useRef<string | null>(null);
  planEndpointNameRef.current = planEndpointName;

  // 3b. Giao diện khuôn mặt robot khi giao tiếp cơ bản / nhàn rỗi (ẩn ngay khi vào luồng chỉ đường)
  const [activeVoice, setActiveVoice] = useState<ActiveVoiceInteractionSummary | null>(null);
  const voiceCaptionStateRef = useRef(new VoiceCaptionState());
  const activeVoiceRef = useRef<ActiveVoiceInteractionSummary | null>(null);
  const [faceClockNowMs, setFaceClockNowMs] = useState<number>(() => getServerNowMs());
  const [mqttConnected, setMqttConnected] = useState(connectionReady);
  const [manualMapInIdle, setManualMapInIdle] = useState<boolean>(false);
  const manualMapInIdleRef = useRef<boolean>(false);
  manualMapInIdleRef.current = manualMapInIdle;
  const [sosNoticeBanner, setSosNoticeBanner] = useState<string | null>(null);
  const lastSosReturnAtRef = useRef<number | null>(null);
  const wasNavigatingRef = useRef<boolean>(false);

  // 3c. Tuyến chỉ đường đi bộ tại chỗ (GET /api/v1/pi/voice/directions/current)
  const [voiceDirections, setVoiceDirections] = useState<VoiceWalkingDirections | null>(null);
  const voiceDirectionsRef = useRef<VoiceWalkingDirections | null>(null);
  voiceDirectionsRef.current = voiceDirections;
  const [dismissedVoiceRouteKey, setDismissedVoiceRouteKey] = useState<string | null>(null);
  const dismissedVoiceRouteKeyRef = useRef<string | null>(null);
  dismissedVoiceRouteKeyRef.current = dismissedVoiceRouteKey;
  const [voiceDirectionsRetainedOnEmpty, setVoiceDirectionsRetainedOnEmpty] = useState<boolean>(false);
  const voiceDirectionsRetainedRef = useRef<boolean>(false);
  voiceDirectionsRetainedRef.current = voiceDirectionsRetainedOnEmpty;
  const voiceDirectionsAnchorCommandIdRef = useRef<string | null>(null);
  const clearingVoiceDirectionsRef = useRef<boolean>(false);

  // Khi quay về từ màn hình SOS (nhất là lúc hết chuông chưa ai nghe máy), mở thẳng giao diện bản đồ & hiện thông báo
  useEffect(() => {
    const params = route.params;
    if (!params) return;
    const returnToken =
      typeof params.sosReturnAt === 'number' ? params.sosReturnAt : null;
    if (returnToken !== null && lastSosReturnAtRef.current === returnToken) {
      return;
    }
    if (params.showMap || params.sosReturnNotice) {
      if (returnToken !== null) {
        lastSosReturnAtRef.current = returnToken;
      }
      if (params.showMap) {
        setManualMapInIdle(true);
      }
      if (params.sosReturnNotice) {
        setSosNoticeBanner(params.sosReturnNotice);
      }
    }
  }, [route.params]);

  useEffect(() => {
    if (!sosNoticeBanner) return;
    const timer = setTimeout(() => {
      setSosNoticeBanner(null);
    }, 8_000);
    return () => clearTimeout(timer);
  }, [sosNoticeBanner]);

  // 4. Trạng thái hiển thị giao diện xác thực Staff (QR hoặc Khuôn mặt) khi robot ở bước AUTHENTICATE
  const [activeAuthOverlay, setActiveAuthOverlay] = useState<ActiveAuthOverlayState | null>(null);
  const activeAuthOverlayRef = useRef<ActiveAuthOverlayState | null>(null);
  activeAuthOverlayRef.current = activeAuthOverlay;
  const handledAuthStepIdsRef = useRef<Set<string>>(new Set());
  const handledAuthSessionKeysRef = useRef<Set<string>>(new Set());
  const checkingAuthRef = useRef<boolean>(false);
  const latestAuthSnapRef = useRef<RobotSnapshotSummary | null>(null);
  const mountedRef = useRef<boolean>(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const streamControllerRef = useRef<RobotRealtimeStreamController | null>(null);
  const seedSnapshotRef = useRef<RobotSnapshotSummary | null>(null);
  const secondaryInFlightRef = useRef<{ guidance: boolean }>({
    guidance: false,
  });
  const secondaryFetchedAtRef = useRef<{ guidanceAt: number }>({
    guidanceAt: 0,
  });
  const prevOverlayOpenRef = useRef<boolean>(false);

  const syncAuthWindow = useCallback(async (snap: RobotSnapshotSummary) => {
    const jobId = snap.activeJobId;
    const stepId = snap.selectedJobStepId ?? null;
    if (!jobId || snap.selectedStepType !== 'AUTHENTICATE') {
      return;
    }
    if (activeAuthOverlayRef.current !== null) {
      return;
    }
    if (stepId && handledAuthStepIdsRef.current.has(stepId)) {
      return;
    }
    if (checkingAuthRef.current) {
      return;
    }
    checkingAuthRef.current = true;
    try {
      const overlay = await resolveAuthenticateOverlayForSnapshot(snap, {
        handledStepIds: handledAuthStepIdsRef.current,
        handledSessionKeys: handledAuthSessionKeysRef.current,
        expectedRobotId: apiClient.getRobotId() || snap.robotId || null,
        checkJobStepStatus: (id, sid) => robotMapService.checkJobQrStepStatus(id, sid),
        getQrWindow: (id) => robotApiService.getStaffQrScanWindow(id),
        getFaceWindow: (id) => robotApiService.getStaffFaceScanWindow(id),
        loadPartyInfo: (reqId, purpose, expectedAccountId) =>
          robotMapService.loadDeliveryAuthPartyInfo(reqId, purpose, expectedAccountId),
      });
      const latest = latestAuthSnapRef.current;
      if (!mountedRef.current || !overlay || latest?.activeJobId !== jobId ||
          (latest.selectedJobStepId ?? null) !== stepId || latest.selectedStepCode === 'AUTH_SOS') {
        return;
      }
      setActiveAuthOverlay((prev) =>
        shouldOpenAuthOverlay(
          prev,
          overlay,
          handledAuthStepIdsRef.current,
          handledAuthSessionKeysRef.current,
        )
          ? overlay
          : prev,
      );
    } finally {
      checkingAuthRef.current = false;
    }
  }, []);

  const applyMapPackageToState = useCallback(
    (pkg: Awaited<ReturnType<typeof robotMapService.loadMapPackage>>) => {
      activeMapIdRef.current = pkg.activeMap.mapId;
      setActiveMap(pkg.activeMap);
      setMapMetadata(pkg.metadata);
      setZones(pkg.zones);
      setEndpoints(pkg.endpoints);
      setPresentationDoc(pkg.presentation ?? null);
      setAuthToken(pkg.token);
    },
    [],
  );

  const applySnapshotSummaryRef = useRef<
    ((snap: RobotSnapshotSummary, targetMapId: string, allowMapReload?: boolean) => void) | null
  >(null);

  const applySnapshotSummary = useCallback(
    (snap: RobotSnapshotSummary, targetMapId: string, allowMapReload = true) => {
      if (snap.snapshotReachable) {
        snapshotMetaRef.current = {
          robotId: snap.robotId ?? snapshotMetaRef.current.robotId,
          robotCurrentMapId: snap.currentMapId ?? null,
          sessionMapId: snap.sessionMapId ?? null,
          sessionState: snap.sessionState ?? null,
          mapAssetHash: snap.mapAssetHash ?? null,
          sessionMapAssetHash: snap.sessionMapAssetHash ?? null,
          observedAt: snap.observedAt ?? null,
        };
      }

      if (
        snap.pose &&
        snap.pose.mapId &&
        targetMapId &&
        snap.pose.mapId.toLowerCase() === targetMapId.toLowerCase()
      ) {
        setRobotPose(snap.pose);
        setIsPoseLive(Boolean(snap.isPoseLive));
      } else {
        if (snap.snapshotReachable) {
          setRobotPose(null);
        }
        setIsPoseLive(false);
      }

      if (allowMapReload && snap.snapshotReachable) {
        const activeSessionMapId =
          snap.sessionState &&
          ['WAITING_FOR_PI', 'LOCALIZING', 'READY'].includes(snap.sessionState)
            ? snap.sessionMapId
            : null;
        const desiredMapId = activeSessionMapId || snap.currentMapId || null;
        const now = Date.now();
        const recentlyAttemptedSame =
          mapReloadAttemptRef.current &&
          mapReloadAttemptRef.current.mapId === desiredMapId &&
          now - mapReloadAttemptRef.current.at < 15_000;
        if (
          desiredMapId &&
          desiredMapId.toLowerCase() !== targetMapId.toLowerCase() &&
          !mapReloadInFlightRef.current &&
          !recentlyAttemptedSame
        ) {
          mapReloadInFlightRef.current = true;
          mapReloadAttemptRef.current = { mapId: desiredMapId, at: now };
          void robotMapService
            .loadMapPackage(desiredMapId)
            .then((pkg) => {
              if (!mountedRef.current || pkg.activeMap.mapId.toLowerCase() !== desiredMapId.toLowerCase()) {
                return;
              }
              applyMapPackageToState(pkg);
              if (pkg.initialSnapshot) {
                applySnapshotSummaryRef.current?.(
                  pkg.initialSnapshot,
                  pkg.activeMap.mapId,
                  false,
                );
              }
            })
            .catch(() => {})
            .finally(() => {
              mapReloadInFlightRef.current = false;
            });
        }
      }

      if (snap.snapshotReachable === false) {
        setIsPoseLive(false);
        return;
      }

      const nextJobId = snap.activeJobId ?? null;
      const nextStepId = snap.selectedJobStepId ?? null;
      const nextStepType = snap.selectedStepType ?? null;
      const nextStepTypeUpper =
        typeof nextStepType === 'string' && nextStepType.trim()
          ? nextStepType.trim().toUpperCase()
          : null;
      const nextStepCode = snap.selectedStepCode ?? null;
      const nextStepCodeUpper =
        typeof nextStepCode === 'string' && nextStepCode.trim()
          ? nextStepCode.trim().toUpperCase()
          : null;
      const nextRobotStatus = snap.status || 'IDLE';
      const nextStatusUpper = nextRobotStatus.trim().toUpperCase();

      const prevStep = activeNavStepRef.current;
      const prevStepTypeUpper =
        typeof prevStep.selectedStepType === 'string' && prevStep.selectedStepType.trim()
          ? prevStep.selectedStepType.trim().toUpperCase()
          : null;
      const prevStepCodeUpper =
        typeof prevStep.selectedStepCode === 'string' && prevStep.selectedStepCode.trim()
          ? prevStep.selectedStepCode.trim().toUpperCase()
          : null;
      const wasMoveStep = prevStepTypeUpper === 'MOVE' || prevStepCodeUpper === 'MOVE_SOS';
      const isMoveStep = nextStepTypeUpper === 'MOVE' || nextStepCodeUpper === 'MOVE_SOS';
      const isNonMoveJobStep = nextStepTypeUpper !== null && !isMoveStep;

      setActiveJobId(nextJobId);
      setSelectedJobStepId(nextStepId);
      setSelectedStepType(nextStepType);
      setSelectedStepCode(nextStepCode);
      setRobotStatus(nextRobotStatus);
      setMqttConnected(Boolean(snap.mqttConnected));
      const nextBatteryPercent = resolveRobotBatteryPercent(snap);
      if (nextBatteryPercent !== null) {
        setRobotBatteryPercent(nextBatteryPercent);
      }

      const clearNavigationDisplayState = () => {
        guidanceReqSeqRef.current += 1;
        setLiveNavPlan(null);
        setPlanEndpointId(null);
        setPlanEndpointName(null);
        setBackendGuidance(null);
      };

      let resolvedLegKey: string | null = null;
      let snapArrived = false;

      if (isMoveStep) {
        const startedNewMoveStep =
          !wasMoveStep ||
          (nextJobId ?? '') !== (prevStep.activeJobId ?? '') ||
          (nextStepId ?? '') !== (prevStep.selectedJobStepId ?? '');

        resolvedLegKey = buildNavigationLegKey({
          activeJobId: nextJobId,
          selectedJobStepId: nextStepId,
          selectedStepType: nextStepType,
          planEndpointId: snap.planEndpointId ?? (!startedNewMoveStep ? planEndpointIdRef.current : null),
          planEndpointName:
            snap.planEndpointName ?? (!startedNewMoveStep ? planEndpointNameRef.current : null),
          plannedPath:
            snap.navigationPlan && snap.navigationPlan.length >= 2
              ? snap.navigationPlan
              : !startedNewMoveStep
                ? liveNavPlanRef.current
                : null,
        });

        if (startedNewMoveStep) {
          arrivedLegKeyRef.current = null;
          setArrivedLegKey(null);
          guidanceReqSeqRef.current += 1;
          secondaryFetchedAtRef.current.guidanceAt = 0;

          if (snap.backendGuidance?.state === 'ARRIVED') {
            snapArrived = true;
            const latchKey = resolvedLegKey ?? '__ARRIVED__';
            arrivedLegKeyRef.current = latchKey;
            setArrivedLegKey(latchKey);
            clearNavigationDisplayState();
          } else {
            if (snap.navigationPlan && snap.navigationPlan.length >= 2) {
              setLiveNavPlan(snap.navigationPlan);
              setPlanEndpointId(snap.planEndpointId ?? null);
              setPlanEndpointName(snap.planEndpointName ?? null);
            } else {
              setLiveNavPlan(null);
              setPlanEndpointId(null);
              setPlanEndpointName(null);
            }
            if (
              snap.backendGuidance &&
              snap.backendGuidance.state !== 'IDLE' &&
              snap.backendGuidance.state !== 'STOPPED'
            ) {
              setBackendGuidance(snap.backendGuidance);
            } else {
              setBackendGuidance(null);
            }
          }
        } else if (
          snap.backendGuidance?.state === 'ARRIVED' ||
          (resolvedLegKey && arrivedLegKeyRef.current === resolvedLegKey)
        ) {
          snapArrived = true;
          const latchKey = resolvedLegKey ?? arrivedLegKeyRef.current ?? '__ARRIVED__';
          if (arrivedLegKeyRef.current !== latchKey) {
            arrivedLegKeyRef.current = latchKey;
            setArrivedLegKey(latchKey);
          }
          clearNavigationDisplayState();
        } else {
          // Cùng bước MOVE chưa đến nơi: chỉ cập nhật thêm, KHÔNG xóa plan/guidance nếu gói SSE robot-state bỏ trống.
          if (snap.navigationPlan && snap.navigationPlan.length >= 2) {
            setLiveNavPlan(snap.navigationPlan);
            setPlanEndpointId(snap.planEndpointId ?? null);
            setPlanEndpointName(snap.planEndpointName ?? null);
          }
          if (
            snap.backendGuidance &&
            snap.backendGuidance.state !== 'IDLE' &&
            snap.backendGuidance.state !== 'STOPPED'
          ) {
            setBackendGuidance(snap.backendGuidance);
          }
        }
      } else if (isNonMoveJobStep) {
        if (wasMoveStep) {
          const latchKey = prevStep.legKey ?? '__LEFT_MOVE__';
          arrivedLegKeyRef.current = latchKey;
          setArrivedLegKey(latchKey);
        }
        snapArrived = true;
        clearNavigationDisplayState();
      } else if (nextStatusUpper === 'IDLE' || nextStatusUpper === 'OFFLINE') {
        if (wasMoveStep) {
          const latchKey = prevStep.legKey ?? '__LEFT_MOVE__';
          arrivedLegKeyRef.current = latchKey;
          setArrivedLegKey(latchKey);
        } else if (
          arrivedLegKeyRef.current !== null &&
          (!snap.navigationPlan || snap.navigationPlan.length < 2) &&
          !snap.backendGuidance
        ) {
          // Backend đã sạch lộ trình & về IDLE/OFFLINE -> mở khóa sẵn sàng cho chuyến sau
          arrivedLegKeyRef.current = null;
          setArrivedLegKey(null);
        }
        snapArrived = true;
        clearNavigationDisplayState();
      } else {
        // Điều hướng độc lập không qua job step (selectedStepType === null, status !== IDLE/OFFLINE)
        resolvedLegKey = buildNavigationLegKey({
          activeJobId: nextJobId,
          selectedJobStepId: nextStepId,
          selectedStepType: null,
          planEndpointId: snap.planEndpointId,
          planEndpointName: snap.planEndpointName,
          plannedPath: snap.navigationPlan,
        });

        let computedRemainingCm: number | null =
          typeof snap.backendGuidance?.remainingCm === 'number'
            ? snap.backendGuidance.remainingCm
            : null;
        if (
          computedRemainingCm === null &&
          snap.navigationPlan &&
          snap.navigationPlan.length >= 2 &&
          snap.pose
        ) {
          const quickGuidance = computeGuidance({
            planPoints: snap.navigationPlan,
            robotPose: snap.pose,
            destinationName: snap.planEndpointName || 'Điểm đến',
            speedMps: 0.25,
            preferCm: true,
          });
          if (typeof quickGuidance.remainingCm === 'number') {
            computedRemainingCm = quickGuidance.remainingCm;
          }
        }

        if (wasMoveStep) {
          const latchKey = resolvedLegKey ?? prevStep.legKey ?? '__LEFT_MOVE__';
          arrivedLegKeyRef.current = latchKey;
          setArrivedLegKey(latchKey);
          snapArrived = true;
          clearNavigationDisplayState();
        } else if (arrivedLegKeyRef.current !== null) {
          const sameLeg = Boolean(resolvedLegKey && arrivedLegKeyRef.current === resolvedLegKey);
          const startedFarRoute =
            typeof computedRemainingCm === 'number' && computedRemainingCm > 35;
          const switchedToDistinctFarRoute =
            Boolean(resolvedLegKey && arrivedLegKeyRef.current !== resolvedLegKey) &&
            !arrivedLegKeyRef.current.startsWith('JOB_') &&
            (computedRemainingCm === null || computedRemainingCm > 35);

          if ((sameLeg && startedFarRoute) || (!sameLeg && (startedFarRoute || switchedToDistinctFarRoute))) {
            arrivedLegKeyRef.current = null;
            setArrivedLegKey(null);
          }
        }

        if (arrivedLegKeyRef.current !== null) {
          snapArrived = true;
          clearNavigationDisplayState();
        } else if (snap.backendGuidance?.state === 'ARRIVED') {
          snapArrived = true;
          const latchKey = resolvedLegKey ?? '__ARRIVED__';
          arrivedLegKeyRef.current = latchKey;
          setArrivedLegKey(latchKey);
          clearNavigationDisplayState();
        } else {
          if (snap.navigationPlan && snap.navigationPlan.length >= 2) {
            setLiveNavPlan(snap.navigationPlan);
            setPlanEndpointId(snap.planEndpointId ?? null);
            setPlanEndpointName(snap.planEndpointName ?? null);
            if (
              snap.backendGuidance &&
              snap.backendGuidance.state !== 'IDLE' &&
              snap.backendGuidance.state !== 'STOPPED'
            ) {
              setBackendGuidance(snap.backendGuidance);
            }
          } else {
            setLiveNavPlan(null);
            setPlanEndpointId(null);
            setPlanEndpointName(null);
            setBackendGuidance(null);
          }
        }
      }

      activeNavStepRef.current = {
        activeJobId: nextJobId,
        selectedJobStepId: nextStepId,
        selectedStepType: nextStepType,
        selectedStepCode: nextStepCode,
        robotStatus: nextRobotStatus,
        legKey: resolvedLegKey,
      };

      const snapNavigating = isNavigationGuidanceActive({
        hasPlannedPath: Boolean(snap.navigationPlan && snap.navigationPlan.length >= 2),
        guidance:
          snap.backendGuidance && snap.backendGuidance.state !== 'IDLE'
            ? snap.backendGuidance
            : null,
        selectedStepType: nextStepType,
        selectedStepCode: nextStepCode,
        robotStatus: nextRobotStatus,
        hasArrivedAtDestination: snapArrived,
      });
      if (snapNavigating) {
        voiceCaptionStateRef.current.hide();
        activeVoiceRef.current = null;
        setActiveVoice(null);
      }

      if (isDeliverySosStep(snap.selectedStepCode)) {
        if (activeAuthOverlayRef.current) {
          activeAuthOverlayRef.current = null;
          setActiveAuthOverlay(null);
        }
        if (isSosReturnMapStep(snap.selectedStepCode)) {
          setManualMapInIdle(true);
        }
      }
      if (snap.activeJobId && snap.selectedStepType === 'AUTHENTICATE' && snap.selectedStepCode !== 'AUTH_SOS') {
        latestAuthSnapRef.current = snap;
        void syncAuthWindow(snap);
      } else {
        latestAuthSnapRef.current = null;
      }
    },
    [syncAuthWindow]
  );
  applySnapshotSummaryRef.current = applySnapshotSummary;

  const refreshSecondaryStateInBackground = useCallback((snap: RobotSnapshotSummary) => {
    if (!snap.snapshotReachable || !snap.robotId) return;
    const now = Date.now();
    const hasPlanPoints = Boolean(snap.navigationPlan && snap.navigationPlan.length >= 2);
    const snapStepTypeUpper =
      typeof snap.selectedStepType === 'string' && snap.selectedStepType.trim()
        ? snap.selectedStepType.trim().toUpperCase()
        : null;
    const snapStepCodeUpper =
      typeof snap.selectedStepCode === 'string' && snap.selectedStepCode.trim()
        ? snap.selectedStepCode.trim().toUpperCase()
        : null;
    const snapStatusUpper = (snap.status || 'IDLE').trim().toUpperCase();
    const isStandaloneMoving =
      snapStepTypeUpper === null &&
      !snap.activeJobId &&
      snapStatusUpper !== 'IDLE' &&
      snapStatusUpper !== 'OFFLINE' &&
      (hasPlanPoints || snapStatusUpper === 'BUSY');
    const shouldFetchGuidance =
      snapStepTypeUpper === 'MOVE' ||
      snapStepCodeUpper === 'MOVE_SOS' ||
      isStandaloneMoving;

    const reqLegKey = buildNavigationLegKey({
      activeJobId: snap.activeJobId ?? null,
      selectedJobStepId: snap.selectedJobStepId ?? null,
      selectedStepType: snap.selectedStepType ?? null,
      planEndpointId: snap.planEndpointId,
      planEndpointName: snap.planEndpointName,
      plannedPath: snap.navigationPlan,
    });
    const reqAlreadyLatched = Boolean(
      reqLegKey && arrivedLegKeyRef.current === reqLegKey,
    );

    if (
      shouldFetchGuidance &&
      !reqAlreadyLatched &&
      !secondaryInFlightRef.current.guidance &&
      now - secondaryFetchedAtRef.current.guidanceAt >= 2_000
    ) {
      secondaryInFlightRef.current.guidance = true;
      secondaryFetchedAtRef.current.guidanceAt = now;
      const reqSeq = ++guidanceReqSeqRef.current;
      const fallbackPlan = snap.navigationPlan
        ? {
            jobId: snap.activeJobId ?? null,
            jobStepId: snap.selectedJobStepId ?? null,
            endpointId: snap.planEndpointId,
            endpointName: snap.planEndpointName,
            points: snap.navigationPlan,
          }
        : null;
      void robotMapService
        .fetchNavigationGuidance(snap.robotId, fallbackPlan, undefined, {
          activeJobId: snap.activeJobId ?? null,
          selectedJobStepId: snap.selectedJobStepId ?? null,
        })
        .then((res) => {
          if (!mountedRef.current || !res) return;
          if (reqSeq !== guidanceReqSeqRef.current) return;

          const activeStep = activeNavStepRef.current;
          const activeStepUpper =
            typeof activeStep.selectedStepType === 'string' && activeStep.selectedStepType.trim()
              ? activeStep.selectedStepType.trim().toUpperCase()
              : null;
          const activeStepCodeUpper =
            typeof activeStep.selectedStepCode === 'string' && activeStep.selectedStepCode.trim()
              ? activeStep.selectedStepCode.trim().toUpperCase()
              : null;
          if (
            activeStepUpper !== null &&
            activeStepUpper !== 'MOVE' &&
            activeStepCodeUpper !== 'MOVE_SOS'
          ) {
            return;
          }
          if (
            activeStepUpper === null &&
            ['IDLE', 'OFFLINE'].includes(activeStep.robotStatus.trim().toUpperCase())
          ) {
            return;
          }
          const currentLeg = activeStep.legKey;
          if (currentLeg && arrivedLegKeyRef.current === currentLeg) return;

          if (res.backendGuidance?.state === 'ARRIVED') {
            const latchKey = currentLeg ?? reqLegKey ?? '__ARRIVED__';
            arrivedLegKeyRef.current = latchKey;
            setArrivedLegKey(latchKey);
            guidanceReqSeqRef.current += 1;
            setLiveNavPlan(null);
            setPlanEndpointId(null);
            setPlanEndpointName(null);
            setBackendGuidance(null);
            return;
          }

          if (res.navigationPlan && res.navigationPlan.length >= 2) {
            setLiveNavPlan(res.navigationPlan);
            setPlanEndpointId(res.planEndpointId ?? null);
            setPlanEndpointName(res.planEndpointName ?? null);
          } else if (res.backendGuidance == null) {
            setLiveNavPlan(null);
            setPlanEndpointId(null);
            setPlanEndpointName(null);
          }

          if (
            res.backendGuidance &&
            res.backendGuidance.state !== 'IDLE' &&
            res.backendGuidance.state !== 'STOPPED'
          ) {
            setBackendGuidance(res.backendGuidance);
          } else {
            setBackendGuidance(null);
          }
        })
        .catch(() => {})
        .finally(() => {
          secondaryInFlightRef.current.guidance = false;
        });
    }

  }, []);

  const applyCoordinatedStreamStateRef = useRef<
    ((state: CoordinatedRobotRealtimeState) => void) | null
  >(null);

  const applyCoordinatedStreamState = useCallback(
    (streamState: CoordinatedRobotRealtimeState) => {
      const snap = streamState.summary;
      const currentMapId = activeMapIdRef.current;

      setPoseEpoch(streamState.poseEpoch);

      if ((streamState.lastEventSource ?? streamState.lastPoseSource) === 'sse-pose') {
        if (
          snap.pose?.mapId &&
          currentMapId &&
          snap.pose.mapId.toLowerCase() === currentMapId.toLowerCase()
        ) {
          snapshotMetaRef.current.observedAt = snap.observedAt ?? snapshotMetaRef.current.observedAt;
          setRobotPose(snap.pose);
          setIsPoseLive(Boolean(snap.isPoseLive));
        }
        return;
      }

      applySnapshotSummaryRef.current?.(snap, currentMapId);
      refreshSecondaryStateInBackground(snap);
    },
    [refreshSecondaryStateInBackground],
  );
  applyCoordinatedStreamStateRef.current = applyCoordinatedStreamState;

  // Tải gói dữ liệu Bản đồ lúc khởi tạo (tái sử dụng snapshot ban đầu, tránh gọi trùng)
  useEffect(() => {
    if (!connectionReady) return;
    let alive = true;

    async function initMapData() {
      try {
        const pkg = await robotMapService.loadMapPackage();
        if (!alive) return;
        applyMapPackageToState(pkg);
        seedSnapshotRef.current = pkg.initialSnapshot ?? null;

        if (pkg.initialSnapshot) {
          applySnapshotSummary(pkg.initialSnapshot, pkg.activeMap.mapId);
          refreshSecondaryStateInBackground(pkg.initialSnapshot);
        }

        const resolvedRobotId =
          pkg.initialSnapshot?.robotId ||
          (await robotMapService.resolveActiveRobotId(pkg.token));
        if (alive && resolvedRobotId) {
          setWatchedRobotId(resolvedRobotId);
        }
      } catch (err) {
        console.warn('Lỗi khi tải map backend:', err);
      } finally {
        if (alive) {
          setIsMapLoaded(true);
        }
      }
    }

    initMapData();
    return () => {
      alive = false;
    };
  }, [applyMapPackageToState, applySnapshotSummary, connectionReady, refreshSecondaryStateInBackground]);

  // Đồng bộ map đang ACTIVE và bản đồ đã áp dụng mới nhất từ Admin (kể cả khi mapId đổi hoặc giữ nguyên).
  useEffect(() => {
    const mapId = activeMap.mapId;
    if (!isMapLoaded || !isFocused || !isAppActive || !authToken || !mapId) return;

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    async function refreshPresentation() {
      const request = new AbortController();
      controller = request;
      const timeout = setTimeout(() => request.abort(), MAP_PRESENTATION_TIMEOUT_MS);
      try {
        const meta = snapshotMetaRef.current;
        const robotPinnedMapId =
          (meta.sessionState &&
          ['WAITING_FOR_PI', 'LOCALIZING', 'READY'].includes(meta.sessionState)
            ? meta.sessionMapId
            : null) ||
          meta.robotCurrentMapId ||
          null;

        if (!robotPinnedMapId) {
          const serverActiveMapId = await robotMapService.loadServerActiveMapId(request.signal);
          if (
            serverActiveMapId &&
            serverActiveMapId.toLowerCase() !== activeMapIdRef.current.toLowerCase() &&
            !mapReloadInFlightRef.current &&
            !request.signal.aborted
          ) {
            mapReloadInFlightRef.current = true;
            try {
              const pkg = await robotMapService.loadMapPackage(serverActiveMapId);
              if (
                mountedRef.current &&
                !stopped &&
                pkg.activeMap.mapId.toLowerCase() === serverActiveMapId.toLowerCase()
              ) {
                applyMapPackageToState(pkg);
                if (pkg.initialSnapshot) {
                  applySnapshotSummaryRef.current?.(
                    pkg.initialSnapshot,
                    pkg.activeMap.mapId,
                    false,
                  );
                }
                return;
              }
            } finally {
              mapReloadInFlightRef.current = false;
            }
          }
        }

        const presentation = await robotMapService.loadPublishedMapPresentation(mapId, request.signal);
        if (!request.signal.aborted && activeMapIdRef.current === mapId && presentation !== undefined) {
          setPresentationDoc(previous =>
            JSON.stringify(previous) === JSON.stringify(presentation) ? previous : presentation,
          );
        }
      } catch {
        // Giữ bản đang hiển thị khi mất kết nối hoặc máy chủ trả lỗi tạm thời.
      } finally {
        clearTimeout(timeout);
        if (!stopped) timer = setTimeout(refreshPresentation, MAP_PRESENTATION_REFRESH_MS);
      }
    }

    void refreshPresentation();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [activeMap.mapId, applyMapPackageToState, authToken, isAppActive, isFocused, isMapLoaded]);

  // Luồng SSE thời gian thực duy nhất GET /api/v1/robots/{id}/stream + fallback poll có kiểm soát
  useEffect(() => {
    if (!isMapLoaded || !isFocused || !isAppActive || !watchedRobotId) {
      return;
    }

    const controller = new RobotRealtimeStreamController({
      robotId: watchedRobotId,
      getViewerToken: () => robotMapService.getViewerToken(),
      onUnauthorizedToken: () => robotMapService.invalidateViewerTokenIfUnauthorized(),
      loadSnapshotOnly: (id, signal) =>
        robotMapService.loadRobotSnapshotOnly({ robotId: id, signal }),
      onState: (nextState) => {
        if (!mountedRef.current) return;
        applyCoordinatedStreamStateRef.current?.(nextState);
      },
    });

    streamControllerRef.current = controller;
    controller.start(seedSnapshotRef.current);
    seedSnapshotRef.current = null;

    return () => {
      if (streamControllerRef.current === controller) {
        streamControllerRef.current = null;
      }
      controller.stop();
    };
  }, [isAppActive, isFocused, isMapLoaded, watchedRobotId]);

  // Thông báo luồng pose ngay khi đóng/mở lớp phủ camera xác thực để cập nhật vị trí tức thì
  useEffect(() => {
    const isOpen = activeAuthOverlay !== null;
    if (!prevOverlayOpenRef.current && isOpen) {
      streamControllerRef.current?.notifyOverlayOpened();
    } else if (prevOverlayOpenRef.current && !isOpen) {
      streamControllerRef.current?.notifyReturnedToMap();
    }
    prevOverlayOpenRef.current = isOpen;
  }, [activeAuthOverlay]);

  // Nếu BE vừa chọn bước AUTHENTICATE nhưng chưa kịp tạo cửa sổ QR/Face (~550ms sau selectedAt),
  // tự kiểm tra lại mỗi 900ms cho tới khi mở overlay hoặc rời bước AUTHENTICATE.
  useEffect(() => {
    if (
      selectedStepType !== 'AUTHENTICATE' ||
      activeAuthOverlay !== null ||
      !isFocused ||
      !isAppActive
    ) {
      return;
    }
    const timer = setInterval(() => {
      if (latestAuthSnapRef.current) {
        void syncAuthWindow(latestAuthSnapRef.current);
      }
    }, 900);
    return () => clearInterval(timer);
  }, [activeAuthOverlay, isAppActive, isFocused, selectedStepType, syncAuthWindow]);

  const mapEndpoints = useMemo(() => {
    const filtered = endpoints.filter(
      (ep) => ep.active !== false && (!ep.mapId || ep.mapId === activeMap.mapId),
    );
    return filtered.length > 0 ? filtered : endpoints;
  }, [endpoints, activeMap.mapId]);

  const activeDestinationEndpoint = useMemo(() => {
    if (!planEndpointId && !planEndpointName) return undefined;
    return mapEndpoints.find(
      (ep) =>
        (planEndpointId &&
          (ep.endpointId === planEndpointId ||
            ep.endpointCode.toLowerCase() === planEndpointId.toLowerCase())) ||
        (planEndpointName &&
          (ep.endpointName || '').toLowerCase() === planEndpointName.toLowerCase()),
    );
  }, [mapEndpoints, planEndpointId, planEndpointName]);

  const activeDestinationLabel =
    planEndpointName ||
    activeDestinationEndpoint?.endpointName ||
    activeDestinationEndpoint?.endpointCode ||
    'Điểm đến';

  // Chỉ vẽ path thật khi Backend có navigationPlan (>= 2 điểm)
  const plannedPath: MapPlanPoint[] | null = useMemo(() => {
    return liveNavPlan && liveNavPlan.length >= 2 ? liveNavPlan : null;
  }, [liveNavPlan]);

  // Chỉ hiện banner hướng dẫn khi Backend có chỉ dẫn active hoặc có lộ trình thật
  const guidance: NavigationGuidanceResult | null = useMemo(() => {
    if (backendGuidance && backendGuidance.state !== 'IDLE') {
      return backendGuidance;
    }
    if (!plannedPath || plannedPath.length < 2) {
      return null;
    }
    return computeGuidance({
      planPoints: plannedPath,
      robotPose,
      destinationName: activeDestinationLabel,
      speedMps: 0.25,
      preferCm: true,
    });
  }, [backendGuidance, plannedPath, robotPose, activeDestinationLabel]);

  const currentNavLegKey = useMemo(
    () =>
      buildNavigationLegKey({
        activeJobId,
        selectedJobStepId,
        selectedStepType,
        planEndpointId,
        planEndpointName,
        plannedPath,
      }),
    [
      activeJobId,
      selectedJobStepId,
      selectedStepType,
      planEndpointId,
      planEndpointName,
      plannedPath,
    ],
  );

  const isJobMoveStep =
    typeof selectedStepType === 'string' && selectedStepType.trim().toUpperCase() === 'MOVE';
  const arrivalSignal = isJobMoveStep
    ? backendGuidance?.state === 'ARRIVED'
    : guidance?.state === 'ARRIVED';

  const hasArrivedAtDestination = Boolean(
    (currentNavLegKey && arrivedLegKey === currentNavLegKey) || arrivalSignal,
  );

  useEffect(() => {
    if (!arrivalSignal) {
      return;
    }
    const latchKey = currentNavLegKey ?? '__ARRIVED__';
    if (arrivedLegKeyRef.current !== latchKey) {
      arrivedLegKeyRef.current = latchKey;
      setArrivedLegKey(latchKey);
    }
    guidanceReqSeqRef.current += 1;
    setLiveNavPlan(null);
    setPlanEndpointId(null);
    setPlanEndpointName(null);
    setBackendGuidance(null);
  }, [arrivalSignal, currentNavLegKey]);

  const isNavigationActive = isNavigationGuidanceActive({
    hasPlannedPath: Boolean(plannedPath),
    guidance,
    selectedStepType,
    selectedStepCode,
    robotStatus,
    hasArrivedAtDestination,
  });

  useEffect(() => {
    if (wasNavigatingRef.current && !isNavigationActive) {
      setManualMapInIdle(false);
    }
    wasNavigatingRef.current = isNavigationActive;
  }, [isNavigationActive]);

  // Voice sync over existing APIs: start-to-start cadence, one flight, parallel reads.
  useEffect(() => {
    if (!isFocused || !isAppActive || !watchedRobotId || isNavigationActive || activeAuthOverlay !== null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let failures = 0;
    const same = (a: ActiveVoiceInteractionSummary | null, b: ActiveVoiceInteractionSummary | null) =>
      a === b || JSON.stringify(a) === JSON.stringify(b);
    voiceCaptionStateRef.current.bindRobot(watchedRobotId);
    const apply = (candidate: ActiveVoiceInteractionSummary | null) => {
      if (cancelled || !mountedRef.current) return;
      const current = activeVoiceRef.current;
      const voice = voiceCaptionStateRef.current.update(candidate, Date.now());
      if (!same(current, voice)) {
        activeVoiceRef.current = voice;
        setActiveVoice(voice);
        setFaceClockNowMs(getServerNowMs());
      }
      if (voice?.status === 'ACTIVE' && manualMapInIdleRef.current && !isSosReturnMapStep(selectedStepCode)) {
        setManualMapInIdle(false);
      }
    };
    const poll = async () => {
      if (cancelled) return;
      const started = Date.now();
      const stepUpper = selectedStepType?.trim().toUpperCase();
      const expectsJobSpeech = stepUpper === 'INTERACT' && Boolean(activeJobId);
      let canShowConversation = !expectsJobSpeech;
      let latestConversation: ActiveVoiceInteractionSummary | null = null;
      const onConversation = (voice: ActiveVoiceInteractionSummary) => {
        latestConversation = voice;
        if (canShowConversation) apply(voice);
      };
      controller = new AbortController();
      const deadline = setTimeout(() => controller?.abort(), 2_500);
      try {
        const hint = activeVoiceRef.current;
        const voicePromise = robotMapService.loadActiveVoiceInteraction(watchedRobotId, {
          includeRecentCompletedMs: 5_500, signal: controller.signal, throwOnError: true,
          commandHint: expectsJobSpeech ? null : hint,
          onUpdate: onConversation,
        });
        const jobPromise = stepUpper === 'INTERACT' && activeJobId
          ? robotMapService.loadActiveJobInteractSpeech({
              jobId: activeJobId, selectedJobStepId, selectedStepCode,
              robotId: watchedRobotId, signal: controller.signal, throwOnError: true,
            }) : Promise.resolve(null);
        // Job speech owns the caption while an INTERACT announcement is pending or present.
        const [jobResult, conversationResult] = await Promise.allSettled([
          jobPromise.then((voice) => {
            if (voice) apply(voice);
            else if (expectsJobSpeech) {
              canShowConversation = true;
              if (latestConversation) apply(latestConversation);
            }
          }),
          voicePromise,
        ]);
        if (cancelled) return;
        if (canShowConversation && conversationResult.status === 'fulfilled' && !conversationResult.value) {
          apply(null);
        }
        if (jobResult.status === 'rejected' || conversationResult.status === 'rejected') {
          throw new Error('Voice poll incomplete');
        }
        failures = 0;
      } catch {
        // Preserve the last caption on transient failure; never flash the default greeting.
        failures += 1;
      } finally { clearTimeout(deadline); }
      if (cancelled) return;
      const active = activeVoiceRef.current !== null || stepUpper === 'INTERACT';
      const cadence = failures ? Math.min(5_000, 500 * 2 ** Math.min(failures, 3))
        : active ? 250 : manualMapInIdleRef.current ? 1_500 : 400;
      timer = setTimeout(() => { void poll(); }, Math.max(50, cadence - (Date.now() - started)));
    };
    void poll();
    return () => { cancelled = true; if (timer) clearTimeout(timer); controller?.abort(); };
  }, [activeAuthOverlay, activeJobId, isAppActive, isFocused, isNavigationActive, selectedJobStepId, selectedStepCode, selectedStepType, watchedRobotId]);

  // One expiry timer, rather than re-rendering the entire hub every 100/500ms.
  // Playback completion supplied by the existing API takes effect on receipt.
  useEffect(() => {
    if (!activeVoice || isNavigationActive || !isAppActive || !isFocused) return;
    const now = getServerNowMs();
    setFaceClockNowMs(now);
    if (activeVoice.speechPlaybackCompleted || !activeVoice.lastCommandAt || !activeVoice.lastAnswerText) return;
    const started = Date.parse(activeVoice.lastCommandAt);
    if (!Number.isFinite(started) || started > now + 5_000) return;
    const expires = started + computeVoiceSpeakingWindowMs(activeVoice.lastAnswerText);
    if (expires <= now) return;
    const timer = setTimeout(() => setFaceClockNowMs(getServerNowMs()), expires - now + 1);
    return () => clearTimeout(timer);
  }, [activeVoice, isNavigationActive, isAppActive, isFocused]);

  // Xóa chỉ dẫn tại chỗ nếu robot bắt đầu chạy dẫn đường thật (MOVE / Nav2)
  useEffect(() => {
    if (isNavigationActive && voiceDirectionsRef.current !== null) {
      voiceDirectionsRetainedRef.current = false;
      setVoiceDirectionsRetainedOnEmpty(false);
      voiceDirectionsAnchorCommandIdRef.current = null;
      voiceDirectionsRef.current = null;
      setVoiceDirections(null);
      setDismissedVoiceRouteKey(null);
    }
  }, [isNavigationActive]);

  // Đồng bộ tuyến chỉ đường đi bộ tại chỗ qua GET /api/v1/pi/voice/directions/current
  useEffect(() => {
    if (
      !connectionReady ||
      !isMapLoaded ||
      !isFocused ||
      !isAppActive ||
      isNavigationActive ||
      activeAuthOverlay !== null
    ) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let failures = 0;

    const pollDirections = async () => {
      if (cancelled) return;
      const started = Date.now();
      controller = new AbortController();
      const deadline = setTimeout(() => controller?.abort(), 2_500);
      try {
        const next = await robotApiService.getCurrentVoiceDirections({
          signal: controller.signal,
          throwOnError: true,
        });
        if (cancelled || !mountedRef.current) return;
        const prev = voiceDirectionsRef.current;
        if (next !== null) {
          if (voiceDirectionsRetainedRef.current) {
            voiceDirectionsRetainedRef.current = false;
            setVoiceDirectionsRetainedOnEmpty(false);
          }
          if (next.routeKey !== prev?.routeKey) {
            voiceDirectionsAnchorCommandIdRef.current =
              activeVoiceRef.current?.latestCommandId ?? null;
            setDismissedVoiceRouteKey(null);
          }
          const unchanged =
            prev === next ||
            (prev !== null &&
              prev.routeKey === next.routeKey &&
              JSON.stringify(prev) === JSON.stringify(next));
          if (!unchanged) {
            voiceDirectionsRef.current = next;
            setVoiceDirections(next);
          }
        } else if (prev !== null) {
          const shouldRetain = canRetainVoiceDirectionsOnEmpty({
            route: prev,
            activeVoice: activeVoiceRef.current,
            anchorCommandId: voiceDirectionsAnchorCommandIdRef.current,
            robotStatus: activeNavStepRef.current.robotStatus,
            activeJobId: activeNavStepRef.current.activeJobId,
            activeMapId: activeMapIdRef.current,
            isNavigationActive: false,
            dismissedRouteKey: dismissedVoiceRouteKeyRef.current,
          });
          if (shouldRetain) {
            if (!voiceDirectionsRetainedRef.current) {
              voiceDirectionsRetainedRef.current = true;
              setVoiceDirectionsRetainedOnEmpty(true);
            }
          } else {
            voiceDirectionsRetainedRef.current = false;
            setVoiceDirectionsRetainedOnEmpty(false);
            voiceDirectionsAnchorCommandIdRef.current = null;
            setDismissedVoiceRouteKey(null);
            voiceDirectionsRef.current = null;
            setVoiceDirections(null);
          }
        } else if (voiceDirectionsRetainedRef.current) {
          voiceDirectionsRetainedRef.current = false;
          setVoiceDirectionsRetainedOnEmpty(false);
        }
        failures = 0;
      } catch {
        failures += 1;
      } finally {
        clearTimeout(deadline);
      }
      if (cancelled) return;

      const endpointStatus = robotApiService.getLastVoiceDirectionsEndpointStatus();
      const cadence =
        endpointStatus === 'not_found'
          ? 15_000
          : failures > 0
            ? Math.min(6_000, 600 * 2 ** Math.min(failures, 3))
            : activeVoiceRef.current !== null || voiceDirectionsRef.current !== null
              ? 750
              : 3_000;
      timer = setTimeout(() => {
        void pollDirections();
      }, Math.max(50, cadence - (Date.now() - started)));
    };

    void pollDirections();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      controller?.abort();
    };
  }, [activeAuthOverlay, connectionReady, isAppActive, isFocused, isMapLoaded, isNavigationActive]);

  useEffect(() => {
    if (!voiceDirectionsRetainedOnEmpty || !voiceDirections) return;
    const stillValid = canRetainVoiceDirectionsOnEmpty({
      route: voiceDirections,
      activeVoice,
      anchorCommandId: voiceDirectionsAnchorCommandIdRef.current,
      robotStatus,
      activeJobId,
      activeMapId: activeMap.mapId,
      isNavigationActive,
      dismissedRouteKey: dismissedVoiceRouteKey,
    });
    if (!stillValid) {
      voiceDirectionsRetainedRef.current = false;
      setVoiceDirectionsRetainedOnEmpty(false);
      voiceDirectionsAnchorCommandIdRef.current = null;
      voiceDirectionsRef.current = null;
      setVoiceDirections(null);
    }
  }, [
    activeJobId,
    activeMap.mapId,
    activeVoice,
    dismissedVoiceRouteKey,
    isNavigationActive,
    robotStatus,
    voiceDirections,
    voiceDirectionsRetainedOnEmpty,
  ]);

  useEffect(() => {
    if (!voiceDirections?.expiresAt || isNavigationActive || !isAppActive || !isFocused) return;
    const now = getServerNowMs();
    const expires = Date.parse(voiceDirections.expiresAt);
    if (!Number.isFinite(expires) || expires <= now) {
      setFaceClockNowMs(now);
      return;
    }
    const timer = setTimeout(() => setFaceClockNowMs(getServerNowMs()), expires - now + 1);
    return () => clearTimeout(timer);
  }, [isAppActive, isFocused, isNavigationActive, voiceDirections?.expiresAt]);

  const activeVoiceDirections = useMemo(() => {
    if (!voiceDirections) return null;
    if (dismissedVoiceRouteKey && voiceDirections.routeKey === dismissedVoiceRouteKey) {
      return null;
    }
    if (voiceDirections.expiresAt) {
      const expMs = Date.parse(voiceDirections.expiresAt);
      if (Number.isFinite(expMs) && expMs <= faceClockNowMs) {
        return null;
      }
    }
    return voiceDirections;
  }, [dismissedVoiceRouteKey, faceClockNowMs, voiceDirections]);

  useEffect(() => {
    const targetMapId = activeVoiceDirections?.mapId;
    if (
      !targetMapId ||
      !isMapLoaded ||
      !isFocused ||
      !isAppActive ||
      isNavigationActive ||
      targetMapId.toLowerCase() === activeMap.mapId.toLowerCase()
    ) {
      return;
    }
    const now = Date.now();
    const recentlyAttemptedSame =
      mapReloadAttemptRef.current &&
      mapReloadAttemptRef.current.mapId === targetMapId &&
      now - mapReloadAttemptRef.current.at < 15_000;
    if (mapReloadInFlightRef.current || recentlyAttemptedSame) {
      return;
    }
    mapReloadInFlightRef.current = true;
    mapReloadAttemptRef.current = { mapId: targetMapId, at: now };
    void robotMapService
      .loadMapPackage(targetMapId)
      .then((pkg) => {
        if (!mountedRef.current || pkg.activeMap.mapId.toLowerCase() !== targetMapId.toLowerCase()) {
          return;
        }
        applyMapPackageToState(pkg);
      })
      .catch(() => {})
      .finally(() => {
        mapReloadInFlightRef.current = false;
      });
  }, [
    activeMap.mapId,
    activeVoiceDirections?.mapId,
    applyMapPackageToState,
    isAppActive,
    isFocused,
    isMapLoaded,
    isNavigationActive,
  ]);

  const voiceDirectionsMatchesMap =
    !activeVoiceDirections?.mapId ||
    activeVoiceDirections.mapId.toLowerCase() === activeMap.mapId.toLowerCase();

  const voiceDestinationEndpoint = useMemo(() => {
    if (!activeVoiceDirections) return undefined;
    const epId = activeVoiceDirections.endpointId?.toLowerCase();
    const epCode = activeVoiceDirections.endpointCode?.toLowerCase();
    const destLabel = activeVoiceDirections.destinationLabel.toLowerCase();
    return mapEndpoints.find(
      (ep) =>
        (epId &&
          ((ep.endpointId || '').toLowerCase() === epId ||
            (ep.endpointCode || '').toLowerCase() === epId)) ||
        (epCode && (ep.endpointCode || '').toLowerCase() === epCode) ||
        (ep.endpointName || '').toLowerCase() === destLabel,
    );
  }, [activeVoiceDirections, mapEndpoints]);

  const voicePlannedPath: MapPlanPoint[] | null = useMemo(() => {
    if (
      !activeVoiceDirections ||
      !voiceDirectionsMatchesMap ||
      !activeVoiceDirections.pathPoints ||
      activeVoiceDirections.pathPoints.length < 2
    ) {
      return null;
    }
    return activeVoiceDirections.pathPoints;
  }, [activeVoiceDirections, voiceDirectionsMatchesMap]);

  const voiceGuidance: NavigationGuidanceResult | null = useMemo(() => {
    if (!activeVoiceDirections || !voiceDirectionsMatchesMap) {
      return null;
    }
    const firstStep = activeVoiceDirections.steps[0];
    if (firstStep) {
      const distSuffix =
        activeVoiceDirections.totalDistanceM !== null
          ? ` · ~${formatDistance(Math.round(activeVoiceDirections.totalDistanceM * 100), true)}`
          : '';
      return {
        state: 'TRACKING',
        direction: firstStep.direction === 'ARRIVED' ? 'STRAIGHT' : firstStep.direction,
        primaryText: firstStep.text,
        secondaryText: `${activeVoiceDirections.destinationLabel}${distSuffix}`,
        speechText: activeVoiceDirections.spokenAnswer ?? undefined,
      };
    }
    if (voicePlannedPath) {
      return computeGuidance({
        planPoints: voicePlannedPath,
        robotPose,
        destinationName: activeVoiceDirections.destinationLabel,
        speedMps: 0.8,
        preferCm: false,
      });
    }
    if (activeVoiceDirections.spokenAnswer) {
      return {
        state: 'TRACKING',
        direction: 'STRAIGHT',
        primaryText: activeVoiceDirections.destinationLabel,
        secondaryText: 'Hướng dẫn chỉ đường tại chỗ',
        speechText: activeVoiceDirections.spokenAnswer,
      };
    }
    return null;
  }, [activeVoiceDirections, robotPose, voiceDirectionsMatchesMap, voicePlannedPath]);

  const displayMode = resolveRobotDisplayMode({
    hasAuthOverlay: activeAuthOverlay !== null,
    hasPlannedPath: Boolean(plannedPath),
    guidance,
    selectedStepType,
    selectedStepCode,
    activeJobId,
    selectedJobStepId,
    robotStatus,
    hasArrivedAtDestination,
    hasVoiceDirections: Boolean(activeVoiceDirections),
    activeVoice,
    manualMapPreference: manualMapInIdle,
  });

  const faceExpression = resolveRobotFaceExpression(activeVoice, faceClockNowMs);
  const openMapFromFace = useCallback(() => setManualMapInIdle(true), []);

  const handleCloseVoiceDirections = useCallback(() => {
    const current = activeVoiceDirections;
    if (current) {
      setDismissedVoiceRouteKey(current.routeKey);
    }
    setManualMapInIdle(false);
    voiceDirectionsRetainedRef.current = false;
    setVoiceDirectionsRetainedOnEmpty(false);
    voiceDirectionsAnchorCommandIdRef.current = null;
    const targetInteractionId =
      current?.interactionId ?? activeVoiceRef.current?.voiceInteractionId ?? null;
    voiceDirectionsRef.current = null;
    setVoiceDirections(null);
    if (targetInteractionId && !clearingVoiceDirectionsRef.current) {
      clearingVoiceDirectionsRef.current = true;
      void robotApiService.clearVoiceDirections(targetInteractionId).finally(() => {
        clearingVoiceDirectionsRef.current = false;
      });
    }
  }, [activeVoiceDirections]);

  // Nút SOS hình tròn nổi (kéo thả tự do trên màn hình)
  const handleEmergencySos = useCallback(() => {
    if (requestConnection) {
      requestConnection();
      return;
    }
    const meta = snapshotMetaRef.current;
    const sosLocation = resolveSosLocationFromRuntime({
      robotPose,
      isPoseLive,
      activeMapId: activeMap?.mapId,
      robotCurrentMapId: meta.robotCurrentMapId,
      sessionMapId: meta.sessionMapId,
      mapAssetHash: meta.mapAssetHash,
      sessionMapAssetHash: meta.sessionMapAssetHash,
      observedAt: meta.observedAt,
    });

    console.log('[SOS] Tap nút CẤP CỨU SOS -> mở Emergency', {
      timestamp: new Date().toISOString(),
      baseUrl: apiClient.getBaseUrl(),
      robotId: apiClient.getRobotId() || meta.robotId,
      activeMapId: activeMap?.mapId ?? null,
      robotCurrentMapId: meta.robotCurrentMapId,
      sessionMapId: meta.sessionMapId,
      poseMapId: robotPose?.mapId ?? null,
      hasValidPose: sosLocation.hasValidPose,
      reason: sosLocation.reason,
      poseAgeMs: sosLocation.poseAgeMs,
      xM: sosLocation.xM ?? null,
      yM: sosLocation.yM ?? null,
    });

    navigation.navigate('Emergency', {
      mapId: sosLocation.mapId,
      xM: sosLocation.xM,
      yM: sosLocation.yM,
    });
  }, [activeMap?.mapId, isPoseLive, navigation, requestConnection, robotPose]);

  const handleAuthCompleteOrDismiss = useCallback(
    (
      stepId: string | null,
      reasonOrSession?: string | null,
      maybeSessionKey?: string | null,
    ) => {
      if (stepId) {
        handledAuthStepIdsRef.current.add(stepId);
      }
      const sessionKey = maybeSessionKey ?? reasonOrSession;
      if (
        typeof sessionKey === 'string' &&
        sessionKey.includes(':')
      ) {
        handledAuthSessionKeysRef.current.add(sessionKey);
      }
      if (reasonOrSession === 'expired') {
        setManualMapInIdle(true);
        arrivedLegKeyRef.current = null;
        setArrivedLegKey(null);
        secondaryFetchedAtRef.current.guidanceAt = 0;
      }
      activeAuthOverlayRef.current = null;
      setActiveAuthOverlay(null);
      if (reasonOrSession === 'expired') {
        streamControllerRef.current?.refreshSnapshotNow('auth_expired_return_to_map');
      }
    },
    [],
  );

  const hasActiveRoute = isNavigationActive;

  const padTop = Math.max(insets.top, spacing.xs + 2);
  const padBottom = Math.max(insets.bottom, spacing.xs + 2);
  const padLeft = Math.max(insets.left, spacing.md);
  const padRight = Math.max(insets.right, spacing.md);

  return (
    <View
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        if (width > 0 && height > 0) {
          setRootBounds((prev) =>
            prev.width === width && prev.height === height ? prev : { width, height }
          );
        }
      }}
      style={[
        styles.landscapeRoot,
        {
          paddingTop: padTop,
          paddingBottom: padBottom,
          paddingLeft: padLeft,
          paddingRight: padRight,
        },
      ]}
    >
      {/* ======================================================== */}
      {/* CỘT TRÁI: BẢN ĐỒ BỆNH VIỆN & VỊ TRÍ ROBOT AMR              */}
      {/* ======================================================== */}
      <View style={styles.landscapeMapColumn}>
        <View style={styles.mapCard}>
          <BackendHospitalMap
            interactive={false}
            skipImageFetch={!isMapLoaded}
            map={activeMap}
            metadata={mapMetadata}
            endpoints={endpoints}
            zones={zones}
            presentation={presentationDoc}
            token={authToken}
            selectedEndpointId={
              hasActiveRoute
                ? planEndpointId
                : voiceDirectionsMatchesMap
                  ? activeVoiceDirections?.endpointId ??
                    voiceDestinationEndpoint?.endpointId ??
                    activeVoiceDirections?.endpointCode ??
                    null
                  : null
            }
            highlightedRoomKey={
              !hasActiveRoute && activeVoiceDirections && voiceDirectionsMatchesMap
                ? activeVoiceDirections.roomId ??
                  activeVoiceDirections.endpointCode ??
                  activeVoiceDirections.destinationLabel
                : null
            }
            robotBatteryPercent={robotBatteryPercent}
            robotPose={robotPose}
            isPoseLive={isPoseLive}
            poseEpoch={poseEpoch}
            plannedPath={hasActiveRoute ? plannedPath : voicePlannedPath}
            guidance={hasActiveRoute ? guidance : voiceGuidance}
          />
        </View>
      </View>

      {/* ======================================================== */}
      {/* CỘT PHẢI: THÔNG TIN CHỈ ĐƯỜNG HOẶC TRẠNG THÁI BẢN ĐỒ     */}
      {/* ======================================================== */}
      <View style={styles.landscapeControlColumn}>
        <ScrollView
          style={styles.infoScroll}
          contentContainerStyle={styles.infoScrollContent}
          showsVerticalScrollIndicator={false}
        >
          {sosNoticeBanner ? (
            <View style={styles.sosReturnBanner} testID="sos-return-notice-banner">
              <Ionicons name="information-circle" size={20} color="#B45309" />
              <View style={{ flex: 1, gap: 2 }}>
                <AppText style={styles.sosReturnTitle}>{sosNoticeBanner}</AppText>
                <AppText variant="caption" style={styles.sosReturnSub}>
                  Tín hiệu SOS vẫn đang được lưu trên hệ thống trực điều dưỡng.
                </AppText>
              </View>
              <Pressable
                onPress={() => setSosNoticeBanner(null)}
                accessibilityRole="button"
                accessibilityLabel="Đóng thông báo SOS"
                hitSlop={8}
                style={styles.sosReturnDismissBtn}
              >
                <Ionicons name="close" size={16} color="#92400E" />
              </Pressable>
            </View>
          ) : null}

          <View style={styles.infoCard}>
            <View style={styles.cardHeaderBlock}>
              <View style={styles.cardHeaderTitleRow}>
                <View style={styles.sectionIconSquare}>
                  <Ionicons
                    name={
                      hasActiveRoute
                        ? 'navigate'
                        : activeVoiceDirections
                          ? 'walk-outline'
                          : 'business-outline'
                    }
                    size={15}
                    color={colors.textInverse}
                  />
                </View>
                <AppText
                  variant="caption"
                  style={styles.cardHeaderTitle}
                  numberOfLines={1}
                >
                  {hasActiveRoute
                    ? 'DẪN ĐƯỜNG BỆNH VIỆN'
                    : activeVoiceDirections
                      ? 'CHỈ ĐƯỜNG TẠI CHỖ'
                      : 'BẢN ĐỒ BỆNH VIỆN'}
                </AppText>
              </View>

              <View style={styles.cardHeaderActionsRow}>
                <View
                  style={[
                    styles.connBadge,
                    mqttConnected ? styles.connBadgeOnline : styles.connBadgeOffline,
                  ]}
                >
                  <View
                    style={[
                      styles.connBadgeDot,
                      { backgroundColor: mqttConnected ? '#10B981' : '#F59E0B' },
                    ]}
                  />
                  <AppText
                    style={[
                      styles.connBadgeText,
                      { color: mqttConnected ? '#065F46' : '#92400E' },
                    ]}
                  >
                    {mqttConnected ? 'Trực tuyến' : 'Chờ kết nối'}
                  </AppText>
                </View>
                {!isNavigationActive ? (
                  activeVoiceDirections ? (
                    <Pressable
                      onPress={handleCloseVoiceDirections}
                      testID="voice-directions-close-btn"
                      accessibilityRole="button"
                      accessibilityLabel="Đóng chỉ đường tại chỗ và quay lại mặt robot"
                      style={({ pressed }) => [
                        styles.faceToggleBtn,
                        pressed && { opacity: 0.85 },
                      ]}
                    >
                      <Ionicons name="close-circle-outline" size={14} color={colors.textInverse} />
                      <AppText style={styles.faceToggleBtnText}>Đóng chỉ đường</AppText>
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={() => setManualMapInIdle(false)}
                      testID="idle-map-show-face-btn"
                      accessibilityRole="button"
                      accessibilityLabel="Quay lại giao diện khuôn mặt robot"
                      style={({ pressed }) => [
                        styles.faceToggleBtn,
                        pressed && { opacity: 0.85 },
                      ]}
                    >
                      <Ionicons name="happy-outline" size={14} color={colors.textInverse} />
                      <AppText style={styles.faceToggleBtnText}>Mặt robot</AppText>
                    </Pressable>
                  )
                ) : null}
              </View>
            </View>

            {hasActiveRoute ? (
              <View style={styles.routeActiveBox}>
                <View style={styles.roomDetailBox}>
                  {activeDestinationEndpoint?.endpointCode ? (
                    <View style={styles.roomCodePill}>
                      <AppText style={styles.roomCodePillText}>
                        {activeDestinationEndpoint.endpointCode}
                      </AppText>
                    </View>
                  ) : null}
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText style={styles.destMiniCaption}>ĐIỂM ĐẾN HIỆN TẠI</AppText>
                    <AppText variant="heading" style={styles.roomNameText} numberOfLines={2}>
                      {activeDestinationLabel}
                    </AppText>
                  </View>
                </View>

                {guidance ? (
                  <View style={styles.guidancePreviewBox}>
                    <View style={styles.guidanceDirectionRow}>
                      <View style={styles.guidanceSymbolBadge}>
                        <AppText style={styles.guidanceSymbolText}>
                          {guidance.state === 'ARRIVED'
                            ? '✓'
                            : guidanceSymbol(guidance.direction)}
                        </AppText>
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <AppText style={styles.guidancePrimaryText}>
                          {guidance.primaryText}
                        </AppText>
                        {guidance.secondaryText ? (
                          <AppText variant="caption" style={styles.guidanceSecondaryText}>
                            {guidance.secondaryText}
                          </AppText>
                        ) : null}
                        {guidance.speechText ? (
                          <View style={styles.speechCueBadge}>
                            <Ionicons name="volume-high-outline" size={14} color="#0369A1" />
                            <AppText variant="caption" style={styles.speechCueText}>
                              {guidance.speechText}
                            </AppText>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={styles.guidancePreviewBox} testID="route-planning-notice">
                    <View style={styles.guidanceDirectionRow}>
                      <View style={styles.guidanceSymbolBadge}>
                        <Ionicons name="navigate-outline" size={22} color="#FFFFFF" />
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <AppText style={styles.guidancePrimaryText}>
                          Đang lập lộ trình dẫn đường...
                        </AppText>
                        <AppText variant="caption" style={styles.guidanceSecondaryText}>
                          Robot đang tính đường đi tới {activeDestinationLabel}
                        </AppText>
                      </View>
                    </View>
                  </View>
                )}
              </View>
            ) : activeVoiceDirections ? (
              <View style={styles.routeActiveBox} testID="voice-directions-panel">
                <View style={styles.roomDetailBox}>
                  {activeVoiceDirections.endpointCode ?? voiceDestinationEndpoint?.endpointCode ? (
                    <View style={styles.roomCodePill}>
                      <AppText style={styles.roomCodePillText}>
                        {activeVoiceDirections.endpointCode ?? voiceDestinationEndpoint?.endpointCode}
                      </AppText>
                    </View>
                  ) : null}
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText style={styles.destMiniCaption}>
                      ĐIỂM ĐẾN HƯỚNG DẪN
                      {activeVoiceDirections.totalDistanceM !== null
                        ? ` · ~${formatDistance(Math.round(activeVoiceDirections.totalDistanceM * 100), true)}`
                        : ''}
                    </AppText>
                    <AppText variant="heading" style={styles.roomNameText} numberOfLines={2}>
                      {activeVoiceDirections.destinationLabel}
                    </AppText>
                    {activeVoiceDirections.staffName ? (
                      <AppText variant="caption" style={styles.voiceDirectionStaffMeta} numberOfLines={1}>
                        Phụ trách: {activeVoiceDirections.staffName}
                      </AppText>
                    ) : null}
                  </View>
                </View>

                {activeVoiceDirections.spokenAnswer ? (
                  <View style={styles.guidancePreviewBox}>
                    <View style={styles.voiceAnswerRow}>
                      <Ionicons name="volume-high-outline" size={18} color="#0369A1" style={{ marginTop: 2 }} />
                      <AppText style={styles.voiceAnswerText}>
                        {activeVoiceDirections.spokenAnswer}
                      </AppText>
                    </View>
                  </View>
                ) : null}

                {activeVoiceDirections.steps.length > 0 ? (
                  <View style={styles.voiceStepsCard}>
                    <AppText style={styles.voiceStepsTitle}>CÁC BƯỚC DI CHUYỂN</AppText>
                    <View style={styles.voiceStepsList}>
                      {activeVoiceDirections.steps.map((step, idx) => (
                        <View
                          key={`${step.stepIndex}-${idx}`}
                          style={[
                            styles.voiceStepRow,
                            idx > 0 && styles.voiceStepRowBorder,
                          ]}
                        >
                          <View style={styles.voiceStepBadge}>
                            <AppText style={styles.voiceStepSymbol}>
                              {step.direction === 'ARRIVED' ? '✓' : guidanceSymbol(step.direction)}
                            </AppText>
                          </View>
                          <View style={{ flex: 1, gap: 2 }}>
                            <AppText style={styles.voiceStepText}>{step.text}</AppText>
                            {step.distanceM !== null ? (
                              <AppText variant="caption" style={styles.voiceStepDistance}>
                                Khoảng {formatDistance(Math.round(step.distanceM * 100), true)}
                              </AppText>
                            ) : null}
                          </View>
                        </View>
                      ))}
                    </View>
                  </View>
                ) : null}
              </View>
            ) : (
              <View style={styles.idleSidebarContent}>
                <View style={styles.robotStatusCard}>
                  <View style={styles.robotFloorMeta}>
                    <Ionicons name="layers-outline" size={15} color={colors.heroSurface} />
                    <AppText style={styles.robotFloorTitle} numberOfLines={1}>
                      {activeMap.mapName || 'Bản đồ bệnh viện'}
                    </AppText>
                  </View>
                  <View style={styles.robotStatusBottomRow}>
                    <View
                      style={[
                        styles.poseBadge,
                        isPoseLive ? styles.poseBadgeLive : styles.poseBadgeWait,
                      ]}
                    >
                      <AppText
                        style={[
                          styles.poseBadgeText,
                          { color: isPoseLive ? '#047857' : '#92400E' },
                        ]}
                      >
                        {isPoseLive ? 'Đã định vị' : 'Chờ vị trí'}
                      </AppText>
                    </View>
                    <AppText
                      variant="caption"
                      style={styles.robotCoordsCaption}
                      numberOfLines={1}
                    >
                      {robotPose
                        ? `X ${robotPose.xM.toFixed(2)}m · Y ${robotPose.yM.toFixed(2)}m`
                        : 'Đang đồng bộ vị trí...'}
                    </AppText>
                  </View>
                </View>

                <View style={styles.idleRouteNotice}>
                  <Ionicons name="eye-outline" size={20} color={colors.textSecondary} />
                  <View style={{ flex: 1, gap: 4 }}>
                    <AppText style={styles.idleNoticeTitle}>Chưa có lộ trình chỉ đường</AppText>
                    <AppText variant="caption" style={styles.idleNoticeSub}>
                      Bản đồ đang hiển thị vị trí robot theo thời gian thực. Khi nhận nhiệm vụ dẫn đường hoặc giao hàng, lộ trình chỉ dẫn sẽ tự động hiện tại đây.
                    </AppText>
                  </View>
                </View>
              </View>
            )}
          </View>
        </ScrollView>
      </View>

      {/* Khuôn mặt robot khi giao tiếp cơ bản / nhàn rỗi (ẩn tự động khi có lộ trình chỉ đường hoặc xác thực) */}
      {displayMode === 'robot_face' ? (
        <View
          style={[
            styles.robotFaceOverlayContainer,
            {
              paddingTop: padTop,
              paddingBottom: padBottom,
              paddingLeft: padLeft,
              paddingRight: padRight,
            },
          ]}
        >
          <RobotFaceView
            expression={faceExpression}
            activeVoice={activeVoice}
            mqttConnected={mqttConnected}
            batteryPercent={robotBatteryPercent}
            allowOpenMap={
              activeVoice === null &&
              (selectedStepType?.trim().toUpperCase() ?? null) !== 'INTERACT'
            }
            onOpenMap={openMapFromFace}
            onRequestConnection={requestConnection}
          />
        </View>
      ) : null}

      {/* Lớp phủ xác thực QR / Camera Khuôn mặt (giữ nguyên map mounted bên dưới) */}
      {activeAuthOverlay && !isDeliverySosStep(selectedStepCode) ? (
        <View
          style={[
            styles.authOverlayContainer,
            {
              paddingTop: padTop,
              paddingBottom: padBottom,
              paddingLeft: padLeft,
              paddingRight: padRight,
            },
          ]}
        >
          {activeAuthOverlay.method === 'FACE_VERIFICATION' ? (
            <FaceVerificationScreen
              key={`FACE:${activeAuthOverlay.jobId}:${activeAuthOverlay.authJobStepId ?? ''}`}
              jobId={activeAuthOverlay.jobId}
              authJobStepId={activeAuthOverlay.authJobStepId}
              sessionId={activeAuthOverlay.sessionId}
              robotId={
                activeAuthOverlay.robotId ??
                snapshotMetaRef.current.robotId ??
                apiClient.getRobotId()
              }
              stepCode={activeAuthOverlay.stepCode}
              purpose={activeAuthOverlay.purpose}
              expiresAt={activeAuthOverlay.expiresAt}
              startedAt={activeAuthOverlay.startedAt}
              requestCode={activeAuthOverlay.requestCode}
              serviceRequestId={activeAuthOverlay.serviceRequestId}
              expectedAccountId={activeAuthOverlay.expectedAccountId}
              expectedPersonName={activeAuthOverlay.expectedPersonName}
              pickupLocationLabel={activeAuthOverlay.pickupLocationLabel}
              deliveryLocationLabel={activeAuthOverlay.deliveryLocationLabel}
              robotBatteryPercent={robotBatteryPercent}
              active={isFocused && isAppActive}
              onSuccessComplete={handleAuthCompleteOrDismiss}
              onDismiss={handleAuthCompleteOrDismiss}
            />
          ) : (
            <QrStaffCameraOverlay
              key={`QR:${activeAuthOverlay.jobId}:${activeAuthOverlay.authJobStepId ?? ''}:${activeAuthOverlay.purpose ?? ''}`}
              jobId={activeAuthOverlay.jobId}
              authJobStepId={activeAuthOverlay.authJobStepId}
              robotId={
                activeAuthOverlay.robotId ??
                snapshotMetaRef.current.robotId ??
                apiClient.getRobotId()
              }
              stepCode={activeAuthOverlay.stepCode}
              purpose={activeAuthOverlay.purpose}
              expiresAt={activeAuthOverlay.expiresAt}
              robotBatteryPercent={robotBatteryPercent}
              active={isFocused && isAppActive}
              onSuccessComplete={handleAuthCompleteOrDismiss}
              onDismiss={handleAuthCompleteOrDismiss}
            />
          )}
        </View>
      ) : null}

      {isFocused && isAppActive && watchedRobotId && <DeliverySosBanner key={watchedRobotId}
        robotId={watchedRobotId} jobId={activeJobId} step={selectedStepCode} top={padTop} />}

      {/* Nút SOS hình tròn nổi, có thể kéo di chuyển tự do trên màn hình tablet */}
      <DraggableSosButton
        onPress={handleEmergencySos}
        boundsWidth={rootBounds.width}
        boundsHeight={rootBounds.height}
        insetTop={padTop}
        insetBottom={padBottom}
        insetLeft={padLeft}
        insetRight={padRight}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  landscapeRoot: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: colors.background,
    position: 'relative',
  },
  robotFaceOverlayContainer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.background,
    zIndex: 50,
    elevation: 4,
  },
  authOverlayContainer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.background,
    zIndex: 100,
    elevation: 6,
  },
  landscapeMapColumn: {
    flex: 2.75,
    height: '100%',
    paddingRight: spacing.sm + 2,
    justifyContent: 'flex-start',
  },
  mapCard: {
    flex: 1,
    borderRadius: radii.xl,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  landscapeControlColumn: {
    flex: 1,
    height: '100%',
  },
  infoScroll: {
    flex: 1,
  },
  infoScrollContent: {
    flexGrow: 1,
    gap: spacing.sm,
    paddingBottom: 96,
  },
  sosReturnBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: '#FFFBEB',
    borderColor: '#FDE68A',
    borderWidth: 1,
    borderRadius: radii.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  sosReturnTitle: {
    color: '#92400E',
    fontSize: 13,
    fontWeight: '700',
  },
  sosReturnSub: {
    color: '#B45309',
    fontSize: 11.5,
    lineHeight: 16,
  },
  sosReturnDismissBtn: {
    padding: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
  },
  infoCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    padding: spacing.md,
    borderColor: colors.border,
    borderWidth: 1,
    gap: spacing.sm + 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 1,
  },
  cardHeaderBlock: {
    gap: 8,
  },
  cardHeaderTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
  },
  cardHeaderActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionIconSquare: {
    width: 26,
    height: 26,
    borderRadius: radii.xs,
    backgroundColor: colors.heroSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardHeaderTitle: {
    flex: 1,
    color: colors.textMuted,
    fontWeight: '800',
    fontSize: 12.5,
    letterSpacing: 0.4,
  },
  connBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
  },
  connBadgeOnline: {
    backgroundColor: '#ECFDF5',
  },
  connBadgeOffline: {
    backgroundColor: '#FFFBEB',
  },
  connBadgeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  connBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  destMiniCaption: {
    color: colors.heroSurface,
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  idleSidebarContent: {
    gap: spacing.sm + 4,
  },
  robotStatusCard: {
    backgroundColor: '#F8FAFC',
    borderColor: '#E2E8F0',
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.sm + 2,
    gap: 6,
  },
  robotStatusBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  robotFloorMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  robotFloorTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 13.5,
    fontWeight: '700',
  },
  poseBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
  },
  poseBadgeLive: {
    backgroundColor: '#D1FAE5',
  },
  poseBadgeWait: {
    backgroundColor: '#FEF3C7',
  },
  poseBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  robotCoordsCaption: {
    flex: 1,
    textAlign: 'right',
    color: colors.textSecondary,
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  faceToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.heroSurface,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.pill,
  },
  faceToggleBtnText: {
    color: colors.textInverse,
    fontSize: 11.5,
    fontWeight: '700',
  },
  routeActiveBox: {
    gap: spacing.md,
  },
  roomDetailBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surfaceMuted,
    padding: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderMuted,
  },
  roomCodePill: {
    backgroundColor: colors.heroSurface,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs + 2,
    borderRadius: radii.sm,
  },
  roomCodePillText: {
    color: colors.textInverse,
    fontWeight: '800',
    fontSize: 13,
  },
  roomNameText: {
    color: colors.textPrimary,
    fontWeight: '800',
    fontSize: 18,
    lineHeight: 24,
  },
  guidancePreviewBox: {
    backgroundColor: '#EFF6FF',
    borderColor: '#BFDBFE',
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
  },
  guidanceDirectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  guidanceSymbolBadge: {
    width: 44,
    height: 44,
    borderRadius: radii.md,
    backgroundColor: '#0757A6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  guidanceSymbolText: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
  },
  guidancePrimaryText: {
    color: '#1E3A8A',
    fontSize: 16,
    fontWeight: '800',
    lineHeight: 22,
  },
  guidanceSecondaryText: {
    color: '#1D4ED8',
    fontSize: 13,
    fontWeight: '600',
  },
  speechCueBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 4,
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.xs,
    alignSelf: 'flex-start',
  },
  speechCueText: {
    color: '#0369A1',
    fontSize: 12,
    fontWeight: '700',
  },
  idleRouteNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: colors.surfaceMuted,
    padding: spacing.lg,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderMuted,
  },
  idleNoticeTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  idleNoticeSub: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 20,
  },
  voiceDirectionStaffMeta: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  voiceAnswerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  voiceAnswerText: {
    flex: 1,
    color: '#1E3A8A',
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 20,
  },
  voiceStepsCard: {
    backgroundColor: '#F8FAFC',
    borderColor: '#E2E8F0',
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  voiceStepsTitle: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  voiceStepsList: {
    gap: spacing.xs,
  },
  voiceStepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs + 2,
  },
  voiceStepRowBorder: {
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  voiceStepBadge: {
    width: 30,
    height: 30,
    borderRadius: radii.xs,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceStepSymbol: {
    color: '#0369A1',
    fontSize: 16,
    fontWeight: '800',
  },
  voiceStepText: {
    color: colors.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
    lineHeight: 19,
  },
  voiceStepDistance: {
    color: colors.textSecondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
});
