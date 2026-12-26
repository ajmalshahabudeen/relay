import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export async function secureGet(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

export async function secureSet(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // Ignore storage quota errors in restricted web contexts.
    }
    return;
  }
  try {
    await SecureStore.setItemAsync(key, value);
  } catch {
    // Ignore native keystore transient errors.
  }
}

export async function secureDelete(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {
      // Ignore.
    }
    return;
  }
  try {
    await SecureStore.deleteItemAsync(key);
  } catch {
    // Ignore.
  }
}

export const SECURE_KEYS = {
  sessionToken: 'relay.session.token',
  serverUrl: 'relay.server.url',
  deviceId: 'relay.device.id',
  appLockEnabled: 'relay.applock.enabled',
  appLockTimeoutSec: 'relay.applock.timeout',
  pushEndpoint: 'relay.push.endpoint',
  pushTransport: 'relay.push.transport',
  lastNotifyCursor: 'relay.push.cursor',
  relayOnlyCalls: 'relay.calls.relay_only',
  backgroundSyncEnabled: 'relay.sync.background_enabled',
  autoSaveGallery: 'relay.media.auto_save_gallery',
  mediaCacheLimitMb: 'relay.media.cache_limit_mb',
  seenNotificationIds: 'relay.push.seen_ids',
} as const;

const SEEN_NOTIFICATION_LIMIT = 300;
const DEFAULT_MEDIA_CACHE_LIMIT_MB = 512;

let cachedDeviceId: string | null = null;
let deviceIdPromise: Promise<string> | null = null;
let seenIdsQueue: Promise<void> = Promise.resolve();
let cachedSeenIds: string[] | null = null;

function generateUuidV4(): string {
  try {
    if (typeof Crypto.randomUUID === 'function') {
      return Crypto.randomUUID();
    }
  } catch {
    // Fallback below.
  }
  const webCrypto = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (typeof webCrypto?.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getCachedDeviceId(): string | null {
  return cachedDeviceId;
}

export async function getOrCreateDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  if (deviceIdPromise) return deviceIdPromise;

  deviceIdPromise = (async () => {
    const existing = await secureGet(SECURE_KEYS.deviceId);
    if (existing && existing.trim().length >= 8) {
      cachedDeviceId = existing.trim();
      return cachedDeviceId;
    }
    const created = generateUuidV4();
    cachedDeviceId = created;
    await secureSet(SECURE_KEYS.deviceId, created);
    return created;
  })().finally(() => {
    deviceIdPromise = null;
  });

  return deviceIdPromise;
}

export async function getRelayOnlyCalls(): Promise<boolean> {
  return (await secureGet(SECURE_KEYS.relayOnlyCalls)) === '1';
}

export async function setRelayOnlyCalls(enabled: boolean): Promise<void> {
  await secureSet(SECURE_KEYS.relayOnlyCalls, enabled ? '1' : '0');
}

export async function getBackgroundSyncEnabled(): Promise<boolean> {
  const raw = await secureGet(SECURE_KEYS.backgroundSyncEnabled);
  return raw === null ? true : raw === '1';
}

export async function setBackgroundSyncEnabled(enabled: boolean): Promise<void> {
  await secureSet(SECURE_KEYS.backgroundSyncEnabled, enabled ? '1' : '0');
}

export async function getAutoSaveGallery(): Promise<boolean> {
  return (await secureGet(SECURE_KEYS.autoSaveGallery)) === '1';
}

export async function setAutoSaveGallery(enabled: boolean): Promise<void> {
  await secureSet(SECURE_KEYS.autoSaveGallery, enabled ? '1' : '0');
}

export async function getMediaCacheLimitMb(): Promise<number> {
  const raw = await secureGet(SECURE_KEYS.mediaCacheLimitMb);
  if (!raw) return DEFAULT_MEDIA_CACHE_LIMIT_MB;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 64) return DEFAULT_MEDIA_CACHE_LIMIT_MB;
  return Math.min(16384, Math.round(parsed));
}

export async function setMediaCacheLimitMb(mb: number): Promise<void> {
  const safe = Math.max(64, Math.min(16384, Math.round(mb)));
  await secureSet(SECURE_KEYS.mediaCacheLimitMb, String(safe));
}

async function loadSeenIdsUnlocked(): Promise<string[]> {
  if (cachedSeenIds) return cachedSeenIds;
  const raw = await secureGet(SECURE_KEYS.seenNotificationIds);
  if (!raw) {
    cachedSeenIds = [];
    return cachedSeenIds;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    cachedSeenIds = Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(-SEEN_NOTIFICATION_LIMIT)
      : [];
  } catch {
    cachedSeenIds = [];
  }
  return cachedSeenIds;
}

export async function getSeenNotificationIds(): Promise<string[]> {
  const list = await loadSeenIdsUnlocked();
  return [...list];
}

/**
 * Persists a notification ID into a bounded 300-item LRU ring.
 * Returns `true` if newly recorded, or `false` if already seen (duplicate).
 */
export async function addSeenNotificationId(id: string): Promise<boolean> {
  const clean = id.trim();
  if (!clean) return true;

  let isNew = false;
  const prev = seenIdsQueue;
  let release!: () => void;
  seenIdsQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    const list = await loadSeenIdsUnlocked();
    const existingIdx = list.indexOf(clean);
    if (existingIdx !== -1) {
      // Refresh position in LRU order without signaling a new alert.
      list.splice(existingIdx, 1);
      list.push(clean);
      cachedSeenIds = list.slice(-SEEN_NOTIFICATION_LIMIT);
      await secureSet(SECURE_KEYS.seenNotificationIds, JSON.stringify(cachedSeenIds));
      isNew = false;
    } else {
      list.push(clean);
      cachedSeenIds = list.slice(-SEEN_NOTIFICATION_LIMIT);
      await secureSet(SECURE_KEYS.seenNotificationIds, JSON.stringify(cachedSeenIds));
      isNew = true;
    }
  } finally {
    release();
  }
  return isNew;
}

export async function clearSeenNotificationIds(): Promise<void> {
  cachedSeenIds = [];
  await secureDelete(SECURE_KEYS.seenNotificationIds);
}
