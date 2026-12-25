import { BlurTargetView } from 'expo-blur';
import { router } from 'expo-router';
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Video } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { BottomTabInset, Brand, Radii } from '@/constants/theme';
import { formatConversationTime, formatDuration } from '@/lib/format';
import { useRegisterTabBlurTarget } from '@/providers/blur-target-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

export default function CallsScreen() {
  const { user, users, calls, onlineUserIds, refreshCalls, startCall } = useRelay();
  const { palette } = useRelayTheme();
  const blurTargetRef = useRegisterTabBlurTarget('calls');
  const insets = useSafeAreaInsets();

  const [filter, setFilter] = useState<'all' | 'missed'>('all');
  const [refreshing, setRefreshing] = useState(false);

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);
  const contacts = useMemo(
    () => users.filter((u) => u.id !== user?.id && !u.isBlocked),
    [user?.id, users]
  );

  const filtered = calls.filter((c) =>
    filter === 'missed' ? c.status === 'missed' || c.status === 'declined' : true
  );

  return (
    <BlurTargetView ref={blurTargetRef} style={{ flex: 1 }}>
    <ScrollView
      style={[styles.root, { backgroundColor: palette.background }]}
      contentContainerStyle={{
        paddingTop: Math.max(insets.top + 14, 24),
        paddingHorizontal: 16,
        paddingBottom: BottomTabInset + 24,
        gap: 16,
      }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await refreshCalls();
            setRefreshing(false);
          }}
          tintColor={Brand.lime}
        />
      }>
      <View style={styles.header}>
        <Text style={[styles.title, { color: palette.text }]}>Calls</Text>
        <View style={[styles.segmented, { backgroundColor: palette.card, borderColor: palette.border }]}>
          {(['all', 'missed'] as const).map((tab) => {
            const active = filter === tab;
            return (
              <Pressable
                key={tab}
                onPress={() => setFilter(tab)}
                style={[
                  styles.segBtn,
                  active ? { backgroundColor: Brand.lime } : null,
                ]}>
                <Text
                  style={{
                    fontSize: 12,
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
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickRow}>
        {contacts.slice(0, 8).map((person) => (
          <View
            key={person.id}
            style={[styles.quickCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
            <RelayAvatar
              name={person.name}
              image={person.image}
              seed={person.id}
              size={44}
              online={onlineSet.has(person.id)}
            />
            <Text numberOfLines={1} style={[styles.quickName, { color: palette.text }]}>
              {person.name.split(/\s+/)[0]}
            </Text>
            <View style={styles.quickBtns}>
              <Pressable
                onPress={() => {
                  const call = startCall(person, 'voice');
                  router.push({ pathname: '/call/[id]', params: { id: call.callId } });
                }}
                style={[styles.miniCallBtn, { backgroundColor: palette.backgroundElement }]}>
                <Phone size={14} color={palette.accentText} />
              </Pressable>
              <Pressable
                onPress={() => {
                  const call = startCall(person, 'video');
                  router.push({ pathname: '/call/[id]', params: { id: call.callId } });
                }}
                style={[styles.miniCallBtn, { backgroundColor: palette.backgroundElement }]}>
                <Video size={14} color={palette.accentText} />
              </Pressable>
            </View>
          </View>
        ))}
        {contacts.length === 0 ? (
          <Text style={[styles.emptyHint, { color: palette.textSecondary }]}>
            Other users on your Relay server will appear here.
          </Text>
        ) : null}
      </ScrollView>

      <Text style={[styles.section, { color: palette.textMuted }]}>HISTORY</Text>
      {filtered.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>No call history</Text>
          <Text style={[styles.cardSub, { color: palette.textSecondary, textAlign: 'center' }]}>
            Start a private voice or video call with anyone on your network.
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {filtered.map((c) => {
            const isBad = c.status === 'missed' || c.status === 'declined' || c.status === 'timeout';
            const DirIcon = isBad
              ? PhoneMissed
              : c.direction === 'incoming'
                ? PhoneIncoming
                : PhoneOutgoing;
            return (
              <View
                key={c.id}
                style={[styles.callRow, { backgroundColor: palette.card, borderColor: palette.border }]}>
                <RelayAvatar
                  name={c.peer?.name || 'Relay user'}
                  image={c.peer?.image}
                  seed={c.peer?.id || c.calleeId}
                  size={44}
                />
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={[styles.cardTitle, { color: isBad ? palette.danger : palette.text }]}>
                    {c.peer?.name || 'Relay user'}
                  </Text>
                  <View style={styles.metaRow}>
                    <DirIcon size={13} color={isBad ? palette.danger : palette.accentText} />
                    <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
                      {c.status}
                      {c.durationSec > 0 ? ` · ${formatDuration(c.durationSec)}` : ''}
                      {' · '}
                      {formatConversationTime(c.startedAt)}
                    </Text>
                  </View>
                </View>
                {c.peer ? (
                  <Pressable
                    onPress={() => {
                      const peer = c.peer;
                      if (!peer) return;
                      const call = startCall(peer, c.kind, c.conversationId);
                      router.push({ pathname: '/call/[id]', params: { id: call.callId } });
                    }}
                    style={[styles.redialBtn, { backgroundColor: palette.backgroundElement }]}>
                    {c.kind === 'video' ? (
                      <Video size={17} color={palette.accentText} />
                    ) : (
                      <Phone size={17} color={palette.accentText} />
                    )}
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
    </ScrollView>
    </BlurTargetView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: 30,
    fontWeight: '900',
    letterSpacing: -1,
  },
  segmented: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  segBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: Radii.pill,
  },
  section: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
  },
  quickRow: {
    gap: 10,
  },
  quickCard: {
    width: 102,
    padding: 12,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 8,
  },
  quickName: {
    fontSize: 12,
    fontWeight: '700',
  },
  quickBtns: {
    flexDirection: 'row',
    gap: 6,
  },
  miniCallBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyHint: {
    fontSize: 13,
    paddingVertical: 8,
  },
  list: { gap: 8 },
  callRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  cardSub: {
    fontSize: 12,
    textTransform: 'capitalize',
  },
  redialBtn: {
    width: 38,
    height: 38,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCard: {
    padding: 28,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 6,
  },
});
