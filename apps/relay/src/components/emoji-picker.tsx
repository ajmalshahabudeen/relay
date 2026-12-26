import { Delete, Search, X } from 'lucide-react-native';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import emojiGroupsData from 'unicode-emoji-json/data-by-group.json';

import { Brand, Radii } from '@/constants/theme';
import { relayDb } from '@/db/database';
import { hapticSelection } from '@/lib/haptics';
import { useRelayTheme } from '@/providers/theme-provider';

type EmojiEntry = {
  emoji: string;
  name: string;
  slug: string;
  nameLower?: string;
  slugLower?: string;
};

type EmojiGroup = {
  id: string;
  label: string;
  shortIcon: string;
  emojis: EmojiEntry[];
};

type EmojiRowItem = {
  key: string;
  entries: EmojiEntry[];
};

const GROUP_META: Record<string, { label: string; icon: string }> = {
  'Smileys & Emotion': { label: 'Smileys', icon: '😀' },
  'People & Body': { label: 'People', icon: '👋' },
  'Animals & Nature': { label: 'Nature', icon: '🌿' },
  'Food & Drink': { label: 'Food', icon: '🍕' },
  'Travel & Places': { label: 'Travel', icon: '✈️' },
  Activities: { label: 'Activity', icon: '⚽' },
  Objects: { label: 'Objects', icon: '💡' },
  Symbols: { label: 'Symbols', icon: '❤️' },
  Flags: { label: 'Flags', icon: '🏳️' },
};

const ALL_GROUPS: EmojiGroup[] = (
  emojiGroupsData as { name: string; slug: string; emojis: EmojiEntry[] }[]
).map((g) => ({
  id: g.slug,
  label: GROUP_META[g.name]?.label ?? g.name,
  shortIcon: GROUP_META[g.name]?.icon ?? g.emojis[0]?.emoji ?? '😀',
  emojis: g.emojis.map((e) => ({
    ...e,
    nameLower: e.name.toLowerCase(),
    slugLower: e.slug.toLowerCase(),
  })),
}));

const GROUPS_BY_ID = new Map<string, EmojiGroup>(ALL_GROUPS.map((g) => [g.id, g]));
const ALL_EMOJIS: EmojiEntry[] = ALL_GROUPS.flatMap((g) => g.emojis);
const RECENT_KEY = 'relay.recent_emojis';
const MAX_RECENT = 24;
const COLS = 8;
const ROW_HEIGHT = 38;
const SPACER_INDICES = Array.from({ length: COLS }, (_, i) => i);

const DEFAULT_STICKERS = [
  '🚀', '🔥', '✅', '💯', '🎉', '🫡', '🤝', '⚡',
  '💚', '👋', '🧠', '🔒', '😂', '❤️', '🥳', '🤩',
  '😎', '🙌', '👏', '✨', '🙏', '💀', '👀', '🫶',
];

function chunkRows(items: EmojiEntry[], size: number, keyPrefix: string): EmojiRowItem[] {
  const rows: EmojiRowItem[] = [];
  for (let i = 0; i < items.length; i += size) {
    const entries = items.slice(i, i + size);
    const firstKey = entries[0]?.slug ?? String(i);
    rows.push({ key: `${keyPrefix}-${i}-${firstKey}`, entries });
  }
  return rows;
}

const EmojiGridRow = memo(function EmojiGridRow({
  entries,
  pressedBg,
  onPick,
}: {
  entries: EmojiEntry[];
  pressedBg: string;
  onPick: (emoji: string) => void;
}) {
  const missing = COLS - entries.length;
  return (
    <View style={styles.row}>
      {entries.map((entry) => (
        <Pressable
          key={`${entry.slug}-${entry.emoji}`}
          onPress={() => onPick(entry.emoji)}
          style={({ pressed }) => [
            styles.cell,
            pressed ? { backgroundColor: pressedBg } : null,
          ]}>
          <Text style={styles.emojiChar}>{entry.emoji}</Text>
        </Pressable>
      ))}
      {missing > 0
        ? SPACER_INDICES.slice(0, missing).map((i) => <View key={`sp-${i}`} style={styles.cell} />)
        : null}
    </View>
  );
});

export const EmojiPicker = memo(function EmojiPicker({
  height = 285,
  mode = 'composer',
  onSelectEmoji,
  onSelectSticker,
  onBackspace,
}: {
  height?: number;
  mode?: 'composer' | 'reaction';
  onSelectEmoji: (emoji: string) => void;
  onSelectSticker?: (emoji: string) => void;
  onBackspace?: () => void;
}) {
  const { palette } = useRelayTheme();
  const [panelTab, setPanelTab] = useState<'emoji' | 'sticker'>('emoji');
  const [activeGroupId, setActiveGroupId] = useState<string>(ALL_GROUPS[0]?.id ?? 'smileys_emotion');
  const [query, setQuery] = useState('');
  const [recent, setRecent] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    void relayDb.getSetting(RECENT_KEY).then((raw) => {
      if (!active || !raw) return;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          setRecent(parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT));
        }
      } catch {
        // Ignore malformed cache.
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const recordRecent = useCallback((emoji: string) => {
    setRecent((prev) => {
      const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, MAX_RECENT);
      void relayDb.setSetting(RECENT_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const handlePick = useCallback(
    (emoji: string) => {
      hapticSelection();
      recordRecent(emoji);
      onSelectEmoji(emoji);
    },
    [onSelectEmoji, recordRecent]
  );

  const visibleEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      return ALL_EMOJIS.filter(
        (e) =>
          (e.nameLower ?? '').includes(q) ||
          (e.slugLower ?? '').includes(q) ||
          e.emoji === q
      ).slice(0, 240);
    }
    if (activeGroupId === 'recent') {
      return recent.map((emoji) => ({ emoji, name: emoji, slug: emoji }));
    }
    return GROUPS_BY_ID.get(activeGroupId)?.emojis ?? [];
  }, [activeGroupId, query, recent]);

  const rows = useMemo(
    () => chunkRows(visibleEntries, COLS, query ? 'q' : activeGroupId),
    [activeGroupId, query, visibleEntries]
  );

  const keyExtractor = useCallback((row: EmojiRowItem) => row.key, []);

  const getItemLayout = useCallback(
    (_data: ArrayLike<EmojiRowItem> | null | undefined, index: number) => ({
      length: ROW_HEIGHT,
      offset: ROW_HEIGHT * index,
      index,
    }),
    []
  );

  const renderRow = useCallback(
    ({ item: row }: { item: EmojiRowItem }) => (
      <EmojiGridRow
        entries={row.entries}
        pressedBg={palette.backgroundElement}
        onPick={handlePick}
      />
    ),
    [handlePick, palette.backgroundElement]
  );

  const emptyComponent = useMemo(
    () => (
      <View style={styles.emptyWrap}>
        <Text style={[styles.emptyText, { color: palette.textMuted }]}>
          No matching emojis
        </Text>
      </View>
    ),
    [palette.textMuted]
  );

  return (
    <View style={[styles.container, { height }]}>
      {/* Top mode switcher + search */}
      <View style={styles.topRow}>
        <View
          style={[
            styles.searchBox,
            { backgroundColor: palette.backgroundElement, borderColor: palette.border },
          ]}>
          <Search size={14} color={palette.textMuted} />
          <TextInput
            value={query}
            onChangeText={(t) => {
              setQuery(t);
              if (panelTab !== 'emoji') setPanelTab('emoji');
            }}
            placeholder="Search all emojis…"
            placeholderTextColor={palette.textMuted}
            style={[styles.searchInput, { color: palette.text }]}
          />
          {query ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <X size={13} color={palette.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {mode === 'composer' && onSelectSticker ? (
          <View style={[styles.modePills, { backgroundColor: palette.backgroundElement }]}>
            <Pressable
              onPress={() => setPanelTab('emoji')}
              style={[
                styles.modeBtn,
                panelTab === 'emoji' ? { backgroundColor: Brand.lime } : null,
              ]}>
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: '800',
                  color: panelTab === 'emoji' ? Brand.limeInk : palette.textSecondary,
                }}>
                Emoji
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setPanelTab('sticker')}
              style={[
                styles.modeBtn,
                panelTab === 'sticker' ? { backgroundColor: Brand.lime } : null,
              ]}>
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: '800',
                  color: panelTab === 'sticker' ? Brand.limeInk : palette.textSecondary,
                }}>
                Big
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {panelTab === 'sticker' && onSelectSticker ? (
        <ScrollView contentContainerStyle={styles.stickerGrid} showsVerticalScrollIndicator={false}>
          {DEFAULT_STICKERS.map((st) => (
            <Pressable
              key={st}
              onPress={() => {
                hapticSelection();
                onSelectSticker(st);
              }}
              style={({ pressed }) => [
                styles.stickerCell,
                pressed ? { backgroundColor: palette.backgroundElement } : null,
              ]}>
              <Text style={styles.stickerText}>{st}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : (
        <>
          {/* Category bar — fixed non-shrinking wrapper so ScrollView never clips vertically */}
          {!query ? (
            <View style={styles.catBarWrap}>
              <ScrollView
                horizontal
                nestedScrollEnabled
                showsHorizontalScrollIndicator={false}
                style={styles.catScroll}
                contentContainerStyle={styles.catRow}>
                {recent.length > 0 ? (
                  <Pressable
                    accessibilityLabel="Recent emojis"
                    onPress={() => setActiveGroupId('recent')}
                    style={[
                      styles.catChip,
                      activeGroupId === 'recent'
                        ? {
                            backgroundColor: palette.accentSoft,
                            borderColor: palette.accentBorder,
                          }
                        : null,
                    ]}>
                    <Text style={styles.catEmoji}>🕘</Text>
                  </Pressable>
                ) : null}
                {ALL_GROUPS.map((g) => {
                  const active = activeGroupId === g.id;
                  return (
                    <Pressable
                      key={g.id}
                      accessibilityLabel={g.label}
                      onPress={() => setActiveGroupId(g.id)}
                      style={[
                        styles.catChip,
                        active
                          ? {
                              backgroundColor: palette.accentSoft,
                              borderColor: palette.accentBorder,
                            }
                          : null,
                      ]}>
                      <Text style={styles.catEmoji}>{g.shortIcon}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}

          <FlatList
            data={rows}
            keyExtractor={keyExtractor}
            getItemLayout={getItemLayout}
            renderItem={renderRow}
            style={styles.gridList}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            initialNumToRender={10}
            maxToRenderPerBatch={10}
            windowSize={5}
            removeClippedSubviews={Platform.OS === 'android'}
            contentContainerStyle={styles.gridContent}
            ListEmptyComponent={emptyComponent}
          />

          {mode === 'composer' && onBackspace ? (
            <View style={[styles.bottomBar, { borderTopColor: palette.border }]}>
              <Text numberOfLines={1} style={[styles.countLabel, { color: palette.textMuted }]}>
                {query
                  ? `${visibleEntries.length} results`
                  : GROUPS_BY_ID.get(activeGroupId)?.label ?? 'Recent'}
              </Text>
              <Pressable
                accessibilityLabel="Delete last character"
                onPress={() => {
                  hapticSelection();
                  onBackspace();
                }}
                style={[styles.backspaceBtn, { backgroundColor: palette.backgroundElement }]}>
                <Delete size={16} color={palette.text} />
              </Pressable>
            </View>
          ) : null}
        </>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    width: '100%',
    gap: 6,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    padding: 0,
  },
  modePills: {
    flexDirection: 'row',
    borderRadius: Radii.pill,
    padding: 3,
    gap: 2,
  },
  modeBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radii.pill,
  },
  catBarWrap: {
    height: 44,
    flexShrink: 0,
    flexGrow: 0,
    justifyContent: 'center',
  },
  catScroll: {
    flexGrow: 0,
    height: 44,
  },
  catRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 2,
    paddingVertical: 3,
  },
  catChip: {
    width: 38,
    height: 36,
    flexShrink: 0,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  catEmoji: {
    fontSize: 19,
    lineHeight: 24,
    textAlign: 'center',
  },
  gridList: {
    flex: 1,
    minHeight: 0,
  },
  gridContent: {
    paddingBottom: 6,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    height: ROW_HEIGHT,
  },
  cell: {
    flex: 1,
    height: ROW_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  emojiChar: {
    fontSize: 23,
  },
  stickerGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  stickerCell: {
    width: '16.5%',
    aspectRatio: 1,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stickerText: {
    fontSize: 32,
  },
  emptyWrap: {
    alignItems: 'center',
    paddingVertical: 28,
  },
  emptyText: {
    fontSize: 13,
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 6,
    flexShrink: 0,
  },
  countLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  backspaceBtn: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: Radii.pill,
  },
});
