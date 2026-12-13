export type ScanMethod = 'QR_CODE' | 'FACE_VERIFICATION';

export const AUTH_REJECTION_FLASH_MS = 3_000;

export interface RejectedAuthAttempt {
  jobId: string;
  jobStepId: string;
  sessionId: string;
  method: ScanMethod;
  attemptNo: number;
  reason: string;
}

export function buildRejectionAlertKey(params: {
  showRejection: boolean;
  attemptNo?: number;
  rejectionMessage?: string | null;
}): string | null {
  const trimmed = params.rejectionMessage?.trim() ?? '';
  if (!params.showRejection || !trimmed) {
    return null;
  }
  if (typeof params.attemptNo === 'number' && Number.isFinite(params.attemptNo)) {
    return `attempt:${params.attemptNo}:${trimmed}`;
  }
  return `msg:${trimmed}`;
}

export function parseRejectedAuthAttempt(value: unknown): RejectedAuthAttempt | null {
  if (!value || typeof value !== 'object') return null;
  const a = value as Partial<RejectedAuthAttempt>;
  if (typeof a.jobId !== 'string' || !a.jobId || typeof a.jobStepId !== 'string' || !a.jobStepId ||
      typeof a.sessionId !== 'string' || !a.sessionId ||
      (a.method !== 'QR_CODE' && a.method !== 'FACE_VERIFICATION') ||
      typeof a.attemptNo !== 'number' || !Number.isSafeInteger(a.attemptNo) || a.attemptNo < 1 ||
      typeof a.reason !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(a.reason)) return null;
  return { jobId: a.jobId, jobStepId: a.jobStepId, sessionId: a.sessionId, method: a.method,
    attemptNo: a.attemptNo, reason: a.reason };
}

export function sameScanWindow(a: RejectedAuthAttempt | null | undefined, jobId: string,
  stepId: string | null, sessionId: string | null, method: ScanMethod): boolean {
  return !!a && a.method === method && a.jobId.toLowerCase() === jobId.toLowerCase() &&
    a.jobStepId.toLowerCase() === stepId?.toLowerCase() && a.sessionId.toLowerCase() === sessionId?.toLowerCase();
}
