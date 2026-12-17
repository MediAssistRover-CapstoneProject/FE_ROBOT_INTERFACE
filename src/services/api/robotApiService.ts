import { apiClient } from './client';
import { createPiEnvelope } from './envelope';
import { generateUuid } from './config';
import {
  AckResponse,
  DeviceAuthRequest,
  DeviceTokenResponse,
  EscortCreateRequest,
  EscortResponse,
  NavigationResponse,
  PublishedWorkflowItem,
  DeviceRequestDetailResponse,
  HeartbeatPayload,
  JobErrorPayload,
  JobResultPayload,
  LocationPayload,
  NavigationCreateRequest,
  PageResponse,
  RobotStatusCode,
  RoomResponse,
  SosPayload,
  SosResponse,
  DeviceIncidentStatusResponse,
  StepErrorPayload,
  StepResultPayload,
  ZoneResponse,
  FloorResponse,
  EndpointResponse,
  HospitalInformationResponse,
  CameraVerifyRequest,
  StaffQrScanWindow,
  StaffFaceScanWindow,
  FaceVerifyRequest,
  FaceVerifyResponse,
  DeviceMediaSessionEvent,
  VoiceDirectionsQuery,
} from './types';
import { isValidUuid, normalizeFaceJpegBase64 } from './faceValidation';
import { getServerNowMs, recordServerTimeFromHeaders } from './serverClock';
import { normalizeVoiceDirectionsPayload, type VoiceWalkingDirections } from './voiceDirections';

export { isValidUuid, normalizeFaceJpegBase64 };
export type VoiceDirectionsEndpointStatus = 'idle' | 'ok' | 'empty' | 'not_found' | 'error';

export function parseSseMediaEventsChunk(buffer: string): {
  events: DeviceMediaSessionEvent[];
  remainder: string;
} {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events: DeviceMediaSessionEvent[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    const dataLines: string[] = [];
    for (const rawLine of block.split('\n')) {
      if (!rawLine || rawLine.startsWith(':')) continue;
      if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const jsonText = dataLines.join('\n').trim();
    if (!jsonText) continue;
    try {
      const parsed = JSON.parse(jsonText) as Partial<DeviceMediaSessionEvent>;
      if (typeof parsed === 'object' && parsed !== null) {
        events.push({
          enabled: Boolean(parsed.enabled),
          session: parsed.session ?? null,
        });
      }
    } catch {
      // Ignore malformed/non-JSON SSE frames
    }
  }

  return { events, remainder };
}

function roundCoordMeters(value: number): number {
  const rounded = Number(value.toFixed(4));
  return Object.is(rounded, -0) ? 0 : rounded;
}

class RobotApiService {
  private faceVerifyInFlight = new Set<string>();
  private lastVoiceDirectionsStatus: VoiceDirectionsEndpointStatus = 'idle';

  public getLastVoiceDirectionsEndpointStatus(): VoiceDirectionsEndpointStatus {
    return this.lastVoiceDirectionsStatus;
  }

  public resetVoiceDirectionsStatus(): void {
    this.lastVoiceDirectionsStatus = 'idle';
  }

  /**
   * 1. Ping test to check server reachability
   */
  public async pingServer(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await apiClient.request('/api/v1/public/zones?page=0&size=1', {
        timeoutMs: 5000,
        requiresAuth: false,
      });
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err: unknown) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * 2. Device Authentication (deviceBearerAuth token)
   */
  public async loginDevice(
    robotCode: string,
    deviceSecret: string,
  ): Promise<DeviceTokenResponse> {
    const body: DeviceAuthRequest = { robotCode, deviceSecret };
    const res = await apiClient.request<DeviceTokenResponse>('/api/v1/pi/auth/token', {
      method: 'POST',
      body,
      requiresAuth: false,
    });
    if (res.accessToken) {
      apiClient.setToken(res.accessToken, res.robotId);
    }
    return res;
  }

  /**
   * 3. Heartbeat (Báo cáo nhịp tim, pin, trạng thái)
   */
  public async sendHeartbeat(
    status: RobotStatusCode = 'IDLE',
    batteryRaw = 79,
    mapId?: string,
  ): Promise<AckResponse> {
    await apiClient.ensureDeviceToken();
    const payload: HeartbeatPayload = {
      status,
      batteryRaw,
      batteryUnit: 'UNKNOWN',
      batteryCapturedAt: new Date().toISOString(),
      currentMapId: mapId,
      protocolMajor: 1,
      runtimeVersion: '1.0.0-expo57',
    };
    const envelope = createPiEnvelope('HEARTBEAT', payload, {
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>('/api/v1/pi/heartbeat', {
      method: 'POST',
      body: envelope,
    });
  }

  /**
   * 4. Telemetry Location (Báo cáo vị trí realtime x, y, yaw)
   */
  public async sendLocation(
    xM: number,
    yM: number,
    yawRad = 0,
    mapId?: string,
  ): Promise<AckResponse> {
    await apiClient.ensureDeviceToken();
    const payload: LocationPayload = {
      mapId,
      xM,
      yM,
      yawRad,
      localizationConfidence: 0.98,
      fresh: true,
      capturedAt: new Date().toISOString(),
    };
    const envelope = createPiEnvelope('LOCATION', payload, {
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>('/api/v1/pi/telemetry/location', {
      method: 'POST',
      body: envelope,
    });
  }

  /**
   * 5. Emergency SOS (Kích hoạt cấp cứu khẩn cấp từ màn hình robot)
   */
  public async triggerSos(
    description = 'Bệnh nhân yêu cầu trợ giúp y tế khẩn cấp tại trạm Robot',
    severity: 'WARNING' | 'CRITICAL' = 'CRITICAL',
    xM?: number,
    yM?: number,
    mapId?: string,
    operationKey?: string,
  ): Promise<SosResponse> {
    const token = await apiClient.ensureDeviceToken();
    const robotId = apiClient.getRobotId();
    if (!token || !robotId) {
      const authError = apiClient.getLastAuthError();
      const baseUrl = apiClient.getBaseUrl();
      throw new Error(
        authError
          ? `Robot chưa xác thực được với máy chủ (${baseUrl}): ${authError}`
          : `Robot chưa xác thực được với máy chủ (${baseUrl}).`,
      );
    }
    const hasValidCoords =
      typeof xM === 'number' &&
      Number.isFinite(xM) &&
      typeof yM === 'number' &&
      Number.isFinite(yM);
    const validMapId = hasValidCoords && mapId ? mapId : undefined;
    const payload: SosPayload = {
      mapId: validMapId,
      endpointId: undefined,
      severity,
      description,
      xM: hasValidCoords ? roundCoordMeters(xM) : undefined,
      yM: hasValidCoords ? roundCoordMeters(yM) : undefined,
    };
    const requestId = generateUuid();
    const opKey = operationKey || generateUuid();
    const envelope = createPiEnvelope('EMERGENCY_SOS', payload, {
      robotId,
      operationKey: opKey,
    });
    console.log('[SOS API] Gửi POST /api/v1/pi/incidents/sos', {
      timestamp: new Date().toISOString(),
      requestId,
      correlationId: envelope.correlationId,
      operationKey: opKey,
      robotId,
      mapId: payload.mapId ?? null,
      xM: payload.xM ?? null,
      yM: payload.yM ?? null,
    });
    const res = await apiClient.request<SosResponse>('/api/v1/pi/incidents/sos', {
      method: 'POST',
      headers: {
        'X-Request-ID': requestId,
        'Idempotency-Key': opKey,
      },
      body: envelope,
    });
    console.log('[SOS API] Kết quả POST /api/v1/pi/incidents/sos', {
      timestamp: new Date().toISOString(),
      requestId,
      correlationId: envelope.correlationId,
      operationKey: opKey,
      incidentId: res?.incident?.incidentId ?? null,
      alertId: res?.alertId ?? null,
      serviceRequestId: res?.serviceRequestId ?? null,
      mapId: res?.incident?.mapId ?? null,
      sosRoutingStatus: res?.incident?.sosRoutingStatus ?? null,
      sosResponderAccountId: res?.incident?.sosResponderAccountId ?? null,
    });
    return res;
  }

  public async getIncidentStatus(incidentId: string): Promise<DeviceIncidentStatusResponse> {
    return apiClient.request<DeviceIncidentStatusResponse>(`/api/v1/pi/incidents/${incidentId}`);
  }

  /**
   * 5b. Device Media Session (Kiểm tra phiên đàm thoại LiveKit của Robot từ Pi)
   * GET /api/v1/pi/media-session
   */
  public async getDeviceMediaSession(): Promise<DeviceMediaSessionEvent | null> {
    try {
      const token = await apiClient.ensureDeviceToken();
      if (!token) return null;
      return await apiClient.request<DeviceMediaSessionEvent>('/api/v1/pi/media-session');
    } catch {
      return null;
    }
  }

  /**
   * 5c. Đăng ký nhận sự kiện phiên đàm thoại theo thời gian thực qua SSE
   * GET /api/v1/pi/media-session/events
   */
  public subscribeDeviceMediaEvents(
    onEvent: (event: DeviceMediaSessionEvent) => void,
    onError?: (err: unknown) => void,
  ): () => void {
    let closed = false;
    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let activeXhr: XMLHttpRequest | null = null;

    const emitParsedChunk = (chunkText: string, prevBuffer: string): string => {
      if (!chunkText) return prevBuffer;
      const { events, remainder } = parseSseMediaEventsChunk(prevBuffer + chunkText);
      for (const evt of events) {
        if (closed) break;
        onEvent(evt);
      }
      return remainder;
    };

    const startXhrStream = (url: string, token: string): boolean => {
      if (typeof XMLHttpRequest === 'undefined') return false;
      const xhr = new XMLHttpRequest();
      activeXhr = xhr;
      let offset = 0;
      let buffer = '';

      const drainIncremental = () => {
        if (closed) return;
        const text = xhr.responseText || '';
        if (text.length <= offset) return;
        const slice = text.slice(offset);
        offset = text.length;
        buffer = emitParsedChunk(slice, buffer);
      };

      const clearHandlers = () => {
        xhr.onreadystatechange = null;
        xhr.onprogress = null;
        xhr.onerror = null;
      };

      xhr.open('GET', url, true);
      xhr.setRequestHeader('Accept', 'text/event-stream');
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('Cache-Control', 'no-cache');
      xhr.setRequestHeader('X-Request-ID', generateUuid());

      xhr.onprogress = drainIncremental;
      xhr.onreadystatechange = () => {
        if (closed) return;
        if (xhr.readyState === 3 || xhr.readyState === 4) {
          if (xhr.readyState === 4 && xhr.status >= 400) {
            clearHandlers();
            onError?.(new Error(`SSE error HTTP ${xhr.status}`));
            return;
          }
          drainIncremental();
          if (xhr.readyState === 4) {
            if (buffer.trim()) {
              emitParsedChunk('\n\n', buffer);
              buffer = '';
            }
            clearHandlers();
          }
        }
      };
      xhr.onerror = () => {
        clearHandlers();
        if (!closed) {
          onError?.(new Error('SSE stream connection error'));
        }
      };

      try {
        xhr.send();
        return true;
      } catch (err) {
        clearHandlers();
        if (!closed) onError?.(err);
        return true;
      }
    };

    const startFetchStream = async (url: string, token: string) => {
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${token}`,
            'Cache-Control': 'no-cache',
            'X-Request-ID': generateUuid(),
          },
          signal: abortController?.signal,
        });

        if (closed) return;
        if (!res.ok) {
          throw new Error(`SSE HTTP ${res.status}`);
        }

        const reader = res.body?.getReader?.();
        if (!reader) {
          const fullText = await res.text();
          if (!closed && fullText) {
            emitParsedChunk('\n\n', emitParsedChunk(fullText, ''));
          }
          return;
        }

        const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
        let buffer = '';
        while (!closed) {
          const { done, value } = await reader.read();
          if (closed) {
            void reader.cancel().catch(() => undefined);
            break;
          }
          if (done) break;
          const chunk = value
            ? decoder
              ? decoder.decode(value, { stream: true })
              : String.fromCharCode(...value)
            : '';
          buffer = emitParsedChunk(chunk, buffer);
        }
        if (!closed && decoder) {
          buffer = emitParsedChunk(decoder.decode(), buffer);
        }
        if (!closed && buffer.trim()) {
          emitParsedChunk('\n\n', buffer);
        }
      } catch (err: unknown) {
        if (closed) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        onError?.(err);
      }
    };

    void (async () => {
      try {
        const token = await apiClient.ensureDeviceToken();
        if (closed) return;
        if (!token) {
          onError?.(new Error('Device token unavailable'));
          return;
        }
        const url = `${apiClient.getBaseUrl()}/api/v1/pi/media-session/events`;
        const isReactNative =
          typeof navigator !== 'undefined' && navigator.product === 'ReactNative';

        if (isReactNative && startXhrStream(url, token)) {
          return;
        }
        if (typeof fetch === 'function') {
          await startFetchStream(url, token);
          return;
        }
        startXhrStream(url, token);
      } catch (err) {
        if (!closed) onError?.(err);
      }
    })();

    return () => {
      closed = true;
      abortController?.abort();
      if (activeXhr) {
        activeXhr.onreadystatechange = null;
        activeXhr.onprogress = null;
        activeXhr.onerror = null;
        try {
          activeXhr.abort();
        } catch {
          // Ignore XHR abort errors during teardown
        }
        activeXhr = null;
      }
    };
  }

  /**
   * 6. Job Lifecycle (Bắt đầu, Hoàn tất, Báo lỗi Job vận chuyển)
   */
  public async reportJobStarted(jobId: string): Promise<AckResponse> {
    const envelope = createPiEnvelope('JOB_STARTED', {}, {
      jobId,
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>(`/api/v1/pi/jobs/${jobId}/started`, {
      method: 'POST',
      body: envelope,
    });
  }

  public async reportJobResult(
    jobId: string,
    resultData: Record<string, unknown> = {},
  ): Promise<AckResponse> {
    const payload: JobResultPayload = { result: resultData };
    const envelope = createPiEnvelope('JOB_RESULT', payload, {
      jobId,
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>(`/api/v1/pi/jobs/${jobId}/result`, {
      method: 'POST',
      body: envelope,
    });
  }

  public async reportJobError(
    jobId: string,
    errorCode: string,
    failureReason: string,
    details?: Record<string, unknown>,
  ): Promise<AckResponse> {
    const payload: JobErrorPayload = {
      errorCode,
      failureReason,
      details,
    };
    const envelope = createPiEnvelope('JOB_ERROR', payload, {
      jobId,
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>(`/api/v1/pi/jobs/${jobId}/errors`, {
      method: 'POST',
      body: envelope,
    });
  }

  /**
   * 7. Step Lifecycle & Unhappy Cases (Bị chặn đường / Vật cản)
   */
  public async reportStepStarted(jobStepId: string, jobId?: string): Promise<AckResponse> {
    const envelope = createPiEnvelope('STEP_STARTED', {}, {
      jobId,
      jobStepId,
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>(`/api/v1/pi/job-steps/${jobStepId}/started`, {
      method: 'POST',
      body: envelope,
    });
  }

  public async reportStepResult(
    jobStepId: string,
    resultData: Record<string, unknown> = {},
    jobId?: string,
  ): Promise<AckResponse> {
    const payload: StepResultPayload = { result: resultData };
    const envelope = createPiEnvelope('STEP_RESULT', payload, {
      jobId,
      jobStepId,
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>(`/api/v1/pi/job-steps/${jobStepId}/result`, {
      method: 'POST',
      body: envelope,
    });
  }

  public async reportStepError(
    jobStepId: string,
    errorCode: string,
    details?: Record<string, unknown>,
    retryable = true,
    jobId?: string,
  ): Promise<AckResponse> {
    const payload: StepErrorPayload = {
      errorCode,
      details,
      retryable,
    };
    const envelope = createPiEnvelope('STEP_ERROR', payload, {
      jobId,
      jobStepId,
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>(`/api/v1/pi/job-steps/${jobStepId}/errors`, {
      method: 'POST',
      body: envelope,
    });
  }

  /**
   * 8. Patient Screen Requests (Chỉ đường & Hộ tống)
   */
  public async getPublishedWorkflows(): Promise<PublishedWorkflowItem[]> {
    await apiClient.ensureDeviceToken();
    const list = await apiClient.request<PublishedWorkflowItem[]>('/api/v1/pi/workflows');
    return Array.isArray(list) ? list : [];
  }

  /**
   * Tìm workflow NAVIGATION đã publish sẵn trên BE (không tạo workflow mới)
   */
  public async resolveNavigationWorkflowId(
    serviceType = 'NAVIGATION',
  ): Promise<string | undefined> {
    try {
      const list = await this.getPublishedWorkflows();
      const candidates = list
        .map((item) => item?.workflow)
        .filter(
          (wf): wf is PublishedWorkflowItem['workflow'] =>
            Boolean(
              wf?.workflowId &&
                (wf.serviceType || '').toUpperCase() === serviceType.toUpperCase() &&
                wf.status === 'PUBLISHED' &&
                wf.acceptsNewJobs !== false,
            ),
        )
        .sort((a, b) => {
          const schemaDiff = (b.schemaVersion ?? 0) - (a.schemaVersion ?? 0);
          if (schemaDiff !== 0) return schemaDiff;
          return (b.versionNo ?? 0) - (a.versionNo ?? 0);
        });
      return candidates[0]?.workflowId;
    } catch {
      return undefined;
    }
  }

  public async requestNavigation(
    params: NavigationCreateRequest,
    idempotencyKey?: string,
  ): Promise<NavigationResponse> {
    await apiClient.ensureDeviceToken();
    const key = idempotencyKey || generateUuid();
    return apiClient.request<NavigationResponse>('/api/v1/pi/requests/navigation', {
      method: 'POST',
      headers: {
        'Idempotency-Key': key,
      },
      body: {
        targetMode: 'ENDPOINT',
        navigationMode: 'STANDARD',
        passengerCount: 1,
        priority: 80,
        ...params,
      },
    });
  }

  public async requestEscort(
    params: EscortCreateRequest,
    idempotencyKey?: string,
  ): Promise<EscortResponse> {
    const key = idempotencyKey || generateUuid();
    return apiClient.request<EscortResponse>('/api/v1/pi/requests/escort', {
      method: 'POST',
      headers: {
        'Idempotency-Key': key,
      },
      body: params,
    });
  }

  public async getRequestDetail(requestId: string): Promise<DeviceRequestDetailResponse> {
    return apiClient.request<DeviceRequestDetailResponse>(`/api/v1/pi/requests/${requestId}`);
  }

  public async cancelRequest(
    requestId: string,
    reason = 'Bệnh nhân dừng yêu cầu',
    idempotencyKey?: string,
  ): Promise<DeviceRequestDetailResponse> {
    const key = idempotencyKey || generateUuid();
    return apiClient.request<DeviceRequestDetailResponse>(
      `/api/v1/pi/requests/${requestId}/cancel`,
      {
        method: 'POST',
        headers: {
          'Idempotency-Key': key,
        },
        body: { reason },
      },
    );
  }

  /**
   * 9. Voice Interaction (Trợ lý giọng nói)
   */
  public async sendVoiceCommand(commandText: string): Promise<AckResponse> {
    const envelope = createPiEnvelope('VOICE_COMMAND', { command: commandText }, {
      robotId: apiClient.getRobotId() || undefined,
    });
    return apiClient.request<AckResponse>('/api/v1/pi/voice/commands', {
      method: 'POST',
      body: envelope,
    });
  }

  /**
   * 9b. Tính toán tuyến chỉ đường đi bộ từ vị trí robot đứng yên:
   * POST /api/v1/pi/voice/interactions/{interactionId}/directions
   */
  public async requestVoiceDirections(
    interactionId: string,
    query: VoiceDirectionsQuery,
  ): Promise<VoiceWalkingDirections | null> {
    const id = interactionId.trim();
    const trimmedQuestion = query.question?.trim();
    const hasTarget = Boolean(
      trimmedQuestion || query.roomId?.trim() || query.endpointId?.trim(),
    );
    if (!id || !hasTarget) return null;
    const body: VoiceDirectionsQuery =
      trimmedQuestion !== undefined
        ? { ...query, question: trimmedQuestion }
        : { ...query };
    if (!body.question) {
      delete body.question;
    }
    const raw = await apiClient.request<unknown>(
      `/api/v1/pi/voice/interactions/${encodeURIComponent(id)}/directions`,
      {
        method: 'POST',
        body,
      },
    );
    return normalizeVoiceDirectionsPayload(raw, id);
  }

  /**
   * 9c. Lấy tuyến chỉ đường đi bộ đang hiển thị trên robot:
   * GET /api/v1/pi/voice/directions/current
   */
  public async getCurrentVoiceDirections(options?: {
    signal?: AbortSignal;
    throwOnError?: boolean;
  }): Promise<VoiceWalkingDirections | null> {
    const path = '/api/v1/pi/voice/directions/current';
    const executeFetch = async (token: string) =>
      fetch(`${apiClient.getBaseUrl()}${path}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Request-ID': generateUuid(),
        },
        signal: options?.signal,
      });

    try {
      if (!apiClient.canAuthenticateDevice()) {
        this.lastVoiceDirectionsStatus = 'idle';
        return null;
      }

      const token = await apiClient.ensureDeviceToken(undefined, undefined, options?.signal);
      if (!token) {
        this.lastVoiceDirectionsStatus = 'error';
        if (options?.throwOnError) throw new Error('Device token unavailable');
        return null;
      }

      let res = await executeFetch(token);
      recordServerTimeFromHeaders(res.headers);

      if (res.status === 401) {
        apiClient.clearToken();
        const freshToken = await apiClient.ensureDeviceToken(undefined, undefined, options?.signal);
        if (!freshToken) {
          this.lastVoiceDirectionsStatus = 'error';
          if (options?.throwOnError) throw new Error('Device token refresh failed');
          return null;
        }
        res = await executeFetch(freshToken);
        recordServerTimeFromHeaders(res.headers);
      }

      if (res.status === 204) {
        this.lastVoiceDirectionsStatus = 'empty';
        return null;
      }
      if (res.status === 404) {
        this.lastVoiceDirectionsStatus = 'not_found';
        return null;
      }
      if (!res.ok) {
        this.lastVoiceDirectionsStatus = 'error';
        if (options?.throwOnError) {
          throw new Error(`HTTP ${res.status} on ${path}`);
        }
        return null;
      }

      const text = await res.text();
      if (!text.trim()) {
        this.lastVoiceDirectionsStatus = 'empty';
        return null;
      }
      const parsed = JSON.parse(text) as unknown;
      const normalized = normalizeVoiceDirectionsPayload(parsed);
      this.lastVoiceDirectionsStatus = normalized ? 'ok' : 'empty';
      return normalized;
    } catch (err) {
      if (options?.signal?.aborted) {
        if (options?.throwOnError) throw err;
        return null;
      }
      this.lastVoiceDirectionsStatus = 'error';
      if (options?.throwOnError) throw err;
      return null;
    }
  }

  /**
   * 9d. Xóa tuyến chỉ đường khi đổi yêu cầu hoặc kết thúc:
   * DELETE /api/v1/pi/voice/interactions/{interactionId}/directions
   */
  public async clearVoiceDirections(interactionId: string): Promise<boolean> {
    const id = interactionId.trim();
    if (!id) return false;
    if (!apiClient.canAuthenticateDevice()) return false;
    const path = `/api/v1/pi/voice/interactions/${encodeURIComponent(id)}/directions`;
    const executeDelete = async (token: string) =>
      fetch(`${apiClient.getBaseUrl()}${path}`, {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Request-ID': generateUuid(),
        },
      });

    try {
      const token = await apiClient.ensureDeviceToken();
      if (!token) return false;
      let res = await executeDelete(token);
      recordServerTimeFromHeaders(res.headers);

      if (res.status === 401) {
        apiClient.clearToken();
        const freshToken = await apiClient.ensureDeviceToken();
        if (!freshToken) return false;
        res = await executeDelete(freshToken);
        recordServerTimeFromHeaders(res.headers);
      }

      if (res.ok || res.status === 204 || res.status === 404) {
        if (this.lastVoiceDirectionsStatus === 'ok') {
          this.lastVoiceDirectionsStatus = 'empty';
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * 10. Public Catalog (Không cần token, Bệnh nhân & Màn hình Robot tra cứu)
   */
  public async getPublicRooms(page = 0, size = 50): Promise<PageResponse<RoomResponse>> {
    return apiClient.request<PageResponse<RoomResponse>>(
      `/api/v1/public/rooms?page=${page}&size=${size}`,
      { requiresAuth: false },
    );
  }

  public async getPublicZones(page = 0, size = 50): Promise<PageResponse<ZoneResponse>> {
    return apiClient.request<PageResponse<ZoneResponse>>(
      `/api/v1/public/zones?page=${page}&size=${size}`,
      { requiresAuth: false },
    );
  }

  public async getPublicFloors(page = 0, size = 50): Promise<PageResponse<FloorResponse>> {
    return apiClient.request<PageResponse<FloorResponse>>(
      `/api/v1/public/floors?page=${page}&size=${size}`,
      { requiresAuth: false },
    );
  }

  public async getPublicEndpoints(page = 0, size = 50): Promise<PageResponse<EndpointResponse>> {
    return apiClient.request<PageResponse<EndpointResponse>>(
      `/api/v1/public/endpoints?page=${page}&size=${size}`,
      { requiresAuth: false },
    );
  }

  public async getPublicHospitalInfo(page = 0, size = 10): Promise<PageResponse<HospitalInformationResponse>> {
    return apiClient.request<PageResponse<HospitalInformationResponse>>(
      `/api/v1/public/hospital-information?page=${page}&size=${size}`,
      { requiresAuth: false },
    );
  }
  /**
   * 12. Staff Phone QR — Robot quét mã QR trên điện thoại nhân viên
   *
   * Staff mở app → gọi POST /api/v1/jobs/{jobId}/staff-phone-qr → hiện QR
   * Robot mở camera quét → lấy proof → gọi endpoint dưới đây
   * Server xác thực chữ ký → mở chốt tủ.
   */
  public async verifyStaffPhoneQr(
    jobId: string,
    body: CameraVerifyRequest,
  ): Promise<void> {
    await apiClient.request<void>(`/api/v1/pi/jobs/${jobId}/staff-phone-qr/verify`, {
      method: 'POST',
      body,
    });
  }

  /**
   * 13. Kiểm tra cửa sổ quét QR Staff — poll thay cho MQTT SERVER_HEARTBEAT
   * Trả về null khi không có bước AUTHENTICATE đang active.
   */
  public async getStaffQrScanWindow(jobId: string): Promise<StaffQrScanWindow | null> {
    try {
      const challenge = await apiClient.request<{
        challengeId?: string;
        jobId?: string;
        authJobStepId?: string;
        purpose?: 'DELIVERY_SENDER' | 'DELIVERY_RECEIVER';
        expiresAt?: string;
      }>(`/api/v1/pi/jobs/${jobId}/qr-challenge`);
      if (!challenge?.authJobStepId || (challenge.jobId && challenge.jobId.toLowerCase() !== jobId.toLowerCase())) return null;
      return {
        jobId,
        challengeId: challenge.challengeId,
        authJobStepId: challenge.authJobStepId,
        purpose: challenge.purpose,
        expiresAt: challenge.expiresAt ?? new Date(Date.now() + 600_000).toISOString(),
      };
    } catch {
      return null;
    }
  }

  /**
   * 14. Kiểm tra cửa sổ xác thực khuôn mặt đang mở trên BE:
   * GET /api/v1/pi/jobs/{jobId}/face-auth (200 Window hoặc 204 No Content).
   */
  public async getStaffFaceScanWindow(
    jobId: string,
    options?: { throwOnError?: boolean },
  ): Promise<StaffFaceScanWindow | null> {
    if (!isValidUuid(jobId)) {
      return null;
    }
    try {
      const raw = await apiClient.request<
        Partial<StaffFaceScanWindow> & { data?: Partial<StaffFaceScanWindow> }
      >(`/api/v1/pi/jobs/${encodeURIComponent(jobId)}/face-auth`);
      const w = raw?.data ?? raw;
      if (
        !w ||
        !isValidUuid(w.jobId) ||
        !isValidUuid(w.authJobStepId) ||
        !isValidUuid(w.sessionId) ||
        typeof w.expiresAt !== 'string'
      ) {
        return null;
      }
      if (w.jobId.toLowerCase() !== jobId.toLowerCase()) {
        return null;
      }
      const expiresMs = Date.parse(w.expiresAt);
      if (!Number.isFinite(expiresMs) || expiresMs <= getServerNowMs()) {
        return null;
      }
      const startedAt =
        typeof w.startedAt === 'string' && Number.isFinite(Date.parse(w.startedAt))
          ? w.startedAt
          : undefined;
      return startedAt
        ? {
            jobId: w.jobId,
            authJobStepId: w.authJobStepId,
            sessionId: w.sessionId,
            expiresAt: w.expiresAt,
            startedAt,
          }
        : {
            jobId: w.jobId,
            authJobStepId: w.authJobStepId,
            sessionId: w.sessionId,
            expiresAt: w.expiresAt,
          };
    } catch (err) {
      if (options?.throwOnError) {
        throw err;
      }
      return null;
    }
  }

  /**
   * 15. Gửi ảnh JPEG base64 để BE so khớp khuôn mặt Staff:
   * POST /api/v1/pi/jobs/{jobId}/face-auth/verify
   */
  public async verifyStaffFace(
    jobId: string,
    body: FaceVerifyRequest,
  ): Promise<FaceVerifyResponse> {
    if (
      !isValidUuid(jobId) ||
      !isValidUuid(body?.sessionId) ||
      !isValidUuid(body?.authJobStepId) ||
      !isValidUuid(body?.transportSessionId)
    ) {
      throw new Error(
        'FACE_INVALID_SCAN: jobId, sessionId, authJobStepId và transportSessionId phải là UUID hợp lệ.',
      );
    }

    const transportLower = body.transportSessionId.trim().toLowerCase();
    if (
      transportLower === body.sessionId.trim().toLowerCase() ||
      transportLower === jobId.trim().toLowerCase() ||
      transportLower === body.authJobStepId.trim().toLowerCase()
    ) {
      throw new Error(
        'FACE_INVALID_TRANSPORT_SESSION: transportSessionId phải là phiên MQTT thật, không được dùng sessionId/jobId/authJobStepId thay thế.',
      );
    }

    const normalizedImage = normalizeFaceJpegBase64(body.image);
    const lockKey = `${jobId.trim().toLowerCase()}:${body.authJobStepId.trim().toLowerCase()}:${body.sessionId.trim().toLowerCase()}`;
    if (this.faceVerifyInFlight.has(lockKey)) {
      throw new Error('FACE_VERIFY_IN_FLIGHT: Đang gửi ảnh xác thực cho phiên hiện tại.');
    }

    this.faceVerifyInFlight.add(lockKey);
    try {
      const raw = await apiClient.request<
        Partial<FaceVerifyResponse> & { data?: Partial<FaceVerifyResponse> }
      >(`/api/v1/pi/jobs/${encodeURIComponent(jobId)}/face-auth/verify`, {
        method: 'POST',
        body: {
          sessionId: body.sessionId.trim(),
          authJobStepId: body.authJobStepId.trim(),
          transportSessionId: body.transportSessionId.trim(),
          image: normalizedImage,
        },
        timeoutMs: 8_000,
      });
      const payload = raw?.data ?? raw;
      const verified = payload?.verified === true;
      const reason =
        typeof payload?.reason === 'string' && payload.reason.trim().length > 0
          ? payload.reason.trim()
          : verified
            ? 'MATCH'
            : 'FACE_AI_UNAVAILABLE';
      return { verified, reason };
    } finally {
      this.faceVerifyInFlight.delete(lockKey);
    }
  }
}

export const robotApiService = new RobotApiService();
