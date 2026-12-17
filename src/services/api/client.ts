import {
  API_BASE_URL,
  DEFAULT_ROBOT_CODE,
  DEFAULT_ROBOT_ID,
  DEFAULT_DEVICE_SECRET,
  DEFAULT_DEVICE_TOKEN,
  generateUuid,
} from './config';
import { DeviceTokenResponse } from './types';
import { getServerNowMs, recordServerTimeFromHeaders } from './serverClock';

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  requiresAuth?: boolean;
  timeoutMs?: number;
}

interface DeviceJwtClaims {
  robotId?: string;
  robotCode?: string;
  exp?: number;
}

const TOKEN_REFRESH_BUFFER_MS = 60_000;

interface ActiveTokenRefresh {
  key: string;
  controller: AbortController;
  promise: Promise<string | null>;
  waiters: number;
  cancelledByWaiters: boolean;
}

function decodeBase64Url(input: string): string {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  if (typeof globalThis.atob === 'function') {
    return globalThis.atob(padded);
  }
  const B = (globalThis as { Buffer?: { from(s: string, enc: string): { toString(enc: string): string } } }).Buffer;
  if (B) {
    return B.from(padded, 'base64').toString('utf8');
  }
  throw new Error('Base64 decoder unavailable');
}

export function parseDeviceJwtClaims(token: string): DeviceJwtClaims | null {
  try {
    const parts = token.split('.');
    const payload = parts[1];
    if (!payload) return null;
    const json = decodeBase64Url(payload);
    return JSON.parse(json) as DeviceJwtClaims;
  } catch {
    return null;
  }
}

class ApiClient {
  private pairedDevice: { code: string; secret: string } | null = null;
  private baseUrl: string = API_BASE_URL;
  private token: string | null = null;
  private robotId: string | null = null;
  private tokenExpiresAt: number = 0;
  private lastAuthError: string | null = null;
  private activeTokenRefresh: ActiveTokenRefresh | null = null;

  constructor() {
    if (DEFAULT_DEVICE_TOKEN) {
      this.applyPreissuedToken(DEFAULT_DEVICE_TOKEN);
    }
  }

  public applyPreissuedToken(jwtToken: string): boolean {
    const trimmed = jwtToken.trim();
    if (!trimmed) return false;
    const claims = parseDeviceJwtClaims(trimmed);
    const now = getServerNowMs();
    const expMs = typeof claims?.exp === 'number' ? claims.exp * 1000 : now + 3600 * 1000;
    if (expMs <= now + 5_000) {
      this.lastAuthError = `Device JWT đã hết hạn (${new Date(expMs).toISOString()})`;
      console.warn('[API AUTH] Token cấu hình đã hết hạn:', new Date(expMs).toISOString());
      return false;
    }
    this.token = trimmed;
    this.robotId = claims?.robotId || DEFAULT_ROBOT_ID || null;
    this.tokenExpiresAt = expMs;
    this.lastAuthError = null;
    console.log('[API AUTH] Đã nạp Device JWT', {
      robotId: this.robotId,
      robotCode: claims?.robotCode || DEFAULT_ROBOT_CODE,
      expiresAt: new Date(expMs).toISOString(),
    });
    return true;
  }

  public setBaseUrl(url: string) {
    this.baseUrl = url.replace(/\/+$/, '');
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public getRobotId(): string | null {
    return this.robotId || DEFAULT_ROBOT_ID || null;
  }

  public getLastAuthError(): string | null {
    return this.lastAuthError;
  }

  public setToken(token: string, robotId?: string, expiresInMs = 3600 * 1000) {
    this.token = token;
    if (robotId) this.robotId = robotId;
    this.tokenExpiresAt = getServerNowMs() + expiresInMs;
    this.lastAuthError = null;
  }

  public clearToken() {
    this.token = null;
    this.tokenExpiresAt = 0;
    this.lastAuthError = null;
    this.activeTokenRefresh = null;
  }

  public canAuthenticateDevice(): boolean {
    return Boolean(this.token || this.pairedDevice?.secret || DEFAULT_DEVICE_SECRET);
  }

  public async pairDevice(code: string, secret: string): Promise<void> {
    this.clearToken();
    this.robotId = null;
    this.pairedDevice = null;
    const token = await this.ensureDeviceToken(code, secret);
    if (!token || !this.robotId) {
      this.clearToken();
      throw new Error('Chưa ghép được robot. Kiểm tra mã robot, khóa thiết bị và kết nối mạng.');
    }
    this.pairedDevice = { code, secret };
  }

  private isCachedTokenFresh(bufferMs = TOKEN_REFRESH_BUFFER_MS): boolean {
    return Boolean(this.token && this.tokenExpiresAt > getServerNowMs() + bufferMs);
  }

  /**
   * Refresh Device JWT when missing, expired, or within the pre-expiry buffer
   * (e.g. when returning to foreground after tablet sleep).
   */
  public async refreshDeviceTokenIfNeeded(
    robotCode = this.pairedDevice?.code ?? DEFAULT_ROBOT_CODE,
    deviceSecret = this.pairedDevice?.secret ?? DEFAULT_DEVICE_SECRET,
  ): Promise<string | null> {
    if (this.isCachedTokenFresh(TOKEN_REFRESH_BUFFER_MS)) {
      return this.token;
    }
    return this.ensureDeviceToken(robotCode, deviceSecret);
  }

  /**
   * Acquire or refresh deviceBearerAuth token using robotCode and deviceSecret.
   * Coalesces concurrent callers with identical config into one /pi/auth/token request
   * while tracking active waiters so one caller's AbortSignal does not cancel others.
   */
  public async ensureDeviceToken(
    robotCode = this.pairedDevice?.code ?? DEFAULT_ROBOT_CODE,
    deviceSecret = this.pairedDevice?.secret ?? DEFAULT_DEVICE_SECRET,
    signal?: AbortSignal,
    timeoutMs = 10_000,
  ): Promise<string | null> {
    if (this.isCachedTokenFresh(TOKEN_REFRESH_BUFFER_MS)) {
      this.lastAuthError = null;
      return this.token;
    }

    if (signal?.aborted) {
      if (!this.activeTokenRefresh) {
        this.lastAuthError = 'Yêu cầu xác thực đã bị hủy.';
      }
      return null;
    }

    const refreshKey = `${this.baseUrl}|${robotCode}|${deviceSecret}`;
    let entry = this.activeTokenRefresh;

    if (!entry || entry.key !== refreshKey) {
      // Invalidate any stale/expired token immediately before network acquisition
      if (this.tokenExpiresAt > 0 && this.tokenExpiresAt <= getServerNowMs() + 5_000) {
        this.token = null;
      }

      const sharedController = new AbortController();
      const createdEntry: ActiveTokenRefresh = {
        key: refreshKey,
        controller: sharedController,
        waiters: 0,
        cancelledByWaiters: false,
        promise: Promise.resolve(null),
      };
      createdEntry.promise = this.executeTokenFetch(
        robotCode,
        deviceSecret,
        createdEntry,
        timeoutMs,
      ).finally(() => {
        if (this.activeTokenRefresh === createdEntry) {
          this.activeTokenRefresh = null;
        }
      });
      this.activeTokenRefresh = createdEntry;
      entry = createdEntry;
    }

    return this.awaitRefreshWithCallerSignal(entry, signal);
  }

  private awaitRefreshWithCallerSignal(
    entry: ActiveTokenRefresh,
    signal?: AbortSignal,
  ): Promise<string | null> {
    entry.waiters += 1;

    if (!signal) {
      return entry.promise.finally(() => {
        entry.waiters = Math.max(0, entry.waiters - 1);
      });
    }

    return new Promise<string | null>((resolve) => {
      let settled = false;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        entry.waiters = Math.max(0, entry.waiters - 1);
        if (entry.waiters === 0) {
          entry.cancelledByWaiters = true;
          this.lastAuthError = 'Yêu cầu xác thực đã bị hủy.';
          if (this.activeTokenRefresh === entry) {
            this.activeTokenRefresh = null;
          }
          entry.controller.abort();
        }
        resolve(null);
      };

      signal.addEventListener('abort', onAbort, { once: true });

      entry.promise.then(
        (tok) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          entry.waiters = Math.max(0, entry.waiters - 1);
          resolve(tok);
        },
        () => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          entry.waiters = Math.max(0, entry.waiters - 1);
          resolve(null);
        },
      );
    });
  }

  private async executeTokenFetch(
    robotCode: string,
    deviceSecret: string,
    entry: ActiveTokenRefresh,
    timeoutMs: number,
  ): Promise<string | null> {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      entry.controller.abort();
    }, timeoutMs);

    try {
      const authUrl = `${this.baseUrl}/api/v1/pi/auth/token`;
      console.log(`[API AUTH] POST ${authUrl} (robotCode=${robotCode})`);
      const response = await fetch(authUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Request-ID': generateUuid(),
        },
        body: JSON.stringify({ robotCode, deviceSecret }),
        signal: entry.controller.signal,
      });

      recordServerTimeFromHeaders(response.headers);

      if (response.ok) {
        const data: DeviceTokenResponse = await response.json();
        const claims =
          typeof data.accessToken === 'string' ? parseDeviceJwtClaims(data.accessToken) : null;
        const parsedExpiresAt = data.expiresAt ? Date.parse(data.expiresAt) : NaN;
        const claimExpiresAt = typeof claims?.exp === 'number' ? claims.exp * 1000 : NaN;
        const expMs = Number.isFinite(parsedExpiresAt)
          ? parsedExpiresAt
          : Number.isFinite(claimExpiresAt)
            ? claimExpiresAt
            : getServerNowMs() + 3600 * 1000;

        this.token = data.accessToken;
        this.robotId = data.robotId || claims?.robotId || this.robotId;
        this.tokenExpiresAt = expMs;
        this.lastAuthError = null;
        console.log(`[API AUTH] OK robotId=${this.robotId}`);
        return this.token;
      }

      const errorText = await response.text().catch(() => '');
      this.lastAuthError = `HTTP ${response.status}${errorText ? `: ${errorText}` : response.statusText ? `: ${response.statusText}` : ''}`;
      console.warn(`[API AUTH] Lỗi (${this.baseUrl}):`, this.lastAuthError);
    } catch (err: unknown) {
      // React Native may reject an aborted fetch with TypeError rather than AbortError.
      // The signal and our timer identify the cause regardless of native error wording.
      this.lastAuthError = timedOut
        ? `Quá thời gian chờ xác thực (${Math.round(timeoutMs / 1000)}s) tới ${this.baseUrl}. Kiểm tra backend và địa chỉ API.`
        : entry.cancelledByWaiters || entry.controller.signal.aborted
          ? 'Yêu cầu xác thực đã bị hủy.'
          : err instanceof Error
            ? err.message
            : String(err);
      console.warn(`[API AUTH] Lỗi kết nối (${this.baseUrl}):`, this.lastAuthError);
    } finally {
      clearTimeout(timer);
    }

    if (this.tokenExpiresAt > 0 && this.tokenExpiresAt <= getServerNowMs()) {
      this.token = null;
    }
    return this.token;
  }

  private async fetchWithTimeout(
    fullUrl: string,
    init: { method: string; headers: Record<string, string>; body?: string },
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(fullUrl, {
        ...init,
        signal: controller.signal,
      });
      recordServerTimeFromHeaders(res.headers);
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Universal fetch with error handling, headers, and idempotent 401 retry
   */
  public async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const {
      method = 'GET',
      headers = {},
      body,
      requiresAuth = path.startsWith('/api/v1/pi/'),
      timeoutMs = 10_000,
    } = options;

    const requestId = (headers['X-Request-ID'] as string) || generateUuid();
    const reqHeaders: Record<string, string> = {
      Accept: 'application/json',
      'X-Request-ID': requestId,
      ...headers,
    };

    const serializedBody = body !== undefined ? JSON.stringify(body) : undefined;
    if (serializedBody !== undefined) {
      reqHeaders['Content-Type'] = 'application/json';
      if (!reqHeaders['Idempotency-Key']) {
        reqHeaders['Idempotency-Key'] = requestId;
      }
    }

    if (requiresAuth) {
      const token = await this.ensureDeviceToken();
      if (!token) {
        throw new Error(
          `Robot chưa xác thực được với máy chủ (${this.baseUrl}): ${this.lastAuthError || 'Chưa có Device token'}`,
        );
      }
      reqHeaders.Authorization = `Bearer ${token}`;
    }

    const fullUrl = path.startsWith('http') ? path : `${this.baseUrl}${path}`;

    try {
      let res = await this.fetchWithTimeout(
        fullUrl,
        { method, headers: reqHeaders, body: serializedBody },
        timeoutMs,
      );

      if (res.status === 401 && requiresAuth) {
        console.warn(`[API AUTH] 401 on ${method} ${path} — làm mới Device token và thử lại 1 lần`);
        this.token = null;
        this.tokenExpiresAt = 0;
        const freshToken = await this.ensureDeviceToken();
        if (!freshToken) {
          const errorText = await res.text().catch(() => '');
          throw new Error(
            `API Error [401] ${path}: ${errorText || res.statusText} (làm mới token thất bại: ${this.lastAuthError || 'unknown'})`,
          );
        }
        const retryHeaders = {
          ...reqHeaders,
          Authorization: `Bearer ${freshToken}`,
        };
        res = await this.fetchWithTimeout(
          fullUrl,
          { method, headers: retryHeaders, body: serializedBody },
          timeoutMs,
        );
      }

      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        throw new Error(
          `API Error [${res.status}] ${path}: ${errorText || res.statusText}`,
        );
      }

      if (res.status === 204) {
        return {} as T;
      }

      return (await res.json()) as T;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[API ERR] ${method} ${fullUrl}:`, message);
      throw new Error(`Kết nối API thất bại (${path}): ${message}`);
    }
  }
}

export const apiClient = new ApiClient();
