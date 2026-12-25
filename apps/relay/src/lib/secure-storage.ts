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
} as const;
