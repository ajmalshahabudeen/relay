import { BlurView } from 'expo-blur';
import type { ComponentRef, ReactNode, RefObject } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useRelayTheme } from '@/providers/theme-provider';

export type GlassIntensity = 'subtle' | 'regular' | 'deep';

export type GlassSurfaceProps = {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  variant?: GlassIntensity;
  borderRadius?: number;
  bordered?: boolean;
  /** Optional ref from an Android <BlurTargetView /> wrapping underlying dynamic content. */
  blurTarget?: RefObject<ComponentRef<typeof View> | null> | null;
};

/**
 * Transparent + backdrop-blur surface for floating/overlay layers matching
 * apps/web (.relay-glass / .relay-glass-subtle / .relay-glass-deep).
 */
export function GlassSurface({
  children,
  style,
  contentStyle,
  variant = 'regular',
  borderRadius = 24,
  bordered = true,
  blurTarget,
}: GlassSurfaceProps) {
  const { palette, isDark } = useRelayTheme();

  const overlayColor =
    variant === 'deep'
      ? palette.glassDeepBg
      : variant === 'subtle'
        ? palette.glassSubtleBg
        : palette.glassBg;

  const blurPx = variant === 'deep' ? 30 : variant === 'subtle' ? 20 : 26;
  const intensity = variant === 'deep' ? 78 : variant === 'subtle' ? 42 : 62;

  const borderStyle: ViewStyle | undefined = bordered
    ? {
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(14, 15, 19, 0.10)',
      }
    : undefined;

  if (Platform.OS === 'web') {
    const webGlass: Record<string, string> = {
      WebkitBackdropFilter: `blur(${blurPx}px) saturate(150%)`,
      backdropFilter: `blur(${blurPx}px) saturate(150%)`,
    };
    return (
      <View
        style={[
          styles.container,
          { borderRadius, backgroundColor: overlayColor },
          borderStyle,
          webGlass as unknown as ViewStyle,
          style,
        ]}>
        <View style={contentStyle}>{children}</View>
      </View>
    );
  }

  const resolvedBlurTarget = blurTarget ?? undefined;
  const androidUseBlur = Platform.OS === 'android' && Boolean(resolvedBlurTarget);

  return (
    <View style={[styles.container, { borderRadius }, borderStyle, style]}>
      <BlurView
        tint={palette.glassTint}
        intensity={intensity}
        blurMethod={androidUseBlur ? 'dimezisBlurViewSdk31Plus' : undefined}
        blurTarget={androidUseBlur ? resolvedBlurTarget : undefined}
        style={StyleSheet.absoluteFill}
      />
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: overlayColor }]}
      />
      <View style={contentStyle}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
  },
});
