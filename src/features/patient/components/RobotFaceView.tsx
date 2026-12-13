import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { AudioWaveform } from '../../../components/AudioWaveform';
import { RobotBatteryBadge } from '../../../components/RobotBatteryBadge';
import { AppText } from '../../../components/ui';
import type { ActiveVoiceInteractionSummary } from '../../../services/api/robotMapService';
import { colors, radii, spacing } from '../../../theme';
import type { RobotFaceExpression } from '../robotDisplayMode';

export interface RobotFaceViewProps {
  expression: RobotFaceExpression;
  activeVoice: ActiveVoiceInteractionSummary | null;
  mqttConnected?: boolean;
  batteryPercent?: number | null;
  allowOpenMap?: boolean;
  onOpenMap: () => void;
  onRequestConnection?: () => void;
}

const EASE_OUT_STRONG = Easing.bezier(0.23, 1, 0.32, 1);
const EASE_IN_OUT_SMOOTH = Easing.bezier(0.77, 0, 0.175, 1);

const EXPRESSION_STATUS: Record<
  RobotFaceExpression,
  { label: string; dotColor: string }
> = {
  listening: { label: 'Đang lắng nghe', dotColor: '#4ADE80' },
  thinking: { label: 'Đang suy nghĩ', dotColor: '#FBBF24' },
  speaking: { label: 'Đang trả lời', dotColor: '#38BDF8' },
  happy: { label: 'Đang trò chuyện', dotColor: '#4ADE80' },
  idle: { label: 'Sẵn sàng giao tiếp', dotColor: '#38BDF8' },
};

const SPEECH_SYLLABLE_STEPS: ReadonlyArray<{
  sy: number;
  sx: number;
  ms: number;
}> = [
  { sy: 0.92, sx: 0.95, ms: 115 },
  { sy: 0.42, sx: 1.04, ms: 95 },
  { sy: 1.08, sx: 0.92, ms: 130 },
  { sy: 0.32, sx: 1.05, ms: 90 },
  { sy: 0.78, sx: 0.97, ms: 110 },
  { sy: 0.52, sx: 1.02, ms: 95 },
  { sy: 0.96, sx: 0.94, ms: 125 },
  { sy: 0.25, sx: 1.03, ms: 120 },
];

export const RobotFaceView = React.memo(function RobotFaceView({
  expression,
  activeVoice,
  mqttConnected = true,
  batteryPercent = null,
  allowOpenMap = activeVoice === null,
  onOpenMap,
  onRequestConnection,
}: RobotFaceViewProps) {
  const [reduceMotion, setReduceMotion] = useState(false);

  const blinkAnim = useRef(new Animated.Value(1)).current;
  const floatAnim = useRef(new Animated.Value(0)).current;
  const pupilX = useRef(new Animated.Value(0)).current;
  const pupilY = useRef(new Animated.Value(0)).current;
  const pupilScale = useRef(new Animated.Value(1)).current;
  const eyeHaloOpacity = useRef(new Animated.Value(0)).current;
  const mouthScaleY = useRef(new Animated.Value(0.36)).current;
  const mouthScaleX = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (alive) setReduceMotion(Boolean(enabled));
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (enabled) => {
      setReduceMotion(Boolean(enabled));
    });
    return () => {
      alive = false;
      sub?.remove?.();
    };
  }, []);

  // 1. Nhịp thở nhẹ & chớp mắt tự nhiên ngẫu nhiên (kèm chớp kép tự nhiên như sinh vật thật)
  useEffect(() => {
    if (reduceMotion) {
      blinkAnim.setValue(1);
      floatAnim.setValue(0);
      return undefined;
    }

    const floatLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(floatAnim, {
          toValue: -3.5,
          duration: 2_200,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(floatAnim, {
          toValue: 0,
          duration: 2_200,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    floatLoop.start();

    let cancelled = false;
    let blinkTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNextBlink = () => {
      if (cancelled) return;
      const delayMs = 2_400 + Math.round(Math.random() * 2_800);
      blinkTimer = setTimeout(() => {
        if (cancelled) return;
        const isDoubleBlink = Math.random() < 0.22;
        const singleBlink = [
          Animated.timing(blinkAnim, {
            toValue: 0.07,
            duration: 85,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(blinkAnim, {
            toValue: 1,
            duration: 140,
            easing: EASE_OUT_STRONG,
            useNativeDriver: true,
          }),
        ];
        const seq = isDoubleBlink
          ? [
              ...singleBlink,
              Animated.delay(85),
              ...singleBlink,
            ]
          : singleBlink;
        Animated.sequence(seq).start(() => {
          scheduleNextBlink();
        });
      }, delayMs);
    };

    scheduleNextBlink();

    return () => {
      cancelled = true;
      if (blinkTimer) clearTimeout(blinkTimer);
      floatLoop.stop();
      blinkAnim.stopAnimation();
    };
  }, [blinkAnim, floatAnim, reduceMotion]);

  // 2. Ánh nhìn đồng tử (gaze micro-saccades) & quầng sáng lắng nghe theo biểu cảm
  useEffect(() => {
    pupilX.stopAnimation();
    pupilY.stopAnimation();
    pupilScale.stopAnimation();
    eyeHaloOpacity.stopAnimation();

    if (reduceMotion) {
      pupilX.setValue(0);
      pupilY.setValue(0);
      pupilScale.setValue(1);
      eyeHaloOpacity.setValue(expression === 'listening' ? 0.85 : 0);
      return undefined;
    }

    if (expression === 'listening') {
      Animated.parallel([
        Animated.timing(pupilX, {
          toValue: 0,
          duration: 180,
          easing: EASE_OUT_STRONG,
          useNativeDriver: true,
        }),
        Animated.timing(pupilY, {
          toValue: -1,
          duration: 180,
          easing: EASE_OUT_STRONG,
          useNativeDriver: true,
        }),
        Animated.timing(pupilScale, {
          toValue: 1.06,
          duration: 200,
          easing: EASE_OUT_STRONG,
          useNativeDriver: true,
        }),
      ]).start();

      const haloLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(eyeHaloOpacity, {
            toValue: 0.95,
            duration: 900,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(eyeHaloOpacity, {
            toValue: 0.35,
            duration: 900,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      haloLoop.start();
      return () => haloLoop.stop();
    }

    Animated.timing(eyeHaloOpacity, {
      toValue: 0,
      duration: 180,
      easing: EASE_OUT_STRONG,
      useNativeDriver: true,
    }).start();

    if (expression === 'thinking') {
      Animated.timing(pupilScale, {
        toValue: 0.96,
        duration: 180,
        easing: EASE_OUT_STRONG,
        useNativeDriver: true,
      }).start();

      const thinkGazeLoop = Animated.loop(
        Animated.sequence([
          Animated.parallel([
            Animated.timing(pupilX, {
              toValue: 5.5,
              duration: 420,
              easing: EASE_IN_OUT_SMOOTH,
              useNativeDriver: true,
            }),
            Animated.timing(pupilY, {
              toValue: -4.5,
              duration: 420,
              easing: EASE_IN_OUT_SMOOTH,
              useNativeDriver: true,
            }),
          ]),
          Animated.delay(750),
          Animated.parallel([
            Animated.timing(pupilX, {
              toValue: -4,
              duration: 520,
              easing: EASE_IN_OUT_SMOOTH,
              useNativeDriver: true,
            }),
            Animated.timing(pupilY, {
              toValue: -4,
              duration: 520,
              easing: EASE_IN_OUT_SMOOTH,
              useNativeDriver: true,
            }),
          ]),
          Animated.delay(650),
        ]),
      );
      thinkGazeLoop.start();
      return () => thinkGazeLoop.stop();
    }

    if (expression === 'speaking') {
      Animated.timing(pupilScale, {
        toValue: 1.03,
        duration: 180,
        easing: EASE_OUT_STRONG,
        useNativeDriver: true,
      }).start();

      const talkGazeLoop = Animated.loop(
        Animated.sequence([
          Animated.parallel([
            Animated.timing(pupilX, {
              toValue: -2,
              duration: 900,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
            Animated.timing(pupilY, {
              toValue: -1,
              duration: 900,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
          ]),
          Animated.delay(600),
          Animated.parallel([
            Animated.timing(pupilX, {
              toValue: 2,
              duration: 950,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
            Animated.timing(pupilY, {
              toValue: 0.5,
              duration: 950,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
          ]),
          Animated.delay(700),
        ]),
      );
      talkGazeLoop.start();
      return () => talkGazeLoop.stop();
    }

    // Idle / Happy: ánh nhìn thư thái có khoảng nghỉ dài tự nhiên
    Animated.timing(pupilScale, {
      toValue: 1,
      duration: 200,
      easing: EASE_OUT_STRONG,
      useNativeDriver: true,
    }).start();

    const idleGazeLoop = Animated.loop(
      Animated.sequence([
        Animated.parallel([
          Animated.timing(pupilX, {
            toValue: 0,
            duration: 320,
            easing: EASE_OUT_STRONG,
            useNativeDriver: true,
          }),
          Animated.timing(pupilY, {
            toValue: 0,
            duration: 320,
            easing: EASE_OUT_STRONG,
            useNativeDriver: true,
          }),
        ]),
        Animated.delay(2_600),
        Animated.parallel([
          Animated.timing(pupilX, {
            toValue: -4.5,
            duration: 380,
            easing: EASE_IN_OUT_SMOOTH,
            useNativeDriver: true,
          }),
          Animated.timing(pupilY, {
            toValue: -1.5,
            duration: 380,
            easing: EASE_IN_OUT_SMOOTH,
            useNativeDriver: true,
          }),
        ]),
        Animated.delay(1_400),
        Animated.parallel([
          Animated.timing(pupilX, {
            toValue: 4.5,
            duration: 420,
            easing: EASE_IN_OUT_SMOOTH,
            useNativeDriver: true,
          }),
          Animated.timing(pupilY, {
            toValue: -1,
            duration: 420,
            easing: EASE_IN_OUT_SMOOTH,
            useNativeDriver: true,
          }),
        ]),
        Animated.delay(1_300),
      ]),
    );
    idleGazeLoop.start();
    return () => idleGazeLoop.stop();
  }, [expression, eyeHaloOpacity, pupilScale, pupilX, pupilY, reduceMotion]);

  // 3. Nhịp nhép miệng đa âm tiết tự nhiên khi đang nói / lắng nghe / suy nghĩ
  useEffect(() => {
    mouthScaleY.stopAnimation();
    mouthScaleX.stopAnimation();

    if (reduceMotion) {
      mouthScaleY.setValue(expression === 'speaking' ? 0.75 : 0.4);
      mouthScaleX.setValue(1);
      return undefined;
    }

    if (expression === 'speaking') {
      const syllableAnimations = SPEECH_SYLLABLE_STEPS.map((step) =>
        Animated.parallel([
          Animated.timing(mouthScaleY, {
            toValue: step.sy,
            duration: step.ms,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(mouthScaleX, {
            toValue: step.sx,
            duration: step.ms,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      const talkLoop = Animated.loop(Animated.sequence(syllableAnimations));
      talkLoop.start();
      return () => talkLoop.stop();
    }

    if (expression === 'listening') {
      mouthScaleY.setValue(1);
      const listenLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(mouthScaleX, {
            toValue: 1.08,
            duration: 750,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(mouthScaleX, {
            toValue: 0.78,
            duration: 750,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      listenLoop.start();
      return () => listenLoop.stop();
    }

    if (expression === 'thinking') {
      const thinkMouthLoop = Animated.loop(
        Animated.sequence([
          Animated.parallel([
            Animated.timing(mouthScaleX, {
              toValue: 0.72,
              duration: 500,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
            Animated.timing(mouthScaleY, {
              toValue: 0.62,
              duration: 500,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
          ]),
          Animated.parallel([
            Animated.timing(mouthScaleX, {
              toValue: 0.9,
              duration: 500,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
            Animated.timing(mouthScaleY, {
              toValue: 0.45,
              duration: 500,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
          ]),
        ]),
      );
      thinkMouthLoop.start();
      return () => thinkMouthLoop.stop();
    }

    Animated.parallel([
      Animated.timing(mouthScaleY, {
        toValue: 0.36,
        duration: 160,
        easing: EASE_OUT_STRONG,
        useNativeDriver: true,
      }),
      Animated.timing(mouthScaleX, {
        toValue: 1,
        duration: 160,
        easing: EASE_OUT_STRONG,
        useNativeDriver: true,
      }),
    ]).start();
    return undefined;
  }, [expression, mouthScaleX, mouthScaleY, reduceMotion]);

  // Captions render in the same commit as the new utterance. No fade/reveal delay.
  const statusMeta =
    expression === 'idle' && !mqttConnected
      ? { label: 'Chế độ chờ', dotColor: '#FCD34D' }
      : EXPRESSION_STATUS[expression];

  const showWave = expression === 'speaking' || expression === 'listening';
  const isThinking = expression === 'thinking';
  const faceAction = onRequestConnection ?? (allowOpenMap ? onOpenMap : undefined);

  return (
    <View style={styles.root} testID="robot-face-view">
      <View style={styles.visor}>
        {/* Thanh trạng thái trên cùng & nút chuyển nhanh sang bản đồ khi nhàn rỗi */}
        <View style={styles.topBar}>
          <View style={styles.topLeftGroup}>
            <RobotBatteryBadge
              percent={batteryPercent}
              theme="dark"
              testID="robot-face-battery-badge"
            />
            <View style={styles.statusPill} testID="robot-face-status-pill">
              <View style={[styles.statusDot, { backgroundColor: statusMeta.dotColor }]} />
              <AppText style={styles.statusText}>{statusMeta.label}</AppText>
            </View>
          </View>

          {faceAction ? (
            <Pressable
              onPress={faceAction}
              testID={onRequestConnection ? 'robot-face-connect-btn' : 'robot-face-open-map-btn'}
              accessibilityRole="button"
              accessibilityLabel={onRequestConnection ? 'Kết nối robot' : 'Xem bản đồ bệnh viện'}
              style={({ pressed }) => [
                styles.mapButton,
                pressed && styles.mapButtonPressed,
              ]}
            >
              <Ionicons name={onRequestConnection ? 'link-outline' : 'map-outline'} size={18} color="#FFFFFF" />
              <AppText style={styles.mapButtonText}>
                {onRequestConnection ? 'Kết nối robot' : 'Xem bản đồ'}
              </AppText>
            </Pressable>
          ) : null}
        </View>

        {/* Cụm mắt & miệng biểu cảm ở chính giữa màn hình robot */}
        <Animated.View
          style={[
            styles.faceCenter,
            { transform: [{ translateY: floatAnim }] },
          ]}
        >
          <View style={styles.eyesRow}>
            {[0, 1].map((eyeIndex) => (
              <View key={eyeIndex} style={styles.eyeSlot}>
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.eyeListeningHalo,
                    { opacity: eyeHaloOpacity },
                  ]}
                />
                <Animated.View
                  style={[
                    styles.eyeWrap,
                    expression !== 'happy'
                      ? { transform: [{ scaleY: blinkAnim }] }
                      : undefined,
                  ]}
                >
                  {expression === 'happy' ? (
                    <Svg width={96} height={86} viewBox="0 0 96 86">
                      <Path
                        d="M 14 54 Q 48 16 82 54"
                        fill="none"
                        stroke="#67E8F9"
                        strokeWidth={11}
                        strokeLinecap="round"
                      />
                      <Path
                        d="M 14 54 Q 48 16 82 54"
                        fill="none"
                        stroke="#E0F2FE"
                        strokeWidth={5}
                        strokeLinecap="round"
                      />
                    </Svg>
                  ) : (
                    <View style={styles.eyeSocket}>
                      <Svg width={96} height={86} viewBox="0 0 96 86">
                        <Rect
                          x={10}
                          y={6}
                          width={76}
                          height={74}
                          rx={36}
                          fill="#0E5B7E"
                        />
                        <Rect
                          x={15}
                          y={11}
                          width={66}
                          height={64}
                          rx={31}
                          fill="#38BDF8"
                        />
                      </Svg>
                      <Animated.View
                        pointerEvents="none"
                        style={[
                          styles.pupilLayer,
                          {
                            transform: [
                              { translateX: pupilX },
                              { translateY: pupilY },
                              { scale: pupilScale },
                            ],
                          },
                        ]}
                      >
                        <Svg width={96} height={86} viewBox="0 0 96 86">
                          <Rect
                            x={24}
                            y={18}
                            width={48}
                            height={48}
                            rx={22}
                            fill="#BAE6FD"
                          />
                          <Circle cx={38} cy={32} r={9.5} fill="#FFFFFF" />
                          <Circle cx={57} cy={49} r={4.5} fill="#E0F2FE" />
                        </Svg>
                      </Animated.View>
                    </View>
                  )}
                </Animated.View>
              </View>
            ))}
          </View>

          <View style={styles.mouthWrap}>
            {expression === 'speaking' ? (
              <Animated.View
                style={[
                  styles.speakingMouth,
                  {
                    transform: [
                      { scaleX: mouthScaleX },
                      { scaleY: mouthScaleY },
                    ],
                  },
                ]}
              />
            ) : expression === 'listening' ? (
              <Animated.View
                style={[
                  styles.listeningMouth,
                  { transform: [{ scaleX: mouthScaleX }] },
                ]}
              />
            ) : expression === 'thinking' ? (
              <Animated.View
                style={[
                  styles.thinkingMouth,
                  {
                    transform: [
                      { scaleX: mouthScaleX },
                      { scaleY: mouthScaleY },
                    ],
                  },
                ]}
              />
            ) : (
              <Svg width={128} height={42} viewBox="0 0 128 42">
                <Path
                  d={
                    expression === 'happy'
                      ? 'M 22 10 Q 64 42 106 10'
                      : 'M 30 14 Q 64 34 98 14'
                  }
                  fill="none"
                  stroke="#67E8F9"
                  strokeWidth={7}
                  strokeLinecap="round"
                />
              </Svg>
            )}
          </View>
        </Animated.View>

        {/* Thanh lời thoại thời gian thực phía dưới (chừa góc phải cho nút SOS nổi) */}
        <View style={styles.bottomCard}>
          <View style={styles.dialogRow}>
            {showWave ? (
              <View style={styles.waveWrap}>
                <AudioWaveform
                  color={expression === 'listening' ? '#4ADE80' : '#67E8F9'}
                  count={10}
                  height={26}
                />
              </View>
            ) : isThinking ? (
              <View style={styles.thinkingBadge}>
                <Ionicons name="sparkles-outline" size={20} color="#FDE68A" />
              </View>
            ) : (
              <View style={styles.botBadge}>
                <Ionicons name="chatbubble-ellipses-outline" size={20} color="#E0F2FE" />
              </View>
            )}

            <View style={styles.dialogCopy}>
              {activeVoice?.lastAnswerText ? (
                <>
                  {activeVoice.lastUserText ? (
                    <AppText style={styles.userQuote} numberOfLines={1}>
                      Bạn: “{activeVoice.lastUserText}”
                    </AppText>
                  ) : null}
                  <AppText style={styles.primarySpeech} numberOfLines={3}>
                    {activeVoice.lastAnswerText}
                  </AppText>
                </>
              ) : activeVoice?.lastUserText ? (
                <>
                  <AppText style={styles.userQuote} numberOfLines={1}>
                    Bạn: “{activeVoice.lastUserText}”
                  </AppText>
                  <AppText style={styles.primarySpeech} numberOfLines={2}>
                    Đang suy nghĩ câu trả lời...
                  </AppText>
                </>
              ) : activeVoice ? (
                <>
                  <AppText style={styles.primarySpeech}>
                    Xin chào! Tôi đang lắng nghe bạn...
                  </AppText>
                  <AppText style={styles.secondaryHint} numberOfLines={1}>
                    Hãy hỏi tôi thông tin khám bệnh hoặc đường tới các khoa phòng
                  </AppText>
                </>
              ) : (
                <>
                  <AppText style={styles.primarySpeech}>
                    Xin chào! Tôi là MediAssist Rover
                  </AppText>
                  <AppText style={styles.secondaryHint} numberOfLines={1}>
                    Hãy nói chuyện với tôi hoặc hỏi đường tới các khoa phòng
                  </AppText>
                </>
              )}
            </View>
          </View>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignSelf: 'stretch',
    backgroundColor: colors.background,
  },
  visor: {
    flex: 1,
    backgroundColor: colors.darkDeepBg,
    borderRadius: radii.xl,
    borderWidth: 2,
    borderColor: colors.heroNestedBg,
    padding: spacing.xl,
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  topLeftGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.heroBlockBg,
    borderWidth: 1,
    borderColor: colors.heroNestedBg,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radii.pill,
  },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  statusText: {
    color: '#E0F2FE',
    fontSize: 13.5,
    fontWeight: '700',
  },
  mapButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.heroSurface,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: 'rgba(186, 230, 253, 0.35)',
    minHeight: 44,
  },
  mapButtonPressed: {
    opacity: 0.85,
  },
  mapButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  faceCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xl,
  },
  eyesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 72,
  },
  eyeSlot: {
    width: 116,
    height: 106,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyeListeningHalo: {
    position: 'absolute',
    width: 116,
    height: 106,
    borderRadius: 58,
    backgroundColor: 'rgba(56, 189, 248, 0.20)',
    borderWidth: 2,
    borderColor: 'rgba(74, 222, 128, 0.65)',
  },
  eyeWrap: {
    width: 112,
    height: 102,
    borderRadius: 56,
    backgroundColor: 'rgba(18, 107, 147, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  eyeSocket: {
    width: 96,
    height: 86,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pupilLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 96,
    height: 86,
  },
  mouthWrap: {
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speakingMouth: {
    width: 74,
    height: 30,
    borderRadius: 17,
    backgroundColor: '#67E8F9',
    borderWidth: 2.5,
    borderColor: '#E0F2FE',
  },
  listeningMouth: {
    width: 58,
    height: 10,
    borderRadius: 6,
    backgroundColor: '#4ADE80',
  },
  thinkingMouth: {
    width: 38,
    height: 16,
    borderRadius: 10,
    backgroundColor: '#FCD34D',
  },
  bottomCard: {
    backgroundColor: colors.heroBlockBg,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.heroNestedBg,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingRight: 96,
  },
  dialogRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  botBadge: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.heroSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thinkingBadge: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(251, 191, 36, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(253, 230, 138, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  waveWrap: {
    width: 56,
    height: 40,
    borderRadius: radii.md,
    backgroundColor: colors.heroNestedBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dialogCopy: {
    flex: 1,
    gap: 3,
  },
  userQuote: {
    color: '#BAE6FD',
    fontSize: 13.5,
    fontWeight: '600',
  },
  primarySpeech: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 24,
  },
  secondaryHint: {
    color: '#CBD5E1',
    fontSize: 13.5,
    fontWeight: '500',
  },
});
