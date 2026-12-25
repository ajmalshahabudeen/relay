import { BlurTargetView } from 'expo-blur';
import { Plus, Send, X } from 'lucide-react-native';
import type { ComponentRef } from 'react';
import { useRef, useState } from 'react';
import {
  Modal,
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
import { GlassSurface } from '@/components/glass-surface';
import { BottomTabInset, Brand, Radii } from '@/constants/theme';
import { formatConversationTime } from '@/lib/format';
import { useRegisterTabBlurTarget } from '@/providers/blur-target-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { StatusItem } from '@/types/relay';

const BG_SWATCHES = ['#0E0F13', '#19260B', '#1C2C3A', '#3B1D36', '#2B1D14', '#13312A'];

export default function StatusScreen() {
  const { user, statuses, refreshStatuses, createStatus } = useRelay();
  const { palette } = useRelayTheme();
  const blurTargetRef = useRegisterTabBlurTarget('status');
  const viewerBlurRef = useRef<ComponentRef<typeof View> | null>(null);
  const insets = useSafeAreaInsets();

  const [refreshing, setRefreshing] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [bgColor, setBgColor] = useState(BG_SWATCHES[1] ?? '#19260B');
  const [audience, setAudience] = useState<'contacts' | 'selected' | 'except'>('contacts');
  const [posting, setPosting] = useState(false);
  const [viewing, setViewing] = useState<StatusItem | null>(null);

  const handlePost = async () => {
    if (!draft.trim()) return;
    setPosting(true);
    const res = await createStatus({ text: draft.trim(), bgColor, audience });
    setPosting(false);
    if (res.ok) {
      setDraft('');
      setComposerOpen(false);
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <BlurTargetView ref={blurTargetRef} style={{ flex: 1 }}>
      <ScrollView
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
              await refreshStatuses();
              setRefreshing(false);
            }}
            tintColor={Brand.lime}
          />
        }>
        <View style={styles.headerRow}>
          <Text style={[styles.pageTitle, { color: palette.text }]}>Status</Text>
          <Pressable
            onPress={() => setComposerOpen(true)}
            style={[styles.addBtn, { backgroundColor: Brand.lime }]}>
            <Plus size={18} color={Brand.limeInk} strokeWidth={2.6} />
            <Text style={[styles.addBtnText, { color: Brand.limeInk }]}>New update</Text>
          </Pressable>
        </View>

        {/* My status card */}
        <Pressable
          onPress={() => setComposerOpen(true)}
          style={[styles.myCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <View>
            <RelayAvatar name={user?.name} image={user?.image} seed={user?.id} size={52} />
            <View style={[styles.plusDot, { backgroundColor: Brand.lime, borderColor: palette.card }]}>
              <Plus size={12} color={Brand.limeInk} strokeWidth={3} />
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

        {statuses.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>Quiet right now</Text>
            <Text style={[styles.cardSub, { color: palette.textSecondary, textAlign: 'center' }]}>
              Status updates disappear automatically after 24 hours.
            </Text>
          </View>
        ) : (
          <View style={styles.list}>
            {statuses.map((s) => (
              <Pressable
                key={s.id}
                onPress={() => setViewing(s)}
                style={[styles.statusRow, { backgroundColor: palette.card, borderColor: palette.border }]}>
                <View style={styles.ring}>
                  <RelayAvatar
                    name={s.author?.name || 'User'}
                    image={s.author?.image}
                    seed={s.authorId}
                    size={46}
                  />
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.cardTitle, { color: palette.text }]}>
                    {s.authorId === user?.id ? 'You' : s.author?.name || 'Relay user'}
                  </Text>
                  <Text numberOfLines={1} style={[styles.cardSub, { color: palette.textSecondary }]}>
                    {s.text}
                  </Text>
                </View>
                <Text style={[styles.timeText, { color: palette.textMuted }]}>
                  {formatConversationTime(s.createdAt)}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
      </BlurTargetView>

      {/* Composer modal */}
      <Modal visible={composerOpen} animationType="slide" onRequestClose={() => setComposerOpen(false)}>
        <View style={[styles.composer, { backgroundColor: bgColor, paddingTop: Math.max(insets.top + 12, 24), paddingBottom: Math.max(insets.bottom + 16, 24) }]}>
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
                      backgroundColor:
                        audience === a ? Brand.lime : 'rgba(255,255,255,0.14)',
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
      <Modal visible={Boolean(viewing)} animationType="fade" onRequestClose={() => setViewing(null)}>
        {viewing ? (
          <View style={[styles.viewer, { backgroundColor: viewing.bgColor, paddingTop: Math.max(insets.top + 16, 28) }]}>
            <BlurTargetView ref={viewerBlurRef} style={StyleSheet.absoluteFill}>
              <View style={styles.viewerCenter}>
                <Text style={styles.viewerText}>{viewing.text}</Text>
              </View>
            </BlurTargetView>
            <Pressable onPress={() => setViewing(null)} style={{ flex: 1 }}>
              <View style={styles.viewerBar}>
                <View style={[styles.viewerProgress, { backgroundColor: Brand.lime }]} />
              </View>
              <View style={styles.viewerHead}>
                <RelayAvatar name={viewing.author?.name || 'User'} seed={viewing.authorId} size={38} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.viewerAuthor}>
                    {viewing.authorId === user?.id ? 'You' : viewing.author?.name || 'Relay user'}
                  </Text>
                  <Text style={styles.viewerTime}>
                    {formatConversationTime(viewing.createdAt)} · {viewing.audience}
                  </Text>
                </View>
                <GlassSurface
                  variant="subtle"
                  borderRadius={999}
                  blurTarget={viewerBlurRef}
                  contentStyle={{ padding: 8 }}>
                  <X size={18} color="#FFFFFF" />
                </GlassSurface>
              </View>
            </Pressable>
          </View>
        ) : null}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pageTitle: {
    fontSize: 30,
    fontWeight: '900',
    letterSpacing: -1,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  addBtnText: {
    fontSize: 13,
    fontWeight: '800',
  },
  myCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 14,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
  },
  plusDot: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 22,
    height: 22,
    borderRadius: 999,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
    marginTop: 4,
  },
  list: { gap: 8 },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  ring: {
    padding: 2,
    borderRadius: 19,
    borderWidth: 2,
    borderColor: Brand.lime,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  cardSub: {
    fontSize: 13,
  },
  timeText: {
    fontSize: 11,
  },
  emptyCard: {
    padding: 28,
    borderRadius: 24,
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
  viewer: {
    flex: 1,
    paddingHorizontal: 20,
  },
  viewerBar: {
    height: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.24)',
    overflow: 'hidden',
    marginBottom: 14,
  },
  viewerProgress: {
    width: '100%',
    height: '100%',
  },
  viewerHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  viewerAuthor: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  viewerTime: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 12,
  },
  viewerCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  viewerText: {
    color: '#FFFFFF',
    fontSize: 32,
    fontWeight: '900',
    textAlign: 'center',
    lineHeight: 40,
  },
});
