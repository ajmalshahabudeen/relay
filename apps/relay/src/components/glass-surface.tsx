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
 * Transparent + backdrop-blur surface for floating and overlay layers.
 * Uses hardware blur across iOS, Web, and Android 12+ (when `blurTarget` is supplied),
 * and falls back to a richer frosted translucent surface when no Android target ref is active.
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
  const { isDark } = useRelayTheme();

  const resolvedBlurTarget = blurTarget ?? undefined;
  const androidUseBlur = Platform.OS === 'android' && Boolean(resolvedBlurTarget);
  const hasRealBlur = Platform.OS !== 'android' || androidUseBlur;

  const overlayColor = hasRealBlur
    ? isDark
      ? variant === 'deep'
        ? 'rgba(8, 8, 12, 0.56)'
        : variant === 'subtle'
          ? 'rgba(12, 12, 16, 0.36)'
          : 'rgba(10, 10, 14, 0.48)'
      : variant === 'deep'
        ? 'rgba(252, 252, 250, 0.64)'
        : variant === 'subtle'
          ? 'rgba(255, 255, 255, 0.42)'
          : 'rgba(255, 255, 255, 0.52)'
    : isDark
      ? variant === 'deep'
        ? 'rgba(14, 14, 18, 0.90)'
        : variant === 'subtle'
          ? 'rgba(18, 18, 22, 0.78)'
          : 'rgba(16, 16, 20, 0.85)'
      : variant === 'deep'
        ? 'rgba(252, 252, 250, 0.93)'
        : variant === 'subtle'
          ? 'rgba(255, 255, 255, 0.82)'
          : 'rgba(255, 255, 255, 0.88)';

  const blurPx = variant === 'deep' ? 34 : variant === 'subtle' ? 22 : 28;
  const intensity = variant === 'deep' ? 88 : variant === 'subtle' ? 54 : 74;

  const borderStyle: ViewStyle | undefined = bordered
    ? {
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(14, 15, 19, 0.10)',
      }
    : undefined;

  if (Platform.OS === 'web') {
    const webGlass: Record<string, string> = {
      WebkitBackdropFilter: `blur(${blurPx}px) saturate(165%)`,
      backdropFilter: `blur(${blurPx}px) saturate(165%)`,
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

  return (
    <View style={[styles.container, { borderRadius }, borderStyle, style]}>
      <BlurView
        tint={isDark ? 'dark' : 'light'}
        intensity={intensity}
        blurReductionFactor={2}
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
