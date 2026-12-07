import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { robotMapService } from '../../services/api/robotMapService';
import { getServerNowMs } from '../../services/api/serverClock';
import { colors, radii, spacing } from '../../theme';
import { deliverySosInstruction, isDeliverySosStep, qrRejectionText, type DeliverySosView } from './deliverySosHandover';

type Props = { robotId: string; jobId: string | null; step: string | null; top: number };

export function DeliverySosBanner({ robotId, jobId, step, top }: Props) {
  const [lastJob, setLastJob] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<DeliverySosView | null>(null);
  const [now, setNow] = useState(() => getServerNowMs());
  const inBranch = !!jobId && isDeliverySosStep(step);
  const trackedId = inBranch ? jobId : jobId && jobId !== lastJob ? null : lastJob;

  useEffect(() => {
    if (inBranch || (jobId && jobId !== lastJob)) setLastJob(inBranch ? jobId : null);
    if (jobId || !lastJob) return;
    const timer = setTimeout(() => setLastJob(null), 15000);
    return () => clearTimeout(timer);
  }, [inBranch, jobId, lastJob]);

  useEffect(() => {
    setSnapshot(null);
    if (!trackedId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const result = await robotMapService.getDeliverySosView(trackedId, robotId, controller.signal).catch(() => null);
      if (controller.signal.aborted) return;
      setSnapshot(result);
      if (result?.status !== 'RECOVERED_AT_SOS' && result?.status !== 'CANCELLED') {
        timer = setTimeout(refresh, 3000);
      }
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [robotId, trackedId, step]);

  const view = snapshot?.jobId === trackedId && snapshot?.robotId === robotId ? snapshot : null;
  const terminal = view?.status === 'RECOVERED_AT_SOS' || view?.status === 'CANCELLED';
  const expires = view?.status === 'AWAITING_SOS_HANDOVER' ? Date.parse(view.currentStepExpiresAt || '') : NaN;
  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    setNow(getServerNowMs());
    const timer = setInterval(() => setNow(getServerNowMs()), 1000);
    return () => clearInterval(timer);
  }, [expires]);
  const message = deliverySosInstruction(view, inBranch ? step : null);
  if (!trackedId || (!jobId && !terminal) || !message) return null;
  const seconds = Math.max(0, Math.ceil((expires - now) / 1000));
  const scanError = view?.currentStepCode === 'AUTH_SOS' ? qrRejectionText(view.errorCode) : null;
  return <View pointerEvents="none" style={[styles.position, { top: top + spacing.sm }]}>
    <View style={styles.panel}>
      <Text style={styles.title}>Thu hồi hàng tại SOS</Text>
      <Text accessibilityLiveRegion="polite" style={styles.instruction}>{message}</Text>
      {!!scanError && <Text accessibilityRole="alert" style={styles.instruction}>{scanError}</Text>}
      {!!view?.endpointName && <Text style={styles.detail}>{view.endpointName}</Text>}
      {Number.isFinite(seconds) && <Text style={styles.detail}>
        {seconds ? `Bước hiện tại còn ${seconds} giây` : 'Đang chờ máy chủ cập nhật bước tiếp theo.'}
      </Text>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  position: { position: 'absolute', left: spacing.lg, right: spacing.lg, zIndex: 110, alignItems: 'center' },
  panel: { width: '100%', maxWidth: 560, backgroundColor: colors.heroBlockBg, padding: spacing.lg,
    borderRadius: radii.lg, gap: spacing.xs },
  title: { color: colors.textInverse, fontSize: 20, fontWeight: '700' },
  instruction: { color: colors.textInverse, fontSize: 17, lineHeight: 24 },
  detail: { color: colors.textInverseSecondary, fontSize: 14 },
});
