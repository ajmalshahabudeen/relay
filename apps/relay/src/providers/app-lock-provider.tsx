import * as Linking from 'expo-linking';
import { Lock, LogOut, Settings as SettingsIcon, ShieldCheck } from 'lucide-react-native';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AppStateStatus,
} from 'react-native';
import Animated, { Easing, FadeIn, FadeOut } from 'react-native-reanimated';

import { RelayLogoBadge } from '@/components/relay-logo';
import { Brand, Radii } from '@/constants/theme';
import {
  DEFAULT_APP_LOCK_TIMEOUT_SEC,
  authenticateWithDeviceLock,
  getDeviceSecurityCapabilities,
  isAppLockSuppressed,
  setAppLockedFlag,
  withAppLockSuppressed,
  type DeviceSecurityCapabilities,
} from '@/lib/app-lock';
import { hapticError, hapticSelection, hapticSuccess } from '@/lib/haptics';
import { SECURE_KEYS, secureDelete, secureGet, secureSet } from '@/lib/secure-storage';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

type AppLockContextValue = {
  hydrated: boolean;
  enabled: boolean;
  locked: boolean;
  timeoutSec: number;
  security: DeviceSecurityCapabilities;
  authenticating: boolean;
  authError: string | null;
  enableLock: () => Promise<{ ok: true } | { ok: false; message: string }>;
  disableLock: () => Promise<{ ok: true } | { ok: false; message: string }>;
  updateTimeout: (seconds: number) => Promise<{ ok: true } | { ok: false; message: string }>;
  unlock: () => Promise<boolean>;
  lockNow: () => void;
  setCallActive: (active: boolean) => void;
  refreshSecurity: () => Promise<DeviceSecurityCapabilities>;
};

const EMPTY_SECURITY: DeviceSecurityCapabilities = {
  supported: Platform.OS !== 'web',
  hasLockscreen: false,
  hasBiometrics: false,
  securityLevel: 'none',
  label: Platform.OS === 'web' ? 'Unavailable in browser' : 'Checking device security…',
  detail: '',
};

const AppLockContext = createContext<AppLockContextValue | null>(null);

export function AppLockProvider({
  children,
  bypassLock = false,
}: {
  children: ReactNode;
  bypassLock?: boolean;
}) {
  const { hydrated: relayHydrated, user, logout } = useRelay();
  const { palette } = useRelayTheme();

  const [hydrated, setHydrated] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [timeoutSec, setTimeoutSec] = useState(DEFAULT_APP_LOCK_TIMEOUT_SEC);
  const [locked, setLocked] = useState(false);
  const [privacyVeil, setPrivacyVeil] = useState(false);
  const [callActive, setCallActiveState] = useState(false);
  const [security, setSecurity] = useState<DeviceSecurityCapabilities>(EMPTY_SECURITY);
  const [authenticating, setAuthenticating] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [missingLockOnUnlock, setMissingLockOnUnlock] = useState(false);

  const enabledRef = useRef(false);
  const lockedRef = useRef(false);
  const timeoutRef = useRef(DEFAULT_APP_LOCK_TIMEOUT_SEC);
  const userRef = useRef(user);
  const bypassLockRef = useRef(bypassLock);
  const callActiveRef = useRef(false);
  const prevHadUserRef = useRef(false);
  const backgroundedAtRef = useRef<number | null>(null);
  const authPromptInFlightRef = useRef(false);
  const lastUnlockedAtRef = useRef(0);
  const autoPromptedRef = useRef(false);
  const mountedRef = useRef(true);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    enabledRef.current = enabled;
    lockedRef.current = locked;
    timeoutRef.current = timeoutSec;
    userRef.current = user;
    bypassLockRef.current = bypassLock;
    callActiveRef.current = callActive;
  }, [bypassLock, callActive, enabled, locked, timeoutSec, user]);

  const clearAllTimers = useCallback(() => {
    for (const handle of timersRef.current) {
      clearTimeout(handle);
    }
    timersRef.current.clear();
  }, []);

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const handle = setTimeout(() => {
      timersRef.current.delete(handle);
      fn();
    }, ms);
    timersRef.current.add(handle);
    return handle;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAllTimers();
    };
  }, [clearAllTimers]);

  const setCallActive = useCallback((active: boolean) => {
    callActiveRef.current = active;
    setCallActiveState(active);
    if (active) {
      setPrivacyVeil(false);
    }
  }, []);

  useEffect(() => {
    const bypassed = bypassLock || callActive;
    setAppLockedFlag(!bypassed && (locked || (enabled && privacyVeil)));
  }, [bypassLock, callActive, enabled, locked, privacyVeil]);

  const refreshSecurity = useCallback(async () => {
    const caps = await getDeviceSecurityCapabilities();
    setSecurity(caps);
    return caps;
  }, []);

  // Load persisted lock preference and lock immediately on cold start if enabled.
  useEffect(() => {
    let active = true;
    (async () => {
      const [savedEnabled, savedTimeout, savedToken, caps] = await Promise.all([
        secureGet(SECURE_KEYS.appLockEnabled),
        secureGet(SECURE_KEYS.appLockTimeoutSec),
        secureGet(SECURE_KEYS.sessionToken),
        getDeviceSecurityCapabilities(),
      ]);
      if (!active) return;
      const isEnabled = savedEnabled === '1' && Platform.OS !== 'web';
      const parsedTimeout = savedTimeout !== null ? Number(savedTimeout) : DEFAULT_APP_LOCK_TIMEOUT_SEC;
      const safeTimeout = Number.isFinite(parsedTimeout) && parsedTimeout >= 0
        ? parsedTimeout
        : DEFAULT_APP_LOCK_TIMEOUT_SEC;

      setSecurity(caps);
      setEnabled(isEnabled);
      setTimeoutSec(safeTimeout);
      if (isEnabled && savedToken) {
        setLocked(true);
      }
      setHydrated(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  // Reset app lock when user explicitly signs out so a new account starts unlocked.
  useEffect(() => {
    if (!relayHydrated || !hydrated) return;
    if (user) {
      prevHadUserRef.current = true;
      return;
    }
    if (prevHadUserRef.current || lockedRef.current) {
      prevHadUserRef.current = false;
      clearAllTimers();
      authPromptInFlightRef.current = false;
      setLocked(false);
      setPrivacyVeil(false);
      setAuthError(null);
      setMissingLockOnUnlock(false);
      setEnabled(false);
      void secureDelete(SECURE_KEYS.appLockEnabled);
    }
  }, [clearAllTimers, hydrated, relayHydrated, user]);

  const unlock = useCallback(async (): Promise<boolean> => {
    if (authPromptInFlightRef.current) return false;
    authPromptInFlightRef.current = true;
    setAuthenticating(true);
    setAuthError(null);
    setMissingLockOnUnlock(false);

    const outcome = await authenticateWithDeviceLock('Unlock Relay');

    // Keep the ignore guard up briefly after OS prompt dismisses so Android/iOS
    // activity-resume jitter doesn't re-lock right after a successful unlock.
    if (mountedRef.current) {
      setAuthenticating(false);
    }
    scheduleTimeout(() => {
      authPromptInFlightRef.current = false;
    }, 550);

    if (!mountedRef.current) return outcome.ok;

    if (outcome.ok) {
      lastUnlockedAtRef.current = Date.now();
      backgroundedAtRef.current = null;
      setLocked(false);
      setPrivacyVeil(false);
      setAuthError(null);
      setMissingLockOnUnlock(false);
      hapticSuccess();
      return true;
    }

    hapticError();
    setAuthError(outcome.message);
    if (outcome.missingDeviceLock) {
      setMissingLockOnUnlock(true);
    }
    return false;
  }, [scheduleTimeout]);

  // Automatically trigger the device unlock prompt once when entering the locked state.
  useEffect(() => {
    if (!hydrated || !relayHydrated || !user) return;
    if (bypassLock || callActive) return;
    if (locked && !autoPromptedRef.current && !authPromptInFlightRef.current) {
      autoPromptedRef.current = true;
      const timers = timersRef.current;
      const t = setTimeout(() => {
        timers.delete(t);
        if (lockedRef.current && !authPromptInFlightRef.current && !bypassLockRef.current && !callActiveRef.current) {
          void unlock();
        }
      }, 220);
      timers.add(t);
      return () => {
        clearTimeout(t);
        timers.delete(t);
      };
    }
    if (!locked) {
      autoPromptedRef.current = false;
    }
  }, [bypassLock, callActive, hydrated, locked, relayHydrated, unlock, user]);

  // Watch AppState for opaque app-switcher veil and timed background auto-lock.
  useEffect(() => {
    if (Platform.OS === 'web') return;

    let prevState: string = AppState.currentState ?? 'active';
    const sub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const wasActive = prevState === 'active';
      prevState = nextState;

      if (!enabledRef.current || !userRef.current) {
        setPrivacyVeil(false);
        return;
      }

      // Never veil or re-lock while the OS biometric prompt, an active call,
      // or an external file/photo/camera picker or share sheet is active.
      if (
        authPromptInFlightRef.current ||
        bypassLockRef.current ||
        callActiveRef.current ||
        isAppLockSuppressed()
      ) {
        if (nextState === 'active') {
          backgroundedAtRef.current = null;
          setPrivacyVeil(false);
        }
        return;
      }

      if (nextState === 'inactive' || nextState === 'background') {
        if (wasActive && Date.now() - lastUnlockedAtRef.current > 700) {
          setPrivacyVeil(true);
          if (nextState === 'background' && backgroundedAtRef.current === null) {
            backgroundedAtRef.current = Date.now();
          } else if (timeoutRef.current === 0 && backgroundedAtRef.current === null) {
            backgroundedAtRef.current = Date.now();
          }
        }
        return;
      }

      if (nextState === 'active') {
        void refreshSecurity();
        const bgAt = backgroundedAtRef.current;
        backgroundedAtRef.current = null;
        if (bgAt !== null) {
          const elapsedSec = (Date.now() - bgAt) / 1000;
          if (timeoutRef.current === 0 || elapsedSec >= timeoutRef.current) {
            autoPromptedRef.current = false;
            setAuthError(null);
            setLocked(true);
          }
        }
        setPrivacyVeil(false);
      }
    });

    return () => {
      sub.remove();
    };
  }, [refreshSecurity]);

  const enableLock = useCallback(async (): Promise<{ ok: true } | { ok: false; message: string }> => {
    const caps = await refreshSecurity();
    if (!caps.supported) {
      return { ok: false, message: 'App lock is available on Android and iOS devices.' };
    }
    if (!caps.hasLockscreen) {
      return {
        ok: false,
        message: 'Set a PIN, pattern, passcode, or biometric lock in your device settings first.',
      };
    }

    authPromptInFlightRef.current = true;
    const outcome = await authenticateWithDeviceLock('Enable Relay App Lock');
    scheduleTimeout(() => {
      authPromptInFlightRef.current = false;
    }, 550);

    if (!outcome.ok) {
      return { ok: false, message: outcome.message };
    }

    lastUnlockedAtRef.current = Date.now();
    await secureSet(SECURE_KEYS.appLockEnabled, '1');
    if (mountedRef.current) {
      setEnabled(true);
      setLocked(false);
      setPrivacyVeil(false);
    }
    hapticSuccess();
    return { ok: true };
  }, [refreshSecurity, scheduleTimeout]);

  const disableLock = useCallback(async (): Promise<{ ok: true } | { ok: false; message: string }> => {
    authPromptInFlightRef.current = true;
    const outcome = await authenticateWithDeviceLock('Turn off Relay App Lock');
    scheduleTimeout(() => {
      authPromptInFlightRef.current = false;
    }, 550);

    if (!outcome.ok && !outcome.missingDeviceLock) {
      return { ok: false, message: outcome.message };
    }

    await secureDelete(SECURE_KEYS.appLockEnabled);
    if (mountedRef.current) {
      setEnabled(false);
      setLocked(false);
      setPrivacyVeil(false);
      setAuthError(null);
    }
    hapticSelection();
    return { ok: true };
  }, [scheduleTimeout]);

  const updateTimeout = useCallback(
    async (seconds: number): Promise<{ ok: true } | { ok: false; message: string }> => {
      const safe = Math.max(0, Math.round(seconds));
      if (enabledRef.current && safe > timeoutRef.current) {
        authPromptInFlightRef.current = true;
        const outcome = await authenticateWithDeviceLock('Change auto-lock timer');
        scheduleTimeout(() => {
          authPromptInFlightRef.current = false;
        }, 550);
        if (!outcome.ok) {
          return { ok: false, message: outcome.message };
        }
        lastUnlockedAtRef.current = Date.now();
      }
      await secureSet(SECURE_KEYS.appLockTimeoutSec, String(safe));
      if (mountedRef.current) {
        setTimeoutSec(safe);
      }
      hapticSelection();
      return { ok: true };
    },
    [scheduleTimeout]
  );

  const lockNow = useCallback(() => {
    if (!enabledRef.current || !userRef.current) return;
    hapticSelection();
    autoPromptedRef.current = false;
    setAuthError(null);
    setLocked(true);
  }, []);

  const value = useMemo<AppLockContextValue>(
    () => ({
      hydrated,
      enabled,
      locked,
      timeoutSec,
      security,
      authenticating,
      authError,
      enableLock,
      disableLock,
      updateTimeout,
      unlock,
      lockNow,
      setCallActive,
      refreshSecurity,
    }),
    [
      authError,
      authenticating,
      disableLock,
      enableLock,
      enabled,
      hydrated,
      lockNow,
      locked,
      refreshSecurity,
      security,
      setCallActive,
      timeoutSec,
      unlock,
      updateTimeout,
    ]
  );

  const showOverlay = Boolean(
    user && !bypassLock && !callActive && (locked || (enabled && privacyVeil))
  );

  return (
    <AppLockContext.Provider value={value}>
      {children}

      {showOverlay ? (
        <Animated.View
          entering={FadeIn.duration(120).easing(Easing.out(Easing.cubic))}
          exiting={FadeOut.duration(160).easing(Easing.out(Easing.cubic))}
          accessibilityViewIsModal
          style={[styles.overlay, { backgroundColor: palette.background }]}>
          <View style={styles.centerCard}>
            <RelayLogoBadge size={76} pulse={false} />
            <View style={styles.textBlock}>
              <View style={styles.titleRow}>
                <Lock size={18} color={palette.accentText} strokeWidth={2.4} />
                <Text style={[styles.title, { color: palette.text }]}>
                  {locked ? 'Relay is locked' : 'Relay'}
                </Text>
              </View>
              {locked ? (
                <Text style={[styles.subtitle, { color: palette.textSecondary }]}>
                  Unlock using {security.label.toLowerCase()} to view your chats.
                </Text>
              ) : (
                <Text style={[styles.subtitle, { color: palette.textSecondary }]}>
                  Hidden while in the background
                </Text>
              )}
            </View>

            {locked ? (
              <View style={styles.actions}>
                {authError ? (
                  <View
                    style={[
                      styles.errorBox,
                      { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder },
                    ]}>
                    <Text style={[styles.errorText, { color: palette.danger }]}>{authError}</Text>
                  </View>
                ) : null}

                <Pressable
                  disabled={authenticating}
                  onPress={() => void unlock()}
                  style={[
                    styles.unlockBtn,
                    { backgroundColor: Brand.lime, opacity: authenticating ? 0.72 : 1 },
                  ]}>
                  {authenticating ? (
                    <ActivityIndicator size="small" color={Brand.limeInk} />
                  ) : (
                    <>
                      <ShieldCheck size={18} color={Brand.limeInk} strokeWidth={2.4} />
                      <Text style={[styles.unlockText, { color: Brand.limeInk }]}>
                        Unlock Relay
                      </Text>
                    </>
                  )}
                </Pressable>

                {missingLockOnUnlock ? (
                  <View style={styles.recoveryRow}>
                    <Pressable
                      onPress={() => void withAppLockSuppressed(() => Linking.openSettings().catch(() => {}))}
                      style={[
                        styles.secondaryBtn,
                        {
                          backgroundColor: palette.backgroundElement,
                          borderColor: palette.borderStrong,
                        },
                      ]}>
                      <SettingsIcon size={15} color={palette.text} />
                      <Text style={[styles.secondaryText, { color: palette.text }]}>
                        Device settings
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void logout()}
                      style={[
                        styles.secondaryBtn,
                        {
                          backgroundColor: palette.dangerSoft,
                          borderColor: palette.dangerBorder,
                        },
                      ]}>
                      <LogOut size={15} color={palette.danger} />
                      <Text style={[styles.secondaryText, { color: palette.danger }]}>
                        Sign out
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        </Animated.View>
      ) : null}
    </AppLockContext.Provider>
  );
}

export function useAppLock(): AppLockContextValue {
  const ctx = useContext(AppLockContext);
  if (!ctx) {
    throw new Error('useAppLock must be used inside <AppLockProvider>.');
  }
  return ctx;
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 2000,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
  },
  centerCard: {
    width: '100%',
    maxWidth: 340,
    alignItems: 'center',
    gap: 22,
  },
  textBlock: {
    alignItems: 'center',
    gap: 8,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 24,
    fontWeight: '900',
    letterSpacing: -0.6,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
  actions: {
    width: '100%',
    gap: 12,
  },
  errorBox: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  errorText: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
    textAlign: 'center',
  },
  unlockBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: Radii.pill,
    paddingVertical: 15,
    paddingHorizontal: 22,
  },
  unlockText: {
    fontSize: 15,
    fontWeight: '800',
  },
  recoveryRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 12,
  },
  secondaryText: {
    fontSize: 12,
    fontWeight: '700',
  },
});
