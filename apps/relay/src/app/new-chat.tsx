import { router } from 'expo-router';
import { Bookmark, Check, Hash, Search, Users, X } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

export default function NewChatScreen() {
  const { user, users, onlineUserIds, createConversation } = useRelay();
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<'direct' | 'group' | 'code'>('direct');
  const [query, setQuery] = useState('');
  const [groupTitle, setGroupTitle] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inviteCode, setInviteCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);
  const contacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users
      .filter((u) => u.id !== user?.id && !u.isBlocked)
      .filter((u) =>
        q
          ? u.name.toLowerCase().includes(q) ||
            (u.username ?? '').toLowerCase().includes(q)
          : true
      );
  }, [query, user?.id, users]);

  const toggleSelect = (uid: string) => {
    setSelectedIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleStartDirect = async (peerUserId: string) => {
    setBusy(true);
    setError(null);
    const res = await createConversation({ kind: 'direct', peerUserId });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    router.replace({ pathname: '/chat/[id]', params: { id: res.conversationId } });
  };

  const handleCreateGroup = async () => {
    if (!groupTitle.trim()) {
      setError('Enter a group name.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await createConversation({
      kind: 'group',
      title: groupTitle.trim(),
      memberIds: selectedIds,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    router.replace({ pathname: '/chat/[id]', params: { id: res.conversationId } });
  };

  const handleJoinCode = async () => {
    if (!inviteCode.trim()) {
      setError('Enter a group invite code.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await createConversation({
      kind: 'group',
      inviteCode: inviteCode.trim().toUpperCase(),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    router.replace({ pathname: '/chat/[id]', params: { id: res.conversationId } });
  };

  return (
    <View style={[styles.root, { backgroundColor: palette.background, paddingTop: Math.max(insets.top + 10, 18) }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: palette.text }]}>New chat</Text>
        <Pressable onPress={() => router.back()} style={[styles.closeBtn, { backgroundColor: palette.backgroundElement }]}>
          <X size={18} color={palette.text} />
        </Pressable>
      </View>

      <View style={[styles.tabs, { backgroundColor: palette.card, borderColor: palette.border }]}>
        {[
          { id: 'direct', label: 'Direct' },
          { id: 'group', label: 'New group' },
          { id: 'code', label: 'Invite code' },
        ].map((t) => {
          const active = mode === t.id;
          return (
            <Pressable
              key={t.id}
              onPress={() => {
                setMode(t.id as typeof mode);
                setError(null);
              }}
              style={[styles.tabBtn, active ? { backgroundColor: Brand.lime } : null]}>
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: '800',
                  color: active ? Brand.limeInk : palette.textSecondary,
                }}>
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {error ? (
        <Text style={{ color: palette.danger, fontSize: 13, fontWeight: '600', paddingHorizontal: 16 }}>
          {error}
        </Text>
      ) : null}

      <ScrollView contentContainerStyle={styles.body}>
        {mode === 'code' ? (
          <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border }]}>
            <Hash size={22} color={palette.accentText} />
            <Text style={[styles.cardTitle, { color: palette.text }]}>Join group by code</Text>
            <TextInput
              value={inviteCode}
              onChangeText={(t) => setInviteCode(t.toUpperCase())}
              placeholder="A1B2C3D4"
              placeholderTextColor={palette.textMuted}
              autoCapitalize="characters"
              style={[
                styles.input,
                { color: palette.text, backgroundColor: palette.input, borderColor: palette.borderStrong, fontFamily: Fonts.mono },
              ]}
            />
            <Pressable
              disabled={busy}
              onPress={() => void handleJoinCode()}
              style={[styles.primaryBtn, { backgroundColor: Brand.lime, opacity: busy ? 0.6 : 1 }]}>
              <Text style={[styles.primaryText, { color: Brand.limeInk }]}>Join group</Text>
            </Pressable>
          </View>
        ) : (
          <>
            {mode === 'group' ? (
              <TextInput
                value={groupTitle}
                onChangeText={setGroupTitle}
                placeholder="Group name"
                placeholderTextColor={palette.textMuted}
                style={[
                  styles.input,
                  { color: palette.text, backgroundColor: palette.card, borderColor: palette.borderStrong },
                ]}
              />
            ) : (
              <Pressable
                onPress={async () => {
                  const res = await createConversation({ kind: 'self' });
                  if (res.ok) router.replace({ pathname: '/chat/[id]', params: { id: res.conversationId } });
                }}
                style={[styles.personRow, { backgroundColor: palette.card, borderColor: palette.border }]}>
                <View style={[styles.selfIcon, { backgroundColor: Brand.lime }]}>
                  <Bookmark size={18} color={Brand.limeInk} strokeWidth={2.4} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.personName, { color: palette.text }]}>Saved Notes (self-chat)</Text>
                  <Text style={[styles.personSub, { color: palette.textSecondary }]}>
                    Private messages to yourself
                  </Text>
                </View>
              </Pressable>
            )}

            <View style={[styles.searchBox, { backgroundColor: palette.card, borderColor: palette.border }]}>
              <Search size={16} color={palette.textMuted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search users on your server…"
                placeholderTextColor={palette.textMuted}
                style={[styles.searchInput, { color: palette.text }]}
              />
            </View>

            {contacts.map((person) => {
              const selected = selectedIds.includes(person.id);
              return (
                <Pressable
                  key={person.id}
                  disabled={busy}
                  onPress={() =>
                    mode === 'group'
                      ? toggleSelect(person.id)
                      : void handleStartDirect(person.id)
                  }
                  style={[
                    styles.personRow,
                    {
                      backgroundColor: palette.card,
                      borderColor: selected ? Brand.lime : palette.border,
                    },
                  ]}>
                  <RelayAvatar
                    name={person.name}
                    image={person.image}
                    seed={person.id}
                    size={44}
                    online={onlineSet.has(person.id)}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.personName, { color: palette.text }]}>{person.name}</Text>
                    <Text style={[styles.personSub, { color: palette.textSecondary, fontFamily: Fonts.mono }]}>
                      @{person.username || person.displayUsername}
                    </Text>
                  </View>
                  {mode === 'group' ? (
                    <View
                      style={[
                        styles.checkCircle,
                        {
                          backgroundColor: selected ? Brand.lime : palette.backgroundElement,
                        },
                      ]}>
                      {selected ? <Check size={14} color={Brand.limeInk} strokeWidth={3} /> : null}
                    </View>
                  ) : null}
                </Pressable>
              );
            })}

            {contacts.length === 0 ? (
              <View style={styles.empty}>
                <Users size={24} color={palette.textMuted} />
                <Text style={{ color: palette.textSecondary, fontSize: 13 }}>
                  No other active users yet. Register a second device or add one in the admin dashboard.
                </Text>
              </View>
            ) : null}

            {mode === 'group' ? (
              <Pressable
                disabled={busy}
                onPress={() => void handleCreateGroup()}
                style={[styles.primaryBtn, { backgroundColor: Brand.lime, marginTop: 8, opacity: busy ? 0.6 : 1 }]}>
                <Text style={[styles.primaryText, { color: Brand.limeInk }]}>
                  Create group ({selectedIds.length} selected)
                </Text>
              </Pressable>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: 14 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  title: { fontSize: 24, fontWeight: '900', letterSpacing: -0.6 },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabs: {
    flexDirection: 'row',
    marginHorizontal: 16,
    padding: 4,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: Radii.pill,
  },
  body: {
    paddingHorizontal: 16,
    paddingBottom: 32,
    gap: 10,
  },
  card: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 20,
    gap: 12,
  },
  cardTitle: { fontSize: 16, fontWeight: '800' },
  input: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  searchInput: { flex: 1, fontSize: 14, padding: 0 },
  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  selfIcon: {
    width: 44,
    height: 44,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  personName: { fontSize: 15, fontWeight: '800' },
  personSub: { fontSize: 12 },
  checkCircle: {
    width: 24,
    height: 24,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtn: {
    borderRadius: Radii.pill,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryText: { fontSize: 14, fontWeight: '800' },
  empty: {
    alignItems: 'center',
    paddingVertical: 28,
    gap: 8,
  },
});
