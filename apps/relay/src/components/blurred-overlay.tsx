import { BlurView } from 'expo-blur';
import type { ComponentRef, ReactNode, RefObject } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn, ZoomOut } from 'react-native-reanimated';

import { useRelayTheme } from '@/providers/theme-provider';

/**
 * In-window blurred overlay backdrop so Android 12+ BlurView can genuinely blur
 * the underlying BlurTargetView (unlike a separate native Modal window).
 */
export function BlurredOverlay({
  visible,
  onClose,
  blurTarget,
  children,
  maxWidth = 380,
}: {
  visible: boolean;
  onClose: () => void;
  blurTarget?: RefObject<ComponentRef<typeof View> | null> | null;
  children: ReactNode;
  maxWidth?: number;
}) {
  const { isDark, palette } = useRelayTheme();
  if (!visible) return null;

  const resolvedTarget = blurTarget ?? undefined;
  const androidUseBlur = Platform.OS === 'android' && Boolean(resolvedTarget);

  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      exiting={FadeOut.duration(140)}
      style={styles.root}>
      {Platform.OS === 'web' ? (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: palette.overlayScrim,
              WebkitBackdropFilter: 'blur(18px) saturate(140%)',
              backdropFilter: 'blur(18px) saturate(140%)',
            } as unknown as object,
          ]}
        />
      ) : (
        <>
          <BlurView
            tint={isDark ? 'dark' : 'light'}
            intensity={45}
            blurReductionFactor={3}
            blurMethod={androidUseBlur ? 'dimezisBlurViewSdk31Plus' : undefined}
            blurTarget={androidUseBlur ? resolvedTarget : undefined}
            style={StyleSheet.absoluteFill}
          />
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              {
                backgroundColor: isDark
                  ? 'rgba(0, 0, 0, 0.42)'
                  : 'rgba(14, 15, 19, 0.24)',
              },
            ]}
          />
        </>
      )}

      <Pressable style={styles.dismissLayer} onPress={onClose}>
        <Animated.View
          entering={ZoomIn.duration(200).springify().damping(20)}
          exiting={ZoomOut.duration(140)}
          style={[styles.cardWrap, { maxWidth }]}>
          <Pressable onPress={(e) => e.stopPropagation()}>{children}</Pressable>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    zIndex: 500,
  },
  dismissLayer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  cardWrap: {
    width: '100%',
  },
});
