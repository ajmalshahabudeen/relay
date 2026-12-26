import { router } from 'expo-router';
import { ArrowLeft, Search, Star, X } from 'lucide-react-native';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Brand, Radii, type RelayPalette } from '@/constants/theme';
import { relayDb } from '@/db/database';
import { formatConversationTime } from '@/lib/format';
import { useRelayTheme } from '@/providers/theme-provider';
import type { ChatMessage } from '@/types/relay';

const DEBOUNCE_MS = 180;

const SearchResultRow = memo(function SearchResultRow({
  item,
  palette,
  onOpen,
}: {
  item: ChatMessage;
  palette: RelayPalette;
  onOpen: (conversationId: string) => void;
}) {
  return (
    <Pressable
      onPress={() => onOpen(item.conversationId)}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed ? palette.backgroundSelected : palette.card,
          borderColor: palette.border,
        },
      ]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={2} style={[styles.body, { color: palette.text }]}>
          {item.body || item.kind}
        </Text>
        <Text style={[styles.meta, { color: palette.textMuted }]}>
          {formatConversationTime(item.createdAt)}
        </Text>
      </View>
      {item.starred ? <Star size={14} color={Brand.lime} fill={Brand.lime} /> : null}
    </Pressable>
  );
});

export default function SearchScreen() {
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);
  const [results, setResults] = useState<ChatMessage[]>([]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let active = true;
    void relayDb.searchMessages(debouncedQuery, starredOnly).then((rows) => {
      if (active) setResults(rows);
    });
    return () => {
      active = false;
    };
  }, [debouncedQuery, starredOnly]);

  const handleOpen = useCallback((conversationId: string) => {
    router.push({ pathname: '/chat/[id]', params: { id: conversationId } });
  }, []);

  const keyExtractor = useCallback((m: ChatMessage) => m.id, []);

  const renderItem = useCallback(
    ({ item }: { item: ChatMessage }) => (
      <SearchResultRow item={item} palette={palette} onOpen={handleOpen} />
    ),
    [handleOpen, palette]
  );

  const listEmpty = useMemo(
    () => (
      <View style={styles.empty}>
        <Text style={{ color: palette.textSecondary, fontSize: 13 }}>
          {starredOnly ? 'No starred messages yet.' : 'No matching messages found on this device.'}
        </Text>
      </View>
    ),
    [palette.textSecondary, starredOnly]
  );

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: palette.background, paddingTop: Math.max(insets.top + 10, 18) },
      ]}>
      <View style={styles.bar}>
        <Pressable onPress={() => router.back()} hitSlop={8}>
          <ArrowLeft size={20} color={palette.text} />
        </Pressable>
        <View
          style={[
            styles.inputBox,
            { backgroundColor: palette.input, borderColor: palette.border },
          ]}>
          <Search size={15} color={palette.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            autoFocus
            placeholder="Search local messages…"
            placeholderTextColor={palette.textMuted}
            returnKeyType="search"
            style={[styles.input, { color: palette.text }]}
          />
          {query ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <X size={15} color={palette.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <View style={styles.filterRow}>
        <Pressable
          onPress={() => setStarredOnly((v) => !v)}
          style={[
            styles.chip,
            {
              backgroundColor: starredOnly ? Brand.lime : palette.backgroundElement,
              borderColor: starredOnly ? Brand.lime : palette.border,
            },
          ]}>
          <Star
            size={12}
            color={starredOnly ? Brand.limeInk : palette.textSecondary}
            fill={starredOnly ? Brand.limeInk : 'none'}
          />
          <Text
            style={{
              fontSize: 12,
              fontWeight: '800',
              color: starredOnly ? Brand.limeInk : palette.textSecondary,
            }}>
            Starred only
          </Text>
        </Pressable>
      </View>

      <FlatList
        data={results}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        initialNumToRender={16}
        maxToRenderPerBatch={12}
        windowSize={9}
        removeClippedSubviews={Platform.OS === 'android'}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 32, gap: 6 }}
        ListEmptyComponent={listEmpty}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: 10 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  inputBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  input: { flex: 1, fontSize: 13.5, padding: 0 },
  filterRow: { flexDirection: 'row', paddingHorizontal: 14 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  body: { fontSize: 13.5, fontWeight: '600' },
  meta: { fontSize: 11 },
  empty: { alignItems: 'center', paddingVertical: 48 },
});
