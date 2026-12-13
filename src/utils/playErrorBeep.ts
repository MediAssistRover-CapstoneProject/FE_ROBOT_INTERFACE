import { Platform } from 'react-native';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ERROR_BEEP_ASSET = require('../../assets/sounds/auth-error-beep.wav') as number;

/**
 * Phát âm thanh báo lỗi khi quét QR hoặc xác thực khuôn mặt không hợp lệ trên Android, iOS (Expo Go) và Web.
 */
export async function playErrorBeep(): Promise<void> {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const playedWeb = playWebErrorBeep();
    if (playedWeb) return;
  }

  try {
    const { createAudioPlayer, setAudioModeAsync } = await import('expo-audio');
    await setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    const player = createAudioPlayer(ERROR_BEEP_ASSET);
    player.volume = 1.0;
    await player.seekTo(0).catch(() => {});
    player.play();
    setTimeout(() => {
      try {
        player.remove();
      } catch {}
    }, 1500);
  } catch {
    playWebErrorBeep();
  }
}

function playWebErrorBeep(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const triggerTone = (freq: number, startOffset: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.32, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration);
    };

    triggerTone(340, 0, 0.125);
    triggerTone(230, 0.18, 0.21);
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 700);
    return true;
  } catch {
    return false;
  }
}
