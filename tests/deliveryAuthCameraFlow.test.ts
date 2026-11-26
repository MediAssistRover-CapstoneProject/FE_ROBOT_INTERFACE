import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-constants', () => ({
  default: {
    expoConfig: {
      hostUri: '127.0.0.1:8081',
    },
  },
}));

import {
  applyCameraPreviewResponse,
  createInitialCameraPreviewState,
  evaluateCameraPreviewFreshness,
  getCameraFeedLabel,
} from '../src/features/logistics/cameraPreviewState';
import {
  DeliveryCameraMediaError,
  isOpenMonitorSessionForRobot,
  openDeliveryMonitorSession,
  translateDeliveryCameraError,
  type MediaSessionView,
} from '../src/features/logistics/deliveryCameraMediaService';
import {
  resolveAuthenticateOverlayForSnapshot,
  shouldOpenAuthOverlay,
} from '../src/features/logistics/faceAuthController';
import { buildDeliveryCameraWebViewHtml } from '../src/features/logistics/liveKitCameraHtml';
import {
  createMissingRobotCameraState,
  reduceLiveStreamStatusEvent,
} from '../src/features/logistics/useDeliveryLiveCamera';
import { apiClient } from '../src/services/api/client';
import {
  robotMapService,
  type JobQrStepStatusResult,
  type RobotSnapshotSummary,
} from '../src/services/api/robotMapService';
import { resetServerClock } from '../src/services/api/serverClock';
import type { StaffFaceScanWindow, StaffQrScanWindow } from '../src/services/api/types';

const ROBOT_ID = '0e3f1083-2546-4f45-8004-5eda5cb75a6f';
const IMPORTANT_JOB_ID = '21ad740a-555b-496d-bc1f-c0376ce83c52';
const STANDARD_JOB_ID = '6df65b6a-b03b-4b92-8c44-6d95381b001f';
const STEP_SENDER_ID = 'e2ac4c45-0b3c-4ac1-ac3a-15532b3020b9';
const STEP_RECEIVER_ID = 'a0bed6c5-c0b3-4e84-8e30-d3494d70e750';
const FACE_SESSION_ID = '88888888-8888-4888-8888-888888888888';
const ACCOUNT_ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const OTHER_ACCOUNT_ID = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const TEST_MEDIA_BASE = 'https://unit-media.example/api/v1';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeSnap(
  jobId: string,
  stepId: string,
  stepCode: string,
): Pick<
  RobotSnapshotSummary,
  'activeJobId' | 'selectedJobStepId' | 'selectedStepType' | 'selectedStepCode' | 'robotId'
> {
  return {
    robotId: ROBOT_ID,
    activeJobId: jobId,
    selectedJobStepId: stepId,
    selectedStepType: 'AUTHENTICATE',
    selectedStepCode: stepCode,
  };
}

describe('Delivery authentication 4 scan legs & live server LiveKit MONITOR camera', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-21T07:00:00.000Z'));
    robotMapService.resetViewerCache();
    apiClient.clearToken();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    robotMapService.resetViewerCache();
    apiClient.clearToken();
    resetServerClock();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('routes all 4 delivery scan legs with robotId without offering QR on important receiver leg', async () => {
    const expiresAt = new Date(Date.now() + 120_000).toISOString();

    // 1. Important delivery Point A -> QR_CODE + robotId
    const importantA = await resolveAuthenticateOverlayForSnapshot(
      makeSnap(IMPORTANT_JOB_ID, STEP_SENDER_ID, 'AUTH_SENDER'),
      {
        handledStepIds: new Set(),
        expectedRobotId: ROBOT_ID,
        checkJobStepStatus: vi.fn<() => Promise<JobQrStepStatusResult | null>>(async () => ({
          jobId: IMPORTANT_JOB_ID,
          robotId: ROBOT_ID,
          jobStatus: 'RUNNING',
          stepStatus: 'RUNNING',
          verified: false,
          authJobStepId: STEP_SENDER_ID,
          selectedJobStepId: STEP_SENDER_ID,
          authMethod: 'QR_CODE',
          purpose: 'DELIVERY_SENDER',
          expiresAt,
        })),
        getQrWindow: vi.fn<() => Promise<StaffQrScanWindow | null>>(async () => ({
          jobId: IMPORTANT_JOB_ID,
          authJobStepId: STEP_SENDER_ID,
          purpose: 'DELIVERY_SENDER',
          expiresAt,
        })),
        getFaceWindow: vi.fn<() => Promise<StaffFaceScanWindow | null>>(async () => null),
      },
    );
    expect(importantA).toEqual(
      expect.objectContaining({
        method: 'QR_CODE',
        jobId: IMPORTANT_JOB_ID,
        authJobStepId: STEP_SENDER_ID,
        robotId: ROBOT_ID,
        purpose: 'DELIVERY_SENDER',
      }),
    );

    // 2. Important delivery Point B -> FACE_VERIFICATION + robotId (never QR)
    const importantB = await resolveAuthenticateOverlayForSnapshot(
      makeSnap(IMPORTANT_JOB_ID, STEP_RECEIVER_ID, 'AUTH_RECEIVER'),
      {
        handledStepIds: new Set([STEP_SENDER_ID]),
        expectedRobotId: ROBOT_ID,
        checkJobStepStatus: vi.fn<() => Promise<JobQrStepStatusResult | null>>(async () => ({
          jobId: IMPORTANT_JOB_ID,
          robotId: ROBOT_ID,
          jobStatus: 'RUNNING',
          stepStatus: 'RUNNING',
          verified: false,
          authJobStepId: STEP_RECEIVER_ID,
          selectedJobStepId: STEP_RECEIVER_ID,
          authMethod: 'FACE_VERIFICATION',
          purpose: 'DELIVERY_RECEIVER',
          expiresAt,
        })),
        getQrWindow: vi.fn<() => Promise<StaffQrScanWindow | null>>(async () => null),
        getFaceWindow: vi.fn<() => Promise<StaffFaceScanWindow | null>>(async () => ({
          jobId: IMPORTANT_JOB_ID,
          authJobStepId: STEP_RECEIVER_ID,
          sessionId: FACE_SESSION_ID,
          expiresAt,
        })),
      },
    );
    expect(importantB).toEqual(
      expect.objectContaining({
        method: 'FACE_VERIFICATION',
        jobId: IMPORTANT_JOB_ID,
        authJobStepId: STEP_RECEIVER_ID,
        sessionId: FACE_SESSION_ID,
        robotId: ROBOT_ID,
        purpose: 'DELIVERY_RECEIVER',
      }),
    );

    // 3. Standard QR delivery Point A -> QR_CODE + robotId
    const standardA = await resolveAuthenticateOverlayForSnapshot(
      makeSnap(STANDARD_JOB_ID, STEP_SENDER_ID, 'AUTH_SENDER'),
      {
        handledStepIds: new Set(),
        expectedRobotId: ROBOT_ID,
        checkJobStepStatus: vi.fn<() => Promise<JobQrStepStatusResult | null>>(async () => ({
          jobId: STANDARD_JOB_ID,
          robotId: ROBOT_ID,
          jobStatus: 'RUNNING',
          stepStatus: 'RUNNING',
          verified: false,
          authJobStepId: STEP_SENDER_ID,
          selectedJobStepId: STEP_SENDER_ID,
          authMethod: 'QR_CODE',
          purpose: 'DELIVERY_SENDER',
          expiresAt,
        })),
        getQrWindow: vi.fn<() => Promise<StaffQrScanWindow | null>>(async () => ({
          jobId: STANDARD_JOB_ID,
          authJobStepId: STEP_SENDER_ID,
          purpose: 'DELIVERY_SENDER',
          expiresAt,
        })),
        getFaceWindow: vi.fn<() => Promise<StaffFaceScanWindow | null>>(async () => null),
      },
    );
    expect(standardA).toEqual(
      expect.objectContaining({
        method: 'QR_CODE',
        jobId: STANDARD_JOB_ID,
        authJobStepId: STEP_SENDER_ID,
        robotId: ROBOT_ID,
        purpose: 'DELIVERY_SENDER',
      }),
    );

    // 4. Standard QR delivery Point B -> QR_CODE + robotId
    const standardB = await resolveAuthenticateOverlayForSnapshot(
      makeSnap(STANDARD_JOB_ID, STEP_RECEIVER_ID, 'AUTH_RECEIVER'),
      {
        handledStepIds: new Set([STEP_SENDER_ID]),
        expectedRobotId: ROBOT_ID,
        checkJobStepStatus: vi.fn<() => Promise<JobQrStepStatusResult | null>>(async () => ({
          jobId: STANDARD_JOB_ID,
          robotId: ROBOT_ID,
          jobStatus: 'RUNNING',
          stepStatus: 'RUNNING',
          verified: false,
          authJobStepId: STEP_RECEIVER_ID,
          selectedJobStepId: STEP_RECEIVER_ID,
          authMethod: 'QR_CODE',
          purpose: 'DELIVERY_RECEIVER',
          expiresAt,
        })),
        getQrWindow: vi.fn<() => Promise<StaffQrScanWindow | null>>(async () => ({
          jobId: STANDARD_JOB_ID,
          authJobStepId: STEP_RECEIVER_ID,
          purpose: 'DELIVERY_RECEIVER',
          expiresAt,
        })),
        getFaceWindow: vi.fn<() => Promise<StaffFaceScanWindow | null>>(async () => null),
      },
    );
    expect(standardB).toEqual(
      expect.objectContaining({
        method: 'QR_CODE',
        jobId: STANDARD_JOB_ID,
        authJobStepId: STEP_RECEIVER_ID,
        robotId: ROBOT_ID,
        purpose: 'DELIVERY_RECEIVER',
      }),
    );

    expect(shouldOpenAuthOverlay(null, standardB, new Set([STEP_SENDER_ID]))).toBe(true);
  });

  it('uses shared MONITOR observer-token with UUID viewerId, shares other-staff manual MONITOR, and never reuses ASSIST or incident sessions', async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const createdSessionId = '99999999-9999-4999-8999-999999999999';
    const uuidV4Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const otherAssistSession: MediaSessionView = {
      sessionId: '77777777-1111-4111-8111-777777777777',
      robotId: ROBOT_ID,
      incidentId: null,
      staffAccountId: ACCOUNT_ID,
      mode: 'ASSIST',
      state: 'ACTIVE',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const otherStaffMonitor: MediaSessionView = {
      sessionId: '77777777-2222-4222-8222-777777777777',
      robotId: ROBOT_ID,
      incidentId: null,
      staffAccountId: OTHER_ACCOUNT_ID,
      mode: 'MONITOR',
      state: 'ACTIVE',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const incidentMonitor: MediaSessionView = {
      sessionId: '77777777-3333-4333-8333-777777777777',
      robotId: ROBOT_ID,
      incidentId: '11111111-1111-4111-8111-111111111111',
      staffAccountId: ACCOUNT_ID,
      mode: 'MONITOR',
      state: 'ACTIVE',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    expect(isOpenMonitorSessionForRobot(otherAssistSession, ROBOT_ID, ACCOUNT_ID)).toBe(false);
    expect(isOpenMonitorSessionForRobot(otherStaffMonitor, ROBOT_ID, ACCOUNT_ID)).toBe(true);
    expect(isOpenMonitorSessionForRobot(incidentMonitor, ROBOT_ID, ACCOUNT_ID)).toBe(false);

    // Part A: When only non-shareable sessions (ASSIST / incident MONITOR) exist, creates a manual MONITOR session and fetches /observer-token
    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });

      if (url === `${TEST_MEDIA_BASE}/media/configuration`) {
        return jsonResponse({ enabled: true, url: 'wss://media.mediassistrover.duckdns.org', monitorMaxViewers: 4 });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'GET') {
        return jsonResponse([otherAssistSession, incidentMonitor]);
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'POST') {
        expect(body).toEqual({ robotId: ROBOT_ID, mode: 'MONITOR' });
        expect(body.incidentId).toBeUndefined();
        return jsonResponse({
          sessionId: createdSessionId,
          robotId: ROBOT_ID,
          staffAccountId: ACCOUNT_ID,
          mode: 'MONITOR',
          state: 'ACTIVE',
          expiresAt: new Date(Date.now() + 180_000).toISOString(),
        });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions/${createdSessionId}/observer-token`) {
        expect(body?.viewerId).toMatch(uuidV4Regex);
        return jsonResponse({
          url: 'wss://media.mediassistrover.duckdns.org',
          room: `mar-${createdSessionId}`,
          identity: `viewer-${ACCOUNT_ID}-${body.viewerId}`,
          token: 'livekit-observer-jwt',
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        });
      }
      return jsonResponse({}, 404);
    });

    const creds = await openDeliveryMonitorSession({
      robotId: ROBOT_ID,
      baseUrl: TEST_MEDIA_BASE,
      getViewerSession: async () => ({ token: 'viewer-jwt', accountId: ACCOUNT_ID }),
    });

    expect(creds).toEqual(
      expect.objectContaining({
        sessionId: createdSessionId,
        robotId: ROBOT_ID,
        url: 'wss://media.mediassistrover.duckdns.org',
        token: 'livekit-observer-jwt',
        ownedByOverlay: false,
      }),
    );
    expect(creds.viewerId).toMatch(uuidV4Regex);
    expect(calls.some((c) => c.url.includes('/join-token'))).toBe(false);
    expect(calls.some((c) => c.url.includes('/end'))).toBe(false);

    // Part B: Shares open manual MONITOR session opened by another Staff account without calling POST /media-sessions
    const sharedCalls: Array<{ method: string; url: string; body?: unknown }> = [];
    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sharedCalls.push({ method, url, body });

      if (url === `${TEST_MEDIA_BASE}/media/configuration`) {
        return jsonResponse({ enabled: true, url: 'wss://media.mediassistrover.duckdns.org', monitorMaxViewers: 4 });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'GET') {
        return jsonResponse([otherAssistSession, otherStaffMonitor, incidentMonitor]);
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions/${otherStaffMonitor.sessionId}/observer-token`) {
        expect(body?.viewerId).toMatch(uuidV4Regex);
        return jsonResponse({
          url: 'wss://media.mediassistrover.duckdns.org',
          room: `mar-${otherStaffMonitor.sessionId}`,
          identity: `viewer-${ACCOUNT_ID}-${body.viewerId}`,
          token: 'shared-observer-jwt',
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        });
      }
      return jsonResponse({}, 404);
    });

    const sharedCreds = await openDeliveryMonitorSession({
      robotId: ROBOT_ID,
      baseUrl: TEST_MEDIA_BASE,
      getViewerSession: async () => ({ token: 'viewer-jwt', accountId: ACCOUNT_ID }),
    });
    expect(sharedCreds.sessionId).toBe(otherStaffMonitor.sessionId);
    expect(sharedCreds.token).toBe('shared-observer-jwt');
    expect(sharedCreds.ownedByOverlay).toBe(false);
    expect(sharedCalls.some((c) => c.method === 'POST' && c.url.endsWith('/media-sessions'))).toBe(false);
    expect(sharedCalls.some((c) => c.url.includes('/join-token'))).toBe(false);
  });

  it('retries observer-token on MEDIA_CAMERA_CONNECTING with same viewerId, aborts without calling /end, and translates errors', async () => {
    const connectingSessionId = '88888888-5555-4555-8555-888888888888';
    const seenViewerIds: string[] = [];
    let attempt = 0;

    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;

      if (url.endsWith('/media/configuration')) {
        return jsonResponse({ enabled: true, monitorMaxViewers: 4 });
      }
      if (url.endsWith('/media-sessions') && method === 'GET') {
        return jsonResponse([]);
      }
      if (url.endsWith('/media-sessions') && method === 'POST') {
        return jsonResponse({
          sessionId: connectingSessionId,
          robotId: ROBOT_ID,
          mode: 'MONITOR',
          state: 'CONNECTING',
        });
      }
      if (url.endsWith(`/media-sessions/${connectingSessionId}/observer-token`)) {
        attempt += 1;
        seenViewerIds.push(body?.viewerId);
        if (attempt < 3) {
          return jsonResponse({ message: 'MEDIA_CAMERA_CONNECTING' }, 400);
        }
        return jsonResponse({
          url: 'wss://media.mediassistrover.duckdns.org',
          room: `mar-${connectingSessionId}`,
          identity: `viewer-${ACCOUNT_ID}-${body.viewerId}`,
          token: 'observer-jwt-after-retry',
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        });
      }
      return jsonResponse({}, 404);
    });

    const openPromise = openDeliveryMonitorSession({
      robotId: ROBOT_ID,
      baseUrl: TEST_MEDIA_BASE,
      observerPollIntervalMs: 400,
      observerWaitTimeoutMs: 5_000,
      getViewerSession: async () => ({ token: 'viewer-jwt', accountId: ACCOUNT_ID }),
    });

    await vi.advanceTimersByTimeAsync(900);
    const retryCreds = await openPromise;
    expect(attempt).toBe(3);
    expect(new Set(seenViewerIds).size).toBe(1);
    expect(retryCreds.token).toBe('observer-jwt-after-retry');

    // Aborting mid-MEDIA_CAMERA_CONNECTING must reject with ABORTED and NEVER call POST /end
    const controller = new AbortController();
    const orphanSessionId = '88888888-4444-4444-8444-888888888888';
    const endedIds: string[] = [];

    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      if (url.endsWith('/media/configuration')) {
        return jsonResponse({ enabled: true });
      }
      if (url.endsWith('/media-sessions') && method === 'GET') {
        return jsonResponse([]);
      }
      if (url.endsWith('/media-sessions') && method === 'POST') {
        return jsonResponse({ sessionId: orphanSessionId, robotId: ROBOT_ID, mode: 'MONITOR', state: 'CONNECTING' });
      }
      if (url.endsWith(`/media-sessions/${orphanSessionId}/observer-token`)) {
        controller.abort();
        return jsonResponse({ message: 'MEDIA_CAMERA_CONNECTING' }, 400);
      }
      if (url.endsWith(`/media-sessions/${orphanSessionId}/end`)) {
        endedIds.push(orphanSessionId);
        return jsonResponse({ sessionId: orphanSessionId, state: 'ENDED' });
      }
      return jsonResponse({}, 404);
    });

    await expect(
      openDeliveryMonitorSession({
        robotId: ROBOT_ID,
        baseUrl: TEST_MEDIA_BASE,
        signal: controller.signal,
        getViewerSession: async () => ({ token: 'viewer-jwt', accountId: ACCOUNT_ID }),
      }),
    ).rejects.toThrow('ABORTED');
    expect(endedIds).toEqual([]);

    // Error translation maps MEDIA_CAMERA_CONNECTING + BE conflict/offline cleanly
    expect(
      translateDeliveryCameraError(
        new DeliveryCameraMediaError('MEDIA_CAMERA_CONNECTING', 'MEDIA_CAMERA_CONNECTING', 400),
      ),
    ).toEqual(
      expect.objectContaining({
        feedStatus: 'stale',
      }),
    );
    expect(
      translateDeliveryCameraError(
        new DeliveryCameraMediaError('ROBOT_MEDIA_SESSION_ALREADY_OPEN', 'ROBOT_MEDIA_SESSION_ALREADY_OPEN', 409),
      ),
    ).toEqual(
      expect.objectContaining({
        feedStatus: 'unavailable_endpoint',
      }),
    );
    expect(
      translateDeliveryCameraError(
        new DeliveryCameraMediaError('MEDIA_DEVICE_NOT_CONNECTED', 'MEDIA_DEVICE_NOT_CONNECTED', 400),
      ),
    ).toEqual(
      expect.objectContaining({
        feedStatus: 'unavailable_endpoint',
      }),
    );
  });

  it('builds strictly video-only LiveKit WebView HTML with frame watchdog and zero audio tags or staff tokens', () => {
    const staffBearerSecret = 'SUPER_SECRET_STAFF_BEARER_JWT_DO_NOT_EMBED';
    const html = buildDeliveryCameraWebViewHtml({
      livekitUrl: 'wss://media.mediassistrover.duckdns.org',
      livekitToken: 'livekit-room-join-token',
      robotId: ROBOT_ID,
      sessionKey: `FACE:${IMPORTANT_JOB_ID}:${STEP_RECEIVER_ID}:${FACE_SESSION_ID}`,
    });

    expect(html.toLowerCase()).not.toContain('<audio');
    expect(html).not.toContain(staffBearerSecret);
    expect(html).toContain('autoSubscribe: false');
    expect(html).toContain('adaptiveStream: false');
    expect(html).toContain('pub.setEnabled(true)');
    expect(html).toContain('requestVideoFrameCallback');
    expect(html).toContain("'robot-' + CFG.robotId");
    expect(html).toContain('INITIAL_FRAME_TIMEOUT_MS = 15000');
    expect(html).toContain('STALE_FRAME_TIMEOUT_MS = 4500');
  });

  it('executes WebView LiveKit script for delayed first frame, pre-subscribed track, Wi-Fi reconnect re-attach, and watchdog recovery', async () => {
    const sessionKey = `FACE:${IMPORTANT_JOB_ID}:${STEP_RECEIVER_ID}:${FACE_SESSION_ID}`;
    const html = buildDeliveryCameraWebViewHtml({
      livekitUrl: 'wss://media.mediassistrover.duckdns.org',
      livekitToken: 'livekit-room-join-token',
      robotId: ROBOT_ID,
      sessionKey,
    });

    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const scriptBody = scriptMatches[scriptMatches.length - 1]?.[1];
    expect(scriptBody).toBeTruthy();

    function createHarness(options: { preSubscribedTrack?: boolean; delayedConnectMs?: number }) {
      const posted: Array<{ status: string; stage?: string | null; videoWidth?: number | null }> = [];
      const listeners = new Map<string, Array<(...args: any[]) => void>>();
      const videoListeners = new Map<string, Array<() => void>>();
      let nextFrameCbId = 1;
      const frameCallbacks = new Map<number, () => void>();
      let disconnectCalls = 0;

      const videoEl: any = {
        muted: false,
        defaultMuted: false,
        playsInline: false,
        paused: false,
        readyState: 0,
        currentTime: 0,
        videoWidth: 0,
        videoHeight: 0,
        srcObject: null,
        removeAttribute: vi.fn(),
        load: vi.fn(() => {
          videoEl.videoWidth = 0;
          videoEl.videoHeight = 0;
          videoEl.readyState = 0;
        }),
        play: vi.fn(async () => undefined),
        addEventListener: vi.fn((name: string, fn: () => void) => {
          const list = videoListeners.get(name) ?? [];
          list.push(fn);
          videoListeners.set(name, list);
        }),
        requestVideoFrameCallback: vi.fn((cb: () => void) => {
          const id = nextFrameCbId++;
          frameCallbacks.set(id, cb);
          return id;
        }),
        cancelVideoFrameCallback: vi.fn((id: number) => {
          frameCallbacks.delete(id);
        }),
      };

      const attachSpy = vi.fn((el: any) => {
        el.srcObject = { active: true };
      });
      const detachSpy = vi.fn((el?: any) => {
        if (el) el.srcObject = null;
      });
      const videoTrack = { kind: 'video', attach: attachSpy, detach: detachSpy };

      const videoPub: any = {
        kind: 'video',
        isSubscribed: Boolean(options.preSubscribedTrack),
        track: options.preSubscribedTrack ? videoTrack : null,
        setSubscribed: vi.fn((sub: boolean) => {
          videoPub.isSubscribed = sub;
          if (sub && !videoPub.track) {
            videoPub.track = videoTrack;
          }
        }),
      };

      const audioPub: any = {
        kind: 'audio',
        isSubscribed: true,
        setSubscribed: vi.fn((sub: boolean) => {
          audioPub.isSubscribed = sub;
        }),
      };

      const remoteParticipant: any = {
        identity: `robot-${ROBOT_ID}`,
        trackPublications: new Map<string, any>([
          ['v', videoPub],
          ['a', audioPub],
        ]),
      };

      class MockRoom {
        remoteParticipants = options.preSubscribedTrack
          ? new Map([['robot', remoteParticipant]])
          : new Map();
        on(event: string, fn: (...args: any[]) => void) {
          const list = listeners.get(event) ?? [];
          list.push(fn);
          listeners.set(event, list);
        }
        async connect() {
          if (options.delayedConnectMs) {
            await new Promise((r) => setTimeout(r, options.delayedConnectMs));
          }
        }
        disconnect() {
          disconnectCalls += 1;
        }
      }

      const mockWindow: any = {
        ReactNativeWebView: {
          postMessage: (raw: string) => {
            posted.push(JSON.parse(raw));
          },
        },
        addEventListener: vi.fn(),
        LivekitClient: {
          Room: MockRoom,
          Track: { Kind: { Video: 'video', Audio: 'audio' } },
          DisconnectReason: { DUPLICATE_IDENTITY: 2 },
          RoomEvent: {
            TrackPublished: 'TrackPublished',
            ParticipantConnected: 'ParticipantConnected',
            TrackSubscribed: 'TrackSubscribed',
            TrackUnsubscribed: 'TrackUnsubscribed',
            TrackUnmuted: 'TrackUnmuted',
            Reconnecting: 'Reconnecting',
            Connected: 'Connected',
            Reconnected: 'Reconnected',
            Disconnected: 'Disconnected',
          },
        },
      };

      const mockDocument: any = {
        getElementById: (id: string) => (id === 'remote-video' ? videoEl : null),
      };

      const runner = new Function(
        'window',
        'document',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        scriptBody!,
      );
      runner(mockWindow, mockDocument, setTimeout, clearTimeout, setInterval, clearInterval);

      return {
        posted,
        videoEl,
        attachSpy,
        videoPub,
        audioPub,
        remoteParticipant,
        getDisconnectCalls: () => disconnectCalls,
        emitRoom: (event: string, ...args: any[]) => {
          for (const fn of listeners.get(event) ?? []) {
            fn(...args);
          }
        },
        deliverDecodedFrame: (w = 640, h = 480) => {
          videoEl.videoWidth = w;
          videoEl.videoHeight = h;
          videoEl.readyState = 2;
          videoEl.currentTime += 0.1;
          for (const cb of [...frameCallbacks.values()]) {
            cb();
          }
          for (const fn of videoListeners.get('loadeddata') ?? []) {
            fn();
          }
        },
      };
    }

    // Scenario A: Slow connect (8s) + delayed first frame (at 13.5s from start, 5.5s after connect) + late frame after 15s timeout
    const hA = createHarness({ preSubscribedTrack: false, delayedConnectMs: 8_000 });
    await vi.advanceTimersByTimeAsync(13_500);
    // Must NOT fail at old 12s because initialFrameTimer started only after connect at 8s!
    expect(hA.posted).toEqual([]);

    // Wait past post-connect 15s -> triggers non-destructive 'stale' (room stays connected)
    await vi.advanceTimersByTimeAsync(11_000);
    expect(hA.posted.at(-1)?.status).toBe('stale');
    expect(hA.getDisconnectCalls()).toBe(0);

    // Delayed frame arrives -> recovers automatically to 'live'
    hA.emitRoom('TrackSubscribed', { kind: 'video', attach: hA.attachSpy }, hA.videoPub, hA.remoteParticipant);
    expect(hA.attachSpy).toHaveBeenCalledTimes(1);
    hA.deliverDecodedFrame(640, 480);
    expect(hA.posted.at(-1)).toEqual(
      expect.objectContaining({ status: 'live', videoWidth: 640, videoHeight: 480 }),
    );

    // Scenario B: Pre-subscribed track + Reconnecting -> Reconnected re-attach without TrackSubscribed firing again
    const hB = createHarness({ preSubscribedTrack: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(hB.audioPub.isSubscribed).toBe(false);
    expect(hB.attachSpy).toHaveBeenCalledTimes(1);
    const initialRvfCalls = hB.videoEl.requestVideoFrameCallback.mock.calls.length;
    expect(initialRvfCalls).toBeGreaterThanOrEqual(2); // Re-registered on attachVideoTrack!
    hB.deliverDecodedFrame();
    expect(hB.posted.at(-1)?.status).toBe('live');

    // Simulate Wi-Fi drop -> Reconnecting clears <video>
    hB.emitRoom('Reconnecting');
    expect(hB.posted.at(-1)?.status).toBe('connecting');
    expect(hB.videoEl.srcObject).toBeNull();

    // Wi-Fi restores -> Reconnected calls syncRemoteTracks(); pre-subscribed track MUST re-attach even without TrackSubscribed!
    hB.emitRoom('Reconnected');
    expect(hB.attachSpy).toHaveBeenCalledTimes(2);
    hB.deliverDecodedFrame();
    expect(hB.posted.at(-1)?.status).toBe('live');

    // Scenario C: Watchdog detects frozen frame > 4500ms -> reports stale non-destructively -> resumes live when new frame arrives
    await vi.advanceTimersByTimeAsync(5_000);
    expect(hB.posted.at(-1)).toEqual(
      expect.objectContaining({ status: 'stale', stage: 'frame_watchdog_stale' }),
    );
    expect(hB.getDisconnectCalls()).toBe(0);
    hB.deliverDecodedFrame();
    expect(hB.posted.at(-1)?.status).toBe('live');
  });

  it('recovers by creating a new MONITOR session if an existing session fails observer-token, and never substitutes list[0] robot', async () => {
    const oldSessionId = '55555555-1111-4111-8111-555555555555';
    const freshSessionId = '66666666-2222-4222-8222-666666666666';
    const seenUrls: string[] = [];

    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      seenUrls.push(`${method} ${url}`);
      if (url === `${TEST_MEDIA_BASE}/media/configuration`) {
        return jsonResponse({ enabled: true });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'GET') {
        return jsonResponse([
          {
            sessionId: oldSessionId,
            robotId: ROBOT_ID,
            incidentId: null,
            staffAccountId: ACCOUNT_ID,
            mode: 'MONITOR',
            state: 'ACTIVE',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
        ]);
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions/${oldSessionId}/observer-token`) {
        return jsonResponse({ error: 'MEDIA_SESSION_CLOSED' }, 400);
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'POST') {
        return jsonResponse({
          sessionId: freshSessionId,
          robotId: ROBOT_ID,
          staffAccountId: ACCOUNT_ID,
          mode: 'MONITOR',
          state: 'ACTIVE',
          expiresAt: new Date(Date.now() + 180_000).toISOString(),
        });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions/${freshSessionId}/observer-token`) {
        return jsonResponse({
          url: 'wss://media.mediassistrover.duckdns.org',
          token: 'fresh-livekit-token',
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        });
      }
      return jsonResponse({}, 404);
    });

    const creds = await openDeliveryMonitorSession({
      robotId: ROBOT_ID,
      baseUrl: TEST_MEDIA_BASE,
      getViewerSession: async () => ({ token: 'viewer-jwt', accountId: ACCOUNT_ID }),
    });
    expect(creds.sessionId).toBe(freshSessionId);
    expect(creds.ownedByOverlay).toBe(false);
    expect(seenUrls.some((u) => u.includes('/end'))).toBe(false);

    // Ensure robotMapService never picks unrelated list[0] robot instead of mar-v1/cachedActiveRobotId
    const requestedUrls: string[] = [];
    global.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.endsWith('/auth/login')) {
        return jsonResponse({ accessToken: 'viewer-jwt' });
      }
      if (url.endsWith('/robots')) {
        return jsonResponse({
          content: [{ robotId: 'wrong-first-robot-id', robotCode: 'OTHER_ROBOT_FIRST' }],
        });
      }
      if (url.endsWith('/snapshot')) {
        return jsonResponse({
          robot: { robotId: ROBOT_ID, status: 'IDLE' },
          mqttConnected: true,
          heartbeatFresh: true,
        });
      }
      return jsonResponse({}, 404);
    });

    await robotMapService.loadRobotSnapshot({ includeGuidance: false });
    expect(requestedUrls.some((u) => u.includes('wrong-first-robot-id'))).toBe(false);
    expect(requestedUrls.some((u) => u.includes(`/robots/${ROBOT_ID}/snapshot`))).toBe(true);

    // Missing robotId must fail explicitly (unavailable_endpoint), never hang on 'connecting' forever
    const sessionKey = `QR:${IMPORTANT_JOB_ID}:${STEP_SENDER_ID}:DELIVERY_SENDER:`;
    const missingRobotState = createMissingRobotCameraState(sessionKey);
    expect(missingRobotState.feedStatus).toBe('unavailable_endpoint');
    expect(missingRobotState.errorMessage).toContain('Không xác định được robot');

    // Non-destructive 'stale' preserves WebView + MONITOR session so a delayed 'live' frame recovers automatically
    const staleTx = reduceLiveStreamStatusEvent(
      createInitialCameraPreviewState(sessionKey),
      { status: 'stale', stage: 'first_frame_timeout', message: 'Chưa nhận được khung hình đầu tiên.' },
      Date.now(),
    );
    expect(staleTx?.nextState.feedStatus).toBe('stale');
    expect(staleTx?.unmountWebView).toBe(false);
    expect(staleTx?.endSessionReason).toBeNull();

    const recoveredTx = reduceLiveStreamStatusEvent(
      staleTx!.nextState,
      { status: 'live', stage: 'frame_rendered' },
      Date.now() + 500,
    );
    expect(recoveredTx?.nextState.feedStatus).toBe('live');
    expect(recoveredTx?.nextState.hadLiveFrame).toBe(true);
    expect(recoveredTx?.unmountWebView).toBe(false);

    const fatalTx = reduceLiveStreamStatusEvent(
      recoveredTx!.nextState,
      { status: 'network_error', stage: 'room_disconnected' },
      Date.now() + 1000,
    );
    expect(fatalTx?.nextState.feedStatus).toBe('network_error');
    expect(fatalTx?.unmountWebView).toBe(true);
    expect(fatalTx?.endSessionReason).toBeNull();
  });

  it('supports reconnect reset from stale/unavailable states and clears old frames when step/job changes', () => {
    const key1 = `QR:${STANDARD_JOB_ID}:${STEP_SENDER_ID}:DELIVERY_SENDER:`;
    const key2 = `QR:${STANDARD_JOB_ID}:${STEP_RECEIVER_ID}:DELIVERY_RECEIVER:`;
    const t0 = Date.now();
    const imgDataUri = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';

    let state = applyCameraPreviewResponse(
      createInitialCameraPreviewState(key1),
      { status: 404, dataUri: null, capturedAt: null, revision: null, errorMessage: 'HTTP 404' },
      t0,
      key1,
    );
    expect(state.feedStatus).toBe('unavailable_endpoint');
    expect(getCameraFeedLabel(state.feedStatus, false)).toBe('Chưa có luồng camera từ robot');

    state = createInitialCameraPreviewState(key1);
    expect(state.feedStatus).toBe('connecting');
    state = applyCameraPreviewResponse(
      state,
      { status: 200, dataUri: imgDataUri, capturedAt: new Date(t0).toISOString(), revision: '1' },
      t0 + 100,
      key1,
    );
    expect(state.feedStatus).toBe('live');

    state = evaluateCameraPreviewFreshness(state, t0 + 10_000);
    expect(state.feedStatus).toBe('stale');
    expect(state.dataUri).toBeNull();

    let step2State = createInitialCameraPreviewState(key2);
    expect(step2State.dataUri).toBeNull();
    step2State = applyCameraPreviewResponse(
      step2State,
      { status: 200, dataUri: imgDataUri, capturedAt: new Date(t0 + 10_100).toISOString(), revision: '9' },
      t0 + 10_100,
      key1,
    );
    expect(step2State.sessionKey).toBe(key2);
    expect(step2State.dataUri).toBeNull();
  });

  it('ends stale or previously failed MONITOR sessions and stuck CONNECTING sessions before opening a fresh session', async () => {
    const previousSessionId = '55555555-aaaa-4aaa-8aaa-555555555555';
    const staleDeviceSessionId = '55555555-bbbb-4bbb-8bbb-555555555555';
    const freshSessionId = '66666666-cccc-4ccc-8ccc-666666666666';
    const endedCalls: Array<{ id: string; reason: unknown }> = [];

    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;

      if (url === `${TEST_MEDIA_BASE}/media/configuration`) {
        return jsonResponse({ enabled: true });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'GET') {
        return jsonResponse([
          {
            sessionId: staleDeviceSessionId,
            robotId: ROBOT_ID,
            incidentId: null,
            staffAccountId: ACCOUNT_ID,
            mode: 'MONITOR',
            state: 'ACTIVE',
            deviceSeenAt: new Date(Date.now() - 40_000).toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
          {
            sessionId: previousSessionId,
            robotId: ROBOT_ID,
            incidentId: null,
            staffAccountId: ACCOUNT_ID,
            mode: 'MONITOR',
            state: 'ACTIVE',
            deviceSeenAt: new Date(Date.now() - 2_000).toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
        ]);
      }
      if (
        (url === `${TEST_MEDIA_BASE}/media-sessions/${staleDeviceSessionId}/end` ||
          url === `${TEST_MEDIA_BASE}/media-sessions/${previousSessionId}/end`) &&
        method === 'POST'
      ) {
        const id = url.includes(staleDeviceSessionId) ? staleDeviceSessionId : previousSessionId;
        endedCalls.push({ id, reason: body?.reason });
        return jsonResponse({ sessionId: id, state: 'ENDED' });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'POST') {
        return jsonResponse({
          sessionId: freshSessionId,
          robotId: ROBOT_ID,
          staffAccountId: ACCOUNT_ID,
          mode: 'MONITOR',
          state: 'CONNECTING',
          expiresAt: new Date(Date.now() + 180_000).toISOString(),
        });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions/${freshSessionId}/observer-token`) {
        return jsonResponse({
          url: 'wss://media.mediassistrover.duckdns.org',
          token: 'fresh-after-reset-token',
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        });
      }
      return jsonResponse({}, 404);
    });

    const resetCreds = await openDeliveryMonitorSession({
      robotId: ROBOT_ID,
      baseUrl: TEST_MEDIA_BASE,
      previouslyOwnedSessionIds: new Set([previousSessionId]),
      getViewerSession: async () => ({ token: 'viewer-jwt', accountId: ACCOUNT_ID }),
    });

    expect(resetCreds.sessionId).toBe(freshSessionId);
    expect(resetCreds.token).toBe('fresh-after-reset-token');
    expect(endedCalls).toEqual(
      expect.arrayContaining([
        { id: staleDeviceSessionId, reason: 'MONITOR_RECONNECT_RESET' },
        { id: previousSessionId, reason: 'MONITOR_RECONNECT_RESET' },
      ]),
    );

    // Also recover when the candidate existing session stays stuck on MEDIA_CAMERA_CONNECTING past wait timeout
    const stuckSessionId = '55555555-dddd-4ddd-8ddd-555555555555';
    const recoveredSessionId = '66666666-eeee-4eee-8eee-666666666666';
    const stuckEnded: string[] = [];

    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';

      if (url === `${TEST_MEDIA_BASE}/media/configuration`) {
        return jsonResponse({ enabled: true });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'GET') {
        return jsonResponse([
          {
            sessionId: stuckSessionId,
            robotId: ROBOT_ID,
            incidentId: null,
            staffAccountId: ACCOUNT_ID,
            mode: 'MONITOR',
            state: 'CONNECTING',
            deviceSeenAt: new Date(Date.now() - 2_000).toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
        ]);
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions/${stuckSessionId}/observer-token`) {
        return jsonResponse({ message: 'MEDIA_CAMERA_CONNECTING' }, 400);
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions/${stuckSessionId}/end`) {
        stuckEnded.push(stuckSessionId);
        return jsonResponse({ sessionId: stuckSessionId, state: 'ENDED' });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions` && method === 'POST') {
        return jsonResponse({
          sessionId: recoveredSessionId,
          robotId: ROBOT_ID,
          mode: 'MONITOR',
          state: 'CONNECTING',
        });
      }
      if (url === `${TEST_MEDIA_BASE}/media-sessions/${recoveredSessionId}/observer-token`) {
        return jsonResponse({
          url: 'wss://media.mediassistrover.duckdns.org',
          token: 'recovered-from-stuck-connecting',
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        });
      }
      return jsonResponse({}, 404);
    });

    const recovered = await openDeliveryMonitorSession({
      robotId: ROBOT_ID,
      baseUrl: TEST_MEDIA_BASE,
      observerWaitTimeoutMs: 0,
      getViewerSession: async () => ({ token: 'viewer-jwt', accountId: ACCOUNT_ID }),
    });

    expect(stuckEnded).toEqual([stuckSessionId]);
    expect(recovered.sessionId).toBe(recoveredSessionId);
    expect(recovered.token).toBe('recovered-from-stuck-connecting');
  });

  it('reuses healthy 30-minute MONITOR sessions past 9.5m, disconnects WebView cleanly on unmount, and prevents 0px-wide WebView collapse', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');

    // 1. Healthy 30-minute BE session created 15 minutes ago with valid expiresAt & fresh deviceSeenAt MUST remain reusable
    const healthyLongSession: MediaSessionView = {
      sessionId: '2b793a69-ad95-47f6-bb48-f6bbd6ce65ab',
      robotId: ROBOT_ID,
      incidentId: null,
      staffAccountId: ACCOUNT_ID,
      mode: 'MONITOR',
      state: 'ACTIVE',
      createdAt: new Date(Date.now() - 15 * 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      deviceSeenAt: new Date(Date.now() - 5_000).toISOString(),
    };
    expect(isOpenMonitorSessionForRobot(healthyLongSession, ROBOT_ID, ACCOUNT_ID)).toBe(true);

    // Session expiring in <= 15s is NOT reusable
    expect(
      isOpenMonitorSessionForRobot(
        { ...healthyLongSession, expiresAt: new Date(Date.now() + 10_000).toISOString() },
        ROBOT_ID,
        ACCOUNT_ID,
      ),
    ).toBe(false);

    // Session without expiresAt still falls back to MAX_REUSABLE_SESSION_AGE_MS
    expect(
      isOpenMonitorSessionForRobot(
        { ...healthyLongSession, expiresAt: null },
        ROBOT_ID,
        ACCOUNT_ID,
      ),
    ).toBe(false);

    // 2. RobotAuthCameraView MUST wrap WebView in streamLayer (absoluteFillObject) + containerStyle
    //    and MUST NOT apply position:'absolute' to WebView's own style (which collapses width to 0px inside alignItems:'center')
    const cameraViewSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/components/RobotAuthCameraView.tsx'),
      'utf8',
    );
    expect(cameraViewSrc).toContain('style={styles.streamLayer}');
    expect(cameraViewSrc).toContain('containerStyle={styles.streamWebViewContainer}');
    expect(cameraViewSrc).toContain('webViewRef.current = node');
    expect(cameraViewSrc).toContain('__disconnectLiveKit');
    const streamWebViewStyleBlock = cameraViewSrc.match(/streamWebView:\s*\{[\s\S]*?\}/)?.[0] ?? '';
    expect(streamWebViewStyleBlock).toBeTruthy();
    expect(streamWebViewStyleBlock).not.toContain("position: 'absolute'");

    // 3. liveKitCameraHtml handles Android document message + beforeunload + __disconnectLiveKit
    const html = buildDeliveryCameraWebViewHtml({
      livekitUrl: 'wss://media.mediassistrover.duckdns.org',
      livekitToken: 'livekit-room-join-token',
      robotId: ROBOT_ID,
      sessionKey: `QR:${STANDARD_JOB_ID}:${STEP_SENDER_ID}:DELIVERY_SENDER`,
    });
    expect(html).toContain("document.addEventListener('message', handleParentMessage)");
    expect(html).toContain("window.addEventListener('beforeunload'");
    expect(html).toContain('window.__disconnectLiveKit');

    // 4. useDeliveryLiveCamera uses a stable tablet viewerId so LiveKit replaces old slots instead of leaking monitorMaxViewers
    const hookSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/features/logistics/useDeliveryLiveCamera.ts'),
      'utf8',
    );
    expect(hookSrc).toContain('TABLET_OBSERVER_VIEWER_ID');
    expect(hookSrc).toContain('viewerId: TABLET_OBSERVER_VIEWER_ID');
  });
});
