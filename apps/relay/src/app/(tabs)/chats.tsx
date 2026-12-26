import { BlurTargetView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import {
  Archive,
  BellOff,
  Bookmark,
  CheckCheck,
  CircleDot,
  Info,
  MessageSquarePlus,
  Pin,
  Search,
  Timer,
  User as UserIcon,
  Volume2,
  X,
} from 'lucide-react-native';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { BlurredOverlay } from '@/components/blurred-overlay';
import { GlassSurface } from '@/components/glass-surface';
import { MessageTicks } from '@/components/message-ticks';
import { ProfilePhotoViewer } from '@/components/profile-photo-viewer';
import { RelayLogoBadge } from '@/components/relay-logo';
import { SignalDiagnosticsOverlay, SignalPill } from '@/components/signal-pill';
import { StatusViewerModal } from '@/components/status-viewer-modal';
import { BottomTabInset, Brand, Radii, type RelayPalette } from '@/constants/theme';
import {
  formatConversationTime,
  formatDisappearingLabel,
  getConversationDisplayTitle,
  getConversationPeer,
  getMessagePreview,
} from '@/lib/format';
import { hapticImpact, hapticSelection } from '@/lib/haptics';
import { useRegisterTabBlurTarget } from '@/providers/blur-target-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { Conversation, StatusItem } from '@/types/relay';

type FilterTab = 'all' | 'unread' | 'groups' | 'pinned' | 'archived';

const FILTERS: { id: FilterTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'groups', label: 'Groups' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'archived', label: 'Archived' },
];

const ROW_HEIGHT = 64;
const AVATAR_SIZE = 44;
const AVATAR_SLOT = 52;
const SEPARATOR_HEIGHT = StyleSheet.hairlineWidth;

type ChatRowProps = {
  item: Conversation;
  currentUserId: string | undefined;
  serverUrl: string | null;
  isOnline: boolean;
  typingText: string | null;
  statusRing: 'none' | 'unviewed' | 'viewed';
  isMuted: boolean;
  palette: RelayPalette;
  onOpenChat: (id: string) => void;
  onOpenMenu: (conv: Conversation) => void;
  onAvatarPress: (conv: Conversation) => void;
};

const ChatRow = memo(function ChatRow({
  item,
  currentUserId,
  serverUrl,
  isOnline,
  typingText,
  statusRing,
  isMuted,
  palette,
  onOpenChat,
  onOpenMenu,
  onAvatarPress,
}: ChatRowProps) {
  const title = getConversationDisplayTitle(item, currentUserId);
  const peer = getConversationPeer(item, currentUserId);
  const last = item.lastMessage;
  const isMine = last?.senderId === currentUserId;

  return (
    <Pressable
      onPress={() => onOpenChat(item.id)}
      onLongPress={() => {
        hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
        onOpenMenu(item);
      }}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed ? palette.backgroundSelected : 'transparent',
        },
      ]}>
      <RelayAvatar
        name={title}
        image={item.avatar || peer?.image}
        seed={item.id}
        kind={item.kind}
        size={AVATAR_SIZE}
        slotSize={AVATAR_SLOT}
        compact
        online={isOnline}
        statusRing={statusRing}
        serverUrl={serverUrl}
        onPress={() => onAvatarPress(item)}
      />

      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <View style={styles.titleCluster}>
            <Text numberOfLines={1} style={[styles.rowTitle, { color: palette.text }]}>
              {title}
            </Text>
            {item.disappearingSeconds ? (
              <Timer size={11} color={palette.accentText} />
            ) : null}
          </View>
          <Text
            style={[
              styles.rowTime,
              {
                color: item.unreadCount > 0 ? palette.accentText : palette.textMuted,
                fontWeight: item.unreadCount > 0 ? '700' : '500',
              },
            ]}>
            {formatConversationTime(last?.createdAt ?? item.updatedAt)}
          </Text>
        </View>

        <View style={styles.rowBottom}>
          <View style={styles.previewWrap}>
            {typingText ? (
              <Text numberOfLines={1} style={[styles.typingText, { color: palette.accentText }]}>
                {typingText}
              </Text>
            ) : item.draft ? (
              <Text numberOfLines={1} style={[styles.previewText, { color: palette.textSecondary }]}>
                <Text style={{ color: palette.danger, fontWeight: '700' }}>Draft: </Text>
                {item.draft}
              </Text>
            ) : (
              <>
                {isMine && last && !last.deletedForEveryoneAt ? (
                  <MessageTicks status={last.status} size={13} />
                ) : null}
                <Text
                  numberOfLines={1}
                  style={[
                    styles.previewText,
                    {
                      color: last?.deletedForEveryoneAt
                        ? palette.textMuted
                        : palette.textSecondary,
                      fontStyle: last?.deletedForEveryoneAt ? 'italic' : 'normal',
                    },
                  ]}>
                  {getMessagePreview(last)}
                </Text>
              </>
            )}
          </View>

          <View style={styles.badgesRow}>
            {item.pinned ? <Pin size={12} color={palette.textMuted} /> : null}
            {isMuted ? <BellOff size={12} color={palette.textMuted} /> : null}
            {item.unreadCount > 0 ? (
              <View style={[styles.unreadPill, { backgroundColor: Brand.lime }]}>
                <Text style={styles.unreadText}>
                  {item.unreadCount > 99 ? '99+' : item.unreadCount}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </View>
    </Pressable>
  );
});

const RowSeparator = memo(function RowSeparator({ color }: { color: string }) {
  return <View style={[styles.separator, { backgroundColor: color }]} />;
});

export default function ChatsScreen() {
  const {
    user,
    serverUrl,
    conversations,
    statuses,
    onlineUserIds,
    typingByConversation,
    refreshAll,
    updateConversation,
    createConversation,
    markStatusViewed,
  } = useRelay();
  const { palette } = useRelayTheme();
  const blurTargetRef = useRegisterTabBlurTarget('chats');
  const insets = useSafeAreaInsets();

  const [filter, setFilter] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [menuConv, setMenuConv] = useState<Conversation | null>(null);
  const [signalOpen, setSignalOpen] = useState(false);
  const [avatarMenuTarget, setAvatarMenuTarget] = useState<{
    name: string;
    subtitle: string | null;
    image: string | null;
    seed: string;
    kind: 'direct' | 'group' | 'self';
    statuses: StatusItem[];
  } | null>(null);
  const [statusViewerState, setStatusViewerState] = useState<{
    items: StatusItem[];
    initialIndex: number;
  } | null>(null);
  const [photoViewerTarget, setPhotoViewerTarget] = useState<{
    name: string;
    subtitle: string | null;
    image: string | null;
    seed: string;
    kind: 'direct' | 'group' | 'self';
  } | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);

  // Group non-expired statuses by author, oldest → newest for story playback.
  const statusesByAuthor = useMemo(() => {
    const map = new Map<string, StatusItem[]>();
    for (const s of statuses) {
      if (new Date(s.expiresAt).getTime() <= nowMs) continue;
      const list = map.get(s.authorId) ?? [];
      list.push(s);
      map.set(s.authorId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }
    return map;
  }, [nowMs, statuses]);

  const handleOpenChat = useCallback((id: string) => {
    router.push({ pathname: '/chat/[id]', params: { id } });
  }, []);

  const handleOpenMenu = useCallback((conv: Conversation) => {
    setMenuConv(conv);
  }, []);

  const handleAvatarPress = useCallback(
    (conv: Conversation) => {
      const title = getConversationDisplayTitle(conv, user?.id);
      const peer = getConversationPeer(conv, user?.id);
      const authorId = conv.kind === 'self' ? user?.id : peer?.id;
      const authorStatuses = authorId ? statusesByAuthor.get(authorId) ?? [] : [];
      const profileMeta = {
        name: title,
        subtitle:
          conv.kind === 'self'
            ? 'Saved Notes'
            : conv.kind === 'group'
              ? `${conv.members.length} members`
              : peer?.username
                ? `@${peer.username}`
                : null,
        image: conv.avatar || peer?.image || null,
        seed: conv.id,
        kind: conv.kind,
      };

      hapticSelection();

      // Status first when there is at least one unviewed update.
      if (authorStatuses.length > 0) {
        const firstUnviewedIdx = authorStatuses.findIndex((s) => !s.viewed);
        if (firstUnviewedIdx !== -1) {
          setStatusViewerState({
            items: authorStatuses,
            initialIndex: firstUnviewedIdx,
          });
          return;
        }
        // All statuses already viewed → show menu to pick Status or Profile photo.
        setAvatarMenuTarget({ ...profileMeta, statuses: authorStatuses });
        return;
      }

      // No active status updates → open profile photo viewer directly.
      setPhotoViewerTarget(profileMeta);
    },
    [statusesByAuthor, user?.id]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return conversations.filter((c) => {
      if (filter === 'archived') {
        if (!c.archived) return false;
      } else {
        if (c.archived) return false;
      }
      if (filter === 'unread' && c.unreadCount <= 0) return false;
      if (filter === 'groups' && c.kind !== 'group') return false;
      if (filter === 'pinned' && !c.pinned) return false;
      if (q) {
        const title = getConversationDisplayTitle(c, user?.id).toLowerCase();
        const preview = getMessagePreview(c.lastMessage).toLowerCase();
        if (!title.includes(q) && !preview.includes(q)) return false;
      }
      return true;
    });
  }, [conversations, filter, query, user?.id]);

  const archivedCount = useMemo(
    () => conversations.reduce((acc, c) => acc + (c.archived ? 1 : 0), 0),
    [conversations]
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await refreshAll();
    setNowMs(Date.now());
    setRefreshing(false);
  }, [refreshAll]);

  const openSelfNotes = useCallback(async () => {
    const res = await createConversation({ kind: 'self' });
    if (res.ok) router.push({ pathname: '/chat/[id]', params: { id: res.conversationId } });
  }, [createConversation]);

  const keyExtractor = useCallback((item: Conversation) => item.id, []);

  const getItemLayout = useCallback(
    (_data: ArrayLike<Conversation> | null | undefined, index: number) => ({
      length: ROW_HEIGHT,
      offset: (ROW_HEIGHT + SEPARATOR_HEIGHT) * index,
      index,
    }),
    []
  );

  const ItemSeparator = useCallback(
    () => <RowSeparator color={palette.border} />,
    [palette.border]
  );

  const renderRow = useCallback(
    ({ item }: { item: Conversation }) => {
      const peer = getConversationPeer(item, user?.id);
      const isOnline = peer ? onlineSet.has(peer.id) : false;
      const typingList = typingByConversation[item.id] ?? [];
      const typingText =
        typingList.length > 0
          ? item.kind === 'group'
            ? `${typingList[0]?.name} is typing…`
            : 'typing…'
          : null;
      const isMuted = Boolean(
        item.mutedUntil && new Date(item.mutedUntil).getTime() > nowMs
      );
      const authorId = item.kind === 'self' ? user?.id : peer?.id;
      const authorStatuses = authorId ? statusesByAuthor.get(authorId) ?? [] : [];
      const statusRing: 'none' | 'unviewed' | 'viewed' =
        authorStatuses.length === 0
          ? 'none'
          : authorStatuses.some((s) => !s.viewed)
            ? 'unviewed'
            : 'viewed';

      return (
        <ChatRow
          item={item}
          currentUserId={user?.id}
          serverUrl={serverUrl}
          isOnline={isOnline}
          typingText={typingText}
          statusRing={statusRing}
          isMuted={isMuted}
          palette={palette}
          onOpenChat={handleOpenChat}
          onOpenMenu={handleOpenMenu}
          onAvatarPress={handleAvatarPress}
        />
      );
    },
    [
      handleAvatarPress,
      handleOpenChat,
      handleOpenMenu,
      nowMs,
      onlineSet,
      palette,
      serverUrl,
      statusesByAuthor,
      typingByConversation,
      user?.id,
    ]
  );

  const listEmpty = useMemo(
    () => (
      <View style={styles.emptyWrap}>
        <RelayLogoBadge size={54} pulse={false} />
        <Text style={[styles.emptyTitle, { color: palette.text }]}>
          {filter === 'all' ? 'No conversations yet' : `No ${filter} chats`}
        </Text>
        <Text style={[styles.emptySub, { color: palette.textSecondary }]}>
          Start a private chat, create a group, or open Saved Notes for yourself.
        </Text>
        <View style={styles.emptyActions}>
          <Pressable
            onPress={() => router.push('/new-chat')}
            style={[styles.emptyPrimary, { backgroundColor: Brand.lime }]}>
            <MessageSquarePlus size={15} color={Brand.limeInk} strokeWidth={2.4} />
            <Text style={[styles.emptyPrimaryText, { color: Brand.limeInk }]}>
              New chat
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void openSelfNotes()}
            style={[
              styles.emptySecondary,
              { backgroundColor: palette.card, borderColor: palette.borderStrong },
            ]}>
            <Bookmark size={14} color={palette.text} />
            <Text style={[styles.emptySecondaryText, { color: palette.text }]}>
              Saved Notes
            </Text>
          </Pressable>
        </View>
      </View>
    ),
    [filter, openSelfNotes, palette]
  );

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <BlurTargetView ref={blurTargetRef ?? undefined} style={{ flex: 1 }}>
        {/* Plain background-free header */}
        <View
          style={[
            styles.plainHeader,
            { paddingTop: Math.max(insets.top + 8, 14) },
          ]}>
          <View style={styles.headerLeft}>
            <RelayLogoBadge size={26} pulse={false} />
            <Text style={[styles.headerTitle, { color: palette.text }]}>Relay</Text>
          </View>
          <View style={styles.headerRight}>
            <SignalPill blurTarget={blurTargetRef} onPress={() => setSignalOpen(true)} />
            <Pressable
              accessibilityLabel="Global search"
              onPress={() => router.push('/search')}
              hitSlop={8}
              style={styles.iconCircle}>
              <Search size={18} color={palette.text} strokeWidth={2.2} />
            </Pressable>
          </View>
        </View>

        {/* Compact search & filter bar kept outside FlatList so getItemLayout stays exact */}
        <View style={styles.controlsWrap}>
          <View
            style={[
              styles.searchBox,
              {
                backgroundColor: palette.input,
                borderColor: palette.border,
              },
            ]}>
            <Search size={14} color={palette.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search chats…"
              placeholderTextColor={palette.textMuted}
              returnKeyType="search"
              style={[styles.searchInput, { color: palette.text }]}
            />
            {query ? (
              <Pressable onPress={() => setQuery('')} hitSlop={8}>
                <X size={14} color={palette.textMuted} />
              </Pressable>
            ) : (
              <Pressable onPress={() => router.push('/search')} hitSlop={6}>
                <Text style={[styles.searchJump, { color: palette.textMuted }]}>Messages</Text>
              </Pressable>
            )}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filtersRow}>
            {FILTERS.map((f) => {
              const active = filter === f.id;
              const label =
                f.id === 'archived' && archivedCount > 0
                  ? `Archived (${archivedCount})`
                  : f.label;
              return (
                <Pressable
                  key={f.id}
                  onPress={() => setFilter(f.id)}
                  style={[
                    styles.filterChip,
                    {
                      backgroundColor: active ? Brand.lime : palette.backgroundElement,
                      borderColor: active ? Brand.lime : palette.border,
                    },
                  ]}>
                  <Text
                    style={[
                      styles.filterText,
                      {
                        color: active ? Brand.limeInk : palette.textSecondary,
                        fontWeight: active ? '800' : '600',
                      },
                    ]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        <FlatList
          data={filtered}
          keyExtractor={keyExtractor}
          renderItem={renderRow}
          ItemSeparatorComponent={ItemSeparator}
          getItemLayout={getItemLayout}
          initialNumToRender={16}
          maxToRenderPerBatch={12}
          windowSize={9}
          removeClippedSubviews={Platform.OS === 'android'}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingBottom: BottomTabInset + 64,
            flexGrow: 1,
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void handleRefresh()}
              tintColor={Brand.lime}
            />
          }
          ListEmptyComponent={listEmpty}
        />
      </BlurTargetView>

      {/* Compact floating lime compose FAB */}
      <Pressable
        accessibilityLabel="Start new chat"
        onPress={() => router.push('/new-chat')}
        style={({ pressed }) => [
          styles.fab,
          {
            bottom: Math.max(insets.bottom + 88, 96),
            backgroundColor: Brand.lime,
            transform: [{ scale: pressed ? 0.94 : 1 }],
          },
        ]}>
        <MessageSquarePlus size={20} color={Brand.limeInk} strokeWidth={2.5} />
      </Pressable>

      {/* In-window blurred action menu */}
      <BlurredOverlay
        visible={Boolean(menuConv)}
        onClose={() => setMenuConv(null)}
        blurTarget={blurTargetRef}
        maxWidth={340}>
        {menuConv ? (
          <GlassSurface
            variant="deep"
            borderRadius={26}
            blurTarget={blurTargetRef}
            contentStyle={styles.modalCard}>
            <View style={styles.modalHead}>
              <Text numberOfLines={1} style={[styles.modalTitle, { color: palette.text }]}>
                {getConversationDisplayTitle(menuConv, user?.id)}
              </Text>
              <Text style={[styles.modalSub, { color: palette.textMuted }]}>
                Disappearing: {formatDisappearingLabel(menuConv.disappearingSeconds)}
              </Text>
            </View>

            {[
              {
                label: menuConv.pinned ? 'Unpin chat' : 'Pin chat',
                Icon: Pin,
                onPress: () =>
                  void updateConversation(menuConv.id, { pinned: !menuConv.pinned }),
              },
              {
                label:
                  menuConv.mutedUntil && new Date(menuConv.mutedUntil).getTime() > nowMs
                    ? 'Unmute notifications'
                    : 'Mute for 8 hours',
                Icon:
                  menuConv.mutedUntil && new Date(menuConv.mutedUntil).getTime() > nowMs
                    ? Volume2
                    : BellOff,
                onPress: () => {
                  const currentlyMuted = Boolean(
                    menuConv.mutedUntil && new Date(menuConv.mutedUntil).getTime() > nowMs
                  );
                  void updateConversation(menuConv.id, {
                    mutedUntil: currentlyMuted
                      ? null
                      : new Date(Date.now() + 8 * 3600 * 1000).toISOString(),
                  });
                },
              },
              {
                label: menuConv.archived ? 'Unarchive chat' : 'Archive chat',
                Icon: Archive,
                onPress: () =>
                  void updateConversation(menuConv.id, { archived: !menuConv.archived }),
              },
              {
                label: 'Mark as read',
                Icon: CheckCheck,
                onPress: () => router.push({ pathname: '/chat/[id]', params: { id: menuConv.id } }),
              },
              {
                label: 'Chat info & settings',
                Icon: Info,
                onPress: () =>
                  router.push({ pathname: '/chat/info/[id]', params: { id: menuConv.id } }),
              },
            ].map(({ label, Icon, onPress }) => (
              <Pressable
                key={label}
                onPress={() => {
                  setMenuConv(null);
                  onPress();
                }}
                style={({ pressed }) => [
                  styles.menuRow,
                  {
                    backgroundColor: pressed ? palette.backgroundElement : 'transparent',
                  },
                ]}>
                <Icon size={18} color={palette.text} />
                <Text style={[styles.menuLabel, { color: palette.text }]}>{label}</Text>
              </Pressable>
            ))}
          </GlassSurface>
        ) : null}
      </BlurredOverlay>

      <SignalDiagnosticsOverlay
        visible={signalOpen}
        onClose={() => setSignalOpen(false)}
        blurTarget={blurTargetRef}
      />

      {/* Avatar choice menu (shown when all active statuses are already viewed) */}
      <BlurredOverlay
        visible={Boolean(avatarMenuTarget)}
        onClose={() => setAvatarMenuTarget(null)}
        blurTarget={blurTargetRef}
        maxWidth={320}>
        {avatarMenuTarget ? (
          <GlassSurface
            variant="deep"
            borderRadius={26}
            blurTarget={blurTargetRef}
            contentStyle={styles.modalCard}>
            <View style={[styles.modalHead, { flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
              <RelayAvatar
                name={avatarMenuTarget.name}
                image={avatarMenuTarget.image}
                seed={avatarMenuTarget.seed}
                kind={avatarMenuTarget.kind}
                size={40}
                serverUrl={serverUrl}
              />
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={[styles.modalTitle, { color: palette.text }]}>
                  {avatarMenuTarget.name}
                </Text>
                <Text style={[styles.modalSub, { color: palette.textMuted }]}>
                  {avatarMenuTarget.statuses.length} viewed{' '}
                  {avatarMenuTarget.statuses.length === 1 ? 'status' : 'statuses'}
                </Text>
              </View>
            </View>

            <Pressable
              onPress={() => {
                const target = avatarMenuTarget;
                setAvatarMenuTarget(null);
                setStatusViewerState({ items: target.statuses, initialIndex: 0 });
              }}
              style={({ pressed }) => [
                styles.menuRow,
                { backgroundColor: pressed ? palette.backgroundElement : 'transparent' },
              ]}>
              <CircleDot size={18} color={palette.accentText} />
              <Text style={[styles.menuLabel, { color: palette.text }]}>View status</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                const target = avatarMenuTarget;
                setAvatarMenuTarget(null);
                setPhotoViewerTarget({
                  name: target.name,
                  subtitle: target.subtitle,
                  image: target.image,
                  seed: target.seed,
                  kind: target.kind,
                });
              }}
              style={({ pressed }) => [
                styles.menuRow,
                { backgroundColor: pressed ? palette.backgroundElement : 'transparent' },
              ]}>
              <UserIcon size={18} color={palette.text} />
              <Text style={[styles.menuLabel, { color: palette.text }]}>View profile photo</Text>
            </Pressable>
          </GlassSurface>
        ) : null}
      </BlurredOverlay>

      <StatusViewerModal
        visible={Boolean(statusViewerState)}
        items={statusViewerState?.items ?? []}
        initialIndex={statusViewerState?.initialIndex ?? 0}
        currentUserId={user?.id}
        onClose={() => setStatusViewerState(null)}
        onViewStatus={(sid) => void markStatusViewed(sid)}
      />

      <ProfilePhotoViewer
        visible={Boolean(photoViewerTarget)}
        name={photoViewerTarget?.name}
        subtitle={photoViewerTarget?.subtitle}
        image={photoViewerTarget?.image}
        seed={photoViewerTarget?.seed}
        kind={photoViewerTarget?.kind}
        onClose={() => setPhotoViewerTarget(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  plainHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: -0.6,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconCircle: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlsWrap: {
    paddingHorizontal: 14,
    paddingBottom: 6,
    gap: 7,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 11,
    paddingVertical: 6.5,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    padding: 0,
  },
  searchJump: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  filtersRow: {
    gap: 6,
    paddingVertical: 1,
  },
  filterChip: {
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 4.5,
  },
  filterText: {
    fontSize: 11.5,
  },
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  separator: {
    height: SEPARATOR_HEIGHT,
    marginLeft: 76,
    marginRight: 14,
    opacity: 0.7,
  },
  rowBody: {
    flex: 1,
    gap: 2,
    justifyContent: 'center',
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flex: 1,
  },
  rowTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    letterSpacing: -0.15,
    flexShrink: 1,
  },
  rowTime: {
    fontSize: 11,
  },
  rowBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  previewWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  previewText: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  typingText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  badgesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  unreadPill: {
    minWidth: 19,
    height: 19,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  unreadText: {
    color: Brand.limeInk,
    fontSize: 10,
    fontWeight: '800',
  },
  fab: {
    position: 'absolute',
    right: 16,
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: Brand.lime,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 8,
    zIndex: 60,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    paddingHorizontal: 28,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
    marginTop: 4,
  },
  emptySub: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
    maxWidth: 280,
  },
  emptyActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  emptyPrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  emptyPrimaryText: {
    fontSize: 13.5,
    fontWeight: '800',
  },
  emptySecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  emptySecondaryText: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  modalCard: {
    padding: 16,
    gap: 4,
  },
  modalHead: {
    paddingHorizontal: 10,
    paddingBottom: 10,
    gap: 2,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  modalSub: {
    fontSize: 12,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 14,
  },
  menuLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
});
