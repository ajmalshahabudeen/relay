import { Stack, router, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { InAppBannerOverlay } from '@/components/in-app-banner';
import { IncomingCallOverlay } from '@/components/incoming-call-overlay';
import { BlurTargetProvider } from '@/providers/blur-target-provider';
import { RelayProvider, useRelay } from '@/providers/relay-provider';
import { RelayThemeProvider, useRelayTheme } from '@/providers/theme-provider';

SplashScreen.preventAutoHideAsync();

function AuthGateNavigator() {
  const { hydrated, user, serverUrl } = useRelay();
  const { palette } = useRelayTheme();
  const segments = useSegments();

  useEffect(() => {
    if (!hydrated) return;
    const current = segments[0];
    const inWelcome = current === 'welcome';
    if ((!serverUrl || !user) && !inWelcome) {
      router.replace('/welcome');
    } else if (serverUrl && user && !current) {
      router.replace('/(tabs)/chats');
    }
  }, [hydrated, segments, serverUrl, user]);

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
              <AuthGateNavigator />
              <InAppBannerOverlay />
              <IncomingCallOverlay />
              <AnimatedSplashOverlay />
            </RelayProvider>
          </BlurTargetProvider>
        </RelayThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
