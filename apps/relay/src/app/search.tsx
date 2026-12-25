import { router } from 'expo-router';
import { ArrowLeft, Search, Star, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Brand, Radii } from '@/constants/theme';
import { relayDb } from '@/db/database';
import { formatConversationTime } from '@/lib/format';
import { useRelayTheme } from '@/providers/theme-provider';
import type { ChatMessage } from '@/types/relay';

export default function SearchScreen() {
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);
  const [results, setResults] = useState<ChatMessage[]>([]);

  useEffect(() => {
    void relayDb.searchMessages(query, starredOnly).then(setResults);
  }, [query, starredOnly]);

  return (
    <View style={[styles.root, { backgroundColor: palette.background, paddingTop: Math.max(insets.top + 10, 18) }]}>
      <View style={styles.bar}>
        <Pressable onPress={() => router.back()} hitSlop={8}>
          <ArrowLeft size={20} color={palette.text} />
        </Pressable>
        <View style={[styles.inputBox, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <Search size={16} color={palette.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            autoFocus
            placeholder="Search local messages…"
            placeholderTextColor={palette.textMuted}
            style={[styles.input, { color: palette.text }]}
          />
          {query ? (
            <Pressable onPress={() => setQuery('')}>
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
              backgroundColor: starredOnly ? Brand.lime : palette.card,
              borderColor: starredOnly ? Brand.lime : palette.border,
            },
          ]}>
          <Star
            size={13}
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
        keyExtractor={(m) => m.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32, gap: 8 }}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => router.push({ pathname: '/chat/[id]', params: { id: item.conversationId } })}
            style={[styles.row, { backgroundColor: palette.card, borderColor: palette.border }]}>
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
        )}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={{ color: palette.textSecondary, fontSize: 13 }}>
              {starredOnly ? 'No starred messages yet.' : 'No matching messages found on this device.'}
            </Text>
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: 12 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  inputBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  input: { flex: 1, fontSize: 14, padding: 0 },
  filterRow: { flexDirection: 'row', paddingHorizontal: 16 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 13,
  },
  body: { fontSize: 14, fontWeight: '600' },
  meta: { fontSize: 11 },
  empty: { alignItems: 'center', paddingVertical: 48 },
});
