import { generateUuid } from '../../services/api/config';
import type { CameraFeedStatus } from './cameraPreviewState';

const DEFAULT_MEDIA_API_BASE = 'https://mediassistrover.duckdns.org/api/v1';
const OPEN_STATES = new Set(['RINGING', 'CONNECTING', 'ACTIVE', 'RECONNECTING']);
const DEFAULT_OBSERVER_WAIT_TIMEOUT_MS = 12_000;
const DEFAULT_OBSERVER_POLL_INTERVAL_MS = 400;
const STALE_DEVICE_SEEN_MS = 25_000;
const MAX_REUSABLE_SESSION_AGE_MS = 570_000;

export interface MediaSessionView {
  sessionId: string;
  robotId: string;
  incidentId?: string | null;
  staffAccountId?: string | null;
  mode: 'MONITOR' | 'ASSIST';
  state: string;
  createdAt?: string | null;
  expiresAt?: string | null;
  deviceSeenAt?: string | null;
  endReason?: string | null;
}

export interface DeliveryLiveCameraCredentials {
  sessionId: string;
  robotId: string;
  url: string;
  token: string;
  expiresAt: string | null;
  ownedByOverlay: boolean;
  viewerToken: string;
  viewerId: string;
}

export type DeliveryLiveCameraErrorCode =
  | 'MEDIA_DISABLED'
  | 'MEDIA_CONFIGURATION_INVALID'
  | 'MEDIA_EXTERNAL_WSS_ORIGIN_REQUIRED'
  | 'MEDIA_DEVICE_NOT_CONNECTED'
  | 'MEDIA_CAMERA_CONNECTING'
  | 'MEDIA_OBSERVERS_REQUIRE_MONITOR'
  | 'MEDIA_WAITING_FOR_STAFF'
  | 'MEDIA_SESSION_CLOSED'
  | 'ROBOT_MEDIA_SESSION_ALREADY_OPEN'
  | 'MEDIA_AUTH_UNAVAILABLE'
  | 'MEDIA_SERVER_UNAVAILABLE'
  | 'NETWORK_ERROR'
  | 'ABORTED'
  | 'UNKNOWN';

export class DeliveryCameraMediaError extends Error {
  public readonly code: DeliveryLiveCameraErrorCode;
  public readonly httpStatus?: number;

  constructor(code: DeliveryLiveCameraErrorCode, message: string, httpStatus?: number) {
    super(message);
    this.name = 'DeliveryCameraMediaError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function isOpenMonitorSessionForRobot(
  session: MediaSessionView | null | undefined,
  robotId: string,
  _viewerAccountId?: string | null,
  nowMs = Date.now(),
): boolean {
  if (!session || !session.sessionId || !robotId) {
    return false;
  }
  if (session.robotId.toLowerCase() !== robotId.toLowerCase()) {
    return false;
  }
  if (session.mode !== 'MONITOR') {
    return false;
  }
  if (session.incidentId) {
    return false;
  }
  if (!OPEN_STATES.has(String(session.state || '').toUpperCase())) {
    return false;
  }
  let hasValidExpiresAt = false;
  if (session.expiresAt) {
    const expMs = Date.parse(session.expiresAt);
    if (!Number.isFinite(expMs) || expMs <= nowMs + 15_000) {
      return false;
    }
    hasValidExpiresAt = true;
  }
  if (session.deviceSeenAt) {
    const seenMs = Date.parse(session.deviceSeenAt);
    if (Number.isFinite(seenMs) && nowMs - seenMs > STALE_DEVICE_SEEN_MS) {
      return false;
    }
  }
  if (!hasValidExpiresAt && session.createdAt) {
    const createdMs = Date.parse(session.createdAt);
    if (Number.isFinite(createdMs) && nowMs - createdMs > MAX_REUSABLE_SESSION_AGE_MS) {
      return false;
    }
  }
  return true;
}

export function translateDeliveryCameraError(
  codeOrError: unknown,
): { feedStatus: CameraFeedStatus; message: string } {
  const code =
    codeOrError instanceof DeliveryCameraMediaError
      ? codeOrError.code
      : typeof codeOrError === 'string'
        ? codeOrError
        : codeOrError instanceof Error
          ? codeOrError.message
          : 'UNKNOWN';

  const normalized = String(code || '').toUpperCase();
  if (normalized.includes('MEDIA_CAMERA_CONNECTING')) {
    return {
      feedStatus: 'stale',
      message: 'Robot đang kết nối camera trực tiếp. Bấm Kết nối lại sau vài giây.',
    };
  }
  if (normalized.includes('MEDIA_WAITING_FOR_STAFF')) {
    return {
      feedStatus: 'unavailable_endpoint',
      message: 'Phiên camera đang chờ nhân viên xác nhận trên hệ thống.',
    };
  }
  if (normalized.includes('MEDIA_OBSERVERS_REQUIRE_MONITOR')) {
    return {
      feedStatus: 'unavailable_endpoint',
      message: 'Camera robot đang ở chế độ đàm thoại SOS khẩn cấp.',
    };
  }
  if (normalized.includes('MEDIA_DEVICE_NOT_CONNECTED')) {
    return {
      feedStatus: 'unavailable_endpoint',
      message: 'Dịch vụ camera trực tiếp trên robot chưa kết nối máy chủ.',
    };
  }
  if (
    normalized.includes('MEDIA_DISABLED') ||
    normalized.includes('MEDIA_CONFIGURATION_INVALID') ||
    normalized.includes('MEDIA_EXTERNAL_WSS_ORIGIN_REQUIRED')
  ) {
    return {
      feedStatus: 'unavailable_endpoint',
      message: 'Máy chủ chưa bật dịch vụ camera trực tiếp LiveKit.',
    };
  }
  if (normalized.includes('ROBOT_MEDIA_SESSION_ALREADY_OPEN')) {
    return {
      feedStatus: 'unavailable_endpoint',
      message: 'Camera robot đang được sử dụng bởi phiên khác. Bấm Kết nối lại để thử lại.',
    };
  }
  if (normalized.includes('MEDIA_AUTH_UNAVAILABLE')) {
    return {
      feedStatus: 'unavailable_endpoint',
      message: 'Chưa xác thực được quyền xem camera trực tiếp.',
    };
  }
  if (
    normalized.includes('MEDIA_SERVER_UNAVAILABLE') ||
    normalized.includes('NETWORK_ERROR') ||
    normalized.includes('FAILED TO FETCH') ||
    normalized.includes('TIMEOUT')
  ) {
    return {
      feedStatus: 'network_error',
      message: 'Mất kết nối tới máy chủ camera trực tiếp. Bấm Kết nối lại để thử lại.',
    };
  }
  return {
    feedStatus: 'network_error',
    message:
      codeOrError instanceof Error && codeOrError.message
        ? codeOrError.message
        : 'Chưa kết nối được luồng camera trực tiếp. Bấm Kết nối lại để thử lại.',
  };
}

function classifyHttpFailure(status: number, bodyText: string): DeliveryCameraMediaError {
  let detail = bodyText;
  let errorField = '';
  try {
    const parsed = JSON.parse(bodyText);
    const data = parsed?.data ?? parsed;
    detail = String(data?.message || data?.error || bodyText || '');
    errorField = String(data?.error || '');
  } catch {
    // plain text fallback
  }
  const combined = `${errorField} ${detail}`.toUpperCase();
  if (combined.includes('MEDIA_CAMERA_CONNECTING')) {
    return new DeliveryCameraMediaError('MEDIA_CAMERA_CONNECTING', 'MEDIA_CAMERA_CONNECTING', status);
  }
  if (combined.includes('MEDIA_OBSERVERS_REQUIRE_MONITOR')) {
    return new DeliveryCameraMediaError('MEDIA_OBSERVERS_REQUIRE_MONITOR', 'MEDIA_OBSERVERS_REQUIRE_MONITOR', status);
  }
  if (combined.includes('MEDIA_WAITING_FOR_STAFF')) {
    return new DeliveryCameraMediaError('MEDIA_WAITING_FOR_STAFF', 'MEDIA_WAITING_FOR_STAFF', status);
  }
  if (combined.includes('MEDIA_SESSION_CLOSED')) {
    return new DeliveryCameraMediaError('MEDIA_SESSION_CLOSED', 'MEDIA_SESSION_CLOSED', status);
  }
  if (combined.includes('MEDIA_DEVICE_NOT_CONNECTED')) {
    return new DeliveryCameraMediaError('MEDIA_DEVICE_NOT_CONNECTED', 'MEDIA_DEVICE_NOT_CONNECTED', status);
  }
  if (status === 409 || combined.includes('ROBOT_MEDIA_SESSION_ALREADY_OPEN')) {
    return new DeliveryCameraMediaError('ROBOT_MEDIA_SESSION_ALREADY_OPEN', 'ROBOT_MEDIA_SESSION_ALREADY_OPEN', status);
  }
  if (combined.includes('MEDIA_DISABLED')) {
    return new DeliveryCameraMediaError('MEDIA_DISABLED', 'MEDIA_DISABLED', status);
  }
  if (combined.includes('MEDIA_CONFIGURATION_INVALID')) {
    return new DeliveryCameraMediaError('MEDIA_CONFIGURATION_INVALID', 'MEDIA_CONFIGURATION_INVALID', status);
  }
  if (combined.includes('MEDIA_EXTERNAL_WSS_ORIGIN_REQUIRED')) {
    return new DeliveryCameraMediaError('MEDIA_EXTERNAL_WSS_ORIGIN_REQUIRED', 'MEDIA_EXTERNAL_WSS_ORIGIN_REQUIRED', status);
  }
  if (combined.includes('MEDIA_SERVER_UNAVAILABLE')) {
    return new DeliveryCameraMediaError('MEDIA_SERVER_UNAVAILABLE', 'MEDIA_SERVER_UNAVAILABLE', status);
  }
  if (status === 401 || status === 403) {
    return new DeliveryCameraMediaError('MEDIA_AUTH_UNAVAILABLE', 'MEDIA_AUTH_UNAVAILABLE', status);
  }
  if (status >= 500) {
    return new DeliveryCameraMediaError('NETWORK_ERROR', detail || `HTTP ${status}`, status);
  }
  return new DeliveryCameraMediaError('UNKNOWN', detail || `HTTP ${status}`, status);
}

async function fetchJson(
  url: string,
  options: { method?: 'GET' | 'POST'; token: string; body?: unknown; signal?: AbortSignal },
): Promise<any> {
  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${options.token}`,
      Accept: 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw classifyHttpFailure(res.status, text);
  }
  const json = await res.json().catch(() => null);
  return json?.data !== undefined ? json.data : json;
}

export async function endDeliveryMonitorSession(
  sessionId: string,
  viewerToken: string,
  reason = 'DELIVERY_AUTH_CLOSED',
  baseUrl?: string,
): Promise<void> {
  if (!sessionId || !viewerToken) return;
  const apiBase = (baseUrl || DEFAULT_MEDIA_API_BASE).replace(/\/+$/, '');
  try {
    await fetch(`${apiBase}/media-sessions/${encodeURIComponent(sessionId)}/end`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${viewerToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ reason }),
    });
  } catch {
    // Cleanup best-effort: never throw when closing/unmounting overlay
  }
}

export async function getDeliveryMonitorSessionState(
  sessionId: string,
  viewerToken: string,
  baseUrl?: string,
  signal?: AbortSignal,
): Promise<MediaSessionView | null> {
  if (!sessionId || !viewerToken) return null;
  const apiBase = (baseUrl || DEFAULT_MEDIA_API_BASE).replace(/\/+$/, '');
  const data = await fetchJson(`${apiBase}/media-sessions/${encodeURIComponent(sessionId)}`, {
    method: 'GET',
    token: viewerToken,
    signal,
  });
  if (!data || typeof data.sessionId !== 'string') return null;
  return data as MediaSessionView;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new DeliveryCameraMediaError('ABORTED', 'ABORTED');
  }
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', onAbort);
      reject(new DeliveryCameraMediaError('ABORTED', 'ABORTED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      timer = null;
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
  });
}

export async function openDeliveryMonitorSession(params: {
  robotId: string;
  baseUrl?: string;
  signal?: AbortSignal;
  viewerId?: string;
  observerWaitTimeoutMs?: number;
  observerPollIntervalMs?: number;
  previouslyOwnedSessionIds?: ReadonlySet<string>;
  getViewerSession: () => Promise<{ token: string; accountId: string | null } | null>;
}): Promise<DeliveryLiveCameraCredentials> {
  const apiBase = (params.baseUrl || DEFAULT_MEDIA_API_BASE).replace(/\/+$/, '');
  const signal = params.signal;
  const viewerId = params.viewerId?.trim() || generateUuid();
  const waitTimeoutMs = Math.max(0, params.observerWaitTimeoutMs ?? DEFAULT_OBSERVER_WAIT_TIMEOUT_MS);
  const pollIntervalMs = Math.max(10, params.observerPollIntervalMs ?? DEFAULT_OBSERVER_POLL_INTERVAL_MS);

  const ensureNotAborted = () => {
    if (signal?.aborted) {
      throw new DeliveryCameraMediaError('ABORTED', 'ABORTED');
    }
  };

  ensureNotAborted();
  const viewer = await params.getViewerSession();
  ensureNotAborted();
  if (!viewer?.token) {
    throw new DeliveryCameraMediaError('MEDIA_AUTH_UNAVAILABLE', 'MEDIA_AUTH_UNAVAILABLE');
  }

  try {
    const config = await fetchJson(`${apiBase}/media/configuration`, {
      method: 'GET',
      token: viewer.token,
      signal,
    });
    ensureNotAborted();
    if (!config || config.enabled !== true) {
      throw new DeliveryCameraMediaError('MEDIA_DISABLED', 'MEDIA_DISABLED');
    }

    const sessionsRaw = await fetchJson(`${apiBase}/media-sessions`, {
      method: 'GET',
      token: viewer.token,
      signal,
    }).catch(() => []);
    ensureNotAborted();

    const sessionsList: MediaSessionView[] = Array.isArray(sessionsRaw) ? sessionsRaw : [];
    const openManualMonitorSessions = sessionsList.filter((s) => {
      if (!s || !s.sessionId || !params.robotId) {
        return false;
      }
      if (s.robotId.toLowerCase() !== params.robotId.toLowerCase()) {
        return false;
      }
      if (s.mode !== 'MONITOR' || s.incidentId) {
        return false;
      }
      return OPEN_STATES.has(String(s.state || '').toUpperCase());
    });
    const existing = openManualMonitorSessions.find(
      (s) =>
        isOpenMonitorSessionForRobot(s, params.robotId) &&
        !params.previouslyOwnedSessionIds?.has(s.sessionId),
    );
    const staleOrFailedSessions = openManualMonitorSessions.filter(
      (s) => s.sessionId !== existing?.sessionId,
    );

    const requestObserverToken = async (targetSessionId: string) => {
      const deadline = Date.now() + waitTimeoutMs;
      while (true) {
        ensureNotAborted();
        try {
          const joinRes = await fetchJson(
            `${apiBase}/media-sessions/${encodeURIComponent(targetSessionId)}/observer-token`,
            {
              method: 'POST',
              token: viewer.token,
              body: { viewerId },
              signal,
            },
          );
          ensureNotAborted();
          const url = typeof joinRes?.url === 'string' ? joinRes.url.trim() : '';
          const token = typeof joinRes?.token === 'string' ? joinRes.token.trim() : '';
          if (!url.startsWith('wss://') || !token) {
            throw new DeliveryCameraMediaError(
              'MEDIA_SERVER_UNAVAILABLE',
              'Máy chủ không cấp được thông tin kết nối LiveKit hợp lệ.',
            );
          }
          return {
            url,
            token,
            expiresAt: typeof joinRes?.expiresAt === 'string' ? joinRes.expiresAt : null,
          };
        } catch (tokenErr) {
          ensureNotAborted();
          if (
            tokenErr instanceof DeliveryCameraMediaError &&
            tokenErr.code === 'MEDIA_CAMERA_CONNECTING'
          ) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
              throw tokenErr;
            }
            await sleepWithAbort(Math.min(pollIntervalMs, remaining), signal);
            continue;
          }
          throw tokenErr;
        }
      }
    };

    let sessionId: string | null = null;
    let joinCreds: { url: string; token: string; expiresAt: string | null } | null = null;
    const sessionsToEnd = new Set<string>();

    if (existing?.sessionId) {
      try {
        joinCreds = await requestObserverToken(existing.sessionId);
        sessionId = existing.sessionId;
      } catch (existingErr) {
        ensureNotAborted();
        if (
          existingErr instanceof DeliveryCameraMediaError &&
          (existingErr.code === 'ABORTED' ||
            existingErr.code === 'MEDIA_AUTH_UNAVAILABLE' ||
            existingErr.code === 'MEDIA_OBSERVERS_REQUIRE_MONITOR')
        ) {
          throw existingErr;
        }
        if (
          !(
            existingErr instanceof DeliveryCameraMediaError &&
            existingErr.code === 'MEDIA_SESSION_CLOSED'
          )
        ) {
          sessionsToEnd.add(existing.sessionId);
        }
      }
    }

    if (!joinCreds || !sessionId) {
      for (const staleSession of staleOrFailedSessions) {
        if (staleSession.sessionId) {
          sessionsToEnd.add(staleSession.sessionId);
        }
      }
      for (const targetId of sessionsToEnd) {
        await endDeliveryMonitorSession(
          targetId,
          viewer.token,
          'MONITOR_RECONNECT_RESET',
          apiBase,
        );
        ensureNotAborted();
      }
      const created = (await fetchJson(`${apiBase}/media-sessions`, {
        method: 'POST',
        token: viewer.token,
        body: { robotId: params.robotId, mode: 'MONITOR' },
        signal,
      })) as MediaSessionView | null;
      if (!created?.sessionId) {
        throw new DeliveryCameraMediaError(
          'UNKNOWN',
          'Không mở được phiên xem camera cho robot.',
        );
      }
      sessionId = created.sessionId;
      ensureNotAborted();
      joinCreds = await requestObserverToken(sessionId);
    }

    return {
      sessionId,
      robotId: params.robotId,
      url: joinCreds.url,
      token: joinCreds.token,
      expiresAt: joinCreds.expiresAt,
      ownedByOverlay: false,
      viewerToken: viewer.token,
      viewerId,
    };
  } catch (err) {
    // Shared MONITOR observer never calls POST /end so other concurrent viewers are not disconnected.
    if (err instanceof DeliveryCameraMediaError) {
      throw err;
    }
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new DeliveryCameraMediaError('ABORTED', 'ABORTED');
    }
    throw new DeliveryCameraMediaError(
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Lỗi kết nối tới máy chủ camera.',
    );
  }
}
