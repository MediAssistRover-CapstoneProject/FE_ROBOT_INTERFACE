import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppText } from './ui';
import { apiClient, robotApiService } from '../services/api';
import { robotMapService } from '../services/api/robotMapService';
import { getServerNowMs } from '../services/api/serverClock';
import { RobotAuthCameraView } from './RobotAuthCameraView';
import { qrRejectionText } from '../features/logistics/deliverySosHandover';
import type { RejectedAuthAttempt } from '../features/logistics/authScanFeedback';
import { useRejectedAuthAttempt } from '../features/logistics/useRejectedAuthAttempt';
import { useDeliveryLiveCamera } from '../features/logistics/useDeliveryLiveCamera';
import { playSuccessTing } from '../utils/playSuccessTing';
import { colors, radii, spacing } from '../theme';

interface QrStaffCameraOverlayProps {
  jobId: string;
  authJobStepId: string | null;
  robotId?: string | null;
  stepCode?: string | null;
  purpose?: 'DELIVERY_SENDER' | 'DELIVERY_RECEIVER';
  expiresAt?: string | null;
  robotBatteryPercent?: number | null;
  active: boolean;
  onSuccessComplete: (completedStepId: string | null) => void;
  onDismiss: (
    stepId: string | null,
    reason?: 'expired' | 'cancelled' | 'step_changed',
  ) => void;
}

const VERIFY_POLL_MS = 1500;
const SUCCESS_DISPLAY_MS = 1_800;
const EXPIRED_DISMISS_MS = 2_200;

export function QrStaffCameraOverlay({
  jobId,
  authJobStepId,
  robotId,
  stepCode,
  purpose,
  expiresAt,
  robotBatteryPercent,
  active,
  onSuccessComplete,
  onDismiss,
}: QrStaffCameraOverlayProps) {
  const [phase, setPhase] = useState<'scanning' | 'success'>('scanning');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [lastAttempt, setLastAttempt] = useState<RejectedAuthAttempt | null>(null);
  const [effectiveExpiresAt, setEffectiveExpiresAt] = useState<string | null>(expiresAt ?? null);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const [resolvedJobRobotId, setResolvedJobRobotId] = useState<string | null>(robotId ?? null);
  const previewSessionKey = [
    'QR',
    jobId.trim().toLowerCase(),
    (authJobStepId ?? '').trim().toLowerCase(),
    purpose ?? '',
  ].join(':');

  useEffect(() => {
    setResolvedJobRobotId(robotId ?? null);
  }, [authJobStepId, jobId, robotId]);

  useEffect(() => {
    if (robotId || !active || !jobId) return;
    let cancelled = false;
    void robotMapService.checkJobQrStepStatus(jobId, authJobStepId).then((stepResult) => {
      if (!cancelled && stepResult?.robotId) {
        setResolvedJobRobotId(stepResult.robotId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [active, authJobStepId, jobId, robotId]);

  const onSuccessRef = useRef(onSuccessComplete);
  onSuccessRef.current = onSuccessComplete;
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const dismissedRef = useRef(false);

  useEffect(() => {
    dismissedRef.current = false;
  }, [authJobStepId, jobId]);

  const triggerDismiss = (reason?: 'expired' | 'cancelled' | 'step_changed') => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    onDismissRef.current(authJobStepId, reason);
  };

  const participant =
    purpose === 'DELIVERY_SENDER' || stepCode?.toUpperCase().includes('SENDER')
      ? 'sender'
      : purpose === 'DELIVERY_RECEIVER' || stepCode?.toUpperCase().includes('RECEIVER')
        ? 'receiver'
        : undefined;

  useEffect(() => {
    setEffectiveExpiresAt(expiresAt ?? null);
  }, [authJobStepId, expiresAt, jobId]);

  // Đếm ngược thời hạn phiên QR (nếu server cung cấp expiresAt)
  useEffect(() => {
    if (!effectiveExpiresAt) {
      setRemainingSec(null);
      return;
    }
    const updateCountdown = () => {
      const targetMs = Date.parse(effectiveExpiresAt);
      if (!Number.isFinite(targetMs)) {
        setRemainingSec(null);
        return;
      }
      const diffSec = Math.max(0, Math.ceil((targetMs - getServerNowMs()) / 1000));
      setRemainingSec(diffSec);
    };
    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);
    return () => clearInterval(timer);
  }, [effectiveExpiresAt]);

  const isExpired = remainingSec === 0;
  const shouldStreamCamera = phase === 'scanning' && active && Boolean(jobId) && !isExpired;
  const attempt = useRejectedAuthAttempt(jobId, authJobStepId, challengeId, 'QR_CODE', shouldStreamCamera, lastAttempt);
  const effectiveRobotId = robotId || resolvedJobRobotId || apiClient.getRobotId() || null;

  const {
    previewState,
    streamConfig,
    handleStreamEvent,
    handleStreamError,
    reconnect,
  } = useDeliveryLiveCamera({
    active: shouldStreamCamera,
    robotId: effectiveRobotId,
    sessionKey: previewSessionKey,
  });

  // Theo dõi trạng thái hoàn tất quét QR từ BE/Pi
  useEffect(() => {
    if (phase !== 'scanning' || !active || !jobId) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;

    const checkVerification = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const [activeWindow, stepResult] = await Promise.all([
          robotApiService.getStaffQrScanWindow(jobId),
          robotMapService.checkJobQrStepStatus(jobId, authJobStepId),
        ]);
        if (cancelled) return;
        const sameStep = !!authJobStepId && activeWindow?.authJobStepId.toLowerCase() === authJobStepId.toLowerCase();
        setChallengeId(sameStep ? activeWindow?.challengeId ?? null : null);

        if (
          activeWindow?.expiresAt &&
          (!authJobStepId || activeWindow.authJobStepId.toLowerCase() === authJobStepId.toLowerCase())
        ) {
          const incomingMs = Date.parse(activeWindow.expiresAt);
          if (Number.isFinite(incomingMs)) {
            setEffectiveExpiresAt((prev) => {
              if (!prev) return activeWindow.expiresAt;
              const prevMs = Date.parse(prev);
              return Number.isFinite(prevMs) && incomingMs < prevMs ? activeWindow.expiresAt : prev;
            });
          }
        }

        const challengeMoved =
          !activeWindow ||
          (authJobStepId !== null &&
            activeWindow.authJobStepId.toLowerCase() !== authJobStepId.toLowerCase());

        if (stepResult && authJobStepId && stepResult.authJobStepId === authJobStepId &&
            (stepResult.selectedJobStepId === authJobStepId || (!stepResult.selectedJobStepId && sameStep)) &&
            stepResult.stepStatus === 'RUNNING' &&
            (!stepResult.authMethod || stepResult.authMethod === 'QR_CODE')) {
          setFeedback(qrRejectionText(stepResult.verificationReason));
          setLastAttempt(stepResult.lastRejectedAuthAttempt ?? null);
        } else {
          setFeedback(null);
          setLastAttempt(null);
        }
        if (challengeMoved || isExpired || stepResult?.verified) {

          if (stepResult?.robotId) {
            setResolvedJobRobotId((prev) => prev || stepResult.robotId || null);
          }

          if (stepResult?.verified) {
            setPhase('success');
            void playSuccessTing();
            return;
          }

          if (
            stepResult &&
            (Boolean(stepResult.cancelRequestedAt || stepResult.interruptionRequestedAt) ||
              ['CANCELLED', 'FAILED'].includes(stepResult.jobStatus) ||
              ['CANCELLED', 'FAILED', 'TIMED_OUT'].includes(stepResult.stepStatus || '') ||
              Boolean(stepResult.authMethod && stepResult.authMethod !== 'QR_CODE') ||
              Boolean(
                authJobStepId &&
                  stepResult.selectedJobStepId &&
                  stepResult.selectedJobStepId.toLowerCase() !== authJobStepId.toLowerCase(),
              ) ||
              stepResult.jobStatus === 'SUCCEEDED')
          ) {
            const dismissReason =
              stepResult.stepStatus === 'TIMED_OUT'
                ? 'expired'
                : (stepResult.authMethod && stepResult.authMethod !== 'QR_CODE') ||
                    (authJobStepId &&
                      stepResult.selectedJobStepId &&
                      stepResult.selectedJobStepId.toLowerCase() !== authJobStepId.toLowerCase()) ||
                    stepResult.jobStatus === 'SUCCEEDED'
                  ? 'step_changed'
                  : 'cancelled';
            triggerDismiss(dismissReason);
            return;
          }

          if (isExpired && !activeWindow) {
            triggerDismiss('expired');
            return;
          }

          if (
            stepResult &&
            (stepResult.stepStatus === 'RUNNING' ||
              stepResult.stepStatus === 'PENDING' ||
              stepResult.stepStatus === 'RETRYING')
          ) {
            return;
          }

          if (!stepResult) {
            const snap = await robotMapService.loadRobotSnapshot({ includeGuidance: false });
            if (cancelled) return;
            if (
              snap.snapshotReachable &&
              (snap.selectedStepType !== 'AUTHENTICATE' ||
                (authJobStepId && snap.selectedJobStepId !== authJobStepId))
            ) {
              triggerDismiss(isExpired ? 'expired' : 'step_changed');
              return;
            }
          }
        }
      } finally {
        inFlight = false;
        if (!cancelled) {
          timer = setTimeout(() => {
            void checkVerification();
          }, VERIFY_POLL_MS);
        }
      }
    };

    void checkVerification();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [active, authJobStepId, isExpired, jobId, phase]);

  // Khi hết thời gian quét QR (00:00), tự đóng lớp phủ và quay lại bản đồ cập nhật đường về SOS
  useEffect(() => {
    if (phase !== 'scanning' || !active || !isExpired) return;
    const timer = setTimeout(() => {
      if (dismissedRef.current) return;
      dismissedRef.current = true;
      onDismissRef.current(authJobStepId, 'expired');
    }, EXPIRED_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [active, authJobStepId, isExpired, phase]);

  // Sau khi hiển thị dấu tích thành công + tiếng "tin", tự động quay lại Map
  useEffect(() => {
    if (phase !== 'success') return;
    const timer = setTimeout(() => {
      onSuccessRef.current(authJobStepId);
    }, SUCCESS_DISPLAY_MS);
    return () => clearTimeout(timer);
  }, [authJobStepId, phase]);

  if (phase === 'success') {
    return (
      <View style={styles.successRoot} testID="qr-scan-success-screen">
        <View style={styles.successCard}>
          <View style={styles.successIconCircle}>
            <Ionicons name="checkmark-circle" size={88} color="#16A34A" />
          </View>
          <AppText style={styles.successTitle}>Đã quét mã QR thành công!</AppText>
          <AppText style={styles.successSubtitle}>
            Hệ thống đã xác nhận nhân viên. Đang quay lại màn hình bản đồ...
          </AppText>
        </View>
      </View>
    );
  }

  return (
    <RobotAuthCameraView
      mode="qr"
      testID="qr-camera-wait-screen"
      preview={previewState}
      participant={participant}
      remainingSec={remainingSec}
      statusText="Đang chờ mã QR"
      rejectionMessage={attempt ? qrRejectionText(attempt.reason) ?? 'Mã QR chưa được chấp nhận. Vui lòng thử lại.' : feedback}
      attemptNo={attempt?.attemptNo}
      expired={isExpired}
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
    maxWidth: 480,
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
});
