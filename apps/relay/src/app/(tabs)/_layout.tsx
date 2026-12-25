import * as Haptics from 'expo-haptics';
import { Tabs } from 'expo-router';
import { CircleDashed, MessageCircle, Phone, Settings } from 'lucide-react-native';
import type { ComponentProps } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassSurface } from '@/components/glass-surface';
import { Brand, Radii } from '@/constants/theme';
import { useBlurTargetRef } from '@/providers/blur-target-provider';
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

function FloatingGlassTabBar({ state, emitter, navigateToTab }: TabBarProps) {
  const { palette, isDark } = useRelayTheme();
  const { conversations } = useRelay();
  const blurTargetRef = useBlurTargetRef();
  const insets = useSafeAreaInsets();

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
        blurTarget={blurTargetRef}
        style={styles.dockShadow}
        contentStyle={styles.dockInner}>
        {state.routes.map((route, index) => {
          const meta = TAB_META.find((t) => t.name === route.name);
          if (!meta) return null;
          const focused = state.index === index;
          const Icon = meta.Icon;

          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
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
              style={[
                styles.tabBtn,
                focused
                  ? {
                      backgroundColor: isDark
                        ? 'rgba(165, 251, 42, 0.16)'
                        : Brand.lime,
                    }
                  : null,
              ]}>
              <View style={styles.iconWrap}>
                <Icon
                  size={20}
                  color={
                    focused
                      ? isDark
                        ? Brand.lime
                        : Brand.limeInk
                      : palette.textSecondary
                  }
                  strokeWidth={focused ? 2.5 : 2}
                />
                {meta.name === 'chats' && totalUnread > 0 ? (
                  <View style={[styles.badge, { backgroundColor: Brand.lime }]}>
                    <Text style={styles.badgeText}>
                      {totalUnread > 99 ? '99+' : totalUnread}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={[
                  styles.label,
                  {
                    color: focused
                      ? isDark
                        ? Brand.lime
                        : Brand.limeInk
                      : palette.textSecondary,
                    fontWeight: focused ? '800' : '600',
                  },
                ]}>
                {meta.label}
              </Text>
            </Pressable>
          );
        })}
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
    shadowOpacity: 0.32,
    shadowRadius: 24,
    elevation: 16,
  },
  dockInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 6,
    gap: 4,
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: Radii.pill,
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
