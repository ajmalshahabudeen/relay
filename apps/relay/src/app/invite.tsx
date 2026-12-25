import { BlurTargetView } from 'expo-blur';
import { router, useLocalSearchParams } from 'expo-router';
import {
  AlertCircle,
  Ban,
  Bookmark,
  CheckCircle2,
  Hash,
  MessageCircle,
  Server,
  UserCheck,
  Users,
  X,
} from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { GlassSurface } from '@/components/glass-surface';
import { RelayWatermark } from '@/components/relay-logo';
import { Brand, Fonts, Radii } from '@/constants/theme';
import {
  normalizeServerHint,
  setPendingDeepLink,
} from '@/lib/deep-link';
import { hapticError, hapticSelection, hapticSuccess } from '@/lib/haptics';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

export default function InviteScreen() {
  const params = useLocalSearchParams<{
    type?: string;
    code?: string;
    username?: string;
    id?: string;
    server?: string;
  }>();

  const {
    user,
    users,
    conversations,
    onlineUserIds,
    serverUrl,
    setServerUrl,
    refreshUsers,
    createConversation,
    toggleBlockUser,
  } = useRelay();
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);

  const serverHint = normalizeServerHint(params.server);
  const serverMismatch = Boolean(
    serverHint && serverUrl && serverHint.toLowerCase() !== serverUrl.toLowerCase()
  );

  const code = params.code ? String(params.code).trim().toUpperCase() : '';
  const username = params.username
    ? String(params.username).trim().replace(/^@/, '').toLowerCase()
    : '';
  const userId = params.id ? String(params.id).trim() : '';

  const inviteKind: 'group' | 'user' | 'userId' | 'invalid' =
    params.type === 'group' || (!params.type && code)
      ? code
        ? 'group'
        : 'invalid'
      : params.type === 'user' || (!params.type && username)
        ? username
          ? 'user'
          : 'invalid'
        : params.type === 'userId' || (!params.type && userId)
          ? userId
            ? 'userId'
            : 'invalid'
          : 'invalid';

  const [checking, setChecking] = useState(inviteKind === 'user' || inviteKind === 'userId');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existingGroup = useMemo(() => {
    if (inviteKind !== 'group' || !code) return null;
    return (
      conversations.find(
        (c) => c.kind === 'group' && (c.inviteCode ?? '').toUpperCase() === code
      ) ?? null
    );
  }, [code, conversations, inviteKind]);

  const targetUser = useMemo(() => {
    if (inviteKind === 'user' && username) {
      return (
        users.find((u) => (u.username ?? u.displayUsername ?? '').toLowerCase() === username) ??
        null
      );
    }
    if (inviteKind === 'userId' && userId) {
      return users.find((u) => u.id === userId) ?? null;
    }
    return null;
  }, [inviteKind, userId, username, users]);

  const isSelfInvite = Boolean(
    user &&
      ((inviteKind === 'user' &&
        (user.username ?? user.displayUsername ?? '').toLowerCase() === username) ||
        (inviteKind === 'userId' && user.id === userId) ||
        targetUser?.id === user.id)
  );

  // Refresh contacts once if the invited person isn't in our local list yet.
  const refreshedRef = useRef(false);
  useEffect(() => {
    if (inviteKind !== 'user' && inviteKind !== 'userId') {
      setChecking(false);
      return;
    }
    if (targetUser || isSelfInvite || refreshedRef.current) {
      setChecking(false);
      return;
    }
    refreshedRef.current = true;
    setChecking(true);
    void refreshUsers().finally(() => setChecking(false));
  }, [inviteKind, isSelfInvite, refreshUsers, targetUser]);

  const handleClose = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/chats');
    }
  };

  const handleSwitchServer = async () => {
    if (!serverHint) return;
    hapticSelection();
    setPendingDeepLink({
      pathname: '/invite',
      params: {
        ...(params.type ? { type: String(params.type) } : {}),
        ...(code ? { code } : {}),
        ...(username ? { username } : {}),
        ...(userId ? { id: userId } : {}),
      },
    });
    await setServerUrl(serverHint);
    router.replace('/welcome');
  };

  const handleJoinGroup = async () => {
    if (existingGroup) {
      hapticSelection();
      router.replace({ pathname: '/chat/[id]', params: { id: existingGroup.id } });
      return;
    }
    setBusy(true);
    setError(null);
    const res = await createConversation({ kind: 'group', inviteCode: code });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      hapticError();
      return;
    }
    hapticSuccess();
    router.replace({ pathname: '/chat/[id]', params: { id: res.conversationId } });
  };

  const handleStartChat = async () => {
    if (!targetUser) return;
    setBusy(true);
    setError(null);
    const res = await createConversation({ kind: 'direct', peerUserId: targetUser.id });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      hapticError();
      return;
    }
    hapticSuccess();
    router.replace({ pathname: '/chat/[id]', params: { id: res.conversationId } });
  };

  const handleOpenSelf = async () => {
    setBusy(true);
    setError(null);
    const res = await createConversation({ kind: 'self' });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    router.replace({ pathname: '/chat/[id]', params: { id: res.conversationId } });
  };

  const isTargetOnline = targetUser ? onlineUserIds.includes(targetUser.id) : false;

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <BlurTargetView ref={blurTargetRef} style={StyleSheet.absoluteFill}>
        <RelayWatermark />
      </BlurTargetView>

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          {
            paddingTop: Math.max(insets.top + 14, 24),
            paddingBottom: Math.max(insets.bottom + 28, 36),
          },
        ]}>
        {/* Plain background-free header */}
        <View style={styles.header}>
          <Text style={[styles.headerTitle, { color: palette.text }]}>Invite</Text>
          <Pressable
            onPress={handleClose}
            hitSlop={10}
            accessibilityLabel="Close invite"
            style={({ pressed }) => [styles.closeBtn, { opacity: pressed ? 0.6 : 1 }]}>
            <X size={22} color={palette.text} strokeWidth={2.2} />
          </Pressable>
        </View>

        <View style={styles.centerWrap}>
          {serverMismatch && serverHint ? (
            <View
              style={[
                styles.noticeBanner,
                { backgroundColor: palette.warningSoft, borderColor: palette.warning },
              ]}>
              <Server size={18} color={palette.warning} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={[styles.noticeTitle, { color: palette.text }]}>
                  Different server in link
                </Text>
                <Text style={[styles.noticeBody, { color: palette.textSecondary }]}>
                  This link references {serverHint}. You are currently connected to {serverUrl}.
                </Text>
                <Pressable onPress={() => void handleSwitchServer()} style={styles.inlineLinkBtn}>
                  <Text style={[styles.inlineLinkText, { color: palette.accentText }]}>
                    Switch to this server
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          <GlassSurface
            variant="deep"
            borderRadius={28}
            blurTarget={blurTargetRef}
            contentStyle={styles.card}>
            {inviteKind === 'group' ? (
              <>
                <View style={[styles.iconBadge, { backgroundColor: palette.accentSoft }]}>
                  {existingGroup ? (
                    <CheckCircle2 size={30} color={palette.accentText} strokeWidth={2.2} />
                  ) : (
                    <Users size={30} color={palette.accentText} strokeWidth={2.2} />
                  )}
                </View>

                <Text style={[styles.cardTitle, { color: palette.text }]}>
                  {existingGroup ? existingGroup.title || 'Group chat' : 'Group invite'}
                </Text>
                <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                  {existingGroup
                    ? `You're already a member (${existingGroup.members.length} members).`
                    : 'Join this private group on your Relay server.'}
                </Text>

                <View
                  style={[
                    styles.codePill,
                    { backgroundColor: palette.backgroundElement, borderColor: palette.borderStrong },
                  ]}>
                  <Hash size={15} color={palette.accentText} />
                  <Text
                    style={[
                      styles.codeText,
                      { color: palette.text, fontFamily: Fonts.mono },
                    ]}>
                    {code}
                  </Text>
                </View>

                {error ? (
                  <Text style={[styles.errorText, { color: palette.danger }]}>{error}</Text>
                ) : null}

                <Pressable
                  disabled={busy}
                  onPress={() => void handleJoinGroup()}
                  style={[
                    styles.primaryBtn,
                    { backgroundColor: Brand.lime, opacity: busy ? 0.65 : 1 },
                  ]}>
                  {busy ? (
                    <ActivityIndicator size="small" color={Brand.limeInk} />
                  ) : (
                    <>
                      {existingGroup ? (
                        <MessageCircle size={18} color={Brand.limeInk} strokeWidth={2.4} />
                      ) : (
                        <Users size={18} color={Brand.limeInk} strokeWidth={2.4} />
                      )}
                      <Text style={[styles.primaryText, { color: Brand.limeInk }]}>
                        {existingGroup ? 'Open group' : 'Join group'}
                      </Text>
                    </>
                  )}
                </Pressable>
              </>
            ) : inviteKind === 'user' || inviteKind === 'userId' ? (
              checking ? (
                <View style={styles.loadingBox}>
                  <ActivityIndicator size="large" color={Brand.lime} />
                  <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                    Looking up invite…
                  </Text>
                </View>
              ) : isSelfInvite ? (
                <>
                  <RelayAvatar name={user?.name} image={user?.image} seed={user?.id} size={76} online />
                  <Text style={[styles.cardTitle, { color: palette.text }]}>
                    That&apos;s your own link
                  </Text>
                  <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                    Share it with someone else on your server so they can start a chat with you.
                  </Text>
                  <Pressable
                    disabled={busy}
                    onPress={() => void handleOpenSelf()}
                    style={[styles.primaryBtn, { backgroundColor: Brand.lime }]}>
                    <Bookmark size={17} color={Brand.limeInk} strokeWidth={2.4} />
                    <Text style={[styles.primaryText, { color: Brand.limeInk }]}>
                      Open Saved Notes
                    </Text>
                  </Pressable>
                </>
              ) : targetUser ? (
                <>
                  <RelayAvatar
                    name={targetUser.name}
                    image={targetUser.image}
                    seed={targetUser.id}
                    size={80}
                    online={isTargetOnline}
                  />
                  <Text style={[styles.cardTitle, { color: palette.text }]}>
                    {targetUser.name}
                  </Text>
                  <Text
                    style={[
                      styles.handleText,
                      { color: palette.accentText, fontFamily: Fonts.mono },
                    ]}>
                    @{targetUser.username || targetUser.displayUsername}
                  </Text>
                  {targetUser.bio ? (
                    <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                      {targetUser.bio}
                    </Text>
                  ) : null}

                  {error ? (
                    <Text style={[styles.errorText, { color: palette.danger }]}>{error}</Text>
                  ) : null}

                  {targetUser.isBlocked ? (
                    <View style={styles.blockedCol}>
                      <View
                        style={[
                          styles.blockedPill,
                          { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder },
                        ]}>
                        <Ban size={15} color={palette.danger} />
                        <Text style={{ color: palette.danger, fontSize: 13, fontWeight: '700' }}>
                          You blocked this person
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => void toggleBlockUser(targetUser.id, false)}
                        style={[
                          styles.primaryBtn,
                          { backgroundColor: Brand.lime },
                        ]}>
                        <UserCheck size={17} color={Brand.limeInk} strokeWidth={2.4} />
                        <Text style={[styles.primaryText, { color: Brand.limeInk }]}>
                          Unblock user
                        </Text>
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable
                      disabled={busy}
                      onPress={() => void handleStartChat()}
                      style={[
                        styles.primaryBtn,
                        { backgroundColor: Brand.lime, opacity: busy ? 0.65 : 1 },
                      ]}>
                      {busy ? (
                        <ActivityIndicator size="small" color={Brand.limeInk} />
                      ) : (
                        <>
                          <MessageCircle size={18} color={Brand.limeInk} strokeWidth={2.4} />
                          <Text style={[styles.primaryText, { color: Brand.limeInk }]}>
                            Start chat
                          </Text>
                        </>
                      )}
                    </Pressable>
                  )}
                </>
              ) : (
                <>
                  <View style={[styles.iconBadge, { backgroundColor: palette.dangerSoft }]}>
                    <AlertCircle size={28} color={palette.danger} />
                  </View>
                  <Text style={[styles.cardTitle, { color: palette.text }]}>
                    Person not found
                  </Text>
                  <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                    {username
                      ? `No active account named @${username} was found on your current server.`
                      : 'This invite link did not match any active account on your current server.'}
                  </Text>
                  <Pressable
                    onPress={() => router.push('/welcome?mode=server')}
                    style={[
                      styles.secondaryBtn,
                      {
                        backgroundColor: palette.backgroundElement,
                        borderColor: palette.borderStrong,
                      },
                    ]}>
                    <Server size={16} color={palette.text} />
                    <Text style={[styles.secondaryText, { color: palette.text }]}>
                      Check server
                    </Text>
                  </Pressable>
                </>
              )
            ) : (
              <>
                <View style={[styles.iconBadge, { backgroundColor: palette.dangerSoft }]}>
                  <AlertCircle size={28} color={palette.danger} />
                </View>
                <Text style={[styles.cardTitle, { color: palette.text }]}>
                  Invalid invite link
                </Text>
                <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                  This link doesn&apos;t contain a valid Relay user or group invite.
                </Text>
                <Pressable
                  onPress={handleClose}
                  style={[styles.primaryBtn, { backgroundColor: Brand.lime }]}>
                  <Text style={[styles.primaryText, { color: Brand.limeInk }]}>
                    Back to chats
                  </Text>
                </Pressable>
              </>
            )}
          </GlassSurface>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: {
    flexGrow: 1,
    paddingHorizontal: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 24,
  },
  headerTitle: {
    fontSize: 30,
    fontWeight: '900',
    letterSpacing: -1,
  },
  closeBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerWrap: {
    flex: 1,
    justifyContent: 'center',
    gap: 14,
    paddingBottom: 40,
  },
  noticeBanner: {
    flexDirection: 'row',
    gap: 10,
    padding: 14,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  noticeTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
  noticeBody: {
    fontSize: 12,
    lineHeight: 17,
  },
  inlineLinkBtn: {
    alignSelf: 'flex-start',
    marginTop: 4,
  },
  inlineLinkText: {
    fontSize: 12,
    fontWeight: '800',
  },
  card: {
    padding: 24,
    alignItems: 'center',
    gap: 12,
  },
  iconBadge: {
    width: 68,
    height: 68,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  loadingBox: {
    alignItems: 'center',
    paddingVertical: 20,
    gap: 12,
  },
  cardTitle: {
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: -0.5,
    textAlign: 'center',
  },
  handleText: {
    fontSize: 13,
    fontWeight: '700',
  },
  cardSub: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    maxWidth: 300,
  },
  codePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: Radii.pill,
    paddingHorizontal: 18,
    paddingVertical: 10,
    marginVertical: 4,
  },
  codeText: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  blockedCol: {
    width: '100%',
    gap: 10,
    marginTop: 4,
  },
  blockedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 10,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  primaryBtn: {
    width: '100%',
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: Radii.pill,
    paddingVertical: 14,
  },
  primaryText: {
    fontSize: 15,
    fontWeight: '800',
  },
  secondaryBtn: {
    width: '100%',
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 13,
  },
  secondaryText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
