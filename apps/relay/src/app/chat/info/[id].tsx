import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft,
  Ban,
  Check,
  Copy,
  Crown,
  LogOut,
  Share2,
  Shield,
  Timer,
  Trash2,
} from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { InviteMatrix } from '@/components/qr-matrix';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { buildGroupInviteLink } from '@/lib/deep-link';
import {
  formatDisappearingLabel,
  getConversationDisplayTitle,
  getConversationPeer,
} from '@/lib/format';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

const TIMERS = [
  { label: 'Off', seconds: 0 },
  { label: '24h', seconds: 86400 },
  { label: '7d', seconds: 604800 },
  { label: '90d', seconds: 7776000 },
];

export default function ChatInfoScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = String(id ?? '');
  const {
    user,
    users,
    conversations,
    updateConversation,
    manageGroupMember,
    toggleBlockUser,
  } = useRelay();
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();

  const [copied, setCopied] = useState(false);

  const conv = conversations.find((c) => c.id === conversationId);
  if (!conv) {
    return (
      <View style={[styles.root, styles.center, { backgroundColor: palette.background }]}>
        <Text style={{ color: palette.textSecondary }}>Conversation not found.</Text>
      </View>
    );
  }

  const title = getConversationDisplayTitle(conv, user?.id);
  const peer = getConversationPeer(conv, user?.id);
  const isGroup = conv.kind === 'group';
  const amAdmin = conv.myRole === 'admin';
  const peerBlocked = peer ? users.find((u) => u.id === peer.id)?.isBlocked ?? false : false;

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: palette.background }]}
      contentContainerStyle={{
        paddingTop: Math.max(insets.top + 14, 24),
        paddingHorizontal: 16,
        paddingBottom: Math.max(insets.bottom + 28, 36),
        gap: 16,
      }}>
      <Pressable onPress={() => router.back()} style={styles.backRow}>
        <ArrowLeft size={20} color={palette.text} />
        <Text style={[styles.backText, { color: palette.text }]}>Back</Text>
      </Pressable>

      <View style={[styles.hero, { backgroundColor: palette.card, borderColor: palette.border }]}>
        <RelayAvatar name={title} image={conv.avatar || peer?.image} seed={conv.id} kind={conv.kind} size={78} />
        <Text style={[styles.heroTitle, { color: palette.text }]}>{title}</Text>
        <Text style={[styles.heroSub, { color: palette.textSecondary }]}>
          {isGroup
            ? `${conv.members.length} members`
            : peer?.username
              ? `@${peer.username}`
              : conv.description || 'Private chat'}
        </Text>
      </View>

      {/* Disappearing Messages Timer */}
      <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border }]}>
        <View style={styles.cardHead}>
          <Timer size={16} color={palette.accentText} />
          <Text style={[styles.cardTitle, { color: palette.text }]}>
            Disappearing messages ({formatDisappearingLabel(conv.disappearingSeconds)})
          </Text>
        </View>
        <View style={[styles.segRow, { backgroundColor: palette.backgroundElement }]}>
          {TIMERS.map((t) => {
            const active = (conv.disappearingSeconds ?? 0) === t.seconds;
            return (
              <Pressable
                key={t.label}
                onPress={() =>
                  void updateConversation(conv.id, {
                    disappearingSeconds: t.seconds === 0 ? null : t.seconds,
                  })
                }
                style={[styles.segBtn, active ? { backgroundColor: Brand.lime } : null]}>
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
      </View>

      {isGroup && conv.inviteCode ? (
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border, alignItems: 'center', gap: 12 }]}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>Group invite link</Text>
          <InviteMatrix value={buildGroupInviteLink(conv.inviteCode)} size={140} />
          <View style={styles.inviteActionRow}>
            <Pressable
              onPress={async () => {
                await Clipboard.setStringAsync(conv.inviteCode || '');
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              style={[styles.copyPill, { backgroundColor: palette.accentSoft }]}>
              {copied ? (
                <Check size={14} color={palette.accentText} />
              ) : (
                <Copy size={14} color={palette.accentText} />
              )}
              <Text style={{ color: palette.accentText, fontFamily: Fonts.mono, fontWeight: '800', fontSize: 13 }}>
                {conv.inviteCode}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                const link = buildGroupInviteLink(conv.inviteCode || '');
                void Share.share({
                  message: `Join "${title}" on Relay: ${link}`,
                }).catch(() => {});
              }}
              style={[styles.copyPill, { backgroundColor: Brand.lime }]}>
              <Share2 size={14} color={Brand.limeInk} strokeWidth={2.4} />
              <Text style={{ color: Brand.limeInk, fontWeight: '800', fontSize: 13 }}>
                Share link
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {isGroup ? (
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>Members</Text>
          {conv.members.map((m) => (
            <View key={m.userId} style={styles.memberRow}>
              <RelayAvatar name={m.user.name} image={m.user.image} seed={m.userId} size={38} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.memberName, { color: palette.text }]}>
                  {m.user.name}
                  {m.userId === user?.id ? ' (you)' : ''}
                </Text>
                <Text style={[styles.memberRole, { color: m.role === 'admin' ? palette.accentText : palette.textMuted }]}>
                  {m.role === 'admin' ? 'Admin' : 'Member'}
                </Text>
              </View>
              {amAdmin && m.userId !== user?.id ? (
                <View style={styles.adminActions}>
                  <Pressable
                    onPress={() =>
                      void manageGroupMember(
                        conv.id,
                        m.userId,
                        m.role === 'admin' ? 'demote' : 'promote'
                      )
                    }
                    style={[styles.miniBtn, { backgroundColor: palette.backgroundElement }]}>
                    {m.role === 'admin' ? (
                      <Shield size={14} color={palette.textSecondary} />
                    ) : (
                      <Crown size={14} color={palette.accentText} />
                    )}
                  </Pressable>
                  <Pressable
                    onPress={() => void manageGroupMember(conv.id, m.userId, 'remove')}
                    style={[styles.miniBtn, { backgroundColor: palette.dangerSoft }]}>
                    <Trash2 size={14} color={palette.danger} />
                  </Pressable>
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {peer ? (
        <Pressable
          onPress={() => void toggleBlockUser(peer.id, !peerBlocked)}
          style={[
            styles.dangerBtn,
            { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder },
          ]}>
          <Ban size={16} color={palette.danger} />
          <Text style={[styles.dangerText, { color: palette.danger }]}>
            {peerBlocked ? `Unblock ${peer.name}` : `Block ${peer.name}`}
          </Text>
        </Pressable>
      ) : null}

      {isGroup ? (
        <Pressable
          onPress={async () => {
            if (!user?.id) return;
            await manageGroupMember(conv.id, user.id, 'remove');
            router.replace('/(tabs)/chats');
          }}
          style={[
            styles.dangerBtn,
            { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder },
          ]}>
          <LogOut size={16} color={palette.danger} />
          <Text style={[styles.dangerText, { color: palette.danger }]}>Leave group</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  backText: { fontSize: 15, fontWeight: '700' },
  hero: {
    borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  heroTitle: { fontSize: 22, fontWeight: '900', letterSpacing: -0.5 },
  heroSub: { fontSize: 13 },
  card: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
    gap: 12,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { fontSize: 14, fontWeight: '800' },
  segRow: { flexDirection: 'row', borderRadius: Radii.pill, padding: 4, gap: 4 },
  segBtn: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: Radii.pill },
  inviteActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  copyPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: Radii.pill,
  },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  memberName: { fontSize: 14, fontWeight: '700' },
  memberRole: { fontSize: 11, fontWeight: '700' },
  adminActions: { flexDirection: 'row', gap: 6 },
  miniBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dangerText: { fontSize: 14, fontWeight: '800' },
});
