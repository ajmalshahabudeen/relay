import { BlurTargetView } from 'expo-blur';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Mail,
  Radar,
  RefreshCw,
  Server,
  ShieldCheck,
  UserPlus,
  WifiOff,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeInLeft,
  FadeInRight,
  FadeOutLeft,
  FadeOutRight,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassSurface } from '@/components/glass-surface';
import { RelayLogoBadge, RelayWatermark } from '@/components/relay-logo';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { relayFetch } from '@/lib/api-client';
import { consumePendingDeepLink } from '@/lib/deep-link';
import { isValidUsername } from '@/lib/format';
import { hapticError, hapticSelection, hapticSuccess } from '@/lib/haptics';
import {
  DEFAULT_SERVER_PORT,
  DEFAULT_WS_PORT,
  formatServerDisplay,
  probeManualRelayServer,
  scanPrivateNetworkForRelay,
  type ScanProgress,
} from '@/lib/server-scanner';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { DiscoveredServer } from '@/types/relay';

type StepId =
  | 'scan'
  | 'choice'
  | 'register-username'
  | 'register-name'
  | 'register-age'
  | 'register-email'
  | 'register-password'
  | 'register-confirm'
  | 'login-username'
  | 'login-password'
  | 'done';

const REGISTER_STEPS: StepId[] = [
  'register-username',
  'register-name',
  'register-age',
  'register-email',
  'register-password',
  'register-confirm',
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const LOGIN_STEPS: StepId[] = ['login-username', 'login-password'];

function RadarRings() {
  const r1 = useSharedValue(0.3);
  const r2 = useSharedValue(0.3);
  const r3 = useSharedValue(0.3);

  useEffect(() => {
    r1.value = withRepeat(withTiming(1, { duration: 2200, easing: Easing.out(Easing.ease) }), -1, false);
    const t2 = setTimeout(() => {
      r2.value = withRepeat(withTiming(1, { duration: 2200, easing: Easing.out(Easing.ease) }), -1, false);
    }, 700);
    const t3 = setTimeout(() => {
      r3.value = withRepeat(withTiming(1, { duration: 2200, easing: Easing.out(Easing.ease) }), -1, false);
    }, 1400);
    return () => {
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [r1, r2, r3]);

  const s1 = useAnimatedStyle(() => ({
    transform: [{ scale: 0.45 + r1.value * 1.45 }],
    opacity: (1 - r1.value) * 0.65,
  }));
  const s2 = useAnimatedStyle(() => ({
    transform: [{ scale: 0.45 + r2.value * 1.45 }],
    opacity: (1 - r2.value) * 0.65,
  }));
  const s3 = useAnimatedStyle(() => ({
    transform: [{ scale: 0.45 + r3.value * 1.45 }],
    opacity: (1 - r3.value) * 0.65,
  }));

  return (
    <View pointerEvents="none" style={styles.radarBox}>
      {[s1, s2, s3].map((st, idx) => (
        <Animated.View
          key={idx}
          style={[
            styles.radarRing,
            { borderColor: Brand.lime },
            st,
          ]}
        />
      ))}
    </View>
  );
}

function passwordChecks(password: string) {
  return [
    { label: '8+ characters', ok: password.length >= 8 },
    { label: 'Uppercase letter', ok: /[A-Z]/.test(password) },
    { label: 'Lowercase letter', ok: /[a-z]/.test(password) },
    { label: 'Number', ok: /\d/.test(password) },
  ];
}

export default function WelcomeScreen() {
  const params = useLocalSearchParams<{ mode?: string }>();
  const { serverUrl, setServerUrl, register, login, user } = useRelay();
  const { palette, isDark } = useRelayTheme();
  const insets = useSafeAreaInsets();

  const serverOnlyMode = params.mode === 'server';

  const [step, setStep] = useState<StepId>(
    serverOnlyMode || !serverUrl ? 'scan' : 'choice'
  );
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');

  // Scanner state
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveredServer[]>([]);
  const [manualInput, setManualInput] = useState(serverUrl ?? '');
  const [manualTesting, setManualTesting] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [showPortInfo, setShowPortInfo] = useState(true);
  const scanAbortRef = useRef<AbortController | null>(null);

  // Single-field form state
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [ageText, setAgeText] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [welcomeName, setWelcomeName] = useState('');
  const [usernameStatusRaw, setUsernameStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'error'>('idle');
  const [emailStatusRaw, setEmailStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'error'>('idle');

  const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);
  const watermarkX = useSharedValue(0);

  const navigateStep = useCallback(
    (next: StepId, dir: 'forward' | 'back' = 'forward') => {
      setDirection(dir);
      setFieldError(null);
      setStep(next);
      watermarkX.set(withSpring(dir === 'forward' ? -12 : 8, { damping: 16 }));
      setTimeout(() => {
        watermarkX.set(withSpring(0, { damping: 18 }));
      }, 80);
      hapticSelection();
    },
    [watermarkX]
  );

  // Auto focus active single-field input after transition
  useEffect(() => {
    if (
      step === 'register-username' ||
      step === 'register-name' ||
      step === 'register-age' ||
      step === 'register-email' ||
      step === 'register-password' ||
      step === 'register-confirm' ||
      step === 'login-username' ||
      step === 'login-password'
    ) {
      const t = setTimeout(() => inputRef.current?.focus(), 260);
      return () => clearTimeout(t);
    }
  }, [step]);

  const startScan = useCallback(
    async (subnetPrefix?: string) => {
      scanAbortRef.current?.abort();
      const ctrl = new AbortController();
      scanAbortRef.current = ctrl;
      setScanning(true);
      setScanError(null);
      setShowManual(false);

      const res = await scanPrivateNetworkForRelay({
        savedUrl: serverUrl,
        subnetPrefix,
        port: DEFAULT_SERVER_PORT,
        signal: ctrl.signal,
        onProgress: (p) => {
          setScanProgress(p);
          if (p.found.length > 0) setDiscovered(p.found);
        },
      });

      if (ctrl.signal.aborted) return;
      setScanning(false);
      setDiscovered(res.found);
      if (res.found.length === 0) {
        setShowManual(true);
        setScanError(
          'No Relay server was found automatically. Enter your server IP or web address below.'
        );
      } else {
        hapticSuccess();
      }
    },
    [serverUrl]
  );

  // Automatically trigger port 38490 network scan on first arrival at `scan` step
  const autoScannedRef = useRef(false);
  useEffect(() => {
    if (step === 'scan' && !autoScannedRef.current) {
      autoScannedRef.current = true;
      void startScan();
    }
    return () => {
      if (step !== 'scan') {
        scanAbortRef.current?.abort();
      }
    };
  }, [startScan, step]);

  const handleSelectServer = async (srv: DiscoveredServer) => {
    await setServerUrl(srv.url);
    setManualInput(srv.url);
    if (Platform.OS !== 'web') {
      hapticSuccess();
    }
    if (serverOnlyMode && user) {
      router.back();
    } else {
      navigateStep('choice', 'forward');
    }
  };

  const handleVerifyManualServer = async () => {
    const trimmed = manualInput.trim();
    if (!trimmed) {
      setScanError('Enter a server IP or web address (for example 192.168.1.42 or https://your-host/relay).');
      return;
    }
    setManualTesting(true);
    setScanError(null);
    const result = await probeManualRelayServer(trimmed, 8000);
    setManualTesting(false);
    if (!result.ok) {
      const targetLabel = result.url || trimmed;
      setScanError(`Could not reach ${targetLabel}. ${result.reason}`);
      hapticError();
      return;
    }
    const probe = result.server;
    setDiscovered((prev) => {
      const rest = prev.filter((s) => s.url !== probe.url);
      return [probe, ...rest];
    });
    await handleSelectServer(probe);
  };

  const watermarkStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: watermarkX.value }],
  }));

  const progress = useMemo(() => {
    const regIdx = REGISTER_STEPS.indexOf(step);
    if (regIdx >= 0) return { current: regIdx + 1, total: REGISTER_STEPS.length, flow: 'register' as const };
    const logIdx = LOGIN_STEPS.indexOf(step);
    if (logIdx >= 0) return { current: logIdx + 1, total: LOGIN_STEPS.length, flow: 'login' as const };
    return null;
  }, [step]);

  const handleBack = () => {
    switch (step) {
      case 'scan':
        if (serverOnlyMode && router.canGoBack()) router.back();
        return;
      case 'choice':
        navigateStep('scan', 'back');
        return;
      case 'register-username':
      case 'login-username':
        navigateStep('choice', 'back');
        return;
      case 'register-name':
        navigateStep('register-username', 'back');
        return;
      case 'register-age':
        navigateStep('register-name', 'back');
        return;
      case 'register-email':
        navigateStep('register-age', 'back');
        return;
      case 'register-password':
        navigateStep('register-email', 'back');
        return;
      case 'register-confirm':
        navigateStep('register-password', 'back');
        return;
      case 'login-password':
        navigateStep('login-username', 'back');
        return;
      default:
        return;
    }
  };

  const checkAvailabilityNow = useCallback(
    async (kind: 'username' | 'email', rawValue: string): Promise<'available' | 'taken' | 'error'> => {
      if (!serverUrl) return 'error';
      const cleaned = rawValue.trim().replace(/^@/, '').toLowerCase();
      const qs =
        kind === 'username'
          ? `username=${encodeURIComponent(cleaned)}`
          : `email=${encodeURIComponent(cleaned)}`;
      const res = await relayFetch<{ usernameAvailable?: boolean; emailAvailable?: boolean }>(
        serverUrl,
        `/api/client/check-availability?${qs}`,
        { timeoutMs: 4500 }
      );
      if (!res.ok) return 'error';
      const free =
        kind === 'username' ? res.data.usernameAvailable : res.data.emailAvailable;
      if (free === true) return 'available';
      if (free === false) return 'taken';
      return 'error';
    },
    [serverUrl]
  );

  const cleanUsernameForCheck = username.trim().replace(/^@/, '');
  const usernameStatus = isValidUsername(cleanUsernameForCheck) ? usernameStatusRaw : 'idle';

  // Live debounced username availability check while typing
  useEffect(() => {
    if (step !== 'register-username' || !isValidUsername(cleanUsernameForCheck)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setUsernameStatus('checking');
      void checkAvailabilityNow('username', cleanUsernameForCheck).then((status) => {
        if (cancelled) return;
        setUsernameStatus(status);
      });
    }, 380);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [checkAvailabilityNow, cleanUsernameForCheck, step]);

  const cleanEmailForCheck = email.trim();
  const isEmailCheckable = Boolean(cleanEmailForCheck && EMAIL_RE.test(cleanEmailForCheck));
  const emailStatus = isEmailCheckable ? emailStatusRaw : 'idle';

  // Live debounced optional email availability check while typing
  useEffect(() => {
    if (step !== 'register-email' || !isEmailCheckable) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setEmailStatus('checking');
      void checkAvailabilityNow('email', cleanEmailForCheck).then((status) => {
        if (cancelled) return;
        setEmailStatus(status);
      });
    }, 380);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [checkAvailabilityNow, cleanEmailForCheck, isEmailCheckable, step]);

  const handleContinueField = async () => {
    setFieldError(null);
    if (step === 'register-username') {
      const clean = username.trim().replace(/^@/, '');
      if (!isValidUsername(clean)) {
        setFieldError('Use 3–32 letters, numbers, dots, underscores, or hyphens.');
        return;
      }
      setSubmitting(true);
      setUsernameStatus('checking');
      const status = await checkAvailabilityNow('username', clean);
      setSubmitting(false);
      setUsernameStatus(status);
      if (status === 'taken') {
        setFieldError(`@${clean.toLowerCase()} is already taken. Try another username.`);
        hapticError();
        return;
      }
      if (status === 'error') {
        setFieldError('Could not check username right now. Check your connection.');
        return;
      }
      setUsername(clean);
      navigateStep('register-name');
      return;
    }
    if (step === 'register-name') {
      if (fullName.trim().length < 2) {
        setFieldError('Enter your full name.');
        return;
      }
      navigateStep('register-age');
      return;
    }
    if (step === 'register-age') {
      const parsed = Number(ageText.trim());
      if (!Number.isInteger(parsed) || parsed < 13 || parsed > 120) {
        setFieldError('Enter a valid age between 13 and 120.');
        return;
      }
      navigateStep('register-email');
      return;
    }
    if (step === 'register-email') {
      const cleanEmail = email.trim().toLowerCase();
      if (cleanEmail.length > 0) {
        if (!EMAIL_RE.test(cleanEmail)) {
          setFieldError('Enter a valid email address or tap Skip.');
          return;
        }
        setSubmitting(true);
        setEmailStatus('checking');
        const status = await checkAvailabilityNow('email', cleanEmail);
        setSubmitting(false);
        setEmailStatus(status);
        if (status === 'taken') {
          setFieldError('An account with this email already exists.');
          if (Platform.OS !== 'web') {
            hapticError();
          }
          return;
        }
        if (status === 'error') {
          setFieldError('Could not check email right now. Check your connection or skip.');
          return;
        }
      }
      setEmail(cleanEmail);
      navigateStep('register-password');
      return;
    }
    if (step === 'register-password') {
      const checks = passwordChecks(password);
      if (checks.some((c) => !c.ok)) {
        setFieldError('Meet all password requirements below.');
        return;
      }
      navigateStep('register-confirm');
      return;
    }
    if (step === 'register-confirm') {
      if (confirmPassword !== password) {
        setFieldError('Passwords do not match.');
        return;
      }
      setSubmitting(true);
      const res = await register({
        username: username.trim().toLowerCase(),
        fullName: fullName.trim(),
        age: Number(ageText.trim()),
        email: email.trim() || undefined,
        password,
      });
      setSubmitting(false);
      if (!res.ok) {
        setFieldError(res.error);
        hapticError();
        return;
      }
      setWelcomeName(fullName.trim().split(/\s+/)[0] || username.trim());
      hapticSuccess();
      navigateStep('done');
      setTimeout(() => {
        const pending = consumePendingDeepLink();
        router.replace(pending ?? '/(tabs)/chats');
      }, 1350);
      return;
    }
    if (step === 'login-username') {
      if (username.trim().length < 3) {
        setFieldError('Enter your username or email.');
        return;
      }
      navigateStep('login-password');
      return;
    }
    if (step === 'login-password') {
      if (password.length < 1) {
        setFieldError('Enter your password.');
        return;
      }
      setSubmitting(true);
      const res = await login({
        identifier: username.trim(),
        password,
      });
      setSubmitting(false);
      if (!res.ok) {
        setFieldError(res.error);
        hapticError();
        return;
      }
      setWelcomeName(username.trim().replace(/^@/, ''));
      hapticSuccess();
      navigateStep('done');
      setTimeout(() => {
        const pending = consumePendingDeepLink();
        router.replace(pending ?? '/(tabs)/chats');
      }, 1250);
    }
  };

  const entering =
    direction === 'forward'
      ? FadeInRight.duration(280).easing(Easing.out(Easing.cubic))
      : FadeInLeft.duration(280).easing(Easing.out(Easing.cubic));
  const exiting =
    direction === 'forward'
      ? FadeOutLeft.duration(180)
      : FadeOutRight.duration(180);

  const pwChecks = passwordChecks(password);
  const scanPct =
    scanProgress && scanProgress.total > 0
      ? Math.min(100, Math.round((scanProgress.scanned / scanProgress.total) * 100))
      : 0;

  return (
    <View
      style={[
        styles.outer,
        {
          backgroundColor: palette.background,
          paddingTop: Math.max(insets.top, 10),
          paddingBottom: Math.max(insets.bottom, 10),
          paddingHorizontal: 10,
        },
      ]}>
      <View
        style={[
          styles.island,
          {
            backgroundColor: palette.island,
            borderColor: palette.border,
          },
        ]}>
        {/* Subtle ambient background wrapped in BlurTargetView for real Android 12+ blur */}
        <BlurTargetView ref={blurTargetRef} style={StyleSheet.absoluteFill}>
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, watermarkStyle]}>
            <RelayWatermark />
          </Animated.View>
        </BlurTargetView>

        {/* Top header bar */}
        <View style={styles.topBar}>
          <View style={styles.topLeft}>
            {(step !== 'scan' || serverOnlyMode) && step !== 'done' ? (
              <Pressable
                onPress={handleBack}
                hitSlop={10}
                accessibilityLabel="Go back"
                style={({ pressed }) => [styles.backBtn, { opacity: pressed ? 0.65 : 1 }]}>
                <ArrowLeft size={21} color={palette.text} strokeWidth={2.3} />
              </Pressable>
            ) : (
              <View style={styles.brandMini}>
                <RelayLogoBadge size={28} pulse={false} />
                <Text style={[styles.brandMiniText, { color: palette.text }]}>Relay</Text>
              </View>
            )}
          </View>

          {progress ? (
            <View style={styles.progressWrap}>
              {Array.from({ length: progress.total }).map((_, idx) => {
                const active = idx < progress.current;
                return (
                  <View
                    key={idx}
                    style={[
                      styles.progressSeg,
                      {
                        backgroundColor: active
                          ? Brand.lime
                          : isDark
                            ? 'rgba(255,255,255,0.14)'
                            : 'rgba(14,15,19,0.12)',
                      },
                    ]}
                  />
                );
              })}
            </View>
          ) : serverUrl && step === 'choice' ? (
            <Pressable
              onPress={() => navigateStep('scan', 'back')}
              hitSlop={8}
              style={styles.serverPill}>
              <View style={styles.liveDot} />
              <Text
                numberOfLines={1}
                style={[styles.serverPillText, { color: palette.textSecondary, fontFamily: Fonts.mono }]}>
                {serverUrl.replace(/^https?:\/\//, '')}
              </Text>
            </Pressable>
          ) : null}

          <View style={styles.topRight}>
            {progress ? (
              <Text style={[styles.stepCounter, { color: palette.textMuted, fontFamily: Fonts.mono }]}>
                {progress.current}/{progress.total}
              </Text>
            ) : null}
          </View>
        </View>

        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={{ flex: 1 }}>
          <ScrollView
            contentContainerStyle={styles.scrollBody}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            {/* STEP 1: AUTO NETWORK SCANNER (port 38490) + MANUAL FALLBACK */}
            {step === 'scan' ? (
              <Animated.View
                key="scan"
                entering={FadeIn.duration(320)}
                exiting={exiting}
                style={styles.centerStage}>
                <View style={styles.radarStage}>
                  {scanning ? <RadarRings /> : null}
                  <RelayLogoBadge size={82} pulse={false} />
                </View>

                <Text style={[styles.heroTitle, { color: palette.text }]}>
                  {scanning
                    ? 'Scanning private network'
                    : discovered.length > 0
                      ? 'Relay server found'
                      : 'Enter your Relay server'}
                </Text>
                <Text style={[styles.heroSub, { color: palette.textSecondary }]}>
                  {scanning
                    ? `Looking for your Relay server${
                        scanProgress?.subnetLabel ? ` on ${scanProgress.subnetLabel}` : ''
                      }…`
                    : discovered.length > 0
                      ? 'Tap a server below to connect.'
                      : 'Enter your server IP or public web address to continue.'}
                </Text>

                {scanning ? (
                  <View style={styles.scanMeta}>
                    <View
                      style={[
                        styles.scanTrack,
                        {
                          backgroundColor: isDark
                            ? 'rgba(255,255,255,0.10)'
                            : 'rgba(14,15,19,0.08)',
                        },
                      ]}>
                      <View
                        style={[
                          styles.scanFill,
                          { width: `${Math.max(8, scanPct)}%`, backgroundColor: Brand.lime },
                        ]}
                      />
                    </View>
                    <View style={styles.scanRow}>
                      <Text style={[styles.scanHint, { color: palette.textMuted, fontFamily: Fonts.mono }]}>
                        {scanProgress?.scanned ?? 0}/{scanProgress?.total ?? 0} checked
                      </Text>
                      <Pressable
                        onPress={() => {
                          scanAbortRef.current?.abort();
                          setScanning(false);
                          setShowManual(true);
                        }}>
                        <Text style={[styles.linkText, { color: palette.accentText }]}>
                          Enter manually
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                {/* Discovered server list */}
                {discovered.length > 0 ? (
                  <Animated.View entering={FadeInDown.duration(300)} style={styles.serverList}>
                    {discovered.map((srv) => (
                      <Pressable
                        key={srv.url}
                        onPress={() => void handleSelectServer(srv)}
                        style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}>
                        <GlassSurface
                          variant="regular"
                          borderRadius={22}
                          blurTarget={blurTargetRef}
                          contentStyle={styles.serverCard}>
                          <View style={[styles.serverIcon, { backgroundColor: palette.accentSoft }]}>
                            <Server size={20} color={palette.accentText} strokeWidth={2.2} />
                          </View>
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text numberOfLines={1} style={[styles.serverHost, { color: palette.text, fontFamily: Fonts.mono }]}>
                              {formatServerDisplay(srv.url)}
                            </Text>
                            <Text style={[styles.serverMetaText, { color: palette.textSecondary }]}>
                              Healthy · {srv.latencyMs} ms response
                            </Text>
                          </View>
                          <View style={[styles.connectChip, { backgroundColor: Brand.lime }]}>
                            <ArrowRight size={16} color={Brand.limeInk} strokeWidth={2.6} />
                          </View>
                        </GlassSurface>
                      </Pressable>
                    ))}
                  </Animated.View>
                ) : null}

                {/* Manual server address entry */}
                {(showManual || (!scanning && discovered.length === 0)) ? (
                  <Animated.View entering={FadeInDown.duration(260)} style={styles.manualCardWrap}>
                    <GlassSurface
                      variant="regular"
                      borderRadius={26}
                      blurTarget={blurTargetRef}
                      contentStyle={styles.manualCard}>
                      <View style={styles.manualHeader}>
                        <WifiOff size={16} color={palette.textSecondary} />
                        <Text style={[styles.manualLabel, { color: palette.text }]}>
                          Server address
                        </Text>
                      </View>
                      <TextInput
                        value={manualInput}
                        onChangeText={(t) => {
                          setManualInput(t);
                          setScanError(null);
                        }}
                        placeholder="192.168.1.42 or https://your-host/relay"
                        placeholderTextColor={palette.textMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                        returnKeyType="go"
                        onSubmitEditing={() => void handleVerifyManualServer()}
                        style={[
                          styles.manualInput,
                          {
                            color: palette.text,
                            backgroundColor: palette.input,
                            borderColor: palette.borderStrong,
                            fontFamily: Fonts.mono,
                          },
                        ]}
                      />

                      <View style={styles.quickChips}>
                        {['127.0.0.1', '10.0.2.2', '192.168.1', '192.168.0'].map((chip) => {
                          const isSubnet = chip.split('.').length === 3;
                          return (
                            <Pressable
                              key={chip}
                              onPress={() => {
                                if (isSubnet) {
                                  void startScan(chip);
                                } else {
                                  setManualInput(chip);
                                }
                              }}
                              style={[
                                styles.chip,
                                {
                                  backgroundColor: palette.backgroundElement,
                                  borderColor: palette.border,
                                },
                              ]}>
                              <Text
                                style={[
                                  styles.chipText,
                                  { color: palette.textSecondary, fontFamily: Fonts.mono },
                                ]}>
                                {isSubnet ? `Scan ${chip}.*` : chip}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>

                      {scanError ? (
                        <Text style={[styles.errorText, { color: palette.danger }]}>
                          {scanError}
                        </Text>
                      ) : null}

                      <Pressable
                        onPress={() => void handleVerifyManualServer()}
                        disabled={manualTesting}
                        style={({ pressed }) => [
                          styles.primaryCta,
                          { backgroundColor: Brand.lime, opacity: pressed || manualTesting ? 0.8 : 1 },
                        ]}>
                        {manualTesting ? (
                          <ActivityIndicator size="small" color={Brand.limeInk} />
                        ) : (
                          <>
                            <Text style={[styles.primaryCtaText, { color: Brand.limeInk }]}>
                              Verify &amp; connect
                            </Text>
                            <ArrowRight size={18} color={Brand.limeInk} strokeWidth={2.6} />
                          </>
                        )}
                      </Pressable>
                    </GlassSurface>
                  </Animated.View>
                ) : null}

                {!scanning ? (
                  <View style={styles.scanFooterActions}>
                    <Pressable
                      onPress={() => void startScan()}
                      style={styles.inlineAction}>
                      <RefreshCw size={14} color={palette.accentText} />
                      <Text style={[styles.linkText, { color: palette.accentText }]}>
                        Rescan network
                      </Text>
                    </Pressable>
                    {discovered.length > 0 && !showManual ? (
                      <Pressable
                        onPress={() => setShowManual(true)}
                        style={styles.inlineAction}>
                        <Radar size={14} color={palette.textSecondary} />
                        <Text style={[styles.linkText, { color: palette.textSecondary }]}>
                          Different address
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}

                {showPortInfo ? (
                  <View
                    style={[
                      styles.portInfoBanner,
                      {
                        backgroundColor: palette.backgroundElement,
                        borderColor: palette.border,
                      },
                    ]}>
                    <Info size={15} color={palette.accentText} />
                    <Text style={[styles.portInfoText, { color: palette.textSecondary }]}>
                      Default ports: {DEFAULT_SERVER_PORT} (app) · {DEFAULT_WS_PORT} (live updates).
                      Public HTTPS URLs don&apos;t need a port.
                    </Text>
                    <Pressable
                      onPress={() => {
                        hapticSelection();
                        setShowPortInfo(false);
                      }}
                      hitSlop={8}
                      accessibilityLabel="Close port info">
                      <X size={15} color={palette.textMuted} />
                    </Pressable>
                  </View>
                ) : null}
              </Animated.View>
            ) : null}

            {/* STEP 2: WELCOME CHOICE */}
            {step === 'choice' ? (
              <Animated.View
                key="choice"
                entering={entering}
                exiting={exiting}
                style={styles.choiceStage}>
                <View style={styles.choiceHero}>
                  <RelayLogoBadge size={92} pulse={false} />
                  <Text style={[styles.choiceTitle, { color: palette.text }]}>
                    Private chat.{'\n'}Your network.
                  </Text>
                  <Text style={[styles.choiceSub, { color: palette.textSecondary }]}>
                    Fast, private messaging on your own network with instant delivery, offline
                    access, groups, voice notes, and calls.
                  </Text>
                </View>

                <View style={styles.choiceActions}>
                  <Pressable
                    onPress={() => {
                      setUsername('');
                      setFullName('');
                      setAgeText('');
                      setEmail('');
                      setPassword('');
                      setConfirmPassword('');
                      setUsernameStatus('idle');
                      setEmailStatus('idle');
                      navigateStep('register-username');
                    }}
                    style={({ pressed }) => [
                      styles.primaryCta,
                      {
                        backgroundColor: Brand.lime,
                        transform: [{ scale: pressed ? 0.985 : 1 }],
                      },
                    ]}>
                    <UserPlus size={18} color={Brand.limeInk} strokeWidth={2.4} />
                    <Text style={[styles.primaryCtaText, { color: Brand.limeInk }]}>
                      Create account
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      setUsername('');
                      setPassword('');
                      navigateStep('login-username');
                    }}
                    style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
                    <GlassSurface
                      variant="regular"
                      borderRadius={Radii.pill}
                      blurTarget={blurTargetRef}
                      contentStyle={styles.secondaryCta}>
                      <Text style={[styles.secondaryCtaText, { color: palette.text }]}>
                        Sign in to existing account
                      </Text>
                    </GlassSurface>
                  </Pressable>

                  <View style={styles.trustRow}>
                    <ShieldCheck size={14} color={palette.textMuted} />
                    <Text style={[styles.trustText, { color: palette.textMuted }]}>
                      Zero ads · Zero trackers · Private server
                    </Text>
                  </View>
                </View>
              </Animated.View>
            ) : null}

            {/* FULL-SCREEN ONE-INPUT-FIELD FLOW: REGISTER */}
            {step === 'register-username' ? (
              <Animated.View key={step} entering={entering} exiting={exiting} style={styles.fieldStage}>
                <Text style={[styles.stepTag, { color: palette.accentText }]}>Create account</Text>
                <Text style={[styles.fieldTitle, { color: palette.text }]}>
                  Pick your username
                </Text>
                <Text style={[styles.fieldSub, { color: palette.textSecondary }]}>
                  People on your Relay network can find and message you by this handle.
                </Text>
                <View style={styles.singleInputWrap}>
                  <Text style={[styles.atPrefix, { color: palette.accentText }]}>@</Text>
                  <TextInput
                    ref={inputRef}
                    value={username}
                    onChangeText={(t) => {
                      setUsername(t.replace(/\s+/g, ''));
                      setFieldError(null);
                    }}
                    placeholder="alex.rivera"
                    placeholderTextColor={palette.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    onSubmitEditing={() => void handleContinueField()}
                    style={[
                      styles.hugeInput,
                      { color: palette.text, flex: 1 },
                    ]}
                  />
                </View>
                <View
                  style={[
                    styles.inputRule,
                    {
                      backgroundColor:
                        fieldError || usernameStatus === 'taken'
                          ? palette.danger
                          : Brand.lime,
                    },
                  ]}
                />
                {fieldError ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{fieldError}</Text>
                ) : usernameStatus === 'checking' ? (
                  <View style={styles.matchRow}>
                    <ActivityIndicator size="small" color={palette.accentText} />
                    <Text style={[styles.helperText, { color: palette.textSecondary }]}>
                      Checking availability…
                    </Text>
                  </View>
                ) : usernameStatus === 'available' ? (
                  <View style={styles.matchRow}>
                    <CheckCircle2 size={15} color={palette.accentText} />
                    <Text style={[styles.helperText, { color: palette.accentText }]}>
                      @{username.trim().replace(/^@/, '').toLowerCase()} is available
                    </Text>
                  </View>
                ) : usernameStatus === 'taken' ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>
                    @{username.trim().replace(/^@/, '').toLowerCase()} is already taken
                  </Text>
                ) : usernameStatus === 'error' ? (
                  <Text style={[styles.helperText, { color: palette.warning }]}>
                    Could not reach server to check availability
                  </Text>
                ) : (
                  <Text style={[styles.helperText, { color: palette.textMuted }]}>
                    3–32 characters · letters, numbers, dots, underscores, or hyphens
                  </Text>
                )}
              </Animated.View>
            ) : null}

            {step === 'register-name' ? (
              <Animated.View key={step} entering={entering} exiting={exiting} style={styles.fieldStage}>
                <Text style={[styles.stepTag, { color: palette.accentText }]}>
                  @{username.toLowerCase()}
                </Text>
                <Text style={[styles.fieldTitle, { color: palette.text }]}>
                  What&apos;s your full name?
                </Text>
                <Text style={[styles.fieldSub, { color: palette.textSecondary }]}>
                  This appears at the top of your chats and group member list.
                </Text>
                <TextInput
                  ref={inputRef}
                  value={fullName}
                  onChangeText={(t) => {
                    setFullName(t);
                    setFieldError(null);
                  }}
                  placeholder="Alex Rivera"
                  placeholderTextColor={palette.textMuted}
                  autoCapitalize="words"
                  returnKeyType="next"
                  onSubmitEditing={() => void handleContinueField()}
                  style={[styles.hugeInput, { color: palette.text }]}
                />
                <View style={[styles.inputRule, { backgroundColor: fieldError ? palette.danger : Brand.lime }]} />
                {fieldError ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{fieldError}</Text>
                ) : null}
              </Animated.View>
            ) : null}

            {step === 'register-age' ? (
              <Animated.View key={step} entering={entering} exiting={exiting} style={styles.fieldStage}>
                <Text style={[styles.stepTag, { color: palette.accentText }]}>
                  Nice to meet you, {fullName.trim().split(/\s+/)[0]}
                </Text>
                <Text style={[styles.fieldTitle, { color: palette.text }]}>
                  How old are you?
                </Text>
                <Text style={[styles.fieldSub, { color: palette.textSecondary }]}>
                  Stored strictly on your private Relay server profile.
                </Text>
                <TextInput
                  ref={inputRef}
                  value={ageText}
                  onChangeText={(t) => {
                    setAgeText(t.replace(/[^0-9]/g, '').slice(0, 3));
                    setFieldError(null);
                  }}
                  placeholder="24"
                  placeholderTextColor={palette.textMuted}
                  keyboardType="number-pad"
                  returnKeyType="next"
                  onSubmitEditing={() => void handleContinueField()}
                  style={[styles.hugeInput, { color: palette.text, fontFamily: Fonts.mono }]}
                />
                <View style={[styles.inputRule, { backgroundColor: fieldError ? palette.danger : Brand.lime }]} />
                {fieldError ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{fieldError}</Text>
                ) : null}
              </Animated.View>
            ) : null}

            {step === 'register-email' ? (
              <Animated.View key={step} entering={entering} exiting={exiting} style={styles.fieldStage}>
                <Text style={[styles.stepTag, { color: palette.accentText }]}>Optional</Text>
                <Text style={[styles.fieldTitle, { color: palette.text }]}>
                  Add a recovery email
                </Text>
                <Text style={[styles.fieldSub, { color: palette.textSecondary }]}>
                  Helps if you forget your password or want to sign in with email later. You can
                  skip this for now.
                </Text>
                <View style={styles.singleInputWrap}>
                  <Mail size={24} color={palette.accentText} strokeWidth={2.2} />
                  <TextInput
                    ref={inputRef}
                    value={email}
                    onChangeText={(t) => {
                      setEmail(t.replace(/\s+/g, ''));
                      setFieldError(null);
                    }}
                    placeholder="you@example.com"
                    placeholderTextColor={palette.textMuted}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    onSubmitEditing={() => void handleContinueField()}
                    style={[styles.hugeInput, { color: palette.text, flex: 1, fontSize: 22 }]}
                  />
                </View>
                <View
                  style={[
                    styles.inputRule,
                    {
                      backgroundColor:
                        fieldError || emailStatus === 'taken' ? palette.danger : Brand.lime,
                    },
                  ]}
                />
                {fieldError ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{fieldError}</Text>
                ) : emailStatus === 'checking' ? (
                  <View style={styles.matchRow}>
                    <ActivityIndicator size="small" color={palette.accentText} />
                    <Text style={[styles.helperText, { color: palette.textSecondary }]}>
                      Checking email…
                    </Text>
                  </View>
                ) : emailStatus === 'available' ? (
                  <View style={styles.matchRow}>
                    <CheckCircle2 size={15} color={palette.accentText} />
                    <Text style={[styles.helperText, { color: palette.accentText }]}>
                      Email is available
                    </Text>
                  </View>
                ) : emailStatus === 'taken' ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>
                    An account with this email already exists
                  </Text>
                ) : emailStatus === 'error' ? (
                  <Text style={[styles.helperText, { color: palette.warning }]}>
                    Could not reach server to check email
                  </Text>
                ) : (
                  <Text style={[styles.helperText, { color: palette.textMuted }]}>
                    Kept private on your server — never shown to other users
                  </Text>
                )}
              </Animated.View>
            ) : null}

            {step === 'register-password' ? (
              <Animated.View key={step} entering={entering} exiting={exiting} style={styles.fieldStage}>
                <Text style={[styles.stepTag, { color: palette.accentText }]}>Account security</Text>
                <Text style={[styles.fieldTitle, { color: palette.text }]}>
                  Create a strong password
                </Text>
                <Text style={[styles.fieldSub, { color: palette.textSecondary }]}>
                  Protect your account across all devices connected to this server.
                </Text>
                <View style={styles.singleInputWrap}>
                  <TextInput
                    ref={inputRef}
                    value={password}
                    onChangeText={(t) => {
                      setPassword(t);
                      setFieldError(null);
                    }}
                    placeholder="Minimum 8 characters"
                    placeholderTextColor={palette.textMuted}
                    secureTextEntry={!showPw}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    onSubmitEditing={() => void handleContinueField()}
                    style={[styles.hugeInput, { color: palette.text, flex: 1 }]}
                  />
                  <Pressable onPress={() => setShowPw((v) => !v)} hitSlop={10}>
                    {showPw ? (
                      <EyeOff size={22} color={palette.textSecondary} />
                    ) : (
                      <Eye size={22} color={palette.textSecondary} />
                    )}
                  </Pressable>
                </View>
                <View style={[styles.inputRule, { backgroundColor: fieldError ? palette.danger : Brand.lime }]} />

                <View style={styles.checksGrid}>
                  {pwChecks.map((c) => (
                    <View key={c.label} style={styles.checkItem}>
                      <View
                        style={[
                          styles.checkDot,
                          {
                            backgroundColor: c.ok
                              ? Brand.lime
                              : isDark
                                ? 'rgba(255,255,255,0.12)'
                                : 'rgba(14,15,19,0.10)',
                          },
                        ]}>
                        {c.ok ? <Check size={10} color={Brand.limeInk} strokeWidth={3} /> : null}
                      </View>
                      <Text
                        style={[
                          styles.checkLabel,
                          { color: c.ok ? palette.text : palette.textMuted },
                        ]}>
                        {c.label}
                      </Text>
                    </View>
                  ))}
                </View>
                {fieldError ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{fieldError}</Text>
                ) : null}
              </Animated.View>
            ) : null}

            {step === 'register-confirm' ? (
              <Animated.View key={step} entering={entering} exiting={exiting} style={styles.fieldStage}>
                <Text style={[styles.stepTag, { color: palette.accentText }]}>One last step</Text>
                <Text style={[styles.fieldTitle, { color: palette.text }]}>
                  Confirm your password
                </Text>
                <Text style={[styles.fieldSub, { color: palette.textSecondary }]}>
                  Re-enter your password to finish creating @{username.toLowerCase()}.
                </Text>
                <View style={styles.singleInputWrap}>
                  <TextInput
                    ref={inputRef}
                    value={confirmPassword}
                    onChangeText={(t) => {
                      setConfirmPassword(t);
                      setFieldError(null);
                    }}
                    placeholder="Re-enter password"
                    placeholderTextColor={palette.textMuted}
                    secureTextEntry={!showPw}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="done"
                    onSubmitEditing={() => void handleContinueField()}
                    style={[styles.hugeInput, { color: palette.text, flex: 1 }]}
                  />
                  <Pressable onPress={() => setShowPw((v) => !v)} hitSlop={10}>
                    {showPw ? (
                      <EyeOff size={22} color={palette.textSecondary} />
                    ) : (
                      <Eye size={22} color={palette.textSecondary} />
                    )}
                  </Pressable>
                </View>
                <View
                  style={[
                    styles.inputRule,
                    {
                      backgroundColor: fieldError
                        ? palette.danger
                        : confirmPassword && confirmPassword === password
                          ? Brand.lime
                          : palette.borderStrong,
                    },
                  ]}
                />
                {confirmPassword && confirmPassword === password ? (
                  <View style={styles.matchRow}>
                    <CheckCircle2 size={15} color={palette.accentText} />
                    <Text style={[styles.helperText, { color: palette.accentText }]}>
                      Passwords match
                    </Text>
                  </View>
                ) : null}
                {fieldError ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{fieldError}</Text>
                ) : null}
              </Animated.View>
            ) : null}

            {/* FULL-SCREEN ONE-INPUT-FIELD FLOW: LOGIN */}
            {step === 'login-username' ? (
              <Animated.View key={step} entering={entering} exiting={exiting} style={styles.fieldStage}>
                <Text style={[styles.stepTag, { color: palette.accentText }]}>Welcome back</Text>
                <Text style={[styles.fieldTitle, { color: palette.text }]}>
                  Enter your username
                </Text>
                <Text style={[styles.fieldSub, { color: palette.textSecondary }]}>
                  Sign in with your Relay handle or email address.
                </Text>
                <TextInput
                  ref={inputRef}
                  value={username}
                  onChangeText={(t) => {
                    setUsername(t.replace(/\s+/g, ''));
                    setFieldError(null);
                  }}
                  placeholder="@alex.rivera"
                  placeholderTextColor={palette.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="next"
                  onSubmitEditing={() => void handleContinueField()}
                  style={[styles.hugeInput, { color: palette.text }]}
                />
                <View style={[styles.inputRule, { backgroundColor: fieldError ? palette.danger : Brand.lime }]} />
                {fieldError ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{fieldError}</Text>
                ) : null}
              </Animated.View>
            ) : null}

            {step === 'login-password' ? (
              <Animated.View key={step} entering={entering} exiting={exiting} style={styles.fieldStage}>
                <Text style={[styles.stepTag, { color: palette.accentText }]}>
                  Signing in as @{username.replace(/^@/, '')}
                </Text>
                <Text style={[styles.fieldTitle, { color: palette.text }]}>
                  Enter your password
                </Text>
                <View style={styles.singleInputWrap}>
                  <TextInput
                    ref={inputRef}
                    value={password}
                    onChangeText={(t) => {
                      setPassword(t);
                      setFieldError(null);
                    }}
                    placeholder="Your password"
                    placeholderTextColor={palette.textMuted}
                    secureTextEntry={!showPw}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="done"
                    onSubmitEditing={() => void handleContinueField()}
                    style={[styles.hugeInput, { color: palette.text, flex: 1 }]}
                  />
                  <Pressable onPress={() => setShowPw((v) => !v)} hitSlop={10}>
                    {showPw ? (
                      <EyeOff size={22} color={palette.textSecondary} />
                    ) : (
                      <Eye size={22} color={palette.textSecondary} />
                    )}
                  </Pressable>
                </View>
                <View style={[styles.inputRule, { backgroundColor: fieldError ? palette.danger : Brand.lime }]} />
                {fieldError ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{fieldError}</Text>
                ) : null}
              </Animated.View>
            ) : null}

            {/* SUCCESS TRANSITION */}
            {step === 'done' ? (
              <Animated.View
                key="done"
                entering={FadeIn.duration(300)}
                style={styles.centerStage}>
                <View style={[styles.doneCircle, { backgroundColor: Brand.lime }]}>
                  <Check size={44} color={Brand.limeInk} strokeWidth={3} />
                </View>
                <Text style={[styles.heroTitle, { color: palette.text }]}>
                  You&apos;re in, {welcomeName}
                </Text>
                <Text style={[styles.heroSub, { color: palette.textSecondary }]}>
                  Connecting to your server &amp; syncing your chats…
                </Text>
                <Loader2 size={18} color={palette.accentText} />
              </Animated.View>
            ) : null}
          </ScrollView>

          {/* Bottom floating action bar for single-field steps */}
          {progress ? (
            <View style={styles.bottomBar}>
              {step === 'register-email' ? (
                <Pressable
                  onPress={() => {
                    setEmail('');
                    setEmailStatus('idle');
                    setFieldError(null);
                    navigateStep('register-password');
                  }}
                  style={styles.skipBtn}>
                  <Text style={[styles.skipText, { color: palette.textSecondary }]}>
                    Skip for now
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => void handleContinueField()}
                disabled={submitting}
                style={({ pressed }) => [
                  styles.primaryCta,
                  {
                    backgroundColor: Brand.lime,
                    opacity: submitting ? 0.72 : pressed ? 0.88 : 1,
                  },
                ]}>
                {submitting ? (
                  <ActivityIndicator size="small" color={Brand.limeInk} />
                ) : (
                  <>
                    <Text style={[styles.primaryCtaText, { color: Brand.limeInk }]}>
                      {step === 'register-confirm'
                        ? 'Create account'
                        : step === 'login-password'
                          ? 'Sign in'
                          : step === 'register-email' && !email.trim()
                            ? 'Continue without email'
                            : 'Continue'}
                    </Text>
                    <ArrowRight size={18} color={Brand.limeInk} strokeWidth={2.6} />
                  </>
                )}
              </Pressable>
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    flex: 1,
  },
  island: {
    flex: 1,
    borderRadius: 32,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 8,
    zIndex: 10,
  },
  topLeft: {
    minWidth: 56,
  },
  topRight: {
    minWidth: 56,
    alignItems: 'flex-end',
  },
  brandMini: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandMiniText: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  backBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serverPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 7,
    maxWidth: 210,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    backgroundColor: Brand.lime,
  },
  serverPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  progressWrap: {
    flexDirection: 'row',
    gap: 5,
    flex: 1,
    maxWidth: 160,
    justifyContent: 'center',
  },
  progressSeg: {
    flex: 1,
    height: 4,
    borderRadius: 999,
  },
  stepCounter: {
    fontSize: 12,
    fontWeight: '700',
  },
  scrollBody: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 20,
    maxWidth: 540,
    width: '100%',
    alignSelf: 'center',
  },
  centerStage: {
    alignItems: 'center',
    gap: 16,
  },
  radarStage: {
    width: 170,
    height: 170,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  radarBox: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarRing: {
    position: 'absolute',
    width: 110,
    height: 110,
    borderRadius: 999,
    borderWidth: 2,
  },
  heroTitle: {
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: -0.9,
    textAlign: 'center',
  },
  heroSub: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    maxWidth: 320,
  },
  scanMeta: {
    width: '100%',
    gap: 10,
    marginTop: 8,
  },
  scanTrack: {
    height: 5,
    borderRadius: 999,
    overflow: 'hidden',
  },
  scanFill: {
    height: '100%',
    borderRadius: 999,
  },
  scanRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  scanHint: {
    fontSize: 11,
  },
  portInfoBanner: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 13,
    paddingVertical: 10,
    marginTop: 6,
  },
  portInfoText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
  },
  linkText: {
    fontSize: 13,
    fontWeight: '700',
  },
  serverList: {
    width: '100%',
    gap: 10,
    marginTop: 6,
  },
  serverCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
  },
  serverIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serverHost: {
    fontSize: 14,
    fontWeight: '800',
  },
  serverMetaText: {
    fontSize: 12,
  },
  connectChip: {
    width: 34,
    height: 34,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualCardWrap: {
    width: '100%',
    marginTop: 4,
  },
  manualCard: {
    padding: 18,
    gap: 14,
  },
  manualHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  manualLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  manualInput: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 14,
  },
  quickChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: Radii.pill,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  chipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  scanFooterActions: {
    flexDirection: 'row',
    gap: 20,
    marginTop: 6,
  },
  inlineAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  choiceStage: {
    flex: 1,
    justifyContent: 'space-between',
    paddingVertical: 20,
    gap: 32,
  },
  choiceHero: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'flex-start',
    gap: 18,
  },
  choiceTitle: {
    fontSize: 42,
    lineHeight: 46,
    fontWeight: '900',
    letterSpacing: -1.8,
  },
  choiceSub: {
    fontSize: 15,
    lineHeight: 22,
    maxWidth: 340,
  },
  choiceActions: {
    gap: 12,
  },
  primaryCta: {
    height: 54,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
    paddingHorizontal: 24,
  },
  primaryCtaText: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  secondaryCta: {
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  secondaryCtaText: {
    fontSize: 15,
    fontWeight: '700',
  },
  trustRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 6,
  },
  trustText: {
    fontSize: 12,
    fontWeight: '500',
  },
  fieldStage: {
    gap: 12,
    paddingBottom: 40,
  },
  stepTag: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  fieldTitle: {
    fontSize: 32,
    lineHeight: 36,
    fontWeight: '900',
    letterSpacing: -1.2,
  },
  fieldSub: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 14,
  },
  singleInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  atPrefix: {
    fontSize: 28,
    fontWeight: '800',
  },
  hugeInput: {
    fontSize: 26,
    fontWeight: '700',
    paddingVertical: 10,
    letterSpacing: -0.5,
  },
  inputRule: {
    height: 2,
    borderRadius: 999,
    marginBottom: 6,
  },
  helperText: {
    fontSize: 12,
    fontWeight: '500',
  },
  errorText: {
    fontSize: 13,
    fontWeight: '600',
  },
  checksGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 8,
  },
  checkItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    width: '46%',
  },
  checkDot: {
    width: 18,
    height: 18,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  matchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  bottomBar: {
    paddingHorizontal: 24,
    paddingBottom: 18,
    paddingTop: 8,
    maxWidth: 540,
    width: '100%',
    alignSelf: 'center',
    gap: 10,
  },
  skipBtn: {
    alignSelf: 'center',
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  skipText: {
    fontSize: 13,
    fontWeight: '700',
  },
  doneCircle: {
    width: 88,
    height: 88,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
});
