import {
  Stack,
  router,
  useGlobalSearchParams,
  usePathname,
  useSegments,
  type Href,
} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { CallEngineState, CallSnapshot, ServerCallReconciliation } from '@/calls/call-engine';
import type { RtcIceServerLike } from '@/calls/native-bridge';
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
import {
  RELAY_ACTION_IDS,
  addNotificationResponseListenerSafe,
  getColdStartNotificationResponse,
} from '@/lib/push-notifications';
import { getRelayOnlyCalls } from '@/lib/secure-storage';
import { AppLockProvider, useAppLock } from '@/providers/app-lock-provider';
import { BlurTargetProvider } from '@/providers/blur-target-provider';
import { CallProvider, useCall, type ServerCallEnvelope } from '@/providers/call-provider';
import { LifecycleProvider } from '@/providers/lifecycle-provider';
import { RelayProvider, useRelay } from '@/providers/relay-provider';
import { RelayThemeProvider, useRelayTheme } from '@/providers/theme-provider';
import type { CallItem } from '@/types/relay';

SplashScreen.preventAutoHideAsync();

const CALL_ENGINE_STATES = new Set<CallEngineState>([
  'idle',
  'created',
  'ringing',
  'connecting',
  'active',
  'reconnecting',
  'ended',
  'declined',
  'busy',
  'missed',
  'failed',
]);

function normalizeIceServers(raw: unknown): RtcIceServerLike[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.filter(
      (entry): entry is RtcIceServerLike =>
        Boolean(entry && typeof entry === 'object' && 'urls' in entry)
    );
  }
  if (typeof raw === 'object' && 'iceServers' in raw) {
    return normalizeIceServers((raw as { iceServers?: unknown }).iceServers);
  }
  if (typeof raw === 'object' && 'urls' in raw) {
    return [raw as RtcIceServerLike];
  }
  return [];
}

function toCallEngineState(rawStatus: string): CallEngineState {
  if (rawStatus === 'answered' || rawStatus === 'connected') return 'active';
  if (rawStatus === 'timeout' || rawStatus === 'cancelled') return 'missed';
  if (CALL_ENGINE_STATES.has(rawStatus as CallEngineState)) {
    return rawStatus as CallEngineState;
  }
  return 'ended';
}

function toCallItemStatus(state: CallEngineState): CallItem['status'] {
  if (state === 'reconnecting') return 'active';
  if (state === 'idle') return 'ended';
  return state;
}

function CallSignalConnector() {
  const { setCallSignalListener } = useRelay();
  const { handleServerSignal, setRelayOnly } = useCall();

  useEffect(() => {
    let active = true;
    void getRelayOnlyCalls()
      .then((enabled) => {
        if (active && enabled) {
          setRelayOnly(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [setRelayOnly]);

  useEffect(() => {
    if (!setCallSignalListener) return;
    setCallSignalListener((envelope: Record<string, unknown>) => {
      void handleServerSignal(envelope as unknown as ServerCallEnvelope);
    });
    return () => {
      setCallSignalListener(null);
    };
  }, [handleServerSignal, setCallSignalListener]);

  return null;
}

function CallRuntimeBridge({ children }: { children: ReactNode }) {
  const {
    user,
    deviceId,
    sendCallSignal,
    fetchTurnCredentials,
    syncCallRecord,
    reconcileServerCall,
    logCall,
  } = useRelay();
  const { setCallActive } = useAppLock();
  const [defaultRelayOnly] = useState(false);

  const handleSendSignal = useCallback(
    (msg: Parameters<NonNullable<Parameters<typeof CallProvider>[0]['sendSignal']>>[0]) => {
      sendCallSignal(msg.toUserId, msg.callId, msg.kind, {
        conversationId: msg.conversationId ?? undefined,
        callKind: msg.callKind,
        fromDeviceId: msg.fromDeviceId,
        sdp: msg.sdp,
        candidate: msg.candidate,
        reason: msg.reason,
      });
    },
    [sendCallSignal]
  );

  const handleFetchTurn = useCallback(async (): Promise<RtcIceServerLike[]> => {
    if (!fetchTurnCredentials) return [];
    const res = await fetchTurnCredentials();
    return normalizeIceServers(res);
  }, [fetchTurnCredentials]);

  const handleReconcile = useCallback(
    async (callId: string): Promise<ServerCallReconciliation | null> => {
      if (!reconcileServerCall) return null;
      const res = await reconcileServerCall(callId);
      if (!res) return null;
      return {
        status: toCallEngineState(res.status),
        acceptedByDeviceId: res.acceptedByDeviceId ?? null,
        expired: !res.active,
      };
    },
    [reconcileServerCall]
  );

  const handlePersistCall = useCallback(
    async (snapshot: CallSnapshot) => {
      if (!snapshot.callId || !snapshot.peerUserId) return;
      const mappedStatus = toCallItemStatus(snapshot.state);
      if (syncCallRecord) {
        await syncCallRecord({
          id: snapshot.callId,
          conversationId: snapshot.conversationId,
          calleeId: snapshot.direction === 'incoming' ? user?.id ?? '' : snapshot.peerUserId,
          kind: snapshot.kind,
          status: mappedStatus,
          durationSec: snapshot.durationSec,
          answeredAt: snapshot.answeredAt ? new Date(snapshot.answeredAt).toISOString() : undefined,
          endReason: snapshot.endReason ?? undefined,
        }).catch(() => {});
      }
      await logCall({
        id: snapshot.callId,
        conversationId: snapshot.conversationId,
        calleeId: snapshot.peerUserId,
        kind: snapshot.kind,
        status: mappedStatus,
        durationSec: snapshot.durationSec,
      }).catch(() => {});
    },
    [logCall, syncCallRecord, user?.id]
  );

  return (
    <CallProvider
      selfUserId={user?.id ?? null}
      selfDeviceId={deviceId ?? null}
      defaultRelayOnly={defaultRelayOnly}
      sendSignal={handleSendSignal}
      fetchTurnCredentials={handleFetchTurn}
      reconcileServerCall={handleReconcile}
      persistCallRecord={handlePersistCall}
      onCallActiveChange={setCallActive}>
      <CallSignalConnector />
      {children}
    </CallProvider>
  );
}

function AuthGateNavigator() {
  const { hydrated, user, serverUrl } = useRelay();
  const { acceptCall, declineCall, reconcileCallById } = useCall();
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

  const handledResponseIdsRef = useRef<Set<string>>(new Set());

  // Open chat/call links and call actions after auth + state validation.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let active = true;

    const handleNotificationResponse = async (
      response: {
        actionIdentifier?: string;
        notification?: {
          request?: {
            identifier?: string;
            content?: { data?: Record<string, unknown> };
          };
        };
      } | null
    ) => {
      if (!response) return;
      const responseId = response.notification?.request?.identifier;
      const actionId = response.actionIdentifier ?? 'default';
      const dedupKey = responseId ? `${responseId}:${actionId}` : null;
      if (dedupKey && handledResponseIdsRef.current.has(dedupKey)) return;

      const data = response.notification?.request?.content?.data ?? {};
      const callId = typeof data.callId === 'string' ? data.callId : null;
      const rawUrl = typeof data.url === 'string' ? data.url : null;

      if (actionId === RELAY_ACTION_IDS.decline && callId) {
        if (!hydrated || !serverUrl || !user) return;
        if (dedupKey) handledResponseIdsRef.current.add(dedupKey);
        await declineCall(callId);
        return;
      }

      if (actionId === RELAY_ACTION_IDS.answer && callId) {
        const href = { pathname: '/call/[id]', params: { id: callId } } as Href;
        if (!hydrated || !serverUrl || !user) {
          setPendingDeepLink(href);
          return;
        }
        if (dedupKey) handledResponseIdsRef.current.add(dedupKey);
        const reconciled = await reconcileCallById(callId);
        if (!active) return;
        if (reconciled?.expired) {
          router.push(href);
          return;
        }
        await acceptCall(callId);
        if (active) router.push(href);
        return;
      }

      if (!rawUrl) return;
      const href = deepLinkToInternalHref(parseRelayDeepLink(rawUrl));
      if (!href) return;
      if (!hydrated || !serverUrl || !user) {
        setPendingDeepLink(href);
      } else {
        if (dedupKey) handledResponseIdsRef.current.add(dedupKey);
        router.push(href);
      }
    };

    void getColdStartNotificationResponse().then((initial) => {
      if (active && initial) {
        void handleNotificationResponse(initial);
      }
    });

    const subscription = addNotificationResponseListenerSafe((response) => {
      void handleNotificationResponse(response);
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, [acceptCall, declineCall, hydrated, reconcileCallById, serverUrl, user]);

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
      <Stack.Screen
        name="new-chat"
        options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen
        name="invite"
        options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="invite/[code]" options={{ animation: 'none' }} />
      <Stack.Screen name="join/[code]" options={{ animation: 'none' }} />
      <Stack.Screen name="user/[username]" options={{ animation: 'none' }} />
      <Stack.Screen name="u/[username]" options={{ animation: 'none' }} />
      <Stack.Screen name="id/[id]" options={{ animation: 'none' }} />
      <Stack.Screen
        name="share"
        options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="search" options={{ animation: 'fade' }} />
      <Stack.Screen
        name="call/[id]"
        options={{ presentation: 'fullScreenModal', animation: 'fade' }}
      />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <RelayThemeProvider>
          <BlurTargetProvider>
            <LifecycleProvider>
              <RelayProvider>
                <AppLockProvider>
                  <CallRuntimeBridge>
                    <AppUpdateProvider>
                      <AuthGateNavigator />
                      <InAppBannerOverlay />
                      <IncomingCallOverlay />
                    </AppUpdateProvider>
                  </CallRuntimeBridge>
                </AppLockProvider>
                <AnimatedSplashOverlay />
              </RelayProvider>
            </LifecycleProvider>
          </BlurTargetProvider>
        </RelayThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
