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
import { useMemo, useState } from 'react';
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
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { BlurredOverlay } from '@/components/blurred-overlay';
import { GlassSurface } from '@/components/glass-surface';
import { MessageTicks } from '@/components/message-ticks';
import { ProfilePhotoViewer } from '@/components/profile-photo-viewer';
import { RelayLogoBadge } from '@/components/relay-logo';
import { SignalDiagnosticsOverlay, SignalPill } from '@/components/signal-pill';
import { StatusViewerModal } from '@/components/status-viewer-modal';
import { BottomTabInset, Brand, Radii } from '@/constants/theme';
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

export default function ChatsScreen() {
  const {
    user,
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

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);

  // Group non-expired statuses by author, oldest → newest for story playback.
  const statusesByAuthor = useMemo(() => {
    const now = Date.now();
    const map = new Map<string, StatusItem[]>();
    for (const s of statuses) {
      if (new Date(s.expiresAt).getTime() <= now) continue;
      const list = map.get(s.authorId) ?? [];
      list.push(s);
      map.set(s.authorId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }
    return map;
  }, [statuses]);

  const handleAvatarPress = (conv: Conversation) => {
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
  };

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

  const handleRefresh = async () => {
    setRefreshing(true);
    await refreshAll();
    setRefreshing(false);
  };

  const openSelfNotes = async () => {
    const res = await createConversation({ kind: 'self' });
    if (res.ok) router.push({ pathname: '/chat/[id]', params: { id: res.conversationId } });
  };

  const renderRow = ({ item, index }: { item: Conversation; index: number }) => {
    const title = getConversationDisplayTitle(item, user?.id);
    const peer = getConversationPeer(item, user?.id);
    const isOnline = peer ? onlineSet.has(peer.id) : false;
    const typingList = typingByConversation[item.id] ?? [];
    const isTyping = typingList.length > 0;
    const isMuted = Boolean(item.mutedUntil && new Date(item.mutedUntil) > new Date());
    const last = item.lastMessage;
    const isMine = last?.senderId === user?.id;
    const authorId = item.kind === 'self' ? user?.id : peer?.id;
    const authorStatuses = authorId ? statusesByAuthor.get(authorId) ?? [] : [];
    const statusRing: 'none' | 'unviewed' | 'viewed' =
      authorStatuses.length === 0
        ? 'none'
        : authorStatuses.some((s) => !s.viewed)
          ? 'unviewed'
          : 'viewed';

    return (
      <Animated.View entering={FadeInDown.delay(Math.min(index * 24, 180)).duration(240)}>
        <Pressable
          onPress={() => router.push({ pathname: '/chat/[id]', params: { id: item.id } })}
          onLongPress={() => {
            hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
            setMenuConv(item);
          }}
          style={({ pressed }) => [
            styles.row,
            {
              backgroundColor: pressed ? palette.backgroundSelected : palette.card,
              borderColor: palette.border,
            },
          ]}>
          <RelayAvatar
            name={title}
            image={item.avatar || peer?.image}
            seed={item.id}
            kind={item.kind}
            size={50}
            online={isOnline}
            statusRing={statusRing}
            onPress={() => handleAvatarPress(item)}
          />

          <View style={styles.rowBody}>
            <View style={styles.rowTop}>
              <View style={styles.titleCluster}>
                <Text numberOfLines={1} style={[styles.rowTitle, { color: palette.text }]}>
                  {title}
                </Text>
                {item.disappearingSeconds ? (
                  <Timer size={12} color={palette.accentText} />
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
                {isTyping ? (
                  <Text numberOfLines={1} style={[styles.typingText, { color: palette.accentText }]}>
                    {item.kind === 'group' ? `${typingList[0]?.name} is typing…` : 'typing…'}
                  </Text>
                ) : item.draft ? (
                  <Text numberOfLines={1} style={[styles.previewText, { color: palette.textSecondary }]}>
                    <Text style={{ color: palette.danger, fontWeight: '700' }}>Draft: </Text>
                    {item.draft}
                  </Text>
                ) : (
                  <>
                    {isMine && last && !last.deletedForEveryoneAt ? (
                      <MessageTicks status={last.status} size={14} />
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
                {item.pinned ? <Pin size={13} color={palette.textMuted} /> : null}
                {isMuted ? <BellOff size={13} color={palette.textMuted} /> : null}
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
      </Animated.View>
    );
  };

  const archivedCount = conversations.filter((c) => c.archived).length;

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <BlurTargetView ref={blurTargetRef ?? undefined} style={{ flex: 1 }}>
        {/* Plain background-free header matching Status/Calls/Settings */}
        <View
          style={[
            styles.plainHeader,
            { paddingTop: Math.max(insets.top + 12, 20) },
          ]}>
          <View style={styles.headerLeft}>
            <RelayLogoBadge size={30} pulse={false} />
            <Text style={[styles.headerTitle, { color: palette.text }]}>Relay</Text>
          </View>
          <View style={styles.headerRight}>
            <SignalPill blurTarget={blurTargetRef} onPress={() => setSignalOpen(true)} />
            <Pressable
              accessibilityLabel="Global search"
              onPress={() => router.push('/search')}
              hitSlop={8}
              style={styles.iconCircle}>
              <Search size={19} color={palette.text} strokeWidth={2.2} />
            </Pressable>
          </View>
        </View>

        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          renderItem={renderRow}
          contentContainerStyle={{
            paddingTop: 4,
            paddingHorizontal: 14,
            paddingBottom: BottomTabInset + 72,
            gap: 8,
            flexGrow: 1,
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void handleRefresh()}
              tintColor={Brand.lime}
            />
          }
          ListHeaderComponent={
            <View style={styles.listHeader}>
              {/* Search bar */}
              <Pressable
                onPress={() => router.push('/search')}
                style={[
                  styles.searchBox,
                  {
                    backgroundColor: palette.card,
                    borderColor: palette.border,
                  },
                ]}>
                <Search size={16} color={palette.textMuted} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search chats or tap to search messages…"
                  placeholderTextColor={palette.textMuted}
                  style={[styles.searchInput, { color: palette.text }]}
                />
                {query ? (
                  <Pressable onPress={() => setQuery('')} hitSlop={8}>
                    <X size={15} color={palette.textMuted} />
                  </Pressable>
                ) : null}
              </Pressable>

              {/* Filter chips */}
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
                          backgroundColor: active
                            ? Brand.lime
                            : palette.card,
                          borderColor: active
                            ? Brand.lime
                            : palette.border,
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
          }
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <RelayLogoBadge size={62} pulse={false} />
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
                  <MessageSquarePlus size={16} color={Brand.limeInk} strokeWidth={2.4} />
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
                  <Bookmark size={15} color={palette.text} />
                  <Text style={[styles.emptySecondaryText, { color: palette.text }]}>
                    Saved Notes
                  </Text>
                </Pressable>
              </View>
            </View>
          }
        />
      </BlurTargetView>

      {/* Floating lime compose FAB */}
      <Pressable
        accessibilityLabel="Start new chat"
        onPress={() => router.push('/new-chat')}
        style={({ pressed }) => [
          styles.fab,
          {
            bottom: Math.max(insets.bottom + 94, 102),
            backgroundColor: Brand.lime,
            transform: [{ scale: pressed ? 0.94 : 1 }],
          },
        ]}>
        <MessageSquarePlus size={22} color={Brand.limeInk} strokeWidth={2.5} />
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
                  menuConv.mutedUntil && new Date(menuConv.mutedUntil) > new Date()
                    ? 'Unmute notifications'
                    : 'Mute for 8 hours',
                Icon:
                  menuConv.mutedUntil && new Date(menuConv.mutedUntil) > new Date()
                    ? Volume2
                    : BellOff,
                onPress: () => {
                  const currentlyMuted = Boolean(
                    menuConv.mutedUntil && new Date(menuConv.mutedUntil) > new Date()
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
                onPress: () => router.push({ pathname: '/chat/info/[id]', params: { id: menuConv.id } }),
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
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: -0.7,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconCircle: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listHeader: {
    gap: 10,
    marginBottom: 4,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    padding: 0,
  },
  filtersRow: {
    gap: 7,
    paddingVertical: 2,
  },
  filterChip: {
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  filterText: {
    fontSize: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rowBody: {
    flex: 1,
    gap: 4,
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
    gap: 6,
    flex: 1,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: -0.2,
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
    gap: 5,
  },
  previewText: {
    fontSize: 13,
    flexShrink: 1,
  },
  typingText: {
    fontSize: 13,
    fontWeight: '700',
  },
  badgesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  unreadPill: {
    minWidth: 22,
    height: 22,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  unreadText: {
    color: Brand.limeInk,
    fontSize: 11,
    fontWeight: '900',
  },
  fab: {
    position: 'absolute',
    right: 20,
    width: 56,
    height: 56,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: Brand.lime,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.34,
    shadowRadius: 16,
    elevation: 10,
    zIndex: 60,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 64,
    paddingHorizontal: 28,
    gap: 12,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.4,
    marginTop: 4,
  },
  emptySub: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
    maxWidth: 280,
  },
  emptyActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  emptyPrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: Radii.pill,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  emptyPrimaryText: {
    fontSize: 14,
    fontWeight: '800',
  },
  emptySecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  emptySecondaryText: {
    fontSize: 14,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCardWrap: {
    width: '100%',
    maxWidth: 340,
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
    paddingVertical: 13,
    borderRadius: 16,
  },
  menuLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
});
