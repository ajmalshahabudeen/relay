import * as Haptics from 'expo-haptics';
import { Tabs } from 'expo-router';
import { CircleDashed, MessageCircle, Phone, Settings } from 'lucide-react-native';
import type { ComponentProps } from 'react';
import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassSurface } from '@/components/glass-surface';
import { Brand, Radii } from '@/constants/theme';
import { useTabBlurTarget } from '@/providers/blur-target-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

type TabBarFn = NonNullable<ComponentProps<typeof Tabs>['tabBar']>;
type TabBarProps = Parameters<TabBarFn>[0];

const TAB_META = [
  { name: 'chats', label: 'Chats', Icon: MessageCircle },
  { name: 'status', label: 'Status', Icon: CircleDashed },
  { name: 'calls', label: 'Calls', Icon: Phone },
  { name: 'settings', label: 'Settings', Icon: Settings },
] as const;

const PILL_PADDING = 6;
const SPRING_CONFIG = {
  damping: 20,
  stiffness: 260,
  mass: 0.72,
};

function AnimatedTabButton({
  label,
  Icon,
  focused,
  badgeCount,
  isDark,
  inactiveColor,
  onPress,
}: {
  label: string;
  Icon: typeof MessageCircle;
  focused: boolean;
  badgeCount: number;
  isDark: boolean;
  inactiveColor: string;
  onPress: () => void;
}) {
  const scale = useSharedValue(1);
  const lift = useSharedValue(focused ? -1.5 : 0);
  const badgeScale = useSharedValue(badgeCount > 0 ? 1 : 0);

  useEffect(() => {
    lift.value = withSpring(focused ? -1.5 : 0, SPRING_CONFIG);
    if (focused) {
      scale.value = withSequence(
        withTiming(0.92, { duration: 70 }),
        withSpring(1.04, { damping: 14, stiffness: 340 }),
        withSpring(1, SPRING_CONFIG)
      );
    }
  }, [focused, lift, scale]);

  useEffect(() => {
    badgeScale.value = withSpring(badgeCount > 0 ? 1 : 0, {
      damping: 14,
      stiffness: 320,
    });
  }, [badgeCount, badgeScale]);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }, { translateY: lift.value }],
  }));

  const badgeStyle = useAnimatedStyle(() => ({
    transform: [{ scale: badgeScale.value }],
    opacity: badgeScale.value,
  }));

  const tintColor = focused ? (isDark ? Brand.lime : Brand.limeInk) : inactiveColor;

  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      onPressIn={() => {
        scale.value = withTiming(0.9, { duration: 60 });
      }}
      onPressOut={() => {
        scale.value = withSpring(1, SPRING_CONFIG);
      }}
      onPress={onPress}
      style={styles.tabBtn}>
      <Animated.View style={[styles.tabContent, animStyle]}>
        <View style={styles.iconWrap}>
          <Icon size={20} color={tintColor} strokeWidth={focused ? 2.5 : 2} />
          {badgeCount > 0 ? (
            <Animated.View style={[styles.badge, { backgroundColor: Brand.lime }, badgeStyle]}>
              <Text style={styles.badgeText}>{badgeCount > 99 ? '99+' : badgeCount}</Text>
            </Animated.View>
          ) : null}
        </View>
        <Text
          style={[
            styles.label,
            {
              color: tintColor,
              fontWeight: focused ? '800' : '600',
            },
          ]}>
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
}

function FloatingGlassTabBar({ state, emitter, navigateToTab }: TabBarProps) {
  const { palette, isDark } = useRelayTheme();
  const { conversations } = useRelay();
  const insets = useSafeAreaInsets();
  const activeRouteName = state.routes[state.index]?.name ?? 'chats';
  const activeBlurTarget = useTabBlurTarget(activeRouteName);

  const [trackWidth, setTrackWidth] = useState(0);
  const pillX = useSharedValue(0);

  const tabCount = state.routes.length;
  const innerWidth = Math.max(0, trackWidth - PILL_PADDING * 2);
  const tabWidth = tabCount > 0 ? innerWidth / tabCount : 0;

  useEffect(() => {
    if (tabWidth > 0) {
      pillX.value = withSpring(state.index * tabWidth, SPRING_CONFIG);
    }
  }, [pillX, state.index, tabWidth]);

  const indicatorStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: pillX.value }],
  }));

  const totalUnread = conversations
    .filter((c) => !c.archived)
    .reduce((sum, c) => sum + (c.unreadCount || 0), 0);

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.dockOuter,
        { bottom: Math.max(insets.bottom + 8, 14) },
      ]}>
      <GlassSurface
        variant="deep"
        borderRadius={Radii.pill}
        blurTarget={activeBlurTarget}
        style={styles.dockShadow}>
        <View
          onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
          style={styles.dockInner}>
          {/* Smoothly gliding active indicator pill */}
          {tabWidth > 0 ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.slidingPill,
                {
                  width: tabWidth,
                  backgroundColor: isDark
                    ? 'rgba(165, 251, 42, 0.18)'
                    : Brand.lime,
                  borderColor: isDark
                    ? 'rgba(165, 251, 42, 0.28)'
                    : 'rgba(14, 15, 19, 0.06)',
                },
                indicatorStyle,
              ]}
            />
          ) : null}

          {state.routes.map((route, index) => {
            const meta = TAB_META.find((t) => t.name === route.name);
            if (!meta) return null;
            const focused = state.index === index;

            return (
              <AnimatedTabButton
                key={route.key}
                label={meta.label}
                Icon={meta.Icon}
                focused={focused}
                badgeCount={meta.name === 'chats' ? totalUnread : 0}
                isDark={isDark}
                inactiveColor={palette.textSecondary}
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    void Haptics.selectionAsync().catch(() => {});
                  }
                  const event = emitter.emit({
                    type: 'tabPress',
                    target: route.key,
                    canPreventDefault: true,
                  });
                  if (!focused && !event.defaultPrevented) {
                    navigateToTab(route.key);
                  }
                }}
              />
            );
          })}
        </View>
      </GlassSurface>
    </View>
  );
}

export default function TabsLayout() {
  const { palette } = useRelayTheme();
  return (
    <Tabs
      tabBar={(props) => <FloatingGlassTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: palette.background },
      }}>
      <Tabs.Screen name="chats" options={{ title: 'Chats' }} />
      <Tabs.Screen name="status" options={{ title: 'Status' }} />
      <Tabs.Screen name="calls" options={{ title: 'Calls' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  dockOuter: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 100,
  },
  dockShadow: {
    width: '100%',
    maxWidth: 440,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.34,
    shadowRadius: 24,
    elevation: 16,
  },
  dockInner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: PILL_PADDING,
    position: 'relative',
  },
  slidingPill: {
    position: 'absolute',
    left: PILL_PADDING,
    top: PILL_PADDING,
    bottom: PILL_PADDING,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: Radii.pill,
    zIndex: 2,
  },
  tabContent: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  iconWrap: {
    position: 'relative',
  },
  badge: {
    position: 'absolute',
    top: -6,
    right: -12,
    minWidth: 18,
    height: 18,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '900',
    color: Brand.limeInk,
  },
  label: {
    fontSize: 10,
    letterSpacing: 0.1,
  },
});
