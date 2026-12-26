import { BlurTargetView } from 'expo-blur';
import { Plus, Send, X } from 'lucide-react-native';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { StatusViewerModal } from '@/components/status-viewer-modal';
import { BottomTabInset, Brand, Radii, type RelayPalette } from '@/constants/theme';
import { formatConversationTime } from '@/lib/format';
import { useRegisterTabBlurTarget } from '@/providers/blur-target-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { StatusItem } from '@/types/relay';

const BG_SWATCHES = ['#0E0F13', '#19260B', '#1C2C3A', '#3B1D36', '#2B1D14', '#13312A'];

const StatusRow = memo(function StatusRow({
  item,
  index,
  currentUserId,
  serverUrl,
  palette,
  onOpen,
}: {
  item: StatusItem;
  index: number;
  currentUserId: string | undefined;
  serverUrl: string | null;
  palette: RelayPalette;
  onOpen: (idx: number) => void;
}) {
  return (
    <Pressable
      onPress={() => onOpen(index)}
      style={({ pressed }) => [
        styles.statusRow,
        {
          backgroundColor: pressed ? palette.backgroundSelected : palette.card,
          borderColor: palette.border,
        },
      ]}>
      <RelayAvatar
        name={item.author?.name || 'User'}
        image={item.author?.image}
        seed={item.authorId}
        size={44}
        slotSize={52}
        compact
        statusRing={item.viewed ? 'viewed' : 'unviewed'}
        serverUrl={serverUrl}
      />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>
          {item.authorId === currentUserId ? 'You' : item.author?.name || 'Relay user'}
        </Text>
        <Text numberOfLines={1} style={[styles.cardSub, { color: palette.textSecondary }]}>
          {item.text}
        </Text>
      </View>
      <Text style={[styles.timeText, { color: palette.textMuted }]}>
        {formatConversationTime(item.createdAt)}
      </Text>
    </Pressable>
  );
});

export default function StatusScreen() {
  const { user, serverUrl, statuses, refreshStatuses, createStatus, markStatusViewed } = useRelay();
  const { palette } = useRelayTheme();
  const blurTargetRef = useRegisterTabBlurTarget('status');
  const insets = useSafeAreaInsets();

  const [refreshing, setRefreshing] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [bgColor, setBgColor] = useState(BG_SWATCHES[1] ?? '#19260B');
  const [audience, setAudience] = useState<'contacts' | 'selected' | 'except'>('contacts');
  const [posting, setPosting] = useState(false);
  const [viewingIndex, setViewingIndex] = useState<number | null>(null);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await refreshStatuses();
    setRefreshing(false);
  }, [refreshStatuses]);

  const handlePost = useCallback(async () => {
    if (!draft.trim()) return;
    setPosting(true);
    const res = await createStatus({ text: draft.trim(), bgColor, audience });
    setPosting(false);
    if (res.ok) {
      setDraft('');
      setComposerOpen(false);
    }
  }, [audience, bgColor, createStatus, draft]);

  const handleOpenStatus = useCallback((idx: number) => {
    setViewingIndex(idx);
  }, []);

  const keyExtractor = useCallback((item: StatusItem) => item.id, []);

  const renderStatus = useCallback(
    ({ item, index }: { item: StatusItem; index: number }) => (
      <StatusRow
        item={item}
        index={index}
        currentUserId={user?.id}
        serverUrl={serverUrl}
        palette={palette}
        onOpen={handleOpenStatus}
      />
    ),
    [handleOpenStatus, palette, serverUrl, user?.id]
  );

  const ItemSeparator = useCallback(() => <View style={{ height: 8 }} />, []);

  const listHeader = useMemo(
    () => (
      <View style={styles.headerStack}>
        <View style={styles.headerRow}>
          <Text style={[styles.pageTitle, { color: palette.text }]}>Status</Text>
          <Pressable
            onPress={() => setComposerOpen(true)}
            style={[styles.addBtn, { backgroundColor: Brand.lime }]}>
            <Plus size={18} color={Brand.limeInk} strokeWidth={2.6} />
            <Text style={[styles.addBtnText, { color: Brand.limeInk }]}>New update</Text>
          </Pressable>
        </View>

        <Pressable
          onPress={() => setComposerOpen(true)}
          style={[styles.myCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <View>
            <RelayAvatar
              name={user?.name}
              image={user?.image}
              seed={user?.id}
              size={48}
              serverUrl={serverUrl}
            />
            <View style={[styles.plusDot, { backgroundColor: Brand.lime, borderColor: palette.card }]}>
              <Plus size={11} color={Brand.limeInk} strokeWidth={3} />
            </View>
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>My status</Text>
            <Text style={[styles.cardSub, { color: palette.textSecondary }]}>
              Share a 24-hour update with your private network
            </Text>
          </View>
        </Pressable>

        <Text style={[styles.sectionLabel, { color: palette.textMuted }]}>
          RECENT UPDATES ({statuses.length})
        </Text>
      </View>
    ),
    [palette, serverUrl, statuses.length, user?.id, user?.image, user?.name]
  );

  const listEmpty = useMemo(
    () => (
      <View style={[styles.emptyCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>Quiet right now</Text>
        <Text style={[styles.cardSub, { color: palette.textSecondary, textAlign: 'center' }]}>
          Status updates disappear automatically after 24 hours.
        </Text>
      </View>
    ),
    [palette]
  );

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <BlurTargetView ref={blurTargetRef} style={{ flex: 1 }}>
        <FlatList
          data={statuses}
          keyExtractor={keyExtractor}
          renderItem={renderStatus}
          ItemSeparatorComponent={ItemSeparator}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={listEmpty}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={Platform.OS === 'android'}
          contentContainerStyle={{
            paddingTop: Math.max(insets.top + 14, 24),
            paddingHorizontal: 16,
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

      {/* Composer modal */}
      <Modal visible={composerOpen} animationType="slide" onRequestClose={() => setComposerOpen(false)}>
        <View
          style={[
            styles.composer,
            {
              backgroundColor: bgColor,
              paddingTop: Math.max(insets.top + 12, 24),
              paddingBottom: Math.max(insets.bottom + 16, 24),
            },
          ]}>
          <View style={styles.composerTop}>
            <Pressable
              onPress={() => setComposerOpen(false)}
              style={[styles.roundBtn, { backgroundColor: 'rgba(255,255,255,0.16)' }]}>
              <X size={20} color="#FFFFFF" />
            </Pressable>
            <View style={styles.audienceRow}>
              {(['contacts', 'selected', 'except'] as const).map((a) => (
                <Pressable
                  key={a}
                  onPress={() => setAudience(a)}
                  style={[
                    styles.audChip,
                    {
                      backgroundColor: audience === a ? Brand.lime : 'rgba(255,255,255,0.14)',
                    },
                  ]}>
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: '800',
                      color: audience === a ? Brand.limeInk : '#FFFFFF',
                      textTransform: 'capitalize',
                    }}>
                    {a}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder="Type a status update…"
            placeholderTextColor="rgba(255,255,255,0.5)"
            multiline
            autoFocus
            maxLength={700}
            style={styles.composerInput}
          />

          <View style={styles.composerBottom}>
            <View style={styles.swatches}>
              {BG_SWATCHES.map((hex) => (
                <Pressable
                  key={hex}
                  onPress={() => setBgColor(hex)}
                  style={[
                    styles.swatch,
                    {
                      backgroundColor: hex,
                      borderColor: bgColor === hex ? Brand.lime : 'rgba(255,255,255,0.4)',
                      borderWidth: bgColor === hex ? 3 : 1,
                    },
                  ]}
                />
              ))}
            </View>
            <Pressable
              disabled={posting || !draft.trim()}
              onPress={() => void handlePost()}
              style={[
                styles.sendFab,
                { backgroundColor: Brand.lime, opacity: !draft.trim() || posting ? 0.5 : 1 },
              ]}>
              <Send size={20} color={Brand.limeInk} strokeWidth={2.5} />
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Fullscreen viewer */}
      <StatusViewerModal
        visible={viewingIndex !== null}
        items={statuses}
        initialIndex={viewingIndex ?? 0}
        currentUserId={user?.id}
        onClose={() => setViewingIndex(null)}
        onViewStatus={(sid) => void markStatusViewed(sid)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerStack: {
    gap: 14,
    marginBottom: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pageTitle: {
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: -0.9,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  addBtnText: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  myCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  plusDot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    width: 20,
    height: 20,
    borderRadius: 999,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
    marginTop: 2,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  cardSub: {
    fontSize: 12.5,
  },
  timeText: {
    fontSize: 11,
  },
  emptyCard: {
    padding: 26,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 6,
  },
  composer: {
    flex: 1,
    paddingHorizontal: 20,
    justifyContent: 'space-between',
  },
  composerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  roundBtn: {
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  audienceRow: {
    flexDirection: 'row',
    gap: 6,
  },
  audChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: Radii.pill,
  },
  composerInput: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 38,
    paddingHorizontal: 12,
  },
  composerBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  swatches: {
    flexDirection: 'row',
    gap: 10,
  },
  swatch: {
    width: 30,
    height: 30,
    borderRadius: 999,
  },
  sendFab: {
    width: 52,
    height: 52,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
