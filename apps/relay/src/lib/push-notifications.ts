import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { relayFetch } from '@/lib/api-client';
import { generateClientId } from '@/lib/format';
import { SECURE_KEYS, secureGet, secureSet } from '@/lib/secure-storage';
import type {
  NotificationPrefs,
  PushCapabilities,
  PushDeviceInfo,
  PushTransportKind,
} from '@/types/relay';

export const RELAY_CHANNELS = {
  messages: 'relay-messages',
  calls: 'relay-calls',
  system: 'relay-system',
} as const;

let configured = false;

export function isExpoGoAndroid(): boolean {
  return (
    Platform.OS === 'android' &&
    Constants.executionEnvironment === ExecutionEnvironment.StoreClient
  );
}

export function isRemoteTokenSupported(): boolean {
  if (Platform.OS === 'web') return false;
  if (isExpoGoAndroid()) return false;
  return Device.isDevice;
}

export async function getOrCreateDeviceKey(): Promise<string> {
  const existing = await secureGet(SECURE_KEYS.deviceId);
  if (existing && existing.length >= 8) return existing;
  const generated = generateClientId('dev');
  await secureSet(SECURE_KEYS.deviceId, generated);
  return generated;
}

export function isInQuietHours(prefs: Pick<NotificationPrefs, 'quietHoursEnabled' | 'quietStart' | 'quietEnd'>): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const parseMinutes = (hhmm: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };
  const start = parseMinutes(prefs.quietStart);
  const end = parseMinutes(prefs.quietEnd);
  if (start === null || end === null || start === end) return false;
  const now = new Date();
  const current = now.getHours() * 60 + now.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight window (e.g. 22:00 → 07:00)
  return current >= start || current < end;
}

export async function configureNotificationChannelsAndHandler(): Promise<void> {
  if (configured || Platform.OS === 'web') return;
  configured = true;

  try {
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        const data = notification.request.content.data as Record<string, unknown> | undefined;
        const isTest = data?.kind === 'test';
        const showAlert = Boolean(data?.forceBanner || isTest);
        return {
          shouldPlaySound: showAlert,
          shouldSetBadge: true,
          shouldShowBanner: showAlert,
          shouldShowList: showAlert,
        };
      },
    });
  } catch {
    // Ignore unsupported environments.
  }

  if (Platform.OS === 'android') {
    try {
      await Promise.all([
        Notifications.setNotificationChannelAsync(RELAY_CHANNELS.messages, {
          name: 'Messages',
          description: 'Incoming direct and group messages',
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 180, 90, 180],
          lightColor: '#A5FB2A',
          sound: 'default',
          enableLights: true,
          enableVibrate: true,
        }),
        Notifications.setNotificationChannelAsync(RELAY_CHANNELS.calls, {
          name: 'Calls',
          description: 'Incoming voice and video calls',
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 400, 200, 400],
          lightColor: '#A5FB2A',
          sound: 'default',
          enableLights: true,
          enableVibrate: true,
        }),
        Notifications.setNotificationChannelAsync(RELAY_CHANNELS.system, {
          name: 'Relay Alerts',
          description: 'Connection tests and important app notices',
          importance: Notifications.AndroidImportance.DEFAULT,
          lightColor: '#A5FB2A',
          sound: 'default',
        }),
      ]);
    } catch {
      // Ignore channel setup errors in restricted sandboxes.
    }
  }
}

export async function getNotificationPermissionStatus(): Promise<'granted' | 'denied' | 'undetermined' | 'unsupported'> {
  if (Platform.OS === 'web') {
    const webNotif = (globalThis as { Notification?: { permission?: string } }).Notification;
    if (!webNotif?.permission) return 'unsupported';
    if (webNotif.permission === 'granted') return 'granted';
    if (webNotif.permission === 'denied') return 'denied';
    return 'undetermined';
  }
  try {
    const res = await Notifications.getPermissionsAsync();
    if (res.granted) return 'granted';
    if (res.canAskAgain) return 'undetermined';
    return 'denied';
  } catch {
    return 'unsupported';
  }
}

export async function requestNotificationPermission(): Promise<'granted' | 'denied' | 'undetermined' | 'unsupported'> {
  if (Platform.OS === 'web') {
    const webNotif = (globalThis as {
      Notification?: { requestPermission?: () => Promise<string> };
    }).Notification;
    if (!webNotif?.requestPermission) return 'unsupported';
    try {
      const res = await webNotif.requestPermission();
      return res === 'granted' ? 'granted' : res === 'denied' ? 'denied' : 'undetermined';
    } catch {
      return 'denied';
    }
  }

  try {
    await configureNotificationChannelsAndHandler();
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return 'granted';
    const requested = await Notifications.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowBadge: true,
        allowSound: true,
      },
    });
    if (requested.granted) return 'granted';
    return requested.canAskAgain ? 'undetermined' : 'denied';
  } catch {
    return 'unsupported';
  }
}

export async function presentLocalNotification(input: {
  title: string;
  body: string;
  conversationId?: string | null;
  callId?: string | null;
  kind?: 'message' | 'call' | 'test' | 'system';
  channelId?: string;
  forceBanner?: boolean;
}): Promise<boolean> {
  const url =
    input.conversationId && input.kind !== 'call'
      ? `relay://chat/${input.conversationId}`
      : input.callId
        ? `relay://call/${input.callId}`
        : 'relay://';

  if (Platform.OS === 'web') {
    const WebNotification = (globalThis as {
      Notification?: {
        permission?: string;
        new (title: string, opts?: { body?: string }): { onclick?: (() => void) | null };
      };
    }).Notification;
    if (WebNotification && WebNotification.permission === 'granted') {
      try {
        new WebNotification(input.title, { body: input.body });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  try {
    await configureNotificationChannelsAndHandler();
    const status = await Notifications.getPermissionsAsync();
    if (!status.granted) return false;

    const channelId =
      input.channelId ??
      (input.kind === 'call'
        ? RELAY_CHANNELS.calls
        : input.kind === 'test' || input.kind === 'system'
          ? RELAY_CHANNELS.system
          : RELAY_CHANNELS.messages);

    await Notifications.scheduleNotificationAsync({
      content: {
        title: input.title,
        body: input.body,
        sound: 'default',
        data: {
          kind: input.kind ?? 'message',
          conversationId: input.conversationId ?? undefined,
          callId: input.callId ?? undefined,
          url,
          forceBanner: Boolean(input.forceBanner || input.kind === 'test'),
        },
        ...(Platform.OS === 'android' ? { channelId, color: '#A5FB2A' } : {}),
      },
      trigger: null,
    });
    return true;
  } catch {
    return false;
  }
}

export async function fetchPushStatus(
  serverUrl: string,
  authToken: string
): Promise<{
  ok: true;
  capabilities: PushCapabilities;
  devices: PushDeviceInfo[];
} | { ok: false; error: string }> {
  const res = await relayFetch<{
    capabilities: PushCapabilities;
    devices: PushDeviceInfo[];
  }>(serverUrl, '/api/client/push/devices', { token: authToken, timeoutMs: 7000 });
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    capabilities: res.data.capabilities,
    devices: Array.isArray(res.data.devices) ? res.data.devices : [],
  };
}

export async function resolvePushCredentials(
  capabilities: PushCapabilities | null,
  customEndpoint: string | null
): Promise<{
  transport: PushTransportKind;
  token: string | null;
  endpoint: string | null;
}> {
  const cleanedEndpoint = customEndpoint?.trim() || null;
  if (cleanedEndpoint) {
    return {
      transport: 'unifiedpush',
      token: null,
      endpoint: cleanedEndpoint,
    };
  }

  // Only opt into native FCM/APNs automatically when the self-hosted server
  // actually has direct FCM/APNs configured — otherwise stay 100% self-hosted (relay_local).
  if (isRemoteTokenSupported()) {
    const wantsFcm = Platform.OS === 'android' && Boolean(capabilities?.transports?.fcm?.enabled);
    const wantsApns = Platform.OS === 'ios' && Boolean(capabilities?.transports?.apns?.enabled);
    if (wantsFcm || wantsApns) {
      try {
        await configureNotificationChannelsAndHandler();
        const deviceToken = await Notifications.getDevicePushTokenAsync();
        if (deviceToken?.data && typeof deviceToken.data === 'string') {
          return {
            transport: Platform.OS === 'ios' ? 'apns' : 'fcm',
            token: deviceToken.data,
            endpoint: null,
          };
        }
      } catch {
        // Fall through cleanly to self-hosted relay_local transport.
      }
    }
  }

  return {
    transport: 'relay_local',
    token: null,
    endpoint: null,
  };
}

export async function registerPushDevice(
  serverUrl: string,
  authToken: string,
  options: {
    hidePreview: boolean;
    enabled: boolean;
    customEndpoint?: string | null;
    capabilities?: PushCapabilities | null;
  }
): Promise<{ ok: true; transport: PushTransportKind } | { ok: false; error: string }> {
  const deviceKey = await getOrCreateDeviceKey();
  const platform: 'android' | 'ios' | 'web' =
    Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web';

  const endpointToUse =
    options.customEndpoint !== undefined
      ? options.customEndpoint
      : await secureGet(SECURE_KEYS.pushEndpoint);

  const creds = options.enabled
    ? await resolvePushCredentials(options.capabilities ?? null, endpointToUse)
    : { transport: 'relay_local' as PushTransportKind, token: null, endpoint: null };

  const deviceName =
    Platform.OS === 'web'
      ? 'Web browser'
      : [Device.brand, Device.modelName].filter(Boolean).join(' ') || `${platform} device`;

  const res = await relayFetch<{ ok: boolean }>(serverUrl, '/api/client/push/register', {
    method: 'POST',
    token: authToken,
    body: {
      deviceKey,
      platform,
      transport: creds.transport,
      token: creds.token,
      endpoint: creds.endpoint,
      deviceName,
      appVersion: Constants.expoConfig?.version ?? '1.0.0',
      hidePreview: options.hidePreview,
      isActive: options.enabled,
    },
    timeoutMs: 8000,
  });

  if (!res.ok) return { ok: false, error: res.error };
  await secureSet(SECURE_KEYS.pushTransport, creds.transport);
  return { ok: true, transport: creds.transport };
}

export async function unregisterPushDevice(serverUrl: string, authToken: string): Promise<void> {
  const deviceKey = await getOrCreateDeviceKey();
  await relayFetch(serverUrl, `/api/client/push/register?deviceKey=${encodeURIComponent(deviceKey)}`, {
    method: 'DELETE',
    token: authToken,
    timeoutMs: 5000,
  }).catch(() => {});
}

export async function sendTestPush(
  serverUrl: string,
  authToken: string
): Promise<{
  ok: true;
  deliveredLive: boolean;
  remoteAttempted: number;
  remoteSucceeded: number;
} | { ok: false; error: string }> {
  const res = await relayFetch<{
    ok: boolean;
    deliveredLive: boolean;
    remoteAttempted: number;
    remoteSucceeded: number;
  }>(serverUrl, '/api/client/push/test', {
    method: 'POST',
    token: authToken,
    timeoutMs: 10000,
  });
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    deliveredLive: Boolean(res.data.deliveredLive),
    remoteAttempted: Number(res.data.remoteAttempted ?? 0),
    remoteSucceeded: Number(res.data.remoteSucceeded ?? 0),
  };
}

export async function fetchPendingNotifications(
  serverUrl: string,
  authToken: string,
  options: { afterSeq: string; hidePreview: boolean }
): Promise<{
  notifications: {
    seq: string;
    notificationId: string;
    kind: string;
    conversationId: string;
    messageId: string | null;
    title: string;
    body: string;
    url: string;
    createdAt: string;
  }[];
  nextCursor: string;
} | null> {
  const res = await relayFetch<{
    notifications: {
      seq: string;
      notificationId: string;
      kind: string;
      conversationId: string;
      messageId: string | null;
      title: string;
      body: string;
      url: string;
      createdAt: string;
    }[];
    nextCursor: string;
  }>(
    serverUrl,
    `/api/client/notifications/pending?afterSeq=${encodeURIComponent(options.afterSeq)}&hidePreview=${options.hidePreview ? '1' : '0'}`,
    { token: authToken, timeoutMs: 7000 }
  );
  if (!res.ok) return null;
  return res.data;
}
