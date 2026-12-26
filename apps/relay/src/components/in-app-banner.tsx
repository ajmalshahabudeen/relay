import { router } from 'expo-router';
import { MessageCircle, X } from 'lucide-react-native';
import { memo, useCallback } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassSurface } from '@/components/glass-surface';
import { Brand, Radii } from '@/constants/theme';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

export const InAppBannerOverlay = memo(function InAppBannerOverlay() {
  const { banners, dismissBanner } = useRelay();
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();
  const current = banners[0];

  const handleOpen = useCallback(() => {
    if (!current) return;
    dismissBanner(current.id);
    if (current.conversationId) {
      router.push({ pathname: '/chat/[id]', params: { id: current.conversationId } });
    }
  }, [current, dismissBanner]);

  const handleDismiss = useCallback(() => {
    if (!current) return;
    dismissBanner(current.id);
  }, [current, dismissBanner]);

  if (!current) return null;

  return (
    <Animated.View
      key={current.id}
      entering={FadeInUp.springify().damping(18)}
      exiting={FadeOutUp.duration(180)}
      style={[styles.wrap, { top: Math.max(insets.top + 8, 16) }]}>
      <Pressable onPress={handleOpen}>
        <GlassSurface variant="deep" borderRadius={Radii.xl} contentStyle={styles.inner}>
          <View style={[styles.iconBox, { backgroundColor: Brand.lime }]}>
            <MessageCircle size={18} color={Brand.limeInk} strokeWidth={2.4} />
          </View>
          <View style={styles.textCol}>
            <Text numberOfLines={1} style={[styles.title, { color: palette.text }]}>
              {current.title}
            </Text>
            <Text numberOfLines={1} style={[styles.body, { color: palette.textSecondary }]}>
              {current.body}
            </Text>
          </View>
          <Pressable
            accessibilityLabel="Dismiss notification"
            onPress={handleDismiss}
            hitSlop={10}>
            <X size={16} color={palette.textSecondary} />
          </Pressable>
        </GlassSurface>
      </Pressable>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 900,
    maxWidth: 460,
    alignSelf: 'center',
  },
  inner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCol: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 13,
    fontWeight: '700',
  },
  body: {
    fontSize: 12,
  },
});
