import { BlurTargetView } from 'expo-blur';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import {
  Ban,
  Bell,
  Camera,
  Check,
  ChevronRight,
  Copy,
  Database,
  Download,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  LogOut,
  MonitorSmartphone,
  Moon,
  PhoneCall,
  QrCode,
  Radar,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  X,
} from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { useAppUpdate } from '@/components/app-update-overlay';
import { BlurredOverlay } from '@/components/blurred-overlay';
import { ChatWallpaperSheet } from '@/components/chat-wallpaper-sheet';
import { GlassSurface } from '@/components/glass-surface';
import { ProfilePhotoViewer } from '@/components/profile-photo-viewer';
import { InviteMatrix } from '@/components/qr-matrix';
import { SignalDiagnosticsOverlay, SignalPill } from '@/components/signal-pill';
import { BottomTabInset, Brand, Fonts, Radii } from '@/constants/theme';
import { relayDb } from '@/db/database';
import { LOCK_TIMEOUT_OPTIONS, withAppLockSuppressed } from '@/lib/app-lock';
import {
  getBackgroundTaskStatus,
  registerBackgroundSyncTask,
  unregisterBackgroundSyncTask,
  type BackgroundTaskStatus,
} from '@/lib/background-tasks';
import { buildUserInviteLink } from '@/lib/deep-link';
import { formatBytes } from '@/lib/format';
import { hapticError, hapticSelection, hapticSuccess } from '@/lib/haptics';
import {
  getNotificationPermissionStatus,
  openNotificationSettings,
  requestNotificationPermission,
  sendTestPush,
} from '@/lib/push-notifications';
import {
  getRelayStorageUsage,
  sweepRelayCache,
  type RelayStorageUsage,
} from '@/lib/relay-folders';
import {
  SECURE_KEYS,
  getAutoSaveGallery,
  getBackgroundSyncEnabled,
  getRelayOnlyCalls,
  secureDelete,
  secureGet,
  secureSet,
  setAutoSaveGallery,
  setBackgroundSyncEnabled,
  setRelayOnlyCalls,
} from '@/lib/secure-storage';
import {
  DEFAULT_WALLPAPER,
  describeWallpaper,
  getGlobalWallpaper,
  setGlobalWallpaper,
} from '@/lib/wallpaper';
import { useAppLock } from '@/providers/app-lock-provider';
import { useRegisterTabBlurTarget } from '@/providers/blur-target-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { ChatWallpaperConfig, PrivacyLastSeen, ThemeMode } from '@/types/relay';

export default function SettingsScreen() {
  const relay = useRelay();
  const {
    user,
    users,
    devices,
    serverUrl,
    token,
    prefs,
    updatePrefs,
    updateProfile,
    uploadAvatar,
    removeAvatar,
    refreshDevices,
    revokeDevice,
    toggleBlockUser,
    logout,
    activePushTransport,
    syncPushRegistration,
  } = relay;
  const extendedRelay = relay as typeof relay & {
    jobMetrics?: {
      queuedCount: number;
      runningCount: number;
      failedCount: number;
      pausedReason: string | null;
    };
    retryAllFailedJobs?: () => Promise<void>;
    sweepCacheNow?: () => Promise<{ removedFiles: number; freedBytes: number }>;
  };
  const appLock = useAppLock();
  const { mode, resolved, palette, setMode } = useRelayTheme();
  const { currentVersion, checking: checkingUpdate, lastResult: updateResult, checkNow } =
    useAppUpdate();
  const blurTargetRef = useRegisterTabBlurTarget('settings');
  const insets = useSafeAreaInsets();

  const [profileOpen, setProfileOpen] = useState(false);
  const [signalOpen, setSignalOpen] = useState(false);
  const [editName, setEditName] = useState(user?.name ?? '');
  const [editAge, setEditAge] = useState(user?.age ? String(user.age) : '');
  const [editBio, setEditBio] = useState(user?.bio ?? '');
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [blocksOpen, setBlocksOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [stats, setStats] = useState({ messages: 0, conversations: 0, outbox: 0 });
  const jobMetrics = extendedRelay.jobMetrics ?? {
    queuedCount: stats.outbox,
    runningCount: 0,
    failedCount: 0,
    pausedReason: null,
  };
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [lockMessage, setLockMessage] = useState<string | null>(null);
  const [notifPermission, setNotifPermission] = useState<'granted' | 'denied' | 'undetermined' | 'unsupported'>('undetermined');
  const [pushEndpointOpen, setPushEndpointOpen] = useState(false);
  const [pushEndpointDraft, setPushEndpointDraft] = useState('');
  const [savedPushEndpoint, setSavedPushEndpoint] = useState<string | null>(null);
  const [pushStatusMsg, setPushStatusMsg] = useState<string | null>(null);
  const [testingPush, setTestingPush] = useState(false);
  const [savingEndpoint, setSavingEndpoint] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [photoViewerOpen, setPhotoViewerOpen] = useState(false);
  const [wallpaperOpen, setWallpaperOpen] = useState(false);
  const [globalWallpaper, setGlobalWallpaperState] =
    useState<ChatWallpaperConfig>(DEFAULT_WALLPAPER);
  const [storageUsage, setStorageUsage] = useState<RelayStorageUsage | null>(null);
  const [clearingTempCache, setClearingTempCache] = useState(false);
  const [storageStatusMsg, setStorageStatusMsg] = useState<string | null>(null);
  const [autoSaveGallery, setAutoSaveGalleryState] = useState(false);
  const [backgroundSync, setBackgroundSyncState] = useState(true);
  const [bgTaskStatus, setBgTaskStatus] = useState<BackgroundTaskStatus>('available');
  const [relayOnlyCalls, setRelayOnlyCallsState] = useState(false);
  const [retryingJobs, setRetryingJobs] = useState(false);
  const [taskStatusMsg, setTaskStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void relayDb.estimateStats().then((s) => {
      if (active) setStats(s);
    });
    void getGlobalWallpaper().then((w) => {
      if (active) setGlobalWallpaperState(w);
    });
    void getNotificationPermissionStatus().then((p) => {
      if (active) setNotifPermission(p);
    });
    void secureGet(SECURE_KEYS.pushEndpoint).then((val) => {
      if (!active) return;
      setSavedPushEndpoint(val);
      setPushEndpointDraft(val ?? '');
    });
    void getRelayStorageUsage()
      .then((u) => {
        if (active) setStorageUsage(u);
      })
      .catch(() => {});
    void getAutoSaveGallery().then((v) => {
      if (active) setAutoSaveGalleryState(v);
    });
    void getBackgroundSyncEnabled().then((v) => {
      if (active) setBackgroundSyncState(v);
    });
    void getBackgroundTaskStatus().then((st) => {
      if (active) setBgTaskStatus(st);
    });
    void getRelayOnlyCalls().then((v) => {
      if (active) setRelayOnlyCallsState(v);
    });
    return () => {
      active = false;
    };
  }, []);

  const handlePickAvatar = async (useCamera: boolean) => {
    setAvatarError(null);
    const perm = await withAppLockSuppressed(() =>
      useCamera
        ? ImagePicker.requestCameraPermissionsAsync()
        : ImagePicker.requestMediaLibraryPermissionsAsync()
    );
    if (!perm.granted) {
      setAvatarError(
        useCamera ? 'Allow camera access to take a photo.' : 'Allow photo access to choose a photo.'
      );
      return;
    }
    const result = await withAppLockSuppressed(() =>
      useCamera
        ? ImagePicker.launchCameraAsync({
            mediaTypes: ['images'],
            allowsEditing: true,
            aspect: [1, 1],
            quality: 0.85,
          })
        : ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsEditing: true,
            aspect: [1, 1],
            quality: 0.85,
          })
    );
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    setAvatarBusy(true);
    const uploaded = await uploadAvatar({
      uri: asset.uri,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
    });
    setAvatarBusy(false);
    if (!uploaded.ok) {
      hapticError();
      setAvatarError(uploaded.error);
      return;
    }
    hapticSuccess();
  };

  const handleRemoveAvatar = async () => {
    setAvatarError(null);
    setAvatarBusy(true);
    const res = await removeAvatar();
    setAvatarBusy(false);
    if (!res.ok) {
      hapticError();
      setAvatarError(res.error);
      return;
    }
    hapticSelection();
  };

  const handleToggleAppLock = async (nextValue: boolean) => {
    setLockMessage(null);
    if (nextValue) {
      const res = await appLock.enableLock();
      if (!res.ok) {
        hapticError();
        setLockMessage(res.message);
      }
      return;
    }
    const res = await appLock.disableLock();
    if (!res.ok) {
      hapticError();
      setLockMessage(res.message);
    }
  };

  const handleTogglePush = async (nextValue: boolean) => {
    setPushStatusMsg(null);
    if (nextValue) {
      const perm = await requestNotificationPermission();
      setNotifPermission(perm);
    }
    await updatePrefs({ pushNotificationsEnabled: nextValue });
    hapticSelection();
  };

  const handleSavePushEndpoint = async () => {
    const trimmed = pushEndpointDraft.trim();
    setSavingEndpoint(true);
    setPushStatusMsg(null);
    const res = await syncPushRegistration(trimmed || null);
    setSavingEndpoint(false);
    if (!res.ok) {
      hapticError();
      setPushStatusMsg(res.error);
      return;
    }
    if (trimmed) {
      await secureSet(SECURE_KEYS.pushEndpoint, trimmed);
      setSavedPushEndpoint(trimmed);
      setPushStatusMsg('Background push endpoint saved.');
    } else {
      await secureDelete(SECURE_KEYS.pushEndpoint);
      setSavedPushEndpoint(null);
      setPushStatusMsg('Switched back to built-in Relay alerts.');
    }
    hapticSuccess();
    setPushEndpointOpen(false);
  };

  const handleSendTestPush = async () => {
    if (!serverUrl || !token || testingPush) return;
    setTestingPush(true);
    setPushStatusMsg(null);
    const perm = await requestNotificationPermission();
    setNotifPermission(perm);
    const res = await sendTestPush(serverUrl, token);
    setTestingPush(false);
    if (!res.ok) {
      hapticError();
      setPushStatusMsg(res.error);
      return;
    }
    hapticSuccess();
    if (res.remoteAttempted > 0) {
      setPushStatusMsg(
        res.remoteSucceeded > 0
          ? `Sent to ${res.remoteSucceeded}/${res.remoteAttempted} background endpoint${res.remoteAttempted === 1 ? '' : 's'} and live app.`
          : 'Live alert sent, but background endpoint failed to respond.'
      );
    } else {
      setPushStatusMsg('Test notification sent via your Relay server.');
    }
  };

  const transportLabel =
    activePushTransport === 'unifiedpush'
      ? 'Background endpoint'
      : activePushTransport === 'fcm' || activePushTransport === 'apns'
        ? 'Direct push'
        : activePushTransport === 'expo'
          ? 'Relay push'
          : 'Built-in live alerts';

  const blockedUsers = users.filter((u) => u.isBlocked);
  const inviteCode = user?.username
    ? buildUserInviteLink(user.username)
    : buildUserInviteLink(user?.id ?? '', true);

  const themeOptions: { id: ThemeMode; label: string; Icon: typeof Sun }[] = [
    { id: 'system', label: `Device (${resolved})`, Icon: Smartphone },
    { id: 'light', label: 'Light', Icon: Sun },
    { id: 'dark', label: 'Dark', Icon: Moon },
  ];

  const handleSaveProfile = async () => {
    const parsedAge = editAge.trim() ? Number(editAge.trim()) : null;
    await updateProfile({
      name: editName.trim() || user?.name,
      age: parsedAge && parsedAge >= 13 && parsedAge <= 120 ? parsedAge : null,
      bio: editBio.trim() || null,
    });
    setProfileOpen(false);
  };

  const handleClearCache = async () => {
    await relayDb.clearAllData();
    setStats(await relayDb.estimateStats());
    if (Platform.OS === 'web') return;
    Alert.alert('Storage cleared', 'Saved messages on this device have been cleared.');
  };

  const handleClearTempCache = async () => {
    if (clearingTempCache) return;
    setClearingTempCache(true);
    setStorageStatusMsg(null);
    try {
      const res = extendedRelay.sweepCacheNow
        ? await extendedRelay.sweepCacheNow()
        : await sweepRelayCache({ maxAgeHours: 0 }).then((r) => ({
            removedFiles: r.deletedFiles,
            freedBytes: r.freedBytes,
          }));
      const usage = await getRelayStorageUsage().catch(() => null);
      if (usage) setStorageUsage(usage);
      hapticSuccess();
      setStorageStatusMsg(
        res.removedFiles > 0
          ? `Cleared ${res.removedFiles} temp file${res.removedFiles === 1 ? '' : 's'} (${formatBytes(res.freedBytes)}).`
          : 'Temporary cache is already clean.'
      );
    } catch {
      hapticError();
      setStorageStatusMsg('Could not clear temporary cache right now.');
    } finally {
      setClearingTempCache(false);
    }
  };

  const handleToggleAutoSaveGallery = async (next: boolean) => {
    setAutoSaveGalleryState(next);
    await setAutoSaveGallery(next);
    hapticSelection();
  };

  const handleToggleBackgroundSync = async (next: boolean) => {
    setTaskStatusMsg(null);
    setBackgroundSyncState(next);
    await setBackgroundSyncEnabled(next);
    hapticSelection();
    if (next) {
      const res = await registerBackgroundSyncTask();
      setBgTaskStatus(res.status);
      if (!res.registered) {
        setTaskStatusMsg(
          res.status === 'expo_go'
            ? 'Periodic background sync activates in full installed builds.'
            : res.status === 'web'
              ? 'Background sync is not available in the browser.'
              : 'Could not register OS background sync right now.'
        );
      }
    } else {
      await unregisterBackgroundSyncTask();
    }
  };

  const handleToggleRelayOnlyCalls = async (next: boolean) => {
    setRelayOnlyCallsState(next);
    await setRelayOnlyCalls(next);
    hapticSelection();
  };

  const handleRetryFailedJobs = async () => {
    if (!extendedRelay.retryAllFailedJobs || retryingJobs) return;
    setRetryingJobs(true);
    setTaskStatusMsg(null);
    try {
      await extendedRelay.retryAllFailedJobs();
      hapticSuccess();
      setTaskStatusMsg('Retrying failed tasks in the background.');
    } catch {
      hapticError();
      setTaskStatusMsg('Could not retry failed tasks right now.');
    } finally {
      setRetryingJobs(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    router.replace('/welcome');
  };

  const hasRealEmail = Boolean(
    user?.email &&
      !user.email.toLowerCase().endsWith('@username.relay.local') &&
      !user.email.toLowerCase().endsWith('@no-email.local')
  );

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <BlurTargetView ref={blurTargetRef} style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={{
          paddingTop: Math.max(insets.top + 14, 24),
          paddingHorizontal: 16,
          paddingBottom: BottomTabInset + 28,
          gap: 16,
        }}>
        <View style={styles.headerRow}>
          <Text style={[styles.title, { color: palette.text }]}>Settings</Text>
          <SignalPill blurTarget={blurTargetRef} onPress={() => setSignalOpen(true)} />
        </View>

        {/* Profile Card */}
        <Pressable
          onPress={() => {
            setEditName(user?.name ?? '');
            setEditAge(user?.age ? String(user.age) : '');
            setEditBio(user?.bio ?? '');
            setAvatarError(null);
            setProfileOpen(true);
          }}
          style={[styles.card, styles.profileCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <RelayAvatar
            name={user?.name}
            image={user?.image}
            seed={user?.id}
            size={58}
            online
            onPress={() => setPhotoViewerOpen(true)}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.profileName, { color: palette.text }]}>
              {user?.name || 'Relay user'}
            </Text>
            <Text style={[styles.profileMeta, { color: palette.accentText, fontFamily: Fonts.mono }]}>
              @{user?.username || user?.displayUsername || 'member'}
              {user?.age ? ` · Age ${user.age}` : ''}
            </Text>
            {hasRealEmail ? (
              <Text numberOfLines={1} style={[styles.cardSub, { color: palette.textMuted }]}>
                {user?.email}
              </Text>
            ) : null}
            {user?.bio ? (
              <Text numberOfLines={1} style={[styles.cardSub, { color: palette.textSecondary }]}>
                {user.bio}
              </Text>
            ) : null}
          </View>
          <Pressable
            onPress={() => setQrOpen(true)}
            hitSlop={8}
            style={[styles.qrBtn, { backgroundColor: palette.accentSoft }]}>
            <QrCode size={18} color={palette.accentText} />
          </Pressable>
        </Pressable>

        {/* APPEARANCE — Light / Dark / Device theme toggle */}
        <Text style={[styles.section, { color: palette.textMuted }]}>APPEARANCE</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 12 }]}>
          <View style={styles.cardHeader}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>Theme</Text>
            <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
              Default follows your device
            </Text>
          </View>
          <View style={[styles.themeGrid, { backgroundColor: palette.backgroundElement }]}>
            {themeOptions.map(({ id, label, Icon }) => {
              const active = mode === id;
              return (
                <Pressable
                  key={id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    hapticSelection();
                    setMode(id);
                  }}
                  style={[
                    styles.themeOption,
                    active ? { backgroundColor: Brand.lime } : null,
                  ]}>
                  <Icon
                    size={15}
                    color={active ? Brand.limeInk : palette.textSecondary}
                    strokeWidth={2.3}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.themeText,
                      {
                        color: active ? Brand.limeInk : palette.text,
                        fontWeight: active ? '800' : '600',
                      },
                    ]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Pressable
            onPress={() => setWallpaperOpen(true)}
            style={[styles.navRow, { paddingTop: 6 }]}>
            <View style={[styles.navLeft, { flex: 1 }]}>
              <ImageIcon size={18} color={palette.accentText} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: palette.text }]}>Chat wallpaper</Text>
                <Text numberOfLines={1} style={[styles.cardSub, { color: palette.textSecondary }]}>
                  {describeWallpaper(globalWallpaper)} · Stored on device
                </Text>
              </View>
            </View>
            <ChevronRight size={16} color={palette.textMuted} />
          </Pressable>
        </View>

        {/* SERVER & NETWORK */}
        <Text style={[styles.section, { color: palette.textMuted }]}>SERVER &amp; NETWORK</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 12 }]}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Private server</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary, fontFamily: Fonts.mono }]}>
                {serverUrl || 'Not connected'}
              </Text>
            </View>
            <Pressable
              onPress={() => router.push('/welcome?mode=server')}
              style={[styles.pillBtn, { backgroundColor: palette.backgroundElement, borderColor: palette.borderStrong }]}>
              <Radar size={14} color={palette.accentText} />
              <Text style={[styles.pillBtnText, { color: palette.text }]}>Scan / edit</Text>
            </Pressable>
          </View>
        </View>

        {/* PRIVACY */}
        <Text style={[styles.section, { color: palette.textMuted }]}>PRIVACY</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 14 }]}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Last seen</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Who can see when you were last active
              </Text>
            </View>
          </View>
          <View style={[styles.themeGrid, { backgroundColor: palette.backgroundElement }]}>
            {(['everyone', 'contacts', 'nobody'] as PrivacyLastSeen[]).map((opt) => {
              const active = (user?.privacyLastSeen ?? 'everyone') === opt;
              return (
                <Pressable
                  key={opt}
                  onPress={() => void updateProfile({ privacyLastSeen: opt })}
                  style={[styles.themeOption, active ? { backgroundColor: Brand.lime } : null]}>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: active ? '800' : '600',
                      color: active ? Brand.limeInk : palette.text,
                      textTransform: 'capitalize',
                    }}>
                    {opt}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Read receipts</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Send lime double-checks when reading messages
              </Text>
            </View>
            <Switch
              value={user?.privacyReadReceipts ?? true}
              onValueChange={(v) => void updateProfile({ privacyReadReceipts: v })}
              trackColor={{ true: Brand.lime }}
            />
          </View>

          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Typing indicators</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Show when you are typing in real time
              </Text>
            </View>
            <Switch
              value={user?.privacyTyping ?? true}
              onValueChange={(v) => void updateProfile({ privacyTyping: v })}
              trackColor={{ true: Brand.lime }}
            />
          </View>

          <Pressable
            onPress={() => setBlocksOpen(true)}
            style={styles.navRow}>
            <View style={styles.navLeft}>
              <Ban size={18} color={palette.textSecondary} />
              <Text style={[styles.cardTitle, { color: palette.text }]}>Blocked users</Text>
            </View>
            <View style={styles.navRight}>
              <Text style={[styles.cardSub, { color: palette.textMuted }]}>
                {blockedUsers.length}
              </Text>
              <ChevronRight size={16} color={palette.textMuted} />
            </View>
          </Pressable>
        </View>

        {/* SECURITY — Device Lockscreen App Lock */}
        <Text style={[styles.section, { color: palette.textMuted }]}>SECURITY</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 14 }]}>
          <View style={styles.switchRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <Lock size={15} color={palette.accentText} strokeWidth={2.4} />
                <Text style={[styles.cardTitle, { color: palette.text }]}>App lock</Text>
              </View>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                {appLock.security.label}
              </Text>
            </View>
            <Switch
              value={appLock.enabled}
              disabled={!appLock.security.supported}
              onValueChange={(v) => void handleToggleAppLock(v)}
              trackColor={{ true: Brand.lime }}
            />
          </View>

          {appLock.security.supported && !appLock.security.hasLockscreen ? (
            <View style={[styles.storageRow, { backgroundColor: palette.warningSoft }]}>
              <Text style={[styles.cardSub, { color: palette.textSecondary, flex: 1 }]}>
                Add a PIN, pattern, passcode, or biometric lock on your device to enable App lock.
              </Text>
              <Pressable
                onPress={() =>
                  void withAppLockSuppressed(() => Linking.openSettings().catch(() => {}))
                }
                hitSlop={8}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: palette.accentText }}>
                  Settings
                </Text>
              </Pressable>
            </View>
          ) : null}

          {lockMessage ? (
            <Text style={[styles.cardSub, { color: palette.danger }]}>{lockMessage}</Text>
          ) : null}

          {appLock.enabled ? (
            <>
              <View style={{ gap: 8 }}>
                <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                  Auto-lock after leaving Relay
                </Text>
                <View style={[styles.themeGrid, { backgroundColor: palette.backgroundElement }]}>
                  {LOCK_TIMEOUT_OPTIONS.map((opt) => {
                    const active = appLock.timeoutSec === opt.seconds;
                    return (
                      <Pressable
                        key={opt.seconds}
                        onPress={async () => {
                          setLockMessage(null);
                          const res = await appLock.updateTimeout(opt.seconds);
                          if (!res.ok) {
                            hapticError();
                            setLockMessage(res.message);
                          }
                        }}
                        style={[
                          styles.themeOption,
                          active ? { backgroundColor: Brand.lime } : null,
                        ]}>
                        <Text
                          numberOfLines={1}
                          style={{
                            fontSize: 11,
                            fontWeight: active ? '800' : '600',
                            color: active ? Brand.limeInk : palette.text,
                          }}>
                          {opt.shortLabel}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <Pressable
                onPress={() => appLock.lockNow()}
                style={[
                  styles.pillBtn,
                  {
                    backgroundColor: palette.backgroundElement,
                    borderColor: palette.borderStrong,
                    alignSelf: 'flex-start',
                  },
                ]}>
                <ShieldCheck size={14} color={palette.accentText} />
                <Text style={[styles.pillBtnText, { color: palette.text }]}>Lock now</Text>
              </Pressable>
            </>
          ) : null}
        </View>

        {/* NOTIFICATIONS & ACCESSIBILITY */}
        <Text style={[styles.section, { color: palette.textMuted }]}>NOTIFICATIONS &amp; ACCESSIBILITY</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 14 }]}>
          <View style={styles.switchRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Push notifications</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                {transportLabel} ·{' '}
                {notifPermission === 'granted'
                  ? 'Allowed'
                  : notifPermission === 'denied'
                    ? 'Blocked in OS settings'
                    : notifPermission === 'unsupported'
                      ? 'In-app only'
                      : 'Permission needed'}
              </Text>
            </View>
            <Switch
              value={prefs.pushNotificationsEnabled ?? true}
              onValueChange={(v) => void handleTogglePush(v)}
              trackColor={{ true: Brand.lime }}
            />
          </View>

          {notifPermission === 'denied' ? (
            <View style={[styles.storageRow, { backgroundColor: palette.warningSoft }]}>
              <Text style={[styles.cardSub, { color: palette.textSecondary, flex: 1 }]}>
                Allow notifications in device settings to see alerts in the tray.
              </Text>
              <Pressable
                onPress={() =>
                  void withAppLockSuppressed(() => Linking.openSettings().catch(() => {}))
                }
                hitSlop={8}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: palette.accentText }}>
                  Open
                </Text>
              </Pressable>
            </View>
          ) : null}

          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Quiet hours</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Silence alerts from {prefs.quietStart} to {prefs.quietEnd}
              </Text>
            </View>
            <Switch
              value={prefs.quietHoursEnabled}
              onValueChange={(v) => void updatePrefs({ quietHoursEnabled: v })}
              trackColor={{ true: Brand.lime }}
            />
          </View>

          <Pressable
            onPress={() => {
              setPushEndpointDraft(savedPushEndpoint ?? '');
              setPushEndpointOpen(true);
            }}
            style={styles.navRow}>
            <View style={[styles.navLeft, { flex: 1 }]}>
              <Bell size={18} color={palette.textSecondary} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: palette.text }]}>
                  Background push endpoint
                </Text>
                <Text numberOfLines={1} style={[styles.cardSub, { color: palette.textMuted }]}>
                  {savedPushEndpoint
                    ? savedPushEndpoint
                    : 'Optional self-hosted ntfy / UnifiedPush URL'}
                </Text>
              </View>
            </View>
            <ChevronRight size={16} color={palette.textMuted} />
          </Pressable>

          <View style={styles.rowBetween}>
            <Pressable
              disabled={testingPush}
              onPress={() => void handleSendTestPush()}
              style={[
                styles.pillBtn,
                {
                  backgroundColor: palette.backgroundElement,
                  borderColor: palette.borderStrong,
                  opacity: testingPush ? 0.7 : 1,
                },
              ]}>
              {testingPush ? (
                <ActivityIndicator size="small" color={palette.accentText} />
              ) : (
                <Send size={13} color={palette.accentText} />
              )}
              <Text style={[styles.pillBtnText, { color: palette.text }]}>
                Send test notification
              </Text>
            </Pressable>
          </View>

          {pushStatusMsg ? (
            <Text style={[styles.cardSub, { color: palette.accentText }]}>{pushStatusMsg}</Text>
          ) : null}

          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Haptic feedback</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Gentle vibration on taps, tabs, and actions
              </Text>
            </View>
            <Switch
              value={prefs.hapticsEnabled ?? true}
              onValueChange={(v) => {
                void updatePrefs({ hapticsEnabled: v });
                if (v && Platform.OS !== 'web') {
                  void Haptics.selectionAsync().catch(() => {});
                }
              }}
              trackColor={{ true: Brand.lime }}
            />
          </View>
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>In-app alerts</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Show blurred banner previews while connected
              </Text>
            </View>
            <Switch
              value={prefs.inAppAlerts}
              onValueChange={(v) => void updatePrefs({ inAppAlerts: v })}
              trackColor={{ true: Brand.lime }}
            />
          </View>
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Generic preview only</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Hide message body inside alerts &amp; push previews
              </Text>
            </View>
            <Switch
              value={prefs.genericPreviewOnly}
              onValueChange={(v) => void updatePrefs({ genericPreviewOnly: v })}
              trackColor={{ true: Brand.lime }}
            />
          </View>
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Link previews</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Show URL host cards in chat bubbles
              </Text>
            </View>
            <Switch
              value={prefs.linkPreviews}
              onValueChange={(v) => void updatePrefs({ linkPreviews: v })}
              trackColor={{ true: Brand.lime }}
            />
          </View>
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Reduced motion</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Minimize decorative animations across screens
              </Text>
            </View>
            <Switch
              value={prefs.reducedMotion}
              onValueChange={(v) => void updatePrefs({ reducedMotion: v })}
              trackColor={{ true: Brand.lime }}
            />
          </View>
        </View>

        {/* DEVICES & LOCAL STORAGE */}
        <Text style={[styles.section, { color: palette.textMuted }]}>DEVICES &amp; STORAGE</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 12 }]}>
          <Pressable
            onPress={() => {
              void refreshDevices();
              setDevicesOpen(true);
            }}
            style={styles.navRow}>
            <View style={styles.navLeft}>
              <MonitorSmartphone size={18} color={palette.textSecondary} />
              <Text style={[styles.cardTitle, { color: palette.text }]}>Linked devices</Text>
            </View>
            <View style={styles.navRight}>
              <Text style={[styles.cardSub, { color: palette.textMuted }]}>{devices.length}</Text>
              <ChevronRight size={16} color={palette.textMuted} />
            </View>
          </Pressable>

          <View style={[styles.storageRow, { backgroundColor: palette.backgroundElement }]}>
            <Database size={16} color={palette.accentText} />
            <Text style={[styles.cardSub, { color: palette.textSecondary, flex: 1 }]}>
              On this device: {stats.conversations} chats · {stats.messages} messages · {stats.outbox} waiting to send
            </Text>
            <Pressable onPress={() => void handleClearCache()} hitSlop={8}>
              <Trash2 size={16} color={palette.danger} />
            </Pressable>
          </View>
        </View>

        {/* STORAGE & FOLDERS */}
        <Text style={[styles.section, { color: palette.textMuted }]}>STORAGE &amp; FOLDERS</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 12 }]}>
          <View style={styles.rowBetween}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <FolderOpen size={17} color={palette.accentText} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: palette.text }]}>Relay media folders</Text>
                <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                  {storageUsage
                    ? `${formatBytes(storageUsage.totalBytes)} across ${storageUsage.filesCount} file${storageUsage.filesCount === 1 ? '' : 's'}`
                    : 'Calculating folder usage…'}
                </Text>
              </View>
            </View>
            <Pressable
              disabled={clearingTempCache}
              onPress={() => void handleClearTempCache()}
              style={[
                styles.pillBtn,
                {
                  backgroundColor: palette.backgroundElement,
                  borderColor: palette.borderStrong,
                  opacity: clearingTempCache ? 0.7 : 1,
                },
              ]}>
              {clearingTempCache ? (
                <ActivityIndicator size="small" color={palette.accentText} />
              ) : (
                <Trash2 size={13} color={palette.danger} />
              )}
              <Text style={[styles.pillBtnText, { color: palette.text }]}>Clear temp cache</Text>
            </Pressable>
          </View>

          {storageUsage ? (
            <View style={styles.usageGrid}>
              {[
                { label: 'Images', bytes: storageUsage.folders.images },
                { label: 'Video', bytes: storageUsage.folders.video },
                { label: 'Audio', bytes: storageUsage.folders.audio },
                { label: 'Voice notes', bytes: storageUsage.folders.voiceNotes },
                { label: 'Documents', bytes: storageUsage.folders.documents },
                { label: 'Cache', bytes: storageUsage.folders.sharedCache },
              ].map((item) => (
                <View
                  key={item.label}
                  style={[styles.usageCell, { backgroundColor: palette.backgroundElement }]}>
                  <Text style={[styles.cardSub, { color: palette.textMuted }]}>{item.label}</Text>
                  <Text style={[styles.usageValue, { color: palette.text }]}>
                    {formatBytes(item.bytes)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {storageStatusMsg ? (
            <Text style={[styles.cardSub, { color: palette.accentText }]}>{storageStatusMsg}</Text>
          ) : null}

          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>
                Auto-save media to gallery
              </Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Export downloaded photos and videos to your device gallery
              </Text>
            </View>
            <Switch
              value={autoSaveGallery}
              onValueChange={(v) => void handleToggleAutoSaveGallery(v)}
              trackColor={{ true: Brand.lime }}
            />
          </View>
        </View>

        {/* BACKGROUND & TASKS */}
        <Text style={[styles.section, { color: palette.textMuted }]}>BACKGROUND &amp; TASKS</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 14 }]}>
          <View style={styles.switchRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Background sync</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                {bgTaskStatus === 'available'
                  ? 'Periodic catch-up and cleanup while closed'
                  : bgTaskStatus === 'expo_go'
                    ? 'Active in full installed app builds'
                    : bgTaskStatus === 'restricted'
                      ? 'Restricted by device battery settings'
                      : bgTaskStatus === 'web'
                        ? 'Unavailable in browser tabs'
                        : 'Runs on app open and reconnect'}
              </Text>
            </View>
            <Switch
              value={backgroundSync}
              onValueChange={(v) => void handleToggleBackgroundSync(v)}
              trackColor={{ true: Brand.lime }}
            />
          </View>

          <View style={[styles.storageRow, { backgroundColor: palette.backgroundElement }]}>
            <RefreshCw size={15} color={palette.accentText} />
            <Text style={[styles.cardSub, { color: palette.textSecondary, flex: 1 }]}>
              Queue: {jobMetrics.queuedCount} waiting · {jobMetrics.runningCount} active ·{' '}
              {jobMetrics.failedCount} failed
              {jobMetrics.pausedReason ? ` (${jobMetrics.pausedReason})` : ''}
            </Text>
            {jobMetrics.failedCount > 0 ? (
              <Pressable
                disabled={retryingJobs}
                onPress={() => void handleRetryFailedJobs()}
                style={[
                  styles.pillBtn,
                  {
                    backgroundColor: Brand.lime,
                    borderColor: Brand.lime,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    opacity: retryingJobs ? 0.7 : 1,
                  },
                ]}>
                <RotateCcw size={12} color={Brand.limeInk} />
                <Text style={[styles.pillBtnText, { color: Brand.limeInk, fontSize: 11 }]}>
                  Retry failed
                </Text>
              </Pressable>
            ) : null}
          </View>

          {taskStatusMsg ? (
            <Text style={[styles.cardSub, { color: palette.accentText }]}>{taskStatusMsg}</Text>
          ) : null}

          <Pressable
            onPress={() => {
              void openNotificationSettings({ fullScreenIntent: true });
            }}
            style={styles.navRow}>
            <View style={[styles.navLeft, { flex: 1 }]}>
              <PhoneCall size={18} color={palette.textSecondary} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: palette.text }]}>
                  Call full-screen alerts
                </Text>
                <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                  Allow incoming calls to appear over the lock screen
                </Text>
              </View>
            </View>
            <ChevronRight size={16} color={palette.textMuted} />
          </Pressable>

          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>
                Relay calls through server
              </Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Hide your direct IP address on calls (uses TURN relay)
              </Text>
            </View>
            <Switch
              value={relayOnlyCalls}
              onValueChange={(v) => void handleToggleRelayOnlyCalls(v)}
              trackColor={{ true: Brand.lime }}
            />
          </View>
        </View>

        {/* APP UPDATES */}
        <Text style={[styles.section, { color: palette.textMuted }]}>APP UPDATES</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 14 }]}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>
                Version {currentVersion}
              </Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                {checkingUpdate
                  ? 'Checking for updates…'
                  : updateResult?.status === 'update-available'
                    ? `New version ${updateResult.tagName} available`
                    : updateResult?.status === 'up-to-date'
                      ? 'You are on the latest version'
                      : updateResult?.status === 'no-releases'
                        ? 'No published releases yet'
                        : updateResult?.status === 'error'
                          ? updateResult.message
                          : 'Checks public releases for new versions'}
              </Text>
            </View>
            <Pressable
              disabled={checkingUpdate}
              onPress={() => {
                hapticSelection();
                void checkNow({ openOverlay: true });
              }}
              style={[
                styles.pillBtn,
                {
                  backgroundColor:
                    updateResult?.status === 'update-available'
                      ? Brand.lime
                      : palette.backgroundElement,
                  borderColor:
                    updateResult?.status === 'update-available'
                      ? Brand.lime
                      : palette.borderStrong,
                  opacity: checkingUpdate ? 0.7 : 1,
                },
              ]}>
              {checkingUpdate ? (
                <ActivityIndicator size="small" color={palette.accentText} />
              ) : updateResult?.status === 'update-available' ? (
                <Download size={14} color={Brand.limeInk} strokeWidth={2.4} />
              ) : (
                <RefreshCw size={14} color={palette.accentText} />
              )}
              <Text
                style={[
                  styles.pillBtnText,
                  {
                    color:
                      updateResult?.status === 'update-available'
                        ? Brand.limeInk
                        : palette.text,
                  },
                ]}>
                {updateResult?.status === 'update-available' ? 'Update' : 'Check'}
              </Text>
            </Pressable>
          </View>
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Check automatically</Text>
              <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                Prompt before downloading or installing updates
              </Text>
            </View>
            <Switch
              value={prefs.autoCheckUpdates ?? true}
              onValueChange={(v) => void updatePrefs({ autoCheckUpdates: v })}
              trackColor={{ true: Brand.lime }}
            />
          </View>
        </View>

        {/* Honest Privacy Notice */}
        <View
          style={[
            styles.noticeCard,
            { backgroundColor: palette.warningSoft, borderColor: palette.warning },
          ]}>
          <ShieldAlert size={18} color={palette.warning} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>
              Security &amp; transport
            </Text>
            <Text style={[styles.cardSub, { color: palette.textSecondary, lineHeight: 18 }]}>
              Encrypted in transit over HTTPS/WSS. End-to-end encryption is planned — avoid
              sharing sensitive secrets until it is enabled.
            </Text>
          </View>
        </View>

        <Pressable
          onPress={() => void handleSignOut()}
          style={[
            styles.signOutBtn,
            { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder },
          ]}>
          <LogOut size={17} color={palette.danger} />
          <Text style={[styles.signOutText, { color: palette.danger }]}>Sign out</Text>
        </Pressable>
      </ScrollView>
      </BlurTargetView>

      {/* Edit Profile Overlay */}
      <BlurredOverlay
        visible={profileOpen}
        onClose={() => setProfileOpen(false)}
        blurTarget={blurTargetRef}>
        <GlassSurface
          variant="deep"
          borderRadius={26}
          blurTarget={blurTargetRef}
          contentStyle={styles.sheet}>
          <View style={styles.rowBetween}>
            <Text style={[styles.sheetTitle, { color: palette.text }]}>Edit profile</Text>
            <Pressable onPress={() => setProfileOpen(false)}>
              <X size={18} color={palette.textSecondary} />
            </Pressable>
          </View>

          <View style={styles.avatarEditSection}>
            <RelayAvatar
              name={user?.name}
              image={user?.image}
              seed={user?.id}
              size={78}
              onPress={() => setPhotoViewerOpen(true)}
            />
            <View style={{ flex: 1, gap: 8 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Pressable
                  disabled={avatarBusy}
                  onPress={() => void handlePickAvatar(false)}
                  style={[
                    styles.pillBtn,
                    {
                      backgroundColor: Brand.lime,
                      borderColor: Brand.lime,
                      opacity: avatarBusy ? 0.65 : 1,
                    },
                  ]}>
                  {avatarBusy ? (
                    <ActivityIndicator size="small" color={Brand.limeInk} />
                  ) : (
                    <ImageIcon size={13} color={Brand.limeInk} />
                  )}
                  <Text style={[styles.pillBtnText, { color: Brand.limeInk }]}>
                    {user?.image ? 'Change' : 'Add photo'}
                  </Text>
                </Pressable>
                {Platform.OS !== 'web' ? (
                  <Pressable
                    disabled={avatarBusy}
                    onPress={() => void handlePickAvatar(true)}
                    style={[
                      styles.pillBtn,
                      {
                        backgroundColor: palette.backgroundElement,
                        borderColor: palette.borderStrong,
                        opacity: avatarBusy ? 0.65 : 1,
                      },
                    ]}>
                    <Camera size={13} color={palette.text} />
                    <Text style={[styles.pillBtnText, { color: palette.text }]}>Camera</Text>
                  </Pressable>
                ) : null}
                {user?.image ? (
                  <Pressable
                    disabled={avatarBusy}
                    onPress={() => void handleRemoveAvatar()}
                    style={[
                      styles.pillBtn,
                      {
                        backgroundColor: palette.dangerSoft,
                        borderColor: palette.dangerBorder,
                        opacity: avatarBusy ? 0.65 : 1,
                      },
                    ]}>
                    <Trash2 size={13} color={palette.danger} />
                    <Text style={[styles.pillBtnText, { color: palette.danger }]}>Remove</Text>
                  </Pressable>
                ) : null}
              </View>
              <Text style={[styles.cardSub, { color: palette.textMuted }]}>
                Saved securely on your server
              </Text>
            </View>
          </View>
          {avatarError ? (
            <Text style={[styles.cardSub, { color: palette.danger }]}>{avatarError}</Text>
          ) : null}

          <TextInput
            value={editName}
            onChangeText={setEditName}
            placeholder="Full name"
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { color: palette.text, backgroundColor: palette.input, borderColor: palette.borderStrong }]}
          />
          <TextInput
            value={editAge}
            onChangeText={(t) => setEditAge(t.replace(/[^0-9]/g, '').slice(0, 3))}
            placeholder="Age"
            keyboardType="number-pad"
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { color: palette.text, backgroundColor: palette.input, borderColor: palette.borderStrong }]}
          />
          <TextInput
            value={editBio}
            onChangeText={setEditBio}
            placeholder="Bio"
            multiline
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { color: palette.text, backgroundColor: palette.input, borderColor: palette.borderStrong, minHeight: 72 }]}
          />
          <Pressable onPress={() => void handleSaveProfile()} style={[styles.saveBtn, { backgroundColor: Brand.lime }]}>
            <Text style={[styles.saveBtnText, { color: Brand.limeInk }]}>Save changes</Text>
          </Pressable>
        </GlassSurface>
      </BlurredOverlay>

      {/* Invite QR Overlay */}
      <BlurredOverlay
        visible={qrOpen}
        onClose={() => setQrOpen(false)}
        blurTarget={blurTargetRef}>
        <GlassSurface
          variant="deep"
          borderRadius={28}
          blurTarget={blurTargetRef}
          contentStyle={[styles.sheet, { alignItems: 'center' }]}>
          <View style={[styles.rowBetween, { width: '100%' }]}>
            <Text style={[styles.sheetTitle, { color: palette.text }]}>Share invite</Text>
            <Pressable onPress={() => setQrOpen(false)}>
              <X size={18} color={palette.textSecondary} />
            </Pressable>
          </View>
          <InviteMatrix value={inviteCode} size={184} />
          <Text style={[styles.cardSub, { color: palette.textSecondary, fontFamily: Fonts.mono }]}>
            @{user?.username || user?.id}
          </Text>
          <Pressable
            onPress={async () => {
              await Clipboard.setStringAsync(inviteCode);
              setCopiedInvite(true);
              setTimeout(() => setCopiedInvite(false), 1500);
            }}
            style={[styles.saveBtn, { backgroundColor: Brand.lime, width: '100%' }]}>
            {copiedInvite ? (
              <Check size={16} color={Brand.limeInk} />
            ) : (
              <Copy size={16} color={Brand.limeInk} />
            )}
            <Text style={[styles.saveBtnText, { color: Brand.limeInk }]}>
              {copiedInvite ? 'Copied' : 'Copy invite link'}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void withAppLockSuppressed(() =>
                Share.share({
                  message: `Message me on Relay: ${inviteCode}`,
                }).catch(() => {})
              );
            }}
            style={[
              styles.saveBtn,
              {
                backgroundColor: palette.backgroundElement,
                borderColor: palette.borderStrong,
                borderWidth: StyleSheet.hairlineWidth,
                width: '100%',
                marginTop: 0,
              },
            ]}>
            <Share2 size={16} color={palette.text} />
            <Text style={[styles.saveBtnText, { color: palette.text }]}>Share link</Text>
          </Pressable>
        </GlassSurface>
      </BlurredOverlay>

      {/* Linked Devices Overlay */}
      <BlurredOverlay
        visible={devicesOpen}
        onClose={() => setDevicesOpen(false)}
        blurTarget={blurTargetRef}>
        <GlassSurface
          variant="deep"
          borderRadius={26}
          blurTarget={blurTargetRef}
          contentStyle={styles.sheet}>
          <View style={styles.rowBetween}>
            <Text style={[styles.sheetTitle, { color: palette.text }]}>Linked devices</Text>
            <Pressable onPress={() => setDevicesOpen(false)}>
              <X size={18} color={palette.textSecondary} />
            </Pressable>
          </View>
          {devices.map((d) => (
            <View key={d.id} style={[styles.deviceRow, { backgroundColor: palette.backgroundElement }]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text numberOfLines={1} style={[styles.cardTitle, { color: palette.text }]}>
                  {d.isCurrent ? 'This device' : d.userAgent || 'Relay client'}
                </Text>
                <Text style={[styles.cardSub, { color: palette.textMuted, fontFamily: Fonts.mono }]}>
                  {d.ipAddress || 'Private network'}
                </Text>
              </View>
              <Pressable onPress={() => void revokeDevice(d.id)}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: palette.danger }}>
                  {d.isCurrent ? 'Sign out' : 'Revoke'}
                </Text>
              </Pressable>
            </View>
          ))}
          {devices.length === 0 ? (
            <Text style={[styles.cardSub, { color: palette.textSecondary }]}>No active sessions found.</Text>
          ) : null}
        </GlassSurface>
      </BlurredOverlay>

      {/* Blocked Users Overlay */}
      <BlurredOverlay
        visible={blocksOpen}
        onClose={() => setBlocksOpen(false)}
        blurTarget={blurTargetRef}>
        <GlassSurface
          variant="deep"
          borderRadius={26}
          blurTarget={blurTargetRef}
          contentStyle={styles.sheet}>
          <View style={styles.rowBetween}>
            <Text style={[styles.sheetTitle, { color: palette.text }]}>Blocked users</Text>
            <Pressable onPress={() => setBlocksOpen(false)}>
              <X size={18} color={palette.textSecondary} />
            </Pressable>
          </View>
          {blockedUsers.map((u) => (
            <View key={u.id} style={[styles.deviceRow, { backgroundColor: palette.backgroundElement }]}>
              <Text style={[styles.cardTitle, { color: palette.text, flex: 1 }]}>
                {u.name}
              </Text>
              <Pressable onPress={() => void toggleBlockUser(u.id, false)}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: palette.accentText }}>
                  Unblock
                </Text>
              </Pressable>
            </View>
          ))}
          {blockedUsers.length === 0 ? (
            <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
              No users are blocked.
            </Text>
          ) : null}
        </GlassSurface>
      </BlurredOverlay>

      {/* Optional Background Push Endpoint Overlay */}
      <BlurredOverlay
        visible={pushEndpointOpen}
        onClose={() => setPushEndpointOpen(false)}
        blurTarget={blurTargetRef}>
        <GlassSurface
          variant="deep"
          borderRadius={26}
          blurTarget={blurTargetRef}
          contentStyle={styles.sheet}>
          <View style={styles.rowBetween}>
            <Text style={[styles.sheetTitle, { color: palette.text }]}>Background push URL</Text>
            <Pressable onPress={() => setPushEndpointOpen(false)}>
              <X size={18} color={palette.textSecondary} />
            </Pressable>
          </View>
          <Text style={[styles.cardSub, { color: palette.textSecondary, lineHeight: 18 }]}>
            Receive alerts even when Relay is completely closed by pasting a self-hosted ntfy or
            UnifiedPush topic URL. Leave blank to use built-in Relay alerts only.
          </Text>
          <TextInput
            value={pushEndpointDraft}
            onChangeText={setPushEndpointDraft}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="https://ntfy.example.com/relay-private-topic"
            placeholderTextColor={palette.textMuted}
            style={[
              styles.input,
              {
                color: palette.text,
                backgroundColor: palette.input,
                borderColor: palette.borderStrong,
                fontFamily: Fonts.mono,
              },
            ]}
          />
          <Pressable
            disabled={savingEndpoint}
            onPress={() => void handleSavePushEndpoint()}
            style={[styles.saveBtn, { backgroundColor: Brand.lime, opacity: savingEndpoint ? 0.7 : 1 }]}>
            {savingEndpoint ? (
              <ActivityIndicator size="small" color={Brand.limeInk} />
            ) : (
              <Text style={[styles.saveBtnText, { color: Brand.limeInk }]}>Save endpoint</Text>
            )}
          </Pressable>
        </GlassSurface>
      </BlurredOverlay>

      <SignalDiagnosticsOverlay
        visible={signalOpen}
        onClose={() => setSignalOpen(false)}
        blurTarget={blurTargetRef}
      />

      <ChatWallpaperSheet
        visible={wallpaperOpen}
        onClose={() => setWallpaperOpen(false)}
        scopeKey="global"
        scopeLabel="All chats"
        initialConfig={globalWallpaper}
        onSave={async (cfg) => {
          await setGlobalWallpaper(cfg);
          setGlobalWallpaperState(cfg);
        }}
        blurTarget={blurTargetRef}
      />

      <ProfilePhotoViewer
        visible={photoViewerOpen}
        name={user?.name}
        subtitle={user?.username ? `@${user.username}` : null}
        image={user?.image}
        seed={user?.id}
        onClose={() => setPhotoViewerOpen(false)}
      />

      {/* Unused icon import safeguard */}
      <View style={{ display: 'none' }}>
        <Bell size={1} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: 30,
    fontWeight: '900',
    letterSpacing: -1,
  },
  section: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
    marginTop: 4,
  },
  card: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
  },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  avatarEditSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 4,
  },
  profileName: {
    fontSize: 17,
    fontWeight: '800',
  },
  profileMeta: {
    fontSize: 12,
    fontWeight: '700',
  },
  qrBtn: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardHeader: {
    gap: 2,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '800',
  },
  cardSub: {
    fontSize: 12,
  },
  themeGrid: {
    flexDirection: 'row',
    borderRadius: Radii.pill,
    padding: 4,
    gap: 4,
  },
  themeOption: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 9,
    paddingHorizontal: 6,
    borderRadius: Radii.pill,
  },
  themeText: {
    fontSize: 11,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  pillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  pillBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  navLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  navRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  storageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 16,
  },
  usageGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  usageCell: {
    width: '31%',
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
  },
  usageValue: {
    fontSize: 12,
    fontWeight: '800',
  },
  noticeCard: {
    flexDirection: 'row',
    gap: 10,
    padding: 14,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  signOutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  signOutText: {
    fontSize: 14,
    fontWeight: '800',
  },
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  sheetWrap: {
    width: '100%',
    maxWidth: 380,
  },
  sheet: {
    padding: 20,
    gap: 12,
  },
  sheetTitle: {
    fontSize: 18,
    fontWeight: '800',
  },
  input: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 14,
  },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderRadius: Radii.pill,
    paddingVertical: 13,
    marginTop: 4,
  },
  saveBtnText: {
    fontSize: 14,
    fontWeight: '800',
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 16,
  },
});
