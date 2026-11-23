import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-constants', () => ({
  default: {
    expoConfig: {
      hostUri: '127.0.0.1:8081',
    },
  },
}));

import { apiClient } from '../src/services/api/client';
import { recordServerTime, resetServerClock } from '../src/services/api/serverClock';

function makeJwtParts(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.fakesig`;
}

function makeTokenResponse(robotId: string, expiresInSec: number, robotCode = 'mar-v1') {
  const expiresAtMs = Date.now() + expiresInSec * 1000;
  const expiresAt = new Date(expiresAtMs).toISOString();
  const accessToken = makeJwtParts({
    robotId,
    robotCode,
    exp: Math.floor(expiresAtMs / 1000),
  });
  return { accessToken, tokenType: 'Bearer', expiresAt, robotId };
}

describe('ApiClient Device JWT lifecycle & idempotent 401 retry', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    apiClient.setBaseUrl('https://mediassistrover.duckdns.org');
    apiClient.clearToken();
    resetServerClock();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    apiClient.clearToken();
    resetServerClock();
    vi.restoreAllMocks();
  });

  it('re-acquires a fresh Device JWT via POST /api/v1/pi/auth/token when expired', async () => {
    const expiredJwt = makeJwtParts({
      robotId: '0e3f1083-2546-4f45-8004-5eda5cb75a6f',
      robotCode: 'mar-v1',
      exp: Math.floor(Date.now() / 1000) - 120,
    });
    expect(apiClient.applyPreissuedToken(expiredJwt)).toBe(false);

    const tokenRes = makeTokenResponse('0e3f1083-2546-4f45-8004-5eda5cb75a6f', 3600);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify(tokenRes), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    global.fetch = fetchMock;

    const token = await apiClient.ensureDeviceToken('mar-v1', 'secret-val');
    expect(token).toBe(tokenRes.accessToken);
    expect(apiClient.getRobotId()).toBe('0e3f1083-2546-4f45-8004-5eda5cb75a6f');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://mediassistrover.duckdns.org/api/v1/pi/auth/token');
    expect(JSON.parse(init?.body as string)).toEqual({
      robotCode: 'mar-v1',
      deviceSecret: 'secret-val',
    });
  });

  it('coalesces concurrent ensureDeviceToken calls into one fetch and keeps shared fetch alive when one waiter aborts', async () => {
    const tokenRes = makeTokenResponse('robot-01', 3600);
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    global.fetch = fetchMock;

    const abortController1 = new AbortController();
    const p1 = apiClient.ensureDeviceToken('mar-v1', 'sec-1', abortController1.signal);
    const p2 = apiClient.ensureDeviceToken('mar-v1', 'sec-1');
    const p3 = apiClient.ensureDeviceToken('mar-v1', 'sec-1');

    // Only 1 network call issued for 3 concurrent callers
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Caller 1 aborts; p2 and p3 must still receive the refreshed token
    abortController1.abort();
    await expect(p1).resolves.toBeNull();

    resolveFetch(
      new Response(JSON.stringify(tokenRes), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(p2).resolves.toBe(tokenRes.accessToken);
    await expect(p3).resolves.toBe(tokenRes.accessToken);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshDeviceTokenIfNeeded skips fetch when valid and refreshes on foreground resume when expired by server clock', async () => {
    const validToken = makeJwtParts({
      robotId: 'robot-01',
      exp: Math.floor(Date.now() / 1000) + 1800,
    });
    apiClient.applyPreissuedToken(validToken);

    const fetchMock = vi.fn<typeof fetch>();
    global.fetch = fetchMock;

    await expect(apiClient.refreshDeviceTokenIfNeeded('mar-v1', 'sec-1')).resolves.toBe(
      validToken,
    );
    expect(fetchMock).not.toHaveBeenCalled();

    // Simulate server clock 2000s ahead of tablet clock (token now expired on server)
    recordServerTime(new Date(Date.now() + 2_000_000).toISOString());

    const freshToken = makeTokenResponse('robot-01', 3600);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(freshToken), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(apiClient.refreshDeviceTokenIfNeeded('mar-v1', 'sec-1')).resolves.toBe(
      freshToken.accessToken,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries POST /api/v1/pi/incidents/sos ONCE on 401 with fresh token and identical operationKey, Idempotency-Key, and payload', async () => {
    const staleToken = makeJwtParts({
      robotId: 'robot-01',
      exp: Math.floor(Date.now() / 1000) + 1800,
    });
    apiClient.applyPreissuedToken(staleToken);

    const freshTokenRes = makeTokenResponse('robot-01', 3600);
    const sosPayloadEnvelope = {
      protocolVersion: '1.0',
      messageId: 'msg-001',
      operationKey: 'sos-op-19nov',
      robotId: 'robot-01',
      messageType: 'EMERGENCY_SOS',
      payload: {
        mapId: 'f5448b68-db7c-4240-8215-d3de3c8d2934',
        severity: 'CRITICAL',
        description: 'Bệnh nhân yêu cầu trợ giúp y tế khẩn cấp tại trạm Robot',
        xM: 1.25,
        yM: 0.75,
      },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Token expired', { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(freshTokenRes), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            incident: { incidentId: 'inc-retry-1', sosRoutingStatus: 'ASSIGNED' },
            alertId: 'alert-retry-1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    global.fetch = fetchMock;

    const res = await apiClient.request<{
      incident?: { incidentId?: string; sosRoutingStatus?: string };
      alertId?: string;
    }>('/api/v1/pi/incidents/sos', {
      method: 'POST',
      headers: {
        'X-Request-ID': 'req-id-123',
        'Idempotency-Key': 'sos-op-19nov',
      },
      body: sosPayloadEnvelope,
    });

    expect(res.incident?.incidentId).toBe('inc-retry-1');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const [firstUrl, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [authUrl] = fetchMock.mock.calls[1] as [string, RequestInit];
    const [retryUrl, retryInit] = fetchMock.mock.calls[2] as [string, RequestInit];

    expect(firstUrl).toBe('https://mediassistrover.duckdns.org/api/v1/pi/incidents/sos');
    expect(authUrl).toBe('https://mediassistrover.duckdns.org/api/v1/pi/auth/token');
    expect(retryUrl).toBe(firstUrl);

    const firstHeaders = firstInit.headers as Record<string, string>;
    const retryHeaders = retryInit.headers as Record<string, string>;
    expect(firstHeaders.Authorization).toBe(`Bearer ${staleToken}`);
    expect(retryHeaders.Authorization).toBe(`Bearer ${freshTokenRes.accessToken}`);
    expect(retryHeaders['Idempotency-Key']).toBe('sos-op-19nov');
    expect(retryHeaders['X-Request-ID']).toBe('req-id-123');
    expect(retryInit.body).toBe(firstInit.body);
  });

  it('does NOT replay POST /api/v1/pi/incidents/sos after 401 when token refresh fails', async () => {
    const staleToken = makeJwtParts({
      robotId: 'robot-01',
      exp: Math.floor(Date.now() / 1000) + 1800,
    });
    apiClient.applyPreissuedToken(staleToken);

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Expired', { status: 401 }))
      .mockResolvedValueOnce(
        new Response('Invalid device secret', { status: 401, statusText: 'Unauthorized' }),
      );
    global.fetch = fetchMock;

    await expect(
      apiClient.request('/api/v1/pi/incidents/sos', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'sos-op-fail' },
        body: { operationKey: 'sos-op-fail' },
      }),
    ).rejects.toThrow(/401.*làm mới token thất bại/);

    // Original SOS call + 1 /auth/token attempt; never replays SOS without a fresh token
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
