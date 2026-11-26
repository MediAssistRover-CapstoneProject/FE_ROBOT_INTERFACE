import { useCallback, useEffect, useRef, useState } from 'react';
import { generateUuid } from '../../services/api/config';
import { robotMapService } from '../../services/api/robotMapService';
import { getServerNowMs } from '../../services/api/serverClock';
import {
  CameraPreviewState,
  createInitialCameraPreviewState,
} from './cameraPreviewState';
import {
  getDeliveryMonitorSessionState,
  openDeliveryMonitorSession,
  translateDeliveryCameraError,
} from './deliveryCameraMediaService';
import { buildDeliveryCameraWebViewHtml } from './liveKitCameraHtml';

const SESSION_HEALTH_POLL_MS = 5_000;
const MAX_AUTO_RETRIES = 2;
const AUTO_RETRY_DELAY_MS = 1_500;
// Giữ 1 viewerId cố định cho tablet để LiveKit thay thế đúng slot cũ nếu WebView đóng đột ngột,
// không làm rò rỉ lượt xem (monitorMaxViewers = 4).
const TABLET_OBSERVER_VIEWER_ID = generateUuid();

export interface DeliveryLiveStreamConfig {
  html: string;
  sessionId: string;
  reloadKey: string;
}

export interface UseDeliveryLiveCameraResult {
  previewState: CameraPreviewState;
  streamConfig: DeliveryLiveStreamConfig | null;
  handleStreamEvent: (rawPayload: string) => void;
  handleStreamError: (message?: string) => void;
  reconnect: () => void;
}

interface OwnedSessionRef {
  sessionId: string;
  viewerToken: string;
  ownedByOverlay: boolean;
}

export function createMissingRobotCameraState(sessionKey: string): CameraPreviewState {
  return {
    ...createInitialCameraPreviewState(sessionKey),
    feedStatus: 'unavailable_endpoint',
    errorMessage: 'Không xác định được robot thực thi nhiệm vụ giao hàng. Bấm Kết nối lại.',
  };
}

export interface LiveStreamStatusTransition {
  nextState: CameraPreviewState;
  unmountWebView: boolean;
  endSessionReason: string | null;
}

export function reduceLiveStreamStatusEvent(
  prev: CameraPreviewState,
  msg: { status?: unknown; stage?: unknown; message?: unknown },
  nowMs: number,
): LiveStreamStatusTransition | null {
  const status = String(msg.status || '');
  const stage = typeof msg.stage === 'string' ? msg.stage : null;

  if (status === 'live') {
    return {
      nextState: {
        ...prev,
        feedStatus: 'live',
        hadLiveFrame: true,
        lastFreshFrameAtMs: nowMs,
        errorMessage: null,
      },
      unmountWebView: false,
      endSessionReason: null,
    };
  }

  if (status === 'connecting') {
    return {
      nextState: {
        ...prev,
        feedStatus: 'connecting',
        errorMessage: null,
      },
      unmountWebView: false,
      endSessionReason: null,
    };
  }

  if (status === 'stale') {
    // Keep streamConfig & BE session alive on normal stale so Pi's delayed/resumed frames recover automatically.
    return {
      nextState: {
        ...prev,
        feedStatus: 'stale',
        dataUri: null,
        lastFreshFrameAtMs: null,
        errorMessage:
          typeof msg.message === 'string' && msg.message.trim()
            ? msg.message.trim()
            : 'Hình ảnh camera tạm đứng hoặc chưa nhận được khung hình mới.',
      },
      unmountWebView: stage === 'duplicate_identity',
      endSessionReason: null,
    };
  }

  if (status === 'network_error') {
    return {
      nextState: {
        ...prev,
        feedStatus: 'network_error',
        dataUri: null,
        lastFreshFrameAtMs: null,
        errorMessage:
          typeof msg.message === 'string' && msg.message.trim()
            ? msg.message.trim()
            : 'Mất tín hiệu hình ảnh từ camera robot.',
      },
      unmountWebView: true,
      endSessionReason: null,
    };
  }

  return null;
}

export function useDeliveryLiveCamera(params: {
  active: boolean;
  robotId: string | null | undefined;
  sessionKey: string;
}): UseDeliveryLiveCameraResult {
  const { active, robotId, sessionKey } = params;
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [previewState, setPreviewState] = useState<CameraPreviewState>(() =>
    createInitialCameraPreviewState(sessionKey),
  );
  const [streamConfig, setStreamConfig] = useState<DeliveryLiveStreamConfig | null>(null);

  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const activeRef = useRef(active);
  activeRef.current = active;

  const ownedSessionRef = useRef<OwnedSessionRef | null>(null);
  const ownedSessionHistoryRef = useRef<Set<string>>(new Set());
  const closingPromiseRef = useRef<Promise<void> | null>(null);
  const autoRetryCountRef = useRef(0);
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearAutoRetryTimer = useCallback(() => {
    if (autoRetryTimerRef.current) {
      clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
  }, []);

  const releaseSession = useCallback((_reason = 'DELIVERY_AUTH_CLOSED'): Promise<void> => {
    // MONITOR observer chỉ ngắt kết nối LiveKit phía tablet, không gọi POST /end để không đá các người xem khác.
    ownedSessionRef.current = null;
    closingPromiseRef.current = null;
    return Promise.resolve();
  }, []);

  const scheduleAutoRetry = useCallback(() => {
    if (!activeRef.current) return;
    if (autoRetryCountRef.current >= MAX_AUTO_RETRIES) return;
    if (autoRetryTimerRef.current) return;
    autoRetryCountRef.current += 1;
    autoRetryTimerRef.current = setTimeout(() => {
      autoRetryTimerRef.current = null;
      if (!activeRef.current) return;
      if (ownedSessionRef.current?.sessionId) {
        ownedSessionHistoryRef.current.add(ownedSessionRef.current.sessionId);
      }
      setStreamConfig(null);
      void releaseSession('DELIVERY_AUTH_AUTO_RETRY');
      setPreviewState(createInitialCameraPreviewState(sessionKeyRef.current));
      setReconnectNonce((n) => n + 1);
    }, AUTO_RETRY_DELAY_MS);
  }, [releaseSession]);

  useEffect(() => {
    clearAutoRetryTimer();
    autoRetryCountRef.current = 0;
    ownedSessionHistoryRef.current.clear();
    setPreviewState(createInitialCameraPreviewState(sessionKey));
    setStreamConfig(null);
  }, [clearAutoRetryTimer, sessionKey]);

  useEffect(() => {
    const targetRobotId = robotId?.trim() || null;
    if (!active) {
      clearAutoRetryTimer();
      setStreamConfig(null);
      setPreviewState(createInitialCameraPreviewState(sessionKey));
      void releaseSession('DELIVERY_AUTH_CLOSED');
      return;
    }

    if (!targetRobotId) {
      setStreamConfig(null);
      void releaseSession('DELIVERY_AUTH_CLOSED');
      setPreviewState(createMissingRobotCameraState(sessionKey));
      console.info('[DELIVERY_CAMERA]', {
        stage: 'missing_robot_id',
        sessionKey,
      });
      return;
    }

    let cancelled = false;
    const abortCtrl = new AbortController();
    let healthTimer: ReturnType<typeof setInterval> | null = null;
    const activeSessionKey = sessionKey;
    const openStartedAtMs = Date.now();

    setStreamConfig(null);
    setPreviewState(createInitialCameraPreviewState(activeSessionKey));

    const startLiveStream = async () => {
      try {
        if (closingPromiseRef.current) {
          await closingPromiseRef.current.catch(() => {});
        }
        if (cancelled) return;

        const creds = await openDeliveryMonitorSession({
          robotId: targetRobotId,
          signal: abortCtrl.signal,
          viewerId: TABLET_OBSERVER_VIEWER_ID,
          previouslyOwnedSessionIds: ownedSessionHistoryRef.current,
          getViewerSession: () => robotMapService.getViewerSession(),
        });

        if (cancelled) {
          return;
        }

        if (creds.ownedByOverlay) {
          ownedSessionHistoryRef.current.add(creds.sessionId);
        }
        ownedSessionRef.current = {
          sessionId: creds.sessionId,
          viewerToken: creds.viewerToken,
          ownedByOverlay: creds.ownedByOverlay,
        };

        console.info('[DELIVERY_CAMERA]', {
          stage: 'monitor_session_ready',
          sessionKey: activeSessionKey,
          robotId: creds.robotId,
          sessionId: creds.sessionId,
          observerMode: true,
          ownedByOverlay: creds.ownedByOverlay,
          elapsedMs: Date.now() - openStartedAtMs,
        });

        const html = buildDeliveryCameraWebViewHtml({
          livekitUrl: creds.url,
          livekitToken: creds.token,
          robotId: creds.robotId,
          sessionKey: activeSessionKey,
        });

        setStreamConfig({
          html,
          sessionId: creds.sessionId,
          reloadKey: `${activeSessionKey}:${creds.sessionId}:${reconnectNonce}`,
        });

        healthTimer = setInterval(() => {
          if (cancelled) return;
          void getDeliveryMonitorSessionState(
            creds.sessionId,
            creds.viewerToken,
            undefined,
            abortCtrl.signal,
          )
            .then((view) => {
              if (cancelled || !view) return;
              if (['ENDED', 'FAILED', 'EXPIRED'].includes(String(view.state || '').toUpperCase())) {
                if (ownedSessionRef.current?.sessionId === creds.sessionId) {
                  ownedSessionRef.current = null;
                }
                setStreamConfig(null);
                console.info('[DELIVERY_CAMERA]', {
                  stage: 'monitor_session_ended_remote',
                  sessionKey: activeSessionKey,
                  robotId: creds.robotId,
                  sessionId: creds.sessionId,
                  endReason: view.endReason ?? null,
                });
                setPreviewState((prev) =>
                  prev.sessionKey !== activeSessionKey
                    ? prev
                    : {
                        ...prev,
                        feedStatus: 'stale',
                        dataUri: null,
                        errorMessage:
                          view.endReason === 'SOS_PREEMPTED_MONITOR'
                            ? 'Camera tạm nhường cho phiên SOS khẩn cấp.'
                            : view.endReason === 'FALL_REVIEW_PREEMPTED_MONITOR'
                              ? 'Camera tạm nhường cho phiên kiểm tra cảnh báo té ngã.'
                              : 'Phiên xem camera trên robot đã kết thúc. Bấm Kết nối lại.',
                      },
                );
              }
            })
            .catch(() => {});
        }, SESSION_HEALTH_POLL_MS);
      } catch (err) {
        if (cancelled || (err instanceof Error && err.message === 'ABORTED')) {
          return;
        }
        const translated = translateDeliveryCameraError(err);
        console.info('[DELIVERY_CAMERA]', {
          stage: 'monitor_session_open_failed',
          sessionKey: activeSessionKey,
          robotId: targetRobotId,
          feedStatus: translated.feedStatus,
          elapsedMs: Date.now() - openStartedAtMs,
        });
        setStreamConfig(null);
        setPreviewState((prev) =>
          prev.sessionKey !== activeSessionKey
            ? prev
            : {
                ...prev,
                feedStatus: translated.feedStatus,
                dataUri: null,
                errorMessage: translated.message,
              },
        );
      }
    };

    void startLiveStream();

    return () => {
      cancelled = true;
      clearAutoRetryTimer();
      abortCtrl.abort();
      if (healthTimer) clearInterval(healthTimer);
      setStreamConfig(null);
      void releaseSession('DELIVERY_AUTH_CLOSED');
    };
  }, [active, clearAutoRetryTimer, reconnectNonce, releaseSession, robotId, sessionKey]);

  const handleStreamEvent = useCallback(
    (rawPayload: string) => {
      let msg: any = null;
      try {
        msg = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
      } catch {
        return;
      }
      if (!msg || msg.type !== 'camera_status') return;
      if (msg.sessionKey !== sessionKeyRef.current) return;

      const status = String(msg.status || '');
      const stage = typeof msg.stage === 'string' ? msg.stage : null;
      const nowMs = getServerNowMs();

      if (status === 'live') {
        clearAutoRetryTimer();
        autoRetryCountRef.current = 0;
      } else if (
        status === 'network_error' ||
        (status === 'stale' && stage === 'first_frame_timeout')
      ) {
        if (ownedSessionRef.current?.sessionId) {
          ownedSessionHistoryRef.current.add(ownedSessionRef.current.sessionId);
        }
        scheduleAutoRetry();
      }

      if (status === 'live' || status === 'stale' || status === 'network_error') {
        console.info('[DELIVERY_CAMERA]', {
          stage: stage || status,
          status,
          sessionKey: msg.sessionKey,
          sessionId: ownedSessionRef.current?.sessionId ?? null,
          ...(status === 'live'
            ? {
                videoWidth: typeof msg.videoWidth === 'number' ? msg.videoWidth : null,
                videoHeight: typeof msg.videoHeight === 'number' ? msg.videoHeight : null,
              }
            : {}),
        });
      }

      const probe = reduceLiveStreamStatusEvent(
        createInitialCameraPreviewState(sessionKeyRef.current),
        msg,
        nowMs,
      );
      if (!probe) return;

      if (probe.unmountWebView) {
        setStreamConfig(null);
      }
      if (probe.endSessionReason) {
        void releaseSession(probe.endSessionReason);
      }

      setPreviewState((prev) => {
        if (prev.sessionKey !== sessionKeyRef.current) return prev;
        return reduceLiveStreamStatusEvent(prev, msg, nowMs)?.nextState ?? prev;
      });
    },
    [clearAutoRetryTimer, releaseSession, scheduleAutoRetry],
  );

  const handleStreamError = useCallback(
    (message?: string) => {
      setStreamConfig(null);
      void releaseSession('DELIVERY_AUTH_WEBVIEW_ERROR');
      setPreviewState((prev) =>
        prev.sessionKey !== sessionKeyRef.current
          ? prev
          : {
              ...prev,
              feedStatus: 'network_error',
              dataUri: null,
              lastFreshFrameAtMs: null,
              errorMessage:
                message?.trim() || 'Lỗi hiển thị luồng camera trên thiết bị. Bấm Kết nối lại.',
            },
      );
    },
    [releaseSession],
  );

  const reconnect = useCallback(() => {
    clearAutoRetryTimer();
    autoRetryCountRef.current = 0;
    if (ownedSessionRef.current?.sessionId) {
      ownedSessionHistoryRef.current.add(ownedSessionRef.current.sessionId);
    }
    setStreamConfig(null);
    void releaseSession('DELIVERY_AUTH_RECONNECT');
    setPreviewState(createInitialCameraPreviewState(sessionKeyRef.current));
    setReconnectNonce((n) => n + 1);
  }, [clearAutoRetryTimer, releaseSession]);

  return {
    previewState:
      previewState.sessionKey === sessionKey
        ? previewState
        : createInitialCameraPreviewState(sessionKey),
    streamConfig,
    handleStreamEvent,
    handleStreamError,
    reconnect,
  };
}
