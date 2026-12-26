import { BlurTargetView } from 'expo-blur';
import { router } from 'expo-router';
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Video } from 'lucide-react-native';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { BottomTabInset, Brand, Radii, type RelayPalette } from '@/constants/theme';
import { generateClientId, formatConversationTime, formatDuration } from '@/lib/format';
import { useRegisterTabBlurTarget } from '@/providers/blur-target-provider';
import { useCall } from '@/providers/call-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { CallItem, RelayUser } from '@/types/relay';

function formatCallStatusLabel(status: CallItem['status'] | string): string {
  switch (status) {
    case 'created':
    case 'ringing':
      return 'Ringing';
    case 'connecting':
      return 'Connecting';
    case 'active':
      return 'Active';
    case 'answered':
      return 'Answered';
    case 'ended':
      return 'Ended';
    case 'declined':
      return 'Declined';
    case 'busy':
      return 'Busy';
    case 'missed':
      return 'Missed';
    case 'timeout':
      return 'No answer';
    case 'failed':
      return 'Failed';
    default:
      return status;
  }
}

function isMissedOrFailedStatus(status: CallItem['status'] | string): boolean {
  return (
    status === 'missed' ||
    status === 'declined' ||
    status === 'busy' ||
    status === 'timeout' ||
    status === 'failed'
  );
}

const QuickStartCard = memo(function QuickStartCard({
  person,
  online,
  serverUrl,
  palette,
  onStartCall,
}: {
  person: RelayUser;
  online: boolean;
  serverUrl: string | null;
  palette: RelayPalette;
  onStartCall: (peer: RelayUser, kind: 'voice' | 'video') => void;
}) {
  return (
    <View
      style={[styles.quickCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
      <RelayAvatar
        name={person.name}
        image={person.image}
        seed={person.id}
        size={40}
        compact
        online={online}
        serverUrl={serverUrl}
      />
      <Text numberOfLines={1} style={[styles.quickName, { color: palette.text }]}>
        {person.name.split(/\s+/)[0]}
      </Text>
      <View style={styles.quickBtns}>
        <Pressable
          accessibilityLabel={`Voice call ${person.name}`}
          onPress={() => onStartCall(person, 'voice')}
          style={[styles.miniCallBtn, { backgroundColor: palette.backgroundElement }]}>
          <Phone size={13} color={palette.accentText} />
        </Pressable>
        <Pressable
          accessibilityLabel={`Video call ${person.name}`}
          onPress={() => onStartCall(person, 'video')}
          style={[styles.miniCallBtn, { backgroundColor: palette.backgroundElement }]}>
          <Video size={13} color={palette.accentText} />
        </Pressable>
      </View>
    </View>
  );
});

const CallHistoryRow = memo(function CallHistoryRow({
  item,
  serverUrl,
  palette,
  onRedial,
}: {
  item: CallItem;
  serverUrl: string | null;
  palette: RelayPalette;
  onRedial: (peer: RelayUser, kind: 'voice' | 'video', conversationId: string | null) => void;
}) {
  const isBad = isMissedOrFailedStatus(item.status);
  const DirIcon = isBad
    ? PhoneMissed
    : item.direction === 'incoming'
      ? PhoneIncoming
      : PhoneOutgoing;

  return (
    <View style={styles.callRow}>
      <RelayAvatar
        name={item.peer?.name || 'Relay user'}
        image={item.peer?.image}
        seed={item.peer?.id || item.calleeId}
        size={42}
        compact
        serverUrl={serverUrl}
      />
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          numberOfLines={1}
          style={[styles.cardTitle, { color: isBad ? palette.danger : palette.text }]}>
          {item.peer?.name || 'Relay user'}
        </Text>
        <View style={styles.metaRow}>
          <DirIcon size={12} color={isBad ? palette.danger : palette.accentText} />
          <Text numberOfLines={1} style={[styles.cardSub, { color: palette.textSecondary }]}>
            {formatCallStatusLabel(item.status)}
            {item.durationSec > 0 ? ` · ${formatDuration(item.durationSec)}` : ''}
            {' · '}
            {formatConversationTime(item.startedAt)}
          </Text>
        </View>
      </View>
      {item.peer ? (
        <Pressable
          accessibilityLabel={`Call back ${item.peer.name}`}
          onPress={() => {
            if (item.peer) onRedial(item.peer, item.kind, item.conversationId);
          }}
          style={[styles.redialBtn, { backgroundColor: palette.backgroundElement }]}>
          {item.kind === 'video' ? (
            <Video size={16} color={palette.accentText} />
          ) : (
            <Phone size={16} color={palette.accentText} />
          )}
        </Pressable>
      ) : null}
    </View>
  );
});

export default function CallsScreen() {
  const { user, users, serverUrl, calls, onlineUserIds, refreshCalls, syncCallRecord } = useRelay();
  const { startCall } = useCall();
  const { palette } = useRelayTheme();
  const blurTargetRef = useRegisterTabBlurTarget('calls');
  const insets = useSafeAreaInsets();

  const [filter, setFilter] = useState<'all' | 'missed'>('all');
  const [refreshing, setRefreshing] = useState(false);

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);
  const contacts = useMemo(
    () => users.filter((u) => u.id !== user?.id && !u.isBlocked).slice(0, 12),
    [user?.id, users]
  );

  const filtered = useMemo(
    () =>
      filter === 'missed'
        ? calls.filter((c) => isMissedOrFailedStatus(c.status))
        : calls,
    [calls, filter]
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await refreshCalls();
    setRefreshing(false);
  }, [refreshCalls]);

  const handleStartCall = useCallback(
    (peer: RelayUser, kind: 'voice' | 'video', conversationId: string | null = null) => {
      const callId = generateClientId('cal');
      void syncCallRecord({
        id: callId,
        conversationId,
        calleeId: peer.id,
        kind,
        status: 'ringing',
      }).catch(() => {});
      void startCall({
        callId,
        peerUserId: peer.id,
        peerName: peer.name || peer.displayUsername,
        peerImage: peer.image ?? null,
        conversationId,
        kind,
      });
      router.push({ pathname: '/call/[id]', params: { id: callId } });
    },
    [startCall, syncCallRecord]
  );

  const quickKeyExtractor = useCallback((u: RelayUser) => u.id, []);

  const renderQuickCard = useCallback(
    ({ item }: { item: RelayUser }) => (
      <QuickStartCard
        person={item}
        online={onlineSet.has(item.id)}
        serverUrl={serverUrl}
        palette={palette}
        onStartCall={handleStartCall}
      />
    ),
    [handleStartCall, onlineSet, palette, serverUrl]
  );

  const callKeyExtractor = useCallback((item: CallItem) => item.id, []);

  const renderCallRow = useCallback(
    ({ item }: { item: CallItem }) => (
      <CallHistoryRow
        item={item}
        serverUrl={serverUrl}
        palette={palette}
        onRedial={handleStartCall}
      />
    ),
    [handleStartCall, palette, serverUrl]
  );

  const ItemSeparator = useCallback(
    () => <View style={[styles.separator, { backgroundColor: palette.border }]} />,
    [palette.border]
  );

  const listHeader = useMemo(
    () => (
      <View style={styles.headerStack}>
        <View style={styles.header}>
          <Text style={[styles.title, { color: palette.text }]}>Calls</Text>
          <View
            style={[
              styles.segmented,
              { backgroundColor: palette.backgroundElement, borderColor: palette.border },
            ]}>
            {(['all', 'missed'] as const).map((tab) => {
              const active = filter === tab;
              return (
                <Pressable
                  key={tab}
                  onPress={() => setFilter(tab)}
                  style={[styles.segBtn, active ? { backgroundColor: Brand.lime } : null]}>
                  <Text
                    style={{
                      fontSize: 11.5,
                      fontWeight: '800',
                      color: active ? Brand.limeInk : palette.textSecondary,
                      textTransform: 'capitalize',
                    }}>
                    {tab}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <Text style={[styles.section, { color: palette.textMuted }]}>QUICK START</Text>
        <FlatList
          horizontal
          data={contacts}
          keyExtractor={quickKeyExtractor}
          renderItem={renderQuickCard}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.quickRow}
          initialNumToRender={6}
          ListEmptyComponent={
            <Text style={[styles.emptyHint, { color: palette.textSecondary }]}>
              Other users on your Relay server will appear here.
            </Text>
          }
        />

        <Text style={[styles.section, { color: palette.textMuted, marginTop: 4 }]}>HISTORY</Text>
      </View>
    ),
    [contacts, filter, palette, quickKeyExtractor, renderQuickCard]
  );

  const listEmpty = useMemo(
    () => (
      <View
        style={[
          styles.emptyCard,
          { backgroundColor: palette.card, borderColor: palette.border },
        ]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>No call history</Text>
        <Text style={[styles.cardSub, { color: palette.textSecondary, textAlign: 'center' }]}>
          Start a private voice or video call with anyone on your network.
        </Text>
      </View>
    ),
    [palette]
  );

  return (
    <BlurTargetView ref={blurTargetRef} style={[styles.root, { backgroundColor: palette.background }]}>
      <FlatList
        data={filtered}
        keyExtractor={callKeyExtractor}
        renderItem={renderCallRow}
        ItemSeparatorComponent={ItemSeparator}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        initialNumToRender={14}
        maxToRenderPerBatch={12}
        windowSize={7}
        removeClippedSubviews={Platform.OS === 'android'}
        contentContainerStyle={{
          paddingTop: Math.max(insets.top + 12, 20),
          paddingHorizontal: 14,
          paddingBottom: BottomTabInset + 24,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={Brand.lime}
          />
        }
      />
    </BlurTargetView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerStack: {
    gap: 12,
    marginBottom: 6,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: -0.9,
  },
  segmented: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  segBtn: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: Radii.pill,
  },
  section: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.9,
  },
  quickRow: {
    gap: 8,
  },
  quickCard: {
    width: 92,
    padding: 10,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 6,
  },
  quickName: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  quickBtns: {
    flexDirection: 'row',
    gap: 6,
  },
  miniCallBtn: {
    width: 28,
    height: 28,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyHint: {
    fontSize: 12.5,
    paddingVertical: 6,
  },
  callRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 56,
    opacity: 0.7,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  cardTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  cardSub: {
    fontSize: 12,
  },
  redialBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCard: {
    padding: 24,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
});
