import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import WebView from 'react-native-webview';
import { RobotBatteryBadge } from './RobotBatteryBadge';
import { AppText } from './ui';
import { colors, radii, spacing } from '../theme';
import { getServerNowMs } from '../services/api/serverClock';
import {
  AUTH_REJECTION_FLASH_MS,
  buildRejectionAlertKey,
} from '../features/logistics/authScanFeedback';
import {
  CameraPreviewState,
  evaluateCameraPreviewFreshness,
  getCameraFeedLabel,
} from '../features/logistics/cameraPreviewState';
import { playErrorBeep } from '../utils/playErrorBeep';

interface RobotAuthCameraViewProps {
  mode: 'qr' | 'face';
  testID: string;
  preview: CameraPreviewState;
  participant?: 'sender' | 'receiver';
  remainingSec: number | null;
  elapsedSec?: number | null;
  statusText: string;
  feedbackMessage?: string | null;
  rejectionMessage?: string | null;
  attemptNo?: number;
  isOffline?: boolean;
  expired?: boolean;
  robotBatteryPercent?: number | null;
  onReconnect?: () => void;
  liveStreamHtml?: string | null;
  liveStreamKey?: string | null;
  onLiveStreamMessage?: (data: string) => void;
  onLiveStreamError?: (message?: string) => void;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

/** Both authentication methods display the robot camera; their callers own verification. */
export function RobotAuthCameraView({
  mode,
  testID,
  preview: receivedPreview,
  participant,
  remainingSec,
  elapsedSec,
  statusText,
  feedbackMessage,
  rejectionMessage,
  attemptNo,
  isOffline = false,
  expired = false,
  robotBatteryPercent,
  onReconnect,
  liveStreamHtml,
  liveStreamKey,
  onLiveStreamMessage,
  onLiveStreamError,
}: RobotAuthCameraViewProps) {
  const { width, height } = useWindowDimensions();
  const sideBySide = width >= 600 && width >= height;
  const compact = !sideBySide || height < 460;
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const webViewRef = useRef<{
    postMessage?: (message: string) => void;
    injectJavaScript?: (script: string) => void;
  } | null>(null);
  const hasStreamHtml = Boolean(liveStreamHtml);
  const preview = hasStreamHtml
    ? receivedPreview
    : evaluateCameraPreviewFreshness(receivedPreview, getServerNowMs());

  const shouldMountStream =
    !isOffline &&
    !expired &&
    hasStreamHtml &&
    (preview.feedStatus === 'connecting' ||
      preview.feedStatus === 'live' ||
      preview.feedStatus === 'stale');

  useEffect(() => {
    if (!shouldMountStream) return;
    return () => {
      const ref = webViewRef.current;
      if (!ref) return;
      try {
        ref.postMessage?.(JSON.stringify({ type: 'disconnect' }));
      } catch {}
      try {
        ref.injectJavaScript?.('window.__disconnectLiveKit && window.__disconnectLiveKit(); true;');
      } catch {}
    };
  }, [liveStreamKey, shouldMountStream]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !shouldMountStream || !onLiveStreamMessage) {
      return;
    }
    const g = globalThis as unknown as {
      addEventListener?: (type: string, listener: (event: any) => void) => void;
      removeEventListener?: (type: string, listener: (event: any) => void) => void;
    };
    const onMessage = (event: any) => {
      const data = event?.data;
      if (typeof data === 'string') {
        onLiveStreamMessage(data);
      } else if (data && typeof data === 'object') {
        onLiveStreamMessage(JSON.stringify(data));
      }
    };
    g.addEventListener?.('message', onMessage);
    return () => {
      g.removeEventListener?.('message', onMessage);
    };
  }, [onLiveStreamMessage, shouldMountStream]);

  const isLive =
    !isOffline &&
    !expired &&
    preview.feedStatus === 'live' &&
    (shouldMountStream || Boolean(preview.dataUri));
  const disconnected = isOffline || preview.feedStatus === 'network_error';
  const isStale = preview.feedStatus === 'stale';
  const isUnavailable = preview.feedStatus === 'unavailable_endpoint';
  const isQr = mode === 'qr';
  const title = isQr ? 'Quét mã QR' : 'Xác thực khuôn mặt';
  const scanIcon = isQr ? 'qr-code-outline' : 'person-outline';
  const instruction = isQr ? 'Đưa mã QR vào khung' : 'Nhìn thẳng vào camera';
  const hint = isQr
    ? participant === 'sender'
      ? 'Người gửi mở mã QR trong app Staff.'
      : participant === 'receiver'
        ? 'Người nhận mở mã QR trong app Staff.'
        : 'Mở mã QR trong app Staff.'
    : participant === 'sender'
      ? 'Người gửi giữ khuôn mặt trong khung.'
      : 'Giữ khuôn mặt trong khung.';
  const showRejection = !expired && !isOffline && !!rejectionMessage;
  const rejectionAlertKey = buildRejectionAlertKey({
    showRejection,
    attemptNo,
    rejectionMessage,
  });
  const [cameraErrorFlashActive, setCameraErrorFlashActive] = useState(false);
  const lastPlayedRejectionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!rejectionAlertKey) {
      lastPlayedRejectionKeyRef.current = null;
      setCameraErrorFlashActive(false);
      return;
    }
    if (lastPlayedRejectionKeyRef.current === rejectionAlertKey) {
      return;
    }
    lastPlayedRejectionKeyRef.current = rejectionAlertKey;
    setCameraErrorFlashActive(true);
    void playErrorBeep();
    const timer = setTimeout(() => {
      setCameraErrorFlashActive(false);
    }, AUTH_REJECTION_FLASH_MS);
    return () => clearTimeout(timer);
  }, [rejectionAlertKey]);

  const cameraProblem = disconnected || isStale || isUnavailable;
  const feedState = !isLive && preview.feedStatus === 'live' ? 'connecting' : preview.feedStatus;
  const feedLabel = getCameraFeedLabel(feedState, isOffline);
  const canReconnect = cameraProblem && !expired && Boolean(onReconnect);
  const guideSize = Math.min(frame.width * 0.64, frame.height * 0.65, 340);
  const showRemaining = remainingSec !== null && Number.isFinite(remainingSec);
  const timerSeconds = showRemaining ? remainingSec : elapsedSec;
  const timerText = timerSeconds != null && Number.isFinite(timerSeconds) ? formatClock(timerSeconds) : null;

  return (
    <View style={styles.root} testID={testID}>
      <View style={[styles.header, compact && styles.headerCompact]}>
        <View style={styles.heading}>
          {robotBatteryPercent !== undefined ? (
            <RobotBatteryBadge
              percent={robotBatteryPercent}
              theme="light"
              compact
              testID={`${mode}-camera-battery-badge`}
            />
          ) : null}
          <Ionicons name={scanIcon} size={compact ? 22 : 30} color={palette.accent} accessible={false} />
          <AppText accessibilityRole="header" style={[styles.title, compact && styles.titleCompact]}>{title}</AppText>
        </View>
        {timerText ? (
          <View style={styles.timer}>
            <AppText style={styles.timerLabel}>{showRemaining ? 'Còn' : 'Đã quét'}</AppText>
            <AppText
              style={[styles.timerValue, compact && styles.timerValueCompact, expired && styles.expiredTimer]}
              testID={showRemaining ? `${mode}-remaining-timer` : undefined}
            >
              {timerText}
            </AppText>
          </View>
        ) : null}
      </View>
      <View style={[styles.body, sideBySide && styles.bodyLandscape]}>
        <View
          testID={`${mode}-camera-frame`}
          style={styles.cameraFrame}
          onLayout={({ nativeEvent: { layout } }) => {
            const { width: frameWidth, height: frameHeight } = layout;
            setFrame(previous => previous.width === frameWidth && previous.height === frameHeight
              ? previous : { width: frameWidth, height: frameHeight });
          }}
        >
          {shouldMountStream && liveStreamHtml ? (
            <View style={styles.streamLayer} pointerEvents="none">
              {Platform.OS === 'web' ? (
                React.createElement('iframe', {
                  key: liveStreamKey || 'live-stream-web',
                  srcDoc: liveStreamHtml,
                  title: 'Hình ảnh camera trên thân robot',
                  allow: 'autoplay',
                  style: {
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    backgroundColor: palette.camera,
                    pointerEvents: 'none',
                  },
                })
              ) : (
                <WebView
                  ref={(node: any) => {
                    webViewRef.current = node;
                  }}
                  key={liveStreamKey || 'live-stream-native'}
                  source={{ html: liveStreamHtml, baseUrl: 'https://mediassistrover.duckdns.org' }}
                  containerStyle={styles.streamWebViewContainer}
                  style={styles.streamWebView}
                  originWhitelist={['*']}
                  javaScriptEnabled
                  domStorageEnabled
                  thirdPartyCookiesEnabled
                  scrollEnabled={false}
                  bounces={false}
                  mediaPlaybackRequiresUserAction={false}
                  allowsInlineMediaPlayback
                  allowsFullscreenVideo={false}
                  mediaCapturePermissionGrantType="deny"
                  onShouldStartLoadWithRequest={() => true}
                  onMessage={(e) => onLiveStreamMessage?.(e.nativeEvent.data)}
                  onError={(e) => {
                    if (e?.nativeEvent?.code === -999) return;
                    onLiveStreamError?.(e?.nativeEvent?.description || 'Lỗi kết nối WebView camera.');
                  }}
                />
              )}
            </View>
          ) : isLive && preview.dataUri ? (
            <Image
              source={{ uri: preview.dataUri }}
              style={styles.cameraImage}
              resizeMode="cover"
              accessibilityLabel="Hình ảnh camera trên thân robot"
              testID={`${mode}-camera-preview`}
            />
          ) : null}

          {isLive ? (
            <>
              {cameraErrorFlashActive ? (
                <>
                  <View
                    style={[StyleSheet.absoluteFill, styles.cameraErrorFrameOverlay]}
                    pointerEvents="none"
                    testID={`${mode}-camera-error-frame`}
                  />
                  <View style={styles.cameraErrorPill} pointerEvents="none">
                    <Ionicons name="alert-circle" size={16} color="#FFFFFF" accessible={false} />
                    <AppText style={styles.cameraErrorPillText}>
                      Quét không hợp lệ · Vui lòng thử lại
                    </AppText>
                  </View>
                </>
              ) : null}
              <View style={[StyleSheet.absoluteFill, styles.reticleOverlay]} pointerEvents="none">
                <View testID={`${mode}-scan-guide`} style={{ width: isQr ? guideSize : guideSize * 0.82, height: guideSize }}>
                  <View style={[styles.corner, cameraErrorFlashActive && styles.cornerError, styles.topLeft]} />
                  <View style={[styles.corner, cameraErrorFlashActive && styles.cornerError, styles.topRight]} />
                  <View style={[styles.corner, cameraErrorFlashActive && styles.cornerError, styles.bottomLeft]} />
                  <View style={[styles.corner, cameraErrorFlashActive && styles.cornerError, styles.bottomRight]} />
                </View>
              </View>
              <View style={styles.feedStatus} pointerEvents="none" testID={`${mode}-camera-feed-pill`}>
                <View style={styles.liveDot} />
                <AppText style={styles.feedLabel}>{feedLabel}</AppText>
              </View>
            </>
          ) : (
            <View style={[StyleSheet.absoluteFill, styles.placeholderOverlay]} pointerEvents={canReconnect ? 'box-none' : 'none'}>
              {expired || cameraProblem ? (
                <Ionicons name={expired ? 'time-outline' : 'videocam-off-outline'} size={compact ? 30 : 42}
                  color={expired || isStale ? '#FCD34D' : '#FCA5A5'} accessible={false} />
              ) : <ActivityIndicator size={compact ? 'small' : 'large'} color="#67E8F9" />}
              <AppText style={styles.placeholderTitle}>{expired ? 'Phiên quét đã hết hạn' : feedLabel}</AppText>
              {canReconnect ? (
                <Pressable
                  onPress={onReconnect}
                  testID={`${mode}-camera-reconnect-btn`}
                  accessibilityRole="button"
                  accessibilityLabel="Kết nối lại camera robot"
                  style={({ pressed }) => [styles.reconnectBtn, pressed && styles.reconnectBtnPressed]}
                >
                  <Ionicons name="refresh-outline" size={18} color={palette.accent} accessible={false} />
                  <AppText style={styles.reconnectBtnText}>Kết nối lại</AppText>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>
        <View style={[styles.guidance, sideBySide && styles.guidanceLandscape]} testID={`${mode}-scan-feedback`}>
          <ScrollView
            style={styles.guidanceScroll}
            contentContainerStyle={[styles.guidanceContent, compact && styles.guidanceCompact]}
            showsVerticalScrollIndicator={false}
          >
            <Ionicons name={expired ? 'time-outline' : scanIcon} size={compact ? 30 : 54} color={palette.accent} accessible={false} />
            <View style={styles.instructions}>
              <AppText style={[styles.instruction, compact && styles.instructionCompact]}>
                {expired ? 'Đã hết thời gian xác thực' : instruction}
              </AppText>
              {!expired && <AppText style={[styles.hint, compact && styles.hintCompact]}>{hint}</AppText>}
            </View>
            {showRejection ? (
              <View style={styles.rejectionPanel} accessibilityRole="alert" accessibilityLiveRegion="polite">
                <AppText style={styles.rejectionLabel}>{attemptNo ? `Lần quét ${attemptNo}` : 'Phản hồi xác thực'}</AppText>
                <AppText style={styles.rejectionMessage}>{rejectionMessage}</AppText>
              </View>
            ) : (
              <View style={styles.statusRow}>
                <View style={[styles.statusDot, (expired || cameraProblem) && styles.warningDot]} />
                <AppText style={[styles.status, compact && styles.statusCompact]} accessibilityLiveRegion="polite">
                  {expired ? 'Đang chờ robot chuyển bước.'
                    : cameraProblem ? preview.errorMessage || feedLabel
                    : feedbackMessage || statusText}
                </AppText>
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </View>
  );
}

const palette = {
  ink: '#101F30',
  muted: '#475968',
  accent: '#006B7D',
  camera: '#04131E',
  panel: '#E8F2F7',
  line: '#BED4E0',
};

const styles = StyleSheet.create({
  root: {
    flex: 1, alignSelf: 'stretch', backgroundColor: colors.surface,
    borderRadius: radii.lg, borderWidth: 1, borderColor: palette.line, overflow: 'hidden',
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    gap: spacing.lg, paddingHorizontal: spacing.xxl, paddingVertical: spacing.lg,
    borderBottomColor: palette.line, borderBottomWidth: 1,
  },
  headerCompact: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, gap: spacing.sm },
  heading: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flexShrink: 1, color: palette.ink, fontSize: 30, lineHeight: 36, fontWeight: '800' },
  titleCompact: { fontSize: 19, lineHeight: 25 },
  timer: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.xs },
  timerLabel: { color: palette.muted, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  timerValue: { color: palette.ink, fontSize: 30, lineHeight: 36, fontWeight: '800', fontVariant: ['tabular-nums'] },
  timerValueCompact: { fontSize: 21, lineHeight: 26 },
  expiredTimer: { color: colors.dangerDark },
  body: { flex: 1, minHeight: 0 },
  bodyLandscape: { flexDirection: 'row' },
  cameraFrame: {
    flex: 1.28, minHeight: 0, minWidth: 0, backgroundColor: palette.camera, overflow: 'hidden',
  },
  streamLayer: {
    position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
    backgroundColor: palette.camera,
  },
  streamWebViewContainer: {
    flex: 1, width: '100%', height: '100%', backgroundColor: palette.camera,
  },
  streamWebView: {
    flex: 1, width: '100%', height: '100%', backgroundColor: palette.camera,
  },
  cameraImage: { width: '100%', height: '100%' },
  placeholderOverlay: {
    justifyContent: 'center', alignItems: 'center',
    backgroundColor: 'rgba(4, 19, 30, 0.9)', gap: spacing.sm, paddingHorizontal: spacing.lg,
  },
  placeholderTitle: { color: colors.surface, fontSize: 16, lineHeight: 22, fontWeight: '700', textAlign: 'center' },
  reticleOverlay: { alignItems: 'center', justifyContent: 'center' },
  cameraErrorFrameOverlay: {
    borderWidth: 4,
    borderColor: '#EF4444',
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
  },
  cameraErrorPill: {
    position: 'absolute',
    top: spacing.sm,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(185, 28, 28, 0.94)',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  cameraErrorPillText: {
    color: colors.surface,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
  },
  corner: { position: 'absolute', width: 28, height: 28, borderColor: '#67E8F9' },
  cornerError: { borderColor: '#EF4444' },
  topLeft: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4, borderTopLeftRadius: 8 },
  topRight: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4, borderTopRightRadius: 8 },
  bottomLeft: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4, borderBottomLeftRadius: 8 },
  bottomRight: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4, borderBottomRightRadius: 8 },
  feedStatus: {
    position: 'absolute', bottom: spacing.sm, left: spacing.sm,
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderRadius: radii.pill,
    backgroundColor: 'rgba(4, 28, 41, 0.9)', paddingHorizontal: spacing.md, paddingVertical: spacing.xs,
  },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#4ADE80' },
  feedLabel: { color: colors.surface, fontSize: 13, lineHeight: 18, fontWeight: '600' },
  guidance: {
    flex: 1, minWidth: 0, minHeight: 0, paddingBottom: 88, backgroundColor: palette.panel,
    borderTopColor: palette.line, borderTopWidth: 1,
  },
  guidanceLandscape: { borderTopWidth: 0, borderLeftWidth: 1, borderLeftColor: palette.line },
  guidanceScroll: { flex: 1 },
  guidanceContent: { flexGrow: 1, justifyContent: 'center', gap: spacing.lg, padding: spacing.xxl },
  guidanceCompact: { gap: spacing.sm, padding: spacing.md },
  instructions: { gap: spacing.xs },
  instruction: { color: palette.ink, fontSize: 28, lineHeight: 34, fontWeight: '800' },
  instructionCompact: { fontSize: 20, lineHeight: 25 },
  hint: { color: palette.muted, fontSize: 18, lineHeight: 25 },
  hintCompact: { fontSize: 14, lineHeight: 19 },
  statusRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  statusDot: { width: 10, height: 10, marginTop: 6, borderRadius: 5, backgroundColor: palette.accent },
  warningDot: { backgroundColor: colors.warningText },
  status: { flex: 1, color: palette.ink, fontSize: 17, lineHeight: 23, fontWeight: '600' },
  statusCompact: { fontSize: 14, lineHeight: 20 },
  rejectionPanel: {
    backgroundColor: colors.dangerSurface, borderColor: '#F2B8BB', borderWidth: 1,
    borderRadius: radii.sm, padding: spacing.sm, gap: 2,
  },
  rejectionLabel: { color: colors.dangerDark, fontSize: 13, lineHeight: 18, fontWeight: '600' },
  rejectionMessage: { color: colors.dangerDark, fontSize: 15, lineHeight: 21, fontWeight: '700' },
  reconnectBtn: {
    minHeight: 44, flexDirection: 'row', alignItems: 'center',
    gap: spacing.sm, borderRadius: radii.sm, borderWidth: 1, borderColor: palette.accent,
    paddingHorizontal: spacing.md, backgroundColor: colors.surface,
  },
  reconnectBtnPressed: { opacity: 0.8 },
  reconnectBtnText: { color: palette.accent, fontSize: 14, lineHeight: 20, fontWeight: '700' },
});
