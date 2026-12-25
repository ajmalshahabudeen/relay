import { Image } from 'expo-image';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { Brand } from '@/constants/theme';
import { useRelayTheme } from '@/providers/theme-provider';

export function RelayLogoBadge({
  size = 84,
  pulse = true,
}: {
  size?: number;
  pulse?: boolean;
}) {
  const glowScale = useSharedValue(1);
  const glowOpacity = useSharedValue(0.32);

  useEffect(() => {
    if (!pulse) return;
    glowScale.value = withRepeat(
      withTiming(1.18, { duration: 2400, easing: Easing.inOut(Easing.ease) }),
      -1,
      true
    );
    glowOpacity.value = withRepeat(
      withTiming(0.16, { duration: 2400, easing: Easing.inOut(Easing.ease) }),
      -1,
      true
    );
  }, [glowOpacity, glowScale, pulse]);

  const glowStyle = useAnimatedStyle(() => ({
    transform: [{ scale: glowScale.value }],
    opacity: glowOpacity.value,
  }));

  const radius = Math.round(size * 0.30);

  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {pulse ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.glowRing,
            {
              width: size * 1.45,
              height: size * 1.45,
              borderRadius: size,
              backgroundColor: Brand.lime,
            },
            glowStyle,
          ]}
        />
      ) : null}
      <View
        style={[
          styles.badge,
          {
            width: size,
            height: size,
            borderRadius: radius,
            backgroundColor: Brand.lime,
          },
        ]}>
        <Image
          source={require('@/assets/images/splash-icon.png')}
          style={{ width: size * 0.74, height: size * 0.74 }}
          contentFit="contain"
        />
      </View>
    </View>
  );
}

/** Monumental background RELAY watermark matching apps/web & apps/relay-server/auth-shell.tsx */
export function RelayWatermark({ opacity = 1 }: { opacity?: number }) {
  const { palette } = useRelayTheme();
  return (
    <View pointerEvents="none" style={styles.watermarkWrap}>
      <Animated.Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[
          styles.watermarkText,
          { color: palette.watermark, opacity },
        ]}>
        RELAY
      </Animated.Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: Brand.lime,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.28,
    shadowRadius: 24,
    elevation: 10,
  },
  glowRing: {
    position: 'absolute',
  },
  watermarkWrap: {
    position: 'absolute',
    left: -12,
    right: -12,
    bottom: -18,
    alignItems: 'flex-start',
    overflow: 'hidden',
  },
  watermarkText: {
    fontSize: 152,
    fontWeight: '900',
    letterSpacing: -9,
    lineHeight: 140,
  },
});
