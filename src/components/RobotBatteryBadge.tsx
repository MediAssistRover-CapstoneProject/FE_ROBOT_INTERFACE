import React from 'react';
import { StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppText } from './ui';
import { colors, radii } from '../theme';

export interface RobotBatteryBadgeProps {
  percent: number | null;
  theme?: 'dark' | 'light';
  compact?: boolean;
  testID?: string;
}

function resolveBatteryVisual(percent: number | null, theme: 'dark' | 'light') {
  const isDark = theme === 'dark';
  if (percent === null || !Number.isFinite(percent)) {
    return {
      icon: 'battery-dead-outline' as const,
      iconColor: isDark ? '#94A3B8' : '#64748B',
      textColor: isDark ? '#CBD5E1' : '#475569',
      bgColor: isDark ? colors.heroBlockBg : 'rgba(248, 250, 252, 0.96)',
      borderColor: isDark ? colors.heroNestedBg : '#CBD5E1',
    };
  }

  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const icon =
    clamped >= 75
      ? ('battery-full' as const)
      : clamped >= 30
        ? ('battery-half' as const)
        : ('battery-dead' as const);

  if (clamped >= 50) {
    return {
      icon,
      iconColor: isDark ? '#4ADE80' : '#16A34A',
      textColor: isDark ? '#E0F2FE' : '#166534',
      bgColor: isDark ? colors.heroBlockBg : '#ECFDF5',
      borderColor: isDark ? colors.heroNestedBg : '#BBF7D0',
    };
  }

  if (clamped > 20) {
    return {
      icon,
      iconColor: isDark ? '#FBBF24' : '#D97706',
      textColor: isDark ? '#FEF3C7' : '#92400E',
      bgColor: isDark ? colors.heroBlockBg : '#FFFBEB',
      borderColor: isDark ? colors.heroNestedBg : '#FDE68A',
    };
  }

  return {
    icon,
    iconColor: isDark ? '#F87171' : '#DC2626',
    textColor: isDark ? '#FEE2E2' : '#991B1B',
    bgColor: isDark ? colors.heroBlockBg : '#FEF2F2',
    borderColor: isDark ? colors.heroNestedBg : '#FECACA',
  };
}

export function RobotBatteryBadge({
  percent,
  theme = 'dark',
  compact = false,
  testID,
}: RobotBatteryBadgeProps) {
  const clamped =
    percent !== null && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, Math.round(percent)))
      : null;
  const visual = resolveBatteryVisual(clamped, theme);
  const label = clamped !== null ? `${clamped}%` : '--%';

  return (
    <View
      testID={testID}
      accessibilityLabel={
        clamped !== null ? `Pin robot ${clamped} phần trăm` : 'Chưa có dữ liệu pin robot'
      }
      style={[
        styles.pill,
        compact ? styles.pillCompact : styles.pillRegular,
        {
          backgroundColor: visual.bgColor,
          borderColor: visual.borderColor,
        },
      ]}
    >
      <Ionicons
        name={visual.icon}
        size={compact ? 12 : 13}
        color={visual.iconColor}
      />
      <AppText
        style={[
          styles.label,
          compact ? styles.labelCompact : styles.labelRegular,
          { color: visual.textColor },
        ]}
        numberOfLines={1}
      >
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radii.pill,
    borderWidth: 1,
    gap: 4,
    flexShrink: 0,
  },
  pillRegular: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  pillCompact: {
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  label: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  labelRegular: {
    fontSize: 12,
    lineHeight: 15,
  },
  labelCompact: {
    fontSize: 11,
    lineHeight: 13,
  },
});
