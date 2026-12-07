import React, { useEffect, useRef } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import WebView from 'react-native-webview';
import { AppText } from './ui';
import { colors, radii, spacing } from '../theme';
import { getServerNowMs } from '../services/api/serverClock';
import {
  CameraPreviewState,
  evaluateCameraPreviewFreshness,
  getCameraFeedLabel,
} from '../features/logistics/cameraPreviewState';

interface RobotAuthCameraViewProps {
  mode: 'qr' | 'face';
  testID: string;
  preview: CameraPreviewState;
  title: string;
  remainingSec: number | null;
  elapsedSec?: number | null;
  statusText: string;
  feedbackMessage?: string | null;
  rejectionMessage?: string | null;
  attemptNo?: number;
  isOffline?: boolean;
  expired?: boolean;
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
  title,
  remainingSec,
  elapsedSec,
  statusText,
  feedbackMessage,
  rejectionMessage,
  attemptNo,
  isOffline = false,
  expired = false,
  onReconnect,
  liveStreamHtml,
  liveStreamKey,
  onLiveStreamMessage,
  onLiveStreamError,
}: RobotAuthCameraViewProps) {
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
  const feedLabel = expired ? 'Phiên quét đã hết hạn' : getCameraFeedLabel(preview.feedStatus, isOffline);
  const instruction = mode === 'qr'
    ? 'Đưa mã QR trên điện thoại vào khung camera'
    : 'Vui lòng nhìn vào camera trên thân robot';
  const showRejection = !expired && !isOffline && !!rejectionMessage;

  const placeholderTitle = expired
    ? 'Phiên xác thực đã hết hạn'
    : disconnected
      ? 'Mất kết nối camera robot'
      : isStale
        ? 'Mất hình ảnh hoặc khung hình bị đứng'
        : isUnavailable
          ? 'Chưa có luồng camera từ robot'
          : 'Đang kết nối camera robot';

  const placeholderMessage = expired
    ? 'Vui lòng chờ hệ thống cập nhật trạng thái.'
    : disconnected
      ? preview.errorMessage || 'Không thể kết nối tới máy chủ camera. Vui lòng thử kết nối lại.'
      : isStale
        ? preview.errorMessage || 'Camera robot tạm ngừng cập nhật. Vui lòng thử kết nối lại.'
        : isUnavailable
          ? preview.errorMessage || 'Máy chủ chưa cung cấp luồng hình ảnh cho phiên xác thực này.'
          : instruction;

  const canReconnect = Boolean(onReconnect && !expired && (disconnected || isStale || isUnavailable));
  const dotColor = disconnected || expired || isUnavailable
    ? '#F87171'
    : isLive
      ? '#4ADE80'
      : '#FCD34D';

  return (
    <View style={styles.root} testID={testID}>
      <View testID={`${mode}-camera-frame`} style={styles.cameraFrame}>
        {shouldMountStream && liveStreamHtml ? (
          <View style={styles.streamLayer}>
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
                  backgroundColor: colors.darkDeepBg,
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
            resizeMode="contain"
            accessibilityLabel="Hình ảnh camera trên thân robot"
            testID={`${mode}-camera-preview`}
          />
        ) : null}

        {!isLive ? (
          <View
            pointerEvents={canReconnect ? 'auto' : 'box-none'}
            style={[styles.placeholderOverlay, shouldMountStream && styles.placeholderConnectingOpaque]}
          >
            <View style={styles.placeholder}>
              {expired ? (
                <Ionicons name="time-outline" size={52} color="#FCD34D" />
              ) : disconnected ? (
                <Ionicons name="cloud-offline-outline" size={52} color="#F87171" />
              ) : isStale ? (
                <Ionicons name="videocam-off-outline" size={52} color="#FCD34D" />
              ) : isUnavailable ? (
                <Ionicons name="videocam-off-outline" size={52} color="#F87171" />
              ) : (
                <ActivityIndicator size="large" color="#38BDF8" />
              )}
              <AppText style={styles.placeholderTitle}>{placeholderTitle}</AppText>
              <AppText style={styles.placeholderMessage}>{placeholderMessage}</AppText>
              {canReconnect ? (
                <Pressable
                  onPress={onReconnect}
                  testID={`${mode}-camera-reconnect-btn`}
                  accessibilityRole="button"
                  accessibilityLabel="Kết nối lại camera robot"
                  style={({ pressed }) => [styles.reconnectBtn, pressed && styles.reconnectBtnPressed]}
                >
                  <Ionicons name="refresh-outline" size={18} color="#FFFFFF" />
                  <AppText style={styles.reconnectBtnText}>Kết nối lại</AppText>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {isLive ? (
          <View style={styles.reticleOverlay} pointerEvents="none">
            <View style={styles.reticle}>
              <View style={[styles.corner, styles.topLeft]} />
              <View style={[styles.corner, styles.topRight]} />
              <View style={[styles.corner, styles.bottomLeft]} />
              <View style={[styles.corner, styles.bottomRight]} />
            </View>
          </View>
        ) : null}

        <View style={styles.header} pointerEvents="none">
          <View style={styles.heading}>
            <AppText style={styles.title} numberOfLines={1}>{title}</AppText>
            <View style={styles.feedStatus} testID={`${mode}-camera-feed-pill`}>
              <View style={[styles.dot, { backgroundColor: dotColor }]} />
              <AppText style={styles.feedLabel}>{feedLabel}</AppText>
            </View>
          </View>
          <View style={styles.timers}>
            {elapsedSec != null && Number.isFinite(elapsedSec) ? (
              <AppText style={styles.elapsed}>Đã quét {formatClock(elapsedSec)}</AppText>
            ) : null}
            {remainingSec !== null && Number.isFinite(remainingSec) ? (
              <AppText style={styles.remaining} testID={`${mode}-remaining-timer`}>
                Còn {formatClock(remainingSec)}
              </AppText>
            ) : null}
          </View>
        </View>
      </View>
      <View style={[styles.footer, showRejection && styles.rejectionPanel]}
        testID={`${mode}-scan-feedback`}>
        <Ionicons name={showRejection ? 'alert-circle-outline' : expired ? 'time-outline' : mode === 'qr' ? 'qr-code-outline' : 'person-outline'}
          size={26} color={showRejection ? colors.dangerDark : colors.heroSurface} accessible={false} />
        <View style={styles.feedbackBody}>
          {showRejection ? (
            <View accessibilityRole="alert" accessibilityLiveRegion="polite">
              <AppText style={styles.rejectionLabel}>{attemptNo ? `Lần quét ${attemptNo}` : 'Phản hồi xác thực'}</AppText>
              <AppText style={styles.rejectionMessage}>{rejectionMessage}</AppText>
            </View>
          ) : (
            <>
              <AppText style={styles.instruction}>{expired ? 'Đã hết thời gian xác thực' : instruction}</AppText>
              <AppText style={styles.status} accessibilityLiveRegion="polite">
                {expired ? 'Đang chờ robot chuyển bước.' : feedbackMessage || statusText}
              </AppText>
            </>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignSelf: 'stretch', backgroundColor: colors.background },
  cameraFrame: {
    flex: 1,
    backgroundColor: colors.darkDeepBg,
    borderRadius: radii.xl,
    borderWidth: 2,
    borderColor: colors.heroNestedBg,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
  },
  streamLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1,
    backgroundColor: colors.darkDeepBg,
  },
  streamWebViewContainer: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: colors.darkDeepBg,
  },
  streamWebView: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: colors.darkDeepBg,
  },
  cameraImage: { width: '100%', height: '100%' },
  placeholderOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 2,
    justifyContent: 'center',
    alignItems: 'center',
  },
  placeholderConnectingOpaque: {
    backgroundColor: 'rgba(4, 19, 30, 0.72)',
  },
  placeholder: { maxWidth: 540, paddingHorizontal: spacing.xxl, alignItems: 'center', gap: spacing.md },
  placeholderTitle: { color: '#F8FAFC', fontSize: 20, fontWeight: '700', textAlign: 'center' },
  placeholderMessage: { color: '#CBD5E1', fontSize: 15, textAlign: 'center', lineHeight: 21 },
  reconnectBtn: {
    marginTop: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: '#0284C7',
    borderWidth: 1,
    borderColor: '#38BDF8',
    borderRadius: radii.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  reconnectBtnPressed: { opacity: 0.85 },
  reconnectBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  reticleOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 3, alignItems: 'center', justifyContent: 'center' },
  reticle: { width: 240, height: 240, maxWidth: '65%', maxHeight: '60%' },
  corner: { position: 'absolute', width: 28, height: 28, borderColor: '#67E8F9' },
  topLeft: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4, borderTopLeftRadius: 8 },
  topRight: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4, borderTopRightRadius: 8 },
  bottomLeft: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4, borderBottomLeftRadius: 8 },
  bottomRight: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4, borderBottomRightRadius: 8 },
  header: {
    position: 'absolute', top: 0, left: 0, right: 0, zIndex: 4,
    backgroundColor: 'rgba(10, 41, 59, 0.90)',
    padding: spacing.lg, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.md,
  },
  heading: { flex: 1, gap: spacing.xs },
  title: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  feedStatus: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: 4 },
  feedLabel: { color: '#E0F2FE', fontSize: 12, fontWeight: '600', flexShrink: 1 },
  timers: { alignItems: 'flex-end', gap: spacing.xs },
  elapsed: { color: '#CBD5E1', fontSize: 12 },
  remaining: { color: '#FFFFFF', fontSize: 18, fontWeight: '800' },
  footer: {
    flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    marginTop: spacing.sm, paddingVertical: spacing.md, paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border,
  },
  feedbackBody: { flex: 1, minWidth: 0 },
  rejectionPanel: { backgroundColor: colors.dangerSurface, borderColor: '#F2B8BB' },
  rejectionLabel: { color: colors.dangerDark, fontSize: 13, lineHeight: 18, fontWeight: '600' },
  rejectionMessage: { color: colors.dangerDark, fontSize: 18, lineHeight: 25, fontWeight: '700' },
  instruction: { color: colors.textPrimary, fontSize: 18, lineHeight: 25, fontWeight: '700' },
  status: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
});
