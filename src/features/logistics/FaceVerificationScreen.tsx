import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppText } from '../../components/ui';
import { RobotAuthCameraView } from '../../components/RobotAuthCameraView';
import { apiClient, robotApiService } from '../../services/api';
import { robotMapService } from '../../services/api/robotMapService';
import { getServerNowMs } from '../../services/api/serverClock';
import type { DeliveryAuthPurpose } from '../../services/api/types';
import { colors, radii, spacing } from '../../theme';
import { playSuccessTing } from '../../utils/playSuccessTing';
import {
  FaceAuthController,
  FaceAuthInitialContext,
  FaceAuthPhase,
  FaceAuthViewState,
  buildFaceAuthSessionKey,
  mapFaceVerifyReasonToMessage,
} from './faceAuthController';
import { useDeliveryLiveCamera } from './useDeliveryLiveCamera';
import { useRejectedAuthAttempt } from './useRejectedAuthAttempt';

export interface FaceVerificationScreenProps {
  jobId?: string | null;
  authJobStepId?: string | null;
  sessionId?: string | null;
  robotId?: string | null;
  stepCode?: string | null;
  purpose?: DeliveryAuthPurpose;
  expiresAt?: string | null;
  startedAt?: string | null;
  requestCode?: string | null;
  serviceRequestId?: string | null;
  expectedAccountId?: string | null;
  expectedPersonName?: string | null;
  pickupLocationLabel?: string | null;
  deliveryLocationLabel?: string | null;
  robotBatteryPercent?: number | null;
  active?: boolean;
  onSuccessComplete?: (completedStepId: string | null, sessionKey?: string | null) => void;
  onDismiss?: (
    stepId: string | null,
    reason?: 'expired' | 'cancelled' | 'step_changed',
    sessionKey?: string | null,
  ) => void;
}

const SUCCESS_DISPLAY_MS = 1_800;
const EXPIRED_DISMISS_MS = 2_200;

function getFaceStatusLabel(state: FaceAuthViewState): string {
  if (state.phase === 'expired') return 'Phiên quét đã hết hạn';
  if (state.phase === 'cancelled' || state.phase === 'step_changed') return 'Phiên quét đã dừng';
  if (state.phase === 'verifying') return 'Đang xác thực';
  if (state.phase === 'scanning' && state.sessionId) return 'Đang quét khuôn mặt';
  return 'Đang chờ phiên xác thực';
}

export function FaceVerificationScreen({
  jobId,
  authJobStepId,
  sessionId,
  robotId,
  stepCode,
  purpose = 'DELIVERY_RECEIVER',
  expiresAt,
  startedAt,
  requestCode,
  serviceRequestId,
  expectedAccountId,
  expectedPersonName,
  pickupLocationLabel,
  deliveryLocationLabel,
  robotBatteryPercent,
  active = true,
  onSuccessComplete,
  onDismiss,
}: FaceVerificationScreenProps) {
  const controllerRef = useRef<FaceAuthController | null>(null);
  const successNotifiedRef = useRef(false);
  const lastBoundPropKeyRef = useRef<string>('');
  const activeRef = useRef(active);
  activeRef.current = active;

  const onSuccessRef = useRef(onSuccessComplete);
  onSuccessRef.current = onSuccessComplete;
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const initialSessionKey = buildFaceAuthSessionKey(jobId, authJobStepId, sessionId);

  const initialContextRef = useRef<FaceAuthInitialContext | null>(null);
  initialContextRef.current =
    jobId && authJobStepId
      ? {
          jobId,
          authJobStepId,
          sessionId: sessionId ?? null,
          robotId: robotId ?? null,
          purpose,
          stepCode: stepCode ?? null,
          expiresAt: expiresAt ?? null,
          startedAt: startedAt ?? null,
          requestCode: requestCode ?? null,
          serviceRequestId: serviceRequestId ?? null,
          expectedAccountId: expectedAccountId ?? null,
          expectedPersonName: expectedPersonName ?? null,
          pickupLocationLabel: pickupLocationLabel ?? null,
          deliveryLocationLabel: deliveryLocationLabel ?? null,
        }
      : null;

  const [viewState, setViewState] = useState<FaceAuthViewState>(() => ({
    phase: sessionId ? 'scanning' : 'waiting_window',
    jobId: jobId ?? '',
    authJobStepId: authJobStepId ?? '',
    sessionId: sessionId ?? null,
    sessionKey: initialSessionKey,
    robotId: robotId ?? null,
    purpose,
    stepCode: stepCode ?? null,
    expiresAt: expiresAt ?? null,
    windowStartedAt: startedAt ?? null,
    remainingSec: expiresAt
      ? Math.max(0, Math.floor((Date.parse(expiresAt) - getServerNowMs()) / 1000))
      : null,
    elapsedSec: startedAt
      ? Math.max(0, Math.floor((getServerNowMs() - Date.parse(startedAt)) / 1000))
      : null,
    requestCode: requestCode ?? null,
    serviceRequestId: serviceRequestId ?? null,
    expectedAccountId: expectedAccountId ?? null,
    expectedPersonName: expectedPersonName ?? null,
    pickupLocationLabel: pickupLocationLabel ?? null,
    deliveryLocationLabel: deliveryLocationLabel ?? null,
    verifyInFlight: false,
    lastVerifyReason: null,
    feedbackMessage: sessionId
      ? null
      : 'Đang chờ máy chủ mở cửa sổ quét khuôn mặt...',
    isOffline: false,
    compartmentLocked: true,
  }));

  // Khởi tạo FaceAuthController duy nhất cho cặp (jobId, authJobStepId)
  useEffect(() => {
    if (!jobId || !authJobStepId || !initialContextRef.current) {
      controllerRef.current?.dispose();
      controllerRef.current = null;
      lastBoundPropKeyRef.current = '';
      return;
    }

    successNotifiedRef.current = false;
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;
    let successTimer: ReturnType<typeof setTimeout> | null = null;

    const initialCtx = initialContextRef.current;
    lastBoundPropKeyRef.current = buildFaceAuthSessionKey(
      initialCtx.jobId,
      initialCtx.authJobStepId,
      initialCtx.sessionId,
    );

    const controller = new FaceAuthController({
      context: initialCtx,
      deps: {
        getFaceWindow: (id) =>
          robotApiService.getStaffFaceScanWindow(id, { throwOnError: true }),
        checkJobStepStatus: (id, sid) => robotMapService.checkJobQrStepStatus(id, sid),
        loadPartyInfo: (reqId, p, accId) =>
          robotMapService.loadDeliveryAuthPartyInfo(reqId, p, accId),
      },
      onStateChange: (next) => {
        setViewState(next);
      },
      onVerified: (completedStepId, verifiedSessionKey) => {
        if (successNotifiedRef.current) return;
        successNotifiedRef.current = true;
        void playSuccessTing();
        successTimer = setTimeout(() => {
          onSuccessRef.current?.(completedStepId, verifiedSessionKey ?? null);
        }, SUCCESS_DISPLAY_MS);
      },
      onDismiss: (stepId, reason, dismissedSessionKey) => {
        if (reason === 'expired') {
          dismissTimer = setTimeout(() => {
            onDismissRef.current?.(stepId, reason, dismissedSessionKey ?? null);
          }, EXPIRED_DISMISS_MS);
          return;
        }
        onDismissRef.current?.(stepId, reason, dismissedSessionKey ?? null);
      },
    });

    controllerRef.current = controller;
    controller.setActive(activeRef.current);
    controller.start();

    return () => {
      if (dismissTimer) clearTimeout(dismissTimer);
      if (successTimer) clearTimeout(successTimer);
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [authJobStepId, jobId]);

  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl || !jobId || !authJobStepId || !sessionId || !initialContextRef.current) return;
    const incomingPropKey = buildFaceAuthSessionKey(jobId, authJobStepId, sessionId);
    const currentCtrlKey = ctrl.getState().sessionKey;
    if (
      incomingPropKey !== lastBoundPropKeyRef.current &&
      incomingPropKey !== currentCtrlKey
    ) {
      lastBoundPropKeyRef.current = incomingPropKey;
      ctrl.rebindContext(initialContextRef.current);
    }
  }, [authJobStepId, jobId, sessionId]);

  useEffect(() => {
    controllerRef.current?.setActive(active);
  }, [active]);

  const activeSessionKey = buildFaceAuthSessionKey(
    viewState.jobId || jobId,
    viewState.authJobStepId || authJobStepId,
    viewState.sessionId ?? sessionId,
  );
  const cameraSessionKey = [
    'FACE',
    (viewState.jobId || jobId || '').trim().toLowerCase(),
    (viewState.authJobStepId || authJobStepId || '').trim().toLowerCase(),
  ].join(':');

  const isLiveScanPhase: FaceAuthPhase[] = ['waiting_window', 'scanning', 'verifying'];
  const shouldStreamCamera =
    active &&
    Boolean(jobId) &&
    isLiveScanPhase.includes(viewState.phase);
  const effectiveRobotId = viewState.robotId || robotId || apiClient.getRobotId();
  const scanning = active && !viewState.isOffline && viewState.remainingSec !== 0 &&
    (viewState.phase === 'scanning' || viewState.phase === 'verifying');
  const attempt = useRejectedAuthAttempt(jobId ?? '', authJobStepId ?? null, viewState.sessionId,
    'FACE_VERIFICATION', scanning, viewState.lastRejectedAuthAttempt);
  const reason = attempt?.reason ?? viewState.lastVerifyReason;

  const {
    previewState,
    streamConfig,
    handleStreamEvent,
    handleStreamError,
    reconnect,
  } = useDeliveryLiveCamera({
    active: shouldStreamCamera,
    robotId: effectiveRobotId,
    sessionKey: cameraSessionKey,
  });

  if (!jobId || !authJobStepId) {
    return (
      <View style={styles.emptyRoot} testID="face-verify-no-job-screen">
        <View style={styles.emptyCard}>
          <Ionicons name="person-circle-outline" size={64} color={colors.heroSurface} />
          <AppText style={styles.emptyTitle}>Chưa có phiên xác thực khuôn mặt</AppText>
          <AppText style={styles.emptySubtitle}>
            Màn hình này chỉ tự mở khi Robot đang thực thi bước xác thực khuôn mặt người nhận hàng còn hiệu lực từ máy chủ.
          </AppText>
        </View>
      </View>
    );
  }

  const isSender = viewState.purpose === 'DELIVERY_SENDER';
  const roleLabel = isSender ? 'NHÂN VIÊN GỬI HÀNG' : 'NGƯỜI NHẬN HÀNG';
  const staffDisplay =
    viewState.expectedPersonName ||
    (viewState.expectedAccountId
      ? `Nhân viên #${viewState.expectedAccountId.slice(0, 8)}`
      : isSender
        ? 'Nhân viên gửi được phân công'
        : 'Nhân viên nhận được phân công');

  if (viewState.phase === 'verified') {
    return (
      <View style={styles.successRoot} testID="face-verify-success-screen">
        <View style={styles.successCard}>
          <View style={styles.successIconCircle}>
            <Ionicons name="checkmark-circle" size={88} color="#16A34A" />
          </View>
          <AppText style={styles.successTitle}>Đã xác thực khuôn mặt thành công!</AppText>
          <AppText style={styles.successSubtitle}>
            {roleLabel}: {staffDisplay}. Máy chủ sẽ cấp quyền cho bước tiếp theo và màn hình đang quay về bản đồ...
          </AppText>
        </View>
      </View>
    );
  }

  return (
    <RobotAuthCameraView
      mode="face"
      testID="face-verify-wait-screen"
      preview={previewState}
      participant={isSender ? 'sender' : 'receiver'}
      remainingSec={viewState.remainingSec}
      elapsedSec={viewState.elapsedSec}
      statusText={getFaceStatusLabel(viewState)}
      feedbackMessage={viewState.feedbackMessage}
      rejectionMessage={scanning && reason && reason !== 'MATCH' ? mapFaceVerifyReasonToMessage(reason) : null}
      attemptNo={attempt?.attemptNo}
      isOffline={viewState.isOffline}
      expired={viewState.phase === 'expired' || viewState.remainingSec === 0}
      robotBatteryPercent={robotBatteryPercent}
      onReconnect={reconnect}
      liveStreamHtml={streamConfig?.html ?? null}
      liveStreamKey={streamConfig?.reloadKey ?? null}
      onLiveStreamMessage={handleStreamEvent}
      onLiveStreamError={handleStreamError}
    />
  );
}

const styles = StyleSheet.create({
  successRoot: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  successCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 2,
    borderColor: '#86EFAC',
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xxl,
    alignItems: 'center',
    gap: spacing.md,
    maxWidth: 500,
    width: '100%',
    shadowColor: '#16A34A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 16,
    elevation: 6,
  },
  successIconCircle: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  successTitle: {
    color: '#15803D',
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
  },
  successSubtitle: {
    color: colors.textSecondary,
    fontSize: 15,
    textAlign: 'center',
    lineHeight: 22,
  },
  emptyRoot: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  emptyCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.xxl,
    alignItems: 'center',
    gap: spacing.md,
    maxWidth: 460,
    width: '100%',
  },
  emptyTitle: {
    color: colors.textPrimary,
    fontSize: 19,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptySubtitle: {
    color: colors.textSecondary,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
});
