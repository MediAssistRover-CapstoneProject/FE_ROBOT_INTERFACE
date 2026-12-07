import { useCallback, useEffect, useState } from 'react';
import { fetch as streamFetch } from 'expo/fetch';
import { REMOTE_API_BASE, robotMapService } from '../../services/api/robotMapService';
import { parseRobotRealtimeSseChunk } from '../navigation/robotPoseStream';
import { parseRejectedAuthAttempt, sameScanWindow, type RejectedAuthAttempt, type ScanMethod } from './authScanFeedback';

export function useRejectedAuthAttempt(jobId: string, stepId: string | null, sessionId: string | null,
  method: ScanMethod, active: boolean, snapshot?: RejectedAuthAttempt | null) {
  const [latest, setLatest] = useState<RejectedAuthAttempt | null>(null);
  const accept = useCallback((attempt?: RejectedAuthAttempt | null) => {
    if (!attempt || !sameScanWindow(attempt, jobId, stepId, sessionId, method)) return;
    setLatest(old => old && sameScanWindow(old, jobId, stepId, sessionId, method) &&
      old.attemptNo >= attempt.attemptNo ? old : attempt);
  }, [jobId, stepId, sessionId, method]);
  useEffect(() => { if (active) accept(snapshot); }, [active, accept, snapshot]);
  useEffect(() => {
    if (!active || !jobId || !stepId || !sessionId) { setLatest(null); return; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const connect = async () => {
      try {
        const token = await robotMapService.getViewerToken();
        if (!token || controller.signal.aborted) return;
        const response = await streamFetch(`${REMOTE_API_BASE}/jobs/${encodeURIComponent(jobId)}/stream`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' }, signal: controller.signal,
        });
        if (!response.ok || !response.body) return;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          while (!controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done || controller.signal.aborted) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? '';
            for (const block of blocks) {
              if (!/^event:[ \t]*auth-attempt-rejected[ \t]*\r?$/m.test(block)) continue;
              const { events } = parseRobotRealtimeSseChunk(block + '\n\n');
              for (const event of events) {
                if (event.eventName === 'auth-attempt-rejected') accept(parseRejectedAuthAttempt(event.data));
              }
            }
          }
        } finally { reader.releaseLock(); }
      } catch {
        // The existing job poll also reads the most recent rejection.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(connect, 5000);
      }
    };
    void connect();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [accept, active, jobId, stepId, sessionId]);
  return active && sameScanWindow(latest, jobId, stepId, sessionId, method) ? latest : null;
}
