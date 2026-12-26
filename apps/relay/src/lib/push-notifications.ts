import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Device from 'expo-device';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import {
  AndroidAudioContentType,
  AndroidAudioUsage,
  AndroidImportance,
  AndroidNotificationVisibility,
} from 'expo-notifications';
import { Platform } from 'react-native';

import { relayFetch } from '@/lib/api-client';
import { withAppLockSuppressed } from '@/lib/app-lock';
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
  groupMessages: 'relay-group-messages',
  calls: 'relay-calls',
  mediaTransfers: 'relay-media-transfers',
  silentSync: 'relay-silent-sync',
  system: 'relay-system',
} as const;

export const RELAY_CATEGORIES = {
  messageActions: 'message_actions',
  callActions: 'call_actions',
} as const;

export const RELAY_ACTION_IDS = {
  reply: 'reply',
  markRead: 'mark_read',
  mute: 'mute',
  answer: 'answer',
  decline: 'decline',
} as const;

export type NotificationSubscriptionLike = { remove: () => void };

export type FullScreenIntentStatus = {
  available: boolean;
  supported: boolean;
  needsPermission: boolean;
  needsSettingsCheck: boolean;
  apiLevel: number | null;
  settingsAction: string | null;
};

export type LocalNotificationInput = {
  title: string;
  body: string;
  conversationId?: string | null;
  callId?: string | null;
  kind?: 'message' | 'group_message' | 'call' | 'media' | 'sync' | 'test' | 'system';
  channelId?: string;
  categoryIdentifier?: string;
  forceBanner?: boolean;
  isAppInForeground?: boolean;
  suppressIfActiveConversation?: boolean;
};

let configured = false;
let categoriesRegistered = false;
let activeConversationId: string | null = null;

export function setActiveConversationForNotifications(conversationId: string | null): void {
  activeConversationId = conversationId?.trim() || null;
}

export function getActiveConversationForNotifications(): string | null {
  return activeConversationId;
}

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

export function isInQuietHours(
  prefs: Pick<NotificationPrefs, 'quietHoursEnabled' | 'quietStart' | 'quietEnd'>
): boolean {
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

function getAndroidApiLevel(): number | null {
  if (Platform.OS !== 'android') return null;
  const version = Platform.Version;
  return typeof version === 'number' && Number.isFinite(version) ? version : Number(version) || null;
}

function getDeviceTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

export async function registerNotificationCategories(): Promise<void> {
  if (categoriesRegistered || Platform.OS === 'web') return;
  if (typeof Notifications.setNotificationCategoryAsync !== 'function') return;

  try {
    await Promise.all([
      Notifications.setNotificationCategoryAsync(RELAY_CATEGORIES.messageActions, [
        {
          identifier: RELAY_ACTION_IDS.reply,
          buttonTitle: 'Reply',
          textInput: {
            submitButtonTitle: 'Send',
            placeholder: 'Write a reply…',
          },
          options: {
            opensAppToForeground: false,
          },
        },
        {
          identifier: RELAY_ACTION_IDS.markRead,
          buttonTitle: 'Mark read',
          options: {
            opensAppToForeground: false,
          },
        },
        {
          identifier: RELAY_ACTION_IDS.mute,
          buttonTitle: 'Mute',
          options: {
            opensAppToForeground: false,
          },
        },
      ]),
      Notifications.setNotificationCategoryAsync(RELAY_CATEGORIES.callActions, [
        {
          identifier: RELAY_ACTION_IDS.answer,
          buttonTitle: 'Answer',
          options: {
            opensAppToForeground: true,
          },
        },
        {
          identifier: RELAY_ACTION_IDS.decline,
          buttonTitle: 'Decline',
          options: {
            isDestructive: true,
            opensAppToForeground: false,
          },
        },
      ]),
    ]);
    categoriesRegistered = true;
  } catch {
    // Expo Go / restricted sandboxes may reject interactive categories cleanly.
  }
}

export async function configureNotificationChannelsAndHandler(): Promise<void> {
  if (configured || Platform.OS === 'web') return;
  configured = true;

  try {
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        const data = notification.request.content.data as Record<string, unknown> | undefined;
        const kind = typeof data?.kind === 'string' ? data.kind : '';
        const convId = typeof data?.conversationId === 'string' ? data.conversationId : null;
        const isTest = kind === 'test';
        const isCall = kind === 'call';
        const suppressedForActiveChat =
          !isTest &&
          !isCall &&
          !data?.forceBanner &&
          Boolean(convId && activeConversationId && convId === activeConversationId);

        const showAlert =
          !suppressedForActiveChat && (Boolean(data?.forceBanner) || isTest || isCall);
        return {
          shouldPlaySound: showAlert,
          shouldSetBadge: !suppressedForActiveChat,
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
          description: 'Incoming direct messages',
          importance: AndroidImportance.HIGH,
          vibrationPattern: [0, 180, 90, 180],
          lightColor: '#A5FB2A',
          sound: 'default',
          enableLights: true,
          enableVibrate: true,
          showBadge: true,
          lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
        }),
        Notifications.setNotificationChannelAsync(RELAY_CHANNELS.groupMessages, {
          name: 'Group Messages',
          description: 'Incoming group chat messages',
          importance: AndroidImportance.HIGH,
          vibrationPattern: [0, 140, 80, 140],
          lightColor: '#A5FB2A',
          sound: 'default',
          enableLights: true,
          enableVibrate: true,
          showBadge: true,
          lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
        }),
        Notifications.setNotificationChannelAsync(RELAY_CHANNELS.calls, {
          name: 'Calls',
          description: 'Incoming voice and video calls',
          importance: AndroidImportance.MAX,
          vibrationPattern: [0, 500, 250, 500],
          lightColor: '#A5FB2A',
          sound: 'default',
          bypassDnd: true,
          enableLights: true,
          enableVibrate: true,
          showBadge: true,
          lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
          audioAttributes: {
            usage: AndroidAudioUsage.NOTIFICATION_RINGTONE,
            contentType: AndroidAudioContentType.SONIFICATION,
          },
        }),
        Notifications.setNotificationChannelAsync(RELAY_CHANNELS.mediaTransfers, {
          name: 'Media Transfers',
          description: 'Silent progress for uploads and downloads',
          importance: AndroidImportance.LOW,
          sound: null,
          enableLights: false,
          enableVibrate: false,
          showBadge: false,
        }),
        Notifications.setNotificationChannelAsync(RELAY_CHANNELS.silentSync, {
          name: 'Background Sync',
          description: 'Low-priority silent sync activity',
          importance: AndroidImportance.MIN,
          sound: null,
          enableLights: false,
          enableVibrate: false,
          showBadge: false,
        }),
        Notifications.setNotificationChannelAsync(RELAY_CHANNELS.system, {
          name: 'Relay Alerts',
          description: 'Connection tests and important app notices',
          importance: AndroidImportance.DEFAULT,
          lightColor: '#A5FB2A',
          sound: 'default',
        }),
      ]);
    } catch {
      // Ignore channel setup errors in restricted sandboxes.
    }
  }

  await registerNotificationCategories();
}

export async function getColdStartNotificationResponse(): Promise<Notifications.NotificationResponse | null> {
  if (Platform.OS === 'web') return null;
  try {
    if (typeof Notifications.getLastNotificationResponse === 'function') {
      return Notifications.getLastNotificationResponse();
    }
    if (typeof Notifications.getLastNotificationResponseAsync === 'function') {
      return await Notifications.getLastNotificationResponseAsync();
    }
    return null;
  } catch {
    return null;
  }
}

export function addNotificationReceivedListenerSafe(
  listener: (notification: Notifications.Notification) => void
): NotificationSubscriptionLike {
  if (Platform.OS === 'web') return { remove: () => {} };
  try {
    return Notifications.addNotificationReceivedListener(listener);
  } catch {
    return { remove: () => {} };
  }
}

export function addNotificationResponseListenerSafe(
  listener: (response: Notifications.NotificationResponse) => void
): NotificationSubscriptionLike {
  if (Platform.OS === 'web') return { remove: () => {} };
  try {
    return Notifications.addNotificationResponseReceivedListener(listener);
  } catch {
    return { remove: () => {} };
  }
}

export function addPushTokenListenerSafe(
  listener: (token: { data: string; type?: string }) => void
): NotificationSubscriptionLike {
  if (Platform.OS === 'web' || isExpoGoAndroid()) return { remove: () => {} };
  try {
    return Notifications.addPushTokenListener((event) => {
      const data = typeof event?.data === 'string' ? event.data : '';
      if (data) {
        listener({ data, type: event?.type });
      }
    });
  } catch {
    return { remove: () => {} };
  }
}

export async function checkFullScreenIntentAvailable(): Promise<FullScreenIntentStatus> {
  const apiLevel = getAndroidApiLevel();
  if (Platform.OS !== 'android') {
    return {
      available: false,
      supported: false,
      needsPermission: false,
      needsSettingsCheck: false,
      apiLevel: null,
      settingsAction: null,
    };
  }
  if (apiLevel !== null && apiLevel >= 34) {
    // Android 14+ restricts USE_FULL_SCREEN_INTENT for non-calling/non-alarm apps unless user grants it.
    // Expo does not expose NotificationManager.canUseFullScreenIntent() yet, so signal UI to offer settings.
    return {
      available: true,
      supported: true,
      needsPermission: true,
      needsSettingsCheck: true,
      apiLevel,
      settingsAction: 'android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT',
    };
  }
  return {
    available: true,
    supported: true,
    needsPermission: false,
    needsSettingsCheck: false,
    apiLevel,
    settingsAction: null,
  };
}

export async function openNotificationSettings(
  options: { fullScreenIntent?: boolean } = {}
): Promise<boolean> {
  if (Platform.OS === 'web') return false;

  return withAppLockSuppressed(async () => {
    try {
      if (Platform.OS === 'android') {
        const apiLevel = getAndroidApiLevel();
        const packageName = Constants.expoConfig?.android?.package;
        if (options.fullScreenIntent && apiLevel !== null && apiLevel >= 34) {
          try {
            await IntentLauncher.startActivityAsync(
              'android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT',
              packageName ? { data: `package:${packageName}` } : undefined
            );
            return true;
          } catch {
            // Fall through to app notification settings / generic settings.
          }
        }
        try {
          await IntentLauncher.startActivityAsync(
            'android.settings.APP_NOTIFICATION_SETTINGS',
            packageName
              ? { extra: { 'android.provider.extra.APP_PACKAGE': packageName } }
              : undefined
          );
          return true;
        } catch {
          // Fall through to Linking.openSettings().
        }
      }
      await Linking.openSettings();
      return true;
    } catch {
      return false;
    }
  });
}

export async function getNotificationPermissionStatus(): Promise<
  'granted' | 'denied' | 'undetermined' | 'unsupported'
> {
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

export async function requestNotificationPermission(): Promise<
  'granted' | 'denied' | 'undetermined' | 'unsupported'
> {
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
    const requested = await withAppLockSuppressed(() =>
      Notifications.requestPermissionsAsync({
        ios: {
          allowAlert: true,
          allowBadge: true,
          allowSound: true,
        },
      })
    );
    if (requested.granted) return 'granted';
    return requested.canAskAgain ? 'undetermined' : 'denied';
  } catch {
    return 'unsupported';
  }
}

function resolveChannelAndCategory(input: LocalNotificationInput): {
  channelId: string;
  categoryIdentifier?: string;
} {
  if (input.channelId) {
    return { channelId: input.channelId, categoryIdentifier: input.categoryIdentifier };
  }
  switch (input.kind) {
    case 'call':
      return {
        channelId: RELAY_CHANNELS.calls,
        categoryIdentifier: input.categoryIdentifier ?? RELAY_CATEGORIES.callActions,
      };
    case 'group_message':
      return {
        channelId: RELAY_CHANNELS.groupMessages,
        categoryIdentifier: input.categoryIdentifier ?? RELAY_CATEGORIES.messageActions,
      };
    case 'media':
      return { channelId: RELAY_CHANNELS.mediaTransfers };
    case 'sync':
      return { channelId: RELAY_CHANNELS.silentSync };
    case 'test':
    case 'system':
      return { channelId: RELAY_CHANNELS.system };
    default:
      return {
        channelId: RELAY_CHANNELS.messages,
        categoryIdentifier: input.categoryIdentifier ?? RELAY_CATEGORIES.messageActions,
      };
  }
}

export async function presentLocalNotification(input: LocalNotificationInput): Promise<boolean> {
  const isCall = input.kind === 'call';
  const isTest = input.kind === 'test';
  const shouldSuppress =
    !isCall &&
    !isTest &&
    !input.forceBanner &&
    (input.suppressIfActiveConversation ?? true) &&
    Boolean(
      input.conversationId &&
        activeConversationId &&
        input.conversationId === activeConversationId &&
        (input.isAppInForeground ?? true)
    );
  if (shouldSuppress) {
    return false;
  }

  const url =
    input.conversationId && !isCall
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

    const { channelId, categoryIdentifier } = resolveChannelAndCategory(input);
    const silent = input.kind === 'media' || input.kind === 'sync';

    await Notifications.scheduleNotificationAsync({
      content: {
        title: input.title,
        body: input.body,
        sound: silent ? false : 'default',
        categoryIdentifier,
        data: {
          kind: input.kind ?? 'message',
          conversationId: input.conversationId ?? undefined,
          callId: input.callId ?? undefined,
          url,
          forceBanner: Boolean(input.forceBanner || isTest || isCall),
        },
        ...(Platform.OS === 'android'
          ? {
              channelId,
              color: '#A5FB2A',
              priority: isCall
                ? Notifications.AndroidNotificationPriority.MAX
                : input.kind === 'media' || input.kind === 'sync'
                  ? Notifications.AndroidNotificationPriority.LOW
                  : Notifications.AndroidNotificationPriority.HIGH,
            }
          : {}),
      },
      trigger: null,
    });
    return true;
  } catch {
    return false;
  }
}

export const showLocalNotification = presentLocalNotification;

export async function fetchPushStatus(
  serverUrl: string,
  authToken: string
): Promise<
  | {
      ok: true;
      capabilities: PushCapabilities;
      devices: PushDeviceInfo[];
    }
  | { ok: false; error: string }
> {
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
    hidePreview?: boolean;
    enabled: boolean;
    customEndpoint?: string | null;
    capabilities?: PushCapabilities | null;
    voipToken?: string | null;
    quietHoursStart?: string | null;
    quietHoursEnd?: string | null;
    timezone?: string | null;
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

  // Privacy-by-default: hide plaintext message previews unless the user explicitly opts out.
  const hidePreview = options.hidePreview ?? true;

  const res = await relayFetch<{ ok: boolean }>(serverUrl, '/api/client/push/register', {
    method: 'POST',
    token: authToken,
    body: {
      deviceKey,
      platform,
      transport: creds.transport,
      token: creds.token,
      endpoint: creds.endpoint,
      voipToken: options.voipToken ?? null,
      quietHoursStart: options.quietHoursStart ?? null,
      quietHoursEnd: options.quietHoursEnd ?? null,
      timezone: options.timezone ?? getDeviceTimezone(),
      deviceName,
      appVersion: Constants.expoConfig?.version ?? '1.0.0',
      hidePreview,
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
): Promise<
  | {
      ok: true;
      deliveredLive: boolean;
      remoteAttempted: number;
      remoteSucceeded: number;
    }
  | { ok: false; error: string }
> {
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
  options: { afterSeq: string; hidePreview?: boolean }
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
  const hidePreview = options.hidePreview ?? true;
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
    `/api/client/notifications/pending?afterSeq=${encodeURIComponent(options.afterSeq)}&hidePreview=${hidePreview ? '1' : '0'}`,
    { token: authToken, timeoutMs: 7000 }
  );
  if (!res.ok) return null;
  return res.data;
}
