import * as Notifications from 'expo-notifications';
import { Stack, router, useGlobalSearchParams, usePathname, useSegments, type Href } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { AppUpdateProvider } from '@/components/app-update-overlay';
import { InAppBannerOverlay } from '@/components/in-app-banner';
import { IncomingCallOverlay } from '@/components/incoming-call-overlay';
import {
  consumePendingDeepLink,
  deepLinkToInternalHref,
  isDeferredDeepLinkSegment,
  parseRelayDeepLink,
  setPendingDeepLink,
} from '@/lib/deep-link';
import { AppLockProvider } from '@/providers/app-lock-provider';
import { BlurTargetProvider } from '@/providers/blur-target-provider';
import { RelayProvider, useRelay } from '@/providers/relay-provider';
import { RelayThemeProvider, useRelayTheme } from '@/providers/theme-provider';

SplashScreen.preventAutoHideAsync();

function AuthGateNavigator() {
  const { hydrated, user, serverUrl } = useRelay();
  const { palette } = useRelayTheme();
  const segments = useSegments();
  const pathname = usePathname();
  const globalParams = useGlobalSearchParams<Record<string, string | string[]>>();

  useEffect(() => {
    if (!hydrated) return;
    const current = segments[0];
    const inWelcome = current === 'welcome';
    if ((!serverUrl || !user) && !inWelcome) {
      if (isDeferredDeepLinkSegment(current)) {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(globalParams)) {
          if (typeof v === 'string' && v.length > 0) qs.set(k, v);
        }
        const query = qs.toString();
        const candidate = query ? `${pathname}?${query}` : pathname;
        const parsed = parseRelayDeepLink(candidate);
        const normalizedHref = deepLinkToInternalHref(parsed);
        setPendingDeepLink(normalizedHref ?? (candidate as Href));
      }
      router.replace('/welcome');
    } else if (serverUrl && user && !current) {
      const pending = consumePendingDeepLink();
      router.replace(pending ?? '/(tabs)/chats');
    }
  }, [globalParams, hydrated, pathname, segments, serverUrl, user]);

  // Open chat/call links when the user taps a local or remote notification.
  useEffect(() => {
    if (Platform.OS === 'web') return;

    const handleNotificationResponse = (response: Notifications.NotificationResponse | null) => {
      const rawUrl = response?.notification.request.content.data?.url;
      if (typeof rawUrl !== 'string' || !rawUrl) return;
      const href = deepLinkToInternalHref(parseRelayDeepLink(rawUrl));
      if (!href) return;
      if (!hydrated || !serverUrl || !user) {
        setPendingDeepLink(href);
      } else {
        router.push(href);
      }
      Notifications.clearLastNotificationResponse();
    };

    try {
      handleNotificationResponse(Notifications.getLastNotificationResponse());
    } catch {
      // Ignore environments without notification launch context.
    }

    const subscription = Notifications.addNotificationResponseReceivedListener(
      handleNotificationResponse
    );
    return () => subscription.remove();
  }, [hydrated, serverUrl, user]);

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: palette.background },
        animation: 'fade_from_bottom',
      }}>
      <Stack.Screen name="welcome" options={{ animation: 'fade' }} />
      <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
      <Stack.Screen name="chat/[id]" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="chat/info/[id]" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="new-chat" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="invite" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="invite/[code]" options={{ animation: 'none' }} />
      <Stack.Screen name="join/[code]" options={{ animation: 'none' }} />
      <Stack.Screen name="user/[username]" options={{ animation: 'none' }} />
      <Stack.Screen name="u/[username]" options={{ animation: 'none' }} />
      <Stack.Screen name="id/[id]" options={{ animation: 'none' }} />
      <Stack.Screen name="share" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="search" options={{ animation: 'fade' }} />
      <Stack.Screen name="call/[id]" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <RelayThemeProvider>
          <BlurTargetProvider>
            <RelayProvider>
              <AppLockProvider>
                <AppUpdateProvider>
                  <AuthGateNavigator />
                  <InAppBannerOverlay />
                  <IncomingCallOverlay />
                </AppUpdateProvider>
              </AppLockProvider>
              <AnimatedSplashOverlay />
            </RelayProvider>
          </BlurTargetProvider>
        </RelayThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
