import { BlurTargetView } from 'expo-blur';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import {
  Ban,
  Bell,
  Check,
  ChevronRight,
  Copy,
  Database,
  Download,
  LogOut,
  MonitorSmartphone,
  Moon,
  QrCode,
  Radar,
  RefreshCw,
  Share2,
  ShieldAlert,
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
import { GlassSurface } from '@/components/glass-surface';
import { InviteMatrix } from '@/components/qr-matrix';
import { SignalDiagnosticsOverlay, SignalPill } from '@/components/signal-pill';
import { BottomTabInset, Brand, Fonts, Radii } from '@/constants/theme';
import { relayDb } from '@/db/database';
import { buildUserInviteLink } from '@/lib/deep-link';
import { hapticSelection } from '@/lib/haptics';
import { useRegisterTabBlurTarget } from '@/providers/blur-target-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { PrivacyLastSeen, ThemeMode } from '@/types/relay';

export default function SettingsScreen() {
  const {
    user,
    users,
    devices,
    serverUrl,
    prefs,
    updatePrefs,
    updateProfile,
    refreshDevices,
    revokeDevice,
    toggleBlockUser,
    logout,
  } = useRelay();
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
  const [copiedInvite, setCopiedInvite] = useState(false);

  useEffect(() => {
    void relayDb.estimateStats().then(setStats);
  }, []);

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
            setProfileOpen(true);
          }}
          style={[styles.card, styles.profileCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <RelayAvatar name={user?.name} image={user?.image} seed={user?.id} size={58} online />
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

        {/* NOTIFICATIONS & ACCESSIBILITY */}
        <Text style={[styles.section, { color: palette.textMuted }]}>NOTIFICATIONS &amp; ACCESSIBILITY</Text>
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, gap: 14 }]}>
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
              Privacy notice (preview)
            </Text>
            <Text style={[styles.cardSub, { color: palette.textSecondary, lineHeight: 18 }]}>
              Messages stay on your own private server. Full end-to-end lock and locked device
              storage are planned for a future update — avoid sharing sensitive secrets for now.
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
              void Share.share({
                message: `Message me on Relay: ${inviteCode}`,
              }).catch(() => {});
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

      <SignalDiagnosticsOverlay
        visible={signalOpen}
        onClose={() => setSignalOpen(false)}
        blurTarget={blurTargetRef}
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
