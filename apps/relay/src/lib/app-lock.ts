import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

export type LockTimeoutOption = {
  seconds: number;
  label: string;
  shortLabel: string;
};

export const LOCK_TIMEOUT_OPTIONS: LockTimeoutOption[] = [
  { seconds: 0, label: 'Immediately', shortLabel: 'Now' },
  { seconds: 30, label: 'After 30 seconds', shortLabel: '30s' },
  { seconds: 60, label: 'After 1 minute', shortLabel: '1m' },
  { seconds: 300, label: 'After 5 minutes', shortLabel: '5m' },
  { seconds: 900, label: 'After 15 minutes', shortLabel: '15m' },
];

export const DEFAULT_APP_LOCK_TIMEOUT_SEC = 60;

export function formatLockTimeoutLabel(seconds: number): string {
  return LOCK_TIMEOUT_OPTIONS.find((o) => o.seconds === seconds)?.label ?? 'After 1 minute';
}

export type DeviceSecurityCapabilities = {
  supported: boolean;
  hasLockscreen: boolean;
  hasBiometrics: boolean;
  securityLevel: 'none' | 'secret' | 'biometric_weak' | 'biometric_strong';
  label: string;
  detail: string;
};

export async function getDeviceSecurityCapabilities(): Promise<DeviceSecurityCapabilities> {
  if (Platform.OS === 'web') {
    return {
      supported: false,
      hasLockscreen: false,
      hasBiometrics: false,
      securityLevel: 'none',
      label: 'Unavailable in browser',
      detail: 'App lock uses your phone’s native screen lock on Android and iOS.',
    };
  }

  try {
    const [level, hasHardware, isEnrolled, types] = await Promise.all([
      LocalAuthentication.getEnrolledLevelAsync(),
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
      LocalAuthentication.supportedAuthenticationTypesAsync(),
    ]);

    const hasLockscreen = level !== LocalAuthentication.SecurityLevel.NONE;
    const hasBiometrics =
      hasHardware &&
      isEnrolled &&
      (level === LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK ||
        level === LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG);

    const securityLevel: DeviceSecurityCapabilities['securityLevel'] =
      level === LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG
        ? 'biometric_strong'
        : level === LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK
          ? 'biometric_weak'
          : level === LocalAuthentication.SecurityLevel.SECRET
            ? 'secret'
            : 'none';

    if (!hasLockscreen) {
      return {
        supported: true,
        hasLockscreen: false,
        hasBiometrics: false,
        securityLevel: 'none',
        label: 'No device screen lock set',
        detail: 'Set a PIN, pattern, passcode, or biometric lock in your device settings first.',
      };
    }

    const hasFace = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
    const hasFingerprint = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
    const hasIris = types.includes(LocalAuthentication.AuthenticationType.IRIS);

    let label = 'Device screen lock';
    if (hasBiometrics) {
      if (Platform.OS === 'ios') {
        label = hasFace
          ? 'Face ID or passcode'
          : hasFingerprint
            ? 'Touch ID or passcode'
            : 'Biometrics or passcode';
      } else if (hasFingerprint && hasFace) {
        label = 'Fingerprint, face, or screen lock';
      } else if (hasFingerprint) {
        label = 'Fingerprint or screen lock';
      } else if (hasFace) {
        label = 'Face unlock or screen lock';
      } else if (hasIris) {
        label = 'Iris or screen lock';
      } else {
        label = 'Biometrics or screen lock';
      }
    } else {
      label = Platform.OS === 'ios' ? 'Device passcode' : 'PIN, pattern, or password';
    }

    return {
      supported: true,
      hasLockscreen: true,
      hasBiometrics,
      securityLevel,
      label,
      detail: `Uses your device’s own ${label.toLowerCase()}.`,
    };
  } catch {
    return {
      supported: false,
      hasLockscreen: false,
      hasBiometrics: false,
      securityLevel: 'none',
      label: 'Security check unavailable',
      detail: 'Could not verify your device screen lock settings.',
    };
  }
}

export type AuthOutcome =
  | { ok: true }
  | { ok: false; code: string; message: string; missingDeviceLock?: boolean };

function mapAuthError(errorCode: string): { message: string; missingDeviceLock?: boolean } {
  switch (errorCode) {
    case 'user_cancel':
    case 'app_cancel':
    case 'system_cancel':
      return { message: 'Unlock cancelled. Tap Unlock to try again.' };
    case 'lockout':
      return { message: 'Too many attempts. Wait a moment or unlock your phone first.' };
    case 'not_enrolled':
    case 'passcode_not_set':
      return {
        message: 'No screen lock is set on this device. Add a PIN, passcode, or biometric lock in device settings.',
        missingDeviceLock: true,
      };
    case 'not_available':
      return { message: 'Device authentication is not available right now.' };
    case 'authentication_failed':
      return { message: 'Could not verify your identity. Please try again.' };
    case 'timeout':
      return { message: 'Authentication timed out. Please try again.' };
    default:
      return { message: 'Verification failed. Tap Unlock to try again.' };
  }
}

export async function authenticateWithDeviceLock(
  promptMessage = 'Unlock Relay'
): Promise<AuthOutcome> {
  if (Platform.OS === 'web') {
    return {
      ok: false,
      code: 'unsupported',
      message: 'Device lock is only available on Android and iOS.',
    };
  }

  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    if (level === LocalAuthentication.SecurityLevel.NONE) {
      return {
        ok: false,
        code: 'not_enrolled',
        missingDeviceLock: true,
        message: 'Set a PIN, pattern, passcode, or biometric lock in your device settings first.',
      };
    }

    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      promptSubtitle: 'Verify with your device lock',
      cancelLabel: 'Cancel',
      fallbackLabel: Platform.OS === 'ios' ? 'Use passcode' : undefined,
      disableDeviceFallback: false,
      biometricsSecurityLevel: 'weak',
      requireConfirmation: false,
    });

    if (result.success) {
      return { ok: true };
    }

    const mapped = mapAuthError(result.error);
    return {
      ok: false,
      code: result.error,
      message: mapped.message,
      missingDeviceLock: mapped.missingDeviceLock,
    };
  } catch {
    return {
      ok: false,
      code: 'unknown',
      message: 'Could not open your device lock screen. Please try again.',
    };
  }
}

// Lightweight module flag so push/banner helpers know if the app is currently locked
// without creating circular React context imports.
let appLockedFlag = false;

export function setAppLockedFlag(locked: boolean): void {
  appLockedFlag = locked;
}

export function isAppCurrentlyLocked(): boolean {
  return appLockedFlag;
}

// Suppression guard for OS pickers/cameras/document browsers/share sheets so
// transient background transitions while choosing a file do not re-lock Relay.
let lockSuppressionDepth = 0;
let lastLockSuppressionEndAt = 0;

export function isAppLockSuppressed(): boolean {
  return lockSuppressionDepth > 0 || Date.now() - lastLockSuppressionEndAt < 1400;
}

export async function withAppLockSuppressed<T>(task: () => Promise<T>): Promise<T> {
  lockSuppressionDepth += 1;
  try {
    return await task();
  } finally {
    lastLockSuppressionEndAt = Date.now();
    // Hold suppression briefly after the OS activity closes so Android/iOS
    // resume events fire cleanly without showing the lock screen or veil.
    setTimeout(() => {
      lockSuppressionDepth = Math.max(0, lockSuppressionDepth - 1);
      lastLockSuppressionEndAt = Date.now();
    }, 1200);
  }
}
