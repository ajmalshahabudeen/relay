import { BlurTargetView } from 'expo-blur';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import * as Linking from 'expo-linking';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft,
  BarChart3,
  Camera,
  ChevronDown,
  Copy,
  Edit3,
  Eye,
  FileAudio,
  FileText,
  Film,
  Image as ImageIcon,
  Mic,
  Pause,
  Pencil,
  Phone,
  Pin,
  Play,
  Plus,
  Reply,
  RotateCcw,
  Send,
  Smile,
  Square,
  Star,
  Timer,
  Trash2,
  UserPlus,
  Video,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { BlurredOverlay } from '@/components/blurred-overlay';
import { GlassSurface } from '@/components/glass-surface';
import { MessageTicks } from '@/components/message-ticks';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { relayDb } from '@/db/database';
import { relayFetch } from '@/lib/api-client';
import { deepLinkToInternalHref, parseRelayDeepLink } from '@/lib/deep-link';
import {
  extractFirstUrl,
  formatBytes,
  formatDateSeparator,
  formatDisappearingLabel,
  formatDuration,
  formatLastSeen,
  formatShortTime,
  getConversationDisplayTitle,
  getConversationPeer,
  parseRichMessage,
} from '@/lib/format';
import { hapticImpact } from '@/lib/haptics';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { AttachmentMeta, ChatMessage, PollData } from '@/types/relay';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const STICKERS = ['🚀', '🔥', '✅', '💯', '🎉', '🫡', '🤝', '⚡', '💚', '👋', '🧠', '🔒'];

function RichBody({
  text,
  color,
  accentColor,
}: {
  text: string;
  color: string;
  accentColor: string;
}) {
  const segments = parseRichMessage(text);
  return (
    <Text style={[styles.msgText, { color }]}>
      {segments.map((seg, i) => {
        if (seg.type === 'bold') {
          return (
            <Text key={i} style={{ fontWeight: '800' }}>
              {seg.value}
            </Text>
          );
        }
        if (seg.type === 'italic') {
          return (
            <Text key={i} style={{ fontStyle: 'italic' }}>
              {seg.value}
            </Text>
          );
        }
        if (seg.type === 'strike') {
          return (
            <Text key={i} style={{ textDecorationLine: 'line-through' }}>
              {seg.value}
            </Text>
          );
        }
        if (seg.type === 'code') {
          return (
            <Text
              key={i}
              style={{ fontFamily: Fonts.mono, fontSize: 13 }}>
              {seg.value}
            </Text>
          );
        }
        if (seg.type === 'url') {
          return (
            <Text
              key={i}
              onPress={() => {
                const parsed = parseRelayDeepLink(seg.value);
                const internalHref = deepLinkToInternalHref(parsed);
                if (internalHref) {
                  router.push(internalHref);
                  return;
                }
                void Linking.openURL(seg.value).catch(() => {});
              }}
              style={{ color: accentColor, textDecorationLine: 'underline' }}>
              {seg.value}
            </Text>
          );
        }
        return <Text key={i}>{seg.value}</Text>;
      })}
    </Text>
  );
}

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = String(id ?? '');
  const {
    user,
    users,
    serverUrl,
    token,
    conversations,
    onlineUserIds,
    typingByConversation,
    prefs,
    subscribeEvent,
    sendMessage,
    editMessage,
    deleteMessageForEveryone,
    toggleReaction,
    votePoll,
    sendReceipts,
    sendTyping,
    startCall,
    activeConversationIdRef,
  } = useRelay();
  const { palette, isDark } = useRelayTheme();
  const insets = useSafeAreaInsets();
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);
  const flatListRef = useRef<FlatList<ChatMessage> | null>(null);

  const conversation = useMemo(
    () => conversations.find((c) => c.id === conversationId) ?? null,
    [conversationId, conversations]
  );
  const peer = conversation ? getConversationPeer(conversation, user?.id) : null;
  const title = conversation ? getConversationDisplayTitle(conversation, user?.id) : 'Chat';
  const isPeerOnline = peer ? onlineUserIds.includes(peer.id) : false;
  const typingList = typingByConversation[conversationId] ?? [];

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [composer, setComposer] = useState(conversation?.draft ?? '');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [selectedMsg, setSelectedMsg] = useState<ChatMessage | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [stickerOpen, setStickerOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [viewOnce, setViewOnce] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Poll composer state
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOpt1, setPollOpt1] = useState('');
  const [pollOpt2, setPollOpt2] = useState('');

  // Voice recording mock/timer state (real expo-audio integration noted in todo-file.md)
  const [recording, setRecording] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 1.5 | 2>(1);

  const typingStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    activeConversationIdRef.current = conversationId;
    return () => {
      if (activeConversationIdRef.current === conversationId) {
        activeConversationIdRef.current = null;
      }
    };
  }, [activeConversationIdRef, conversationId]);

  const loadLocalAndRemote = useCallback(async () => {
    if (!conversationId) return;
    const local = await relayDb.getMessages(conversationId, 120);
    setMessages(local);

    if (serverUrl && token) {
      const res = await relayFetch<{ messages: ChatMessage[] }>(
        serverUrl,
        `/api/client/conversations/${encodeURIComponent(conversationId)}/messages?limit=80`,
        { token }
      );
      if (res.ok && Array.isArray(res.data.messages)) {
        const mapped = res.data.messages.map((m) => ({
          ...m,
          status: m.receipts?.some((r) => r.userId !== user?.id && r.readAt)
            ? ('read' as const)
            : m.receipts?.some((r) => r.userId !== user?.id && r.deliveredAt)
              ? ('delivered' as const)
              : ('sent' as const),
        }));
        await relayDb.upsertMessages(mapped);
        const refreshed = await relayDb.getMessages(conversationId, 120);
        setMessages(refreshed);

        const unreadIds = mapped
          .filter((m) => m.senderId !== user?.id && !m.deletedForEveryoneAt)
          .map((m) => m.id);
        if (unreadIds.length > 0) {
          void sendReceipts(conversationId, unreadIds, 'read');
        }
      }
    }
  }, [conversationId, sendReceipts, serverUrl, token, user?.id]);

  useEffect(() => {
    void loadLocalAndRemote();
  }, [loadLocalAndRemote]);

  // Live WebSocket updates for this conversation
  useEffect(() => {
    const unsub = subscribeEvent((type, data) => {
      if (data.conversationId !== conversationId) return;
      if (type === 'chat.message' || type === 'chat.event') {
        void loadLocalAndRemote();
      }
    });
    return unsub;
  }, [conversationId, loadLocalAndRemote, subscribeEvent]);

  // Recording timer
  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setRecordSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [recording]);

  // Persist draft in SQLite
  const handleComposerChange = (value: string) => {
    setComposer(value);
    void relayDb.updateDraft(conversationId, value);
    if (value.trim().length > 0) {
      sendTyping(conversationId, true);
      if (typingStopRef.current) clearTimeout(typingStopRef.current);
      typingStopRef.current = setTimeout(() => sendTyping(conversationId, false), 2500);
    } else {
      sendTyping(conversationId, false);
    }
  };

  const handleSend = async () => {
    const trimmed = composer.trim();
    if (!trimmed) return;
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    sendTyping(conversationId, false);

    if (editing) {
      await editMessage(editing.id, { body: trimmed });
      setEditing(null);
      setComposer('');
      void relayDb.updateDraft(conversationId, '');
      await loadLocalAndRemote();
      return;
    }

    const replyId = replyTo?.id ?? null;
    setComposer('');
    setReplyTo(null);
    void relayDb.updateDraft(conversationId, '');
    const res = await sendMessage({
      conversationId,
      kind: 'text',
      body: trimmed,
      replyToId: replyId,
      viewOnce,
    });
    if (viewOnce) setViewOnce(false);
    if (res.ok) {
      await loadLocalAndRemote();
      flatListRef.current?.scrollToEnd({ animated: true });
    }
  };

  const handlePickImage = async (useCamera: boolean) => {
    setAttachOpen(false);
    const perm = useCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const result = useCamera
      ? await ImagePicker.launchCameraAsync({ quality: 0.8 })
      : await ImagePicker.launchImageLibraryAsync({ quality: 0.8 });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    const meta: AttachmentMeta = {
      uri: asset.uri,
      fileName: asset.fileName || `media-${Date.now()}.jpg`,
      mimeType: asset.mimeType || 'image/jpeg',
      sizeBytes: asset.fileSize || 0,
      width: asset.width,
      height: asset.height,
      downloadState: 'local',
    };
    await sendMessage({
      conversationId,
      kind: asset.type === 'video' ? 'video' : 'image',
      body: composer.trim(),
      attachmentJson: JSON.stringify(meta),
      viewOnce,
    });
    setComposer('');
    setViewOnce(false);
    await loadLocalAndRemote();
  };

  const handlePickDocument = async () => {
    setAttachOpen(false);
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (res.canceled || !res.assets[0]) return;
    const doc = res.assets[0];
    const meta: AttachmentMeta = {
      uri: doc.uri,
      fileName: doc.name,
      mimeType: doc.mimeType || 'application/octet-stream',
      sizeBytes: doc.size || 0,
      downloadState: 'local',
    };
    await sendMessage({
      conversationId,
      kind: 'document',
      body: doc.name,
      attachmentJson: JSON.stringify(meta),
    });
    await loadLocalAndRemote();
  };

  const handleSendContact = async () => {
    setAttachOpen(false);
    const sample = users.find((u) => u.id !== user?.id) ?? user;
    if (!sample) return;
    const meta: AttachmentMeta = {
      fileName: `${sample.name}.vcf`,
      mimeType: 'text/vcard',
      sizeBytes: 120,
      contactName: sample.name,
      contactHandle: `@${sample.username || sample.displayUsername}`,
    };
    await sendMessage({
      conversationId,
      kind: 'contact',
      body: sample.name,
      attachmentJson: JSON.stringify(meta),
    });
    await loadLocalAndRemote();
  };

  const handleSendPoll = async () => {
    if (!pollQuestion.trim() || !pollOpt1.trim() || !pollOpt2.trim()) return;
    const data: PollData = {
      question: pollQuestion.trim(),
      allowMultiple: false,
      options: [
        { id: 'opt_1', text: pollOpt1.trim(), votes: [] },
        { id: 'opt_2', text: pollOpt2.trim(), votes: [] },
      ],
    };
    setPollOpen(false);
    setPollQuestion('');
    setPollOpt1('');
    setPollOpt2('');
    await sendMessage({
      conversationId,
      kind: 'poll',
      body: data.question,
      pollJson: JSON.stringify(data),
    });
    await loadLocalAndRemote();
  };

  const handleStopVoice = async () => {
    const durationMs = Math.max(1000, recordSec * 1000);
    setRecording(false);
    setRecordSec(0);
    const waveform = Array.from({ length: 18 }, (_, i) =>
      Math.max(20, Math.round(30 + Math.abs(Math.sin(i * 0.9 + durationMs)) * 70))
    );
    const meta: AttachmentMeta = {
      fileName: `voice-${Date.now()}.m4a`,
      mimeType: 'audio/m4a',
      sizeBytes: Math.round(durationMs * 4),
      durationMs,
      waveform,
      downloadState: 'local',
    };
    await sendMessage({
      conversationId,
      kind: 'voice',
      body: `Voice note (${formatDuration(durationMs / 1000)})`,
      attachmentJson: JSON.stringify(meta),
    });
    await loadLocalAndRemote();
  };

  const pinnedMessage = useMemo(
    () => [...messages].reverse().find((m) => m.pinned && !m.deletedForEveryoneAt) ?? null,
    [messages]
  );

  const messageById = useMemo(
    () => new Map(messages.map((m) => [m.id, m])),
    [messages]
  );

  const renderMessage = ({ item, index }: { item: ChatMessage; index: number }) => {
    const isMine = item.senderId === user?.id;
    const prev = index > 0 ? messages[index - 1] : null;
    const showDate =
      !prev ||
      new Date(prev.createdAt).toDateString() !== new Date(item.createdAt).toDateString();

    const replyTarget = item.replyToId ? messageById.get(item.replyToId) : null;
    let attachment: AttachmentMeta | null = null;
    if (item.attachmentJson) {
      try {
        attachment = JSON.parse(item.attachmentJson) as AttachmentMeta;
      } catch {
        attachment = null;
      }
    }
    let poll: PollData | null = null;
    if (item.pollJson) {
      try {
        poll = JSON.parse(item.pollJson) as PollData;
      } catch {
        poll = null;
      }
    }
    const groupedReactions = new Map<string, number>();
    for (const r of item.reactions ?? []) {
      groupedReactions.set(r.emoji, (groupedReactions.get(r.emoji) ?? 0) + 1);
    }

    const firstUrl = item.kind === 'text' ? extractFirstUrl(item.body) : null;
    const bubbleBg = isMine ? palette.bubbleOut : palette.bubbleIn;
    const bubbleBorder = isMine ? palette.bubbleOutBorder : palette.bubbleInBorder;
    const bubbleText = isMine ? palette.bubbleOutText : palette.bubbleInText;

    return (
      <View style={styles.msgWrap}>
        {showDate ? (
          <View style={styles.datePillWrap}>
            <GlassSurface variant="subtle" borderRadius={Radii.pill} contentStyle={styles.datePill}>
              <Text style={[styles.dateText, { color: palette.textSecondary }]}>
                {formatDateSeparator(item.createdAt)}
              </Text>
            </GlassSurface>
          </View>
        ) : null}

        <View
          style={[
            styles.bubbleAlign,
            isMine ? { alignItems: 'flex-end' } : { alignItems: 'flex-start' },
          ]}>
          <Pressable
            onLongPress={() => {
              hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
              setSelectedMsg(item);
            }}
            onPress={() => {
              if (item.status === 'failed') {
                void sendMessage({
                  conversationId,
                  kind: item.kind,
                  body: item.body,
                  existingId: item.id,
                }).then(() => loadLocalAndRemote());
              } else if (item.viewOnce && !item.viewedAt) {
                void relayDb.markMessageViewed(item.id).then(() => loadLocalAndRemote());
              }
            }}
            style={[
              styles.bubble,
              item.kind === 'sticker' ? styles.stickerBubble : null,
              item.kind !== 'sticker'
                ? {
                    backgroundColor: bubbleBg,
                    borderColor: bubbleBorder,
                    borderWidth: StyleSheet.hairlineWidth,
                  }
                : null,
            ]}>
            {item.forwardedFromId ? (
              <Text style={[styles.metaLabel, { color: palette.textMuted }]}>Forwarded</Text>
            ) : null}

            {replyTarget ? (
              <View
                style={[
                  styles.quoteBox,
                  {
                    borderLeftColor: Brand.lime,
                    backgroundColor: isDark
                      ? 'rgba(255,255,255,0.06)'
                      : 'rgba(14,15,19,0.05)',
                  },
                ]}>
                <Text numberOfLines={2} style={[styles.quoteText, { color: palette.textSecondary }]}>
                  {replyTarget.deletedForEveryoneAt
                    ? 'Deleted message'
                    : replyTarget.body || replyTarget.kind}
                </Text>
              </View>
            ) : null}

            {item.deletedForEveryoneAt ? (
              <Text style={[styles.msgText, { color: palette.textMuted, fontStyle: 'italic' }]}>
                This message was deleted
              </Text>
            ) : item.viewOnce && item.viewedAt ? (
              <Text style={[styles.msgText, { color: palette.textMuted, fontStyle: 'italic' }]}>
                View-once opened
              </Text>
            ) : item.kind === 'sticker' ? (
              <Text style={styles.stickerEmoji}>{item.body}</Text>
            ) : item.kind === 'poll' && poll ? (
              <View style={styles.pollBox}>
                <View style={styles.pollHead}>
                  <BarChart3 size={15} color={palette.accentText} />
                  <Text style={[styles.pollQ, { color: bubbleText }]}>{poll.question}</Text>
                </View>
                {poll.options.map((opt) => {
                  const totalVotes = poll.options.reduce((s, o) => s + o.votes.length, 0);
                  const pct = totalVotes > 0 ? Math.round((opt.votes.length / totalVotes) * 100) : 0;
                  const voted = opt.votes.includes(user?.id ?? '');
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => void votePoll(item.id, opt.id).then(() => loadLocalAndRemote())}
                      style={[
                        styles.pollOpt,
                        {
                          borderColor: voted ? Brand.lime : palette.borderStrong,
                        },
                      ]}>
                      <View
                        style={[
                          styles.pollFill,
                          {
                            width: `${pct}%`,
                            backgroundColor: isDark
                              ? 'rgba(165, 251, 42, 0.22)'
                              : 'rgba(165, 251, 42, 0.40)',
                          },
                        ]}
                      />
                      <Text style={[styles.pollOptText, { color: bubbleText }]}>{opt.text}</Text>
                      <Text style={[styles.pollPct, { color: palette.textSecondary }]}>
                        {opt.votes.length} ({pct}%)
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : item.kind === 'voice' && attachment ? (
              <View style={styles.voiceBox}>
                <Pressable
                  onPress={() =>
                    setPlayingVoiceId((prevId) => (prevId === item.id ? null : item.id))
                  }
                  style={[styles.voicePlay, { backgroundColor: Brand.lime }]}>
                  {playingVoiceId === item.id ? (
                    <Pause size={15} color={Brand.limeInk} />
                  ) : (
                    <Play size={15} color={Brand.limeInk} />
                  )}
                </Pressable>
                <View style={styles.waveform}>
                  {(attachment.waveform ?? [35, 65, 45, 90, 50, 75, 40, 60, 80, 35, 55, 70]).map(
                    (h, idx) => (
                      <View
                        key={idx}
                        style={[
                          styles.waveBar,
                          {
                            height: Math.max(6, (h / 100) * 24),
                            backgroundColor:
                              playingVoiceId === item.id && idx < 6
                                ? Brand.lime
                                : isDark
                                  ? 'rgba(255,255,255,0.34)'
                                  : 'rgba(14,15,19,0.28)',
                          },
                        ]}
                      />
                    )
                  )}
                </View>
                <Pressable
                  onPress={() =>
                    setPlaybackSpeed((s) => (s === 1 ? 1.5 : s === 1.5 ? 2 : 1))
                  }
                  style={[styles.speedBadge, { backgroundColor: palette.backgroundElement }]}>
                  <Text style={[styles.speedText, { color: palette.text }]}>{playbackSpeed}×</Text>
                </Pressable>
              </View>
            ) : item.kind === 'image' && attachment?.uri ? (
              <View style={{ gap: 6 }}>
                <Image
                  source={{ uri: attachment.uri }}
                  style={styles.mediaThumb}
                  contentFit="cover"
                />
                {item.body ? (
                  <RichBody text={item.body} color={bubbleText} accentColor={palette.accentText} />
                ) : null}
              </View>
            ) : (item.kind === 'video' || item.kind === 'audio') && attachment ? (
              <View style={{ gap: 6 }}>
                <View style={styles.docBox}>
                  <View style={[styles.docIcon, { backgroundColor: palette.accentSoft }]}>
                    {item.kind === 'video' ? (
                      <Film size={18} color={palette.accentText} />
                    ) : (
                      <FileAudio size={18} color={palette.accentText} />
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.docTitle, { color: bubbleText }]}>
                      {attachment.fileName}
                    </Text>
                    <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                      {formatBytes(attachment.sizeBytes)} · {item.kind === 'video' ? 'Video' : 'Audio'}
                    </Text>
                  </View>
                </View>
                {item.body ? (
                  <RichBody text={item.body} color={bubbleText} accentColor={palette.accentText} />
                ) : null}
              </View>
            ) : item.kind === 'document' && attachment ? (
              <View style={{ gap: 6 }}>
                <View style={styles.docBox}>
                  <View style={[styles.docIcon, { backgroundColor: palette.accentSoft }]}>
                    <FileText size={18} color={palette.accentText} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.docTitle, { color: bubbleText }]}>
                      {attachment.fileName}
                    </Text>
                    <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                      {formatBytes(attachment.sizeBytes)} · Saved on device
                    </Text>
                  </View>
                </View>
                {item.body && item.body !== attachment.fileName ? (
                  <RichBody text={item.body} color={bubbleText} accentColor={palette.accentText} />
                ) : null}
              </View>
            ) : item.kind === 'contact' && attachment ? (
              <View style={styles.docBox}>
                <RelayAvatar name={attachment.contactName} size={36} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.docTitle, { color: bubbleText }]}>
                    {attachment.contactName || item.body}
                  </Text>
                  <Text style={[styles.metaLabel, { color: palette.accentText }]}>
                    {attachment.contactHandle}
                  </Text>
                </View>
              </View>
            ) : (
              <>
                <RichBody text={item.body} color={bubbleText} accentColor={palette.accentText} />
                {firstUrl && prefs.linkPreviews ? (
                  <Pressable
                    onPress={() => void Linking.openURL(firstUrl).catch(() => {})}
                    style={[
                      styles.linkCard,
                      { backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(14,15,19,0.05)' },
                    ]}>
                    <Text numberOfLines={1} style={[styles.linkHost, { color: palette.accentText, fontFamily: Fonts.mono }]}>
                      {(() => {
                        try {
                          return new URL(firstUrl).hostname;
                        } catch {
                          return firstUrl;
                        }
                      })()}
                    </Text>
                    <Text numberOfLines={1} style={[styles.metaLabel, { color: palette.textSecondary }]}>
                      {firstUrl}
                    </Text>
                  </Pressable>
                ) : null}
              </>
            )}

            <View style={styles.metaRow}>
              {item.starred ? <Star size={10} color={Brand.lime} fill={Brand.lime} /> : null}
              {item.pinned ? <Pin size={10} color={palette.textMuted} /> : null}
              {item.editedAt ? (
                <Text style={[styles.metaLabel, { color: palette.textMuted }]}>edited</Text>
              ) : null}
              {item.viewOnce ? <Eye size={10} color={palette.accentText} /> : null}
              <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                {formatShortTime(item.createdAt)}
              </Text>
              {isMine && !item.deletedForEveryoneAt ? (
                <MessageTicks status={item.status} size={13} onDarkBubble={isMine && isDark} />
              ) : null}
            </View>
          </Pressable>

          {groupedReactions.size > 0 ? (
            <View style={styles.rxnRow}>
              {[...groupedReactions.entries()].map(([emoji, count]) => (
                <Pressable
                  key={emoji}
                  onPress={() => void toggleReaction(item.id, emoji).then(() => loadLocalAndRemote())}
                  style={[
                    styles.rxnChip,
                    { backgroundColor: palette.card, borderColor: palette.borderStrong },
                  ]}>
                  <Text style={styles.rxnText}>
                    {emoji} {count > 1 ? count : ''}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={[styles.root, { backgroundColor: palette.background }]}>
      <BlurTargetView ref={blurTargetRef} style={{ flex: 1 }}>
        {/* Plain background-free header */}
        <View
          style={[
            styles.plainHeader,
            { paddingTop: Math.max(insets.top + 8, 16) },
          ]}>
          <Pressable onPress={() => router.back()} hitSlop={8} style={styles.headerBack}>
            <ArrowLeft size={21} color={palette.text} strokeWidth={2.3} />
          </Pressable>
          <Pressable
            onPress={() => router.push({ pathname: '/chat/info/[id]', params: { id: conversationId } })}
            style={styles.headerCenter}>
            <RelayAvatar
              name={title}
              image={conversation?.avatar || peer?.image}
              seed={conversationId}
              kind={conversation?.kind ?? 'direct'}
              size={38}
              online={isPeerOnline}
            />
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={[styles.headerTitle, { color: palette.text }]}>
                {title}
              </Text>
              <Text numberOfLines={1} style={[styles.headerSub, { color: typingList.length > 0 ? palette.accentText : palette.textSecondary }]}>
                {typingList.length > 0
                  ? `${typingList[0]?.name} typing…`
                  : conversation?.kind === 'self'
                    ? 'Private saved notes'
                    : conversation?.kind === 'group'
                      ? `${conversation.members.length} members`
                      : isPeerOnline
                        ? 'Online'
                        : formatLastSeen(peer?.lastSeenAt)}
              </Text>
            </View>
          </Pressable>
          {conversation?.disappearingSeconds ? (
            <View style={[styles.timerChip, { backgroundColor: palette.accentSoft }]}>
              <Timer size={12} color={palette.accentText} />
              <Text style={[styles.timerText, { color: palette.accentText }]}>
                {formatDisappearingLabel(conversation.disappearingSeconds)}
              </Text>
            </View>
          ) : null}
          {peer ? (
            <View style={styles.callBtns}>
              <Pressable
                onPress={() => {
                  const call = startCall(peer, 'voice', conversationId);
                  router.push({ pathname: '/call/[id]', params: { id: call.callId } });
                }}
                hitSlop={6}
                style={styles.headerIconBtn}>
                <Phone size={19} color={palette.text} />
              </Pressable>
              <Pressable
                onPress={() => {
                  const call = startCall(peer, 'video', conversationId);
                  router.push({ pathname: '/call/[id]', params: { id: call.callId } });
                }}
                hitSlop={6}
                style={styles.headerIconBtn}>
                <Video size={19} color={palette.text} />
              </Pressable>
            </View>
          ) : null}
        </View>

        {pinnedMessage ? (
          <View style={styles.pinBannerWrap}>
            <GlassSurface
              variant="subtle"
              borderRadius={16}
              blurTarget={blurTargetRef}
              contentStyle={styles.pinBanner}>
              <Pin size={13} color={palette.accentText} />
              <Text numberOfLines={1} style={[styles.pinText, { color: palette.text }]}>
                {pinnedMessage.body || pinnedMessage.kind}
              </Text>
            </GlassSurface>
          </View>
        ) : null}

        <FlatList
          ref={flatListRef}
          data={messages}
          keyExtractor={(item) => item.id}
          renderItem={renderMessage}
          onScroll={(e) => {
            const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
            const farFromBottom =
              contentSize.height - (layoutMeasurement.height + contentOffset.y) > 220;
            setShowScrollBottom(farFromBottom);
          }}
          scrollEventThrottle={60}
          contentContainerStyle={{
            paddingTop: 10,
            paddingHorizontal: 14,
            paddingBottom: 112 + Math.max(insets.bottom, 8),
            gap: 6,
            flexGrow: 1,
          }}
        />
      </BlurTargetView>

      {/* Scroll-to-latest pill */}
      {showScrollBottom ? (
        <Pressable
          onPress={() => flatListRef.current?.scrollToEnd({ animated: true })}
          style={[styles.scrollDownWrap, { bottom: Math.max(insets.bottom + 92, 102) }]}>
          <GlassSurface
            variant="deep"
            borderRadius={999}
            blurTarget={blurTargetRef}
            contentStyle={styles.scrollDownBtn}>
            <ChevronDown size={20} color={palette.text} />
          </GlassSurface>
        </Pressable>
      ) : null}

      {/* Blurred glass bottom composer dock */}
      <View style={[styles.composerWrap, { bottom: Math.max(insets.bottom + 6, 12) }]}>
        {replyTo || editing ? (
          <GlassSurface
            variant="deep"
            borderRadius={18}
            blurTarget={blurTargetRef}
            style={{ marginBottom: 6 }}
            contentStyle={styles.replyStrip}>
            {editing ? (
              <Edit3 size={14} color={palette.accentText} />
            ) : (
              <Reply size={14} color={palette.accentText} />
            )}
            <Text numberOfLines={1} style={[styles.replyText, { color: palette.text }]}>
              {editing ? `Editing: ${editing.body}` : replyTo?.body || replyTo?.kind}
            </Text>
            <Pressable
              onPress={() => {
                setReplyTo(null);
                setEditing(null);
                if (editing) setComposer('');
              }}>
              <X size={16} color={palette.textSecondary} />
            </Pressable>
          </GlassSurface>
        ) : null}

        {stickerOpen ? (
          <GlassSurface
            variant="deep"
            borderRadius={22}
            blurTarget={blurTargetRef}
            style={{ marginBottom: 6 }}
            contentStyle={styles.stickerTray}>
            {STICKERS.map((st) => (
              <Pressable
                key={st}
                onPress={() => {
                  setStickerOpen(false);
                  void sendMessage({ conversationId, kind: 'sticker', body: st }).then(() =>
                    loadLocalAndRemote()
                  );
                }}
                style={styles.stickerBtn}>
                <Text style={{ fontSize: 28 }}>{st}</Text>
              </Pressable>
            ))}
          </GlassSurface>
        ) : null}

        <GlassSurface
          variant="deep"
          borderRadius={28}
          blurTarget={blurTargetRef}
          contentStyle={styles.composerRow}>
          <Pressable onPress={() => setAttachOpen(true)} style={styles.compIconBtn}>
            <Plus size={20} color={palette.text} strokeWidth={2.3} />
          </Pressable>
          <Pressable onPress={() => setStickerOpen((v) => !v)} style={styles.compIconBtn}>
            <Smile size={20} color={stickerOpen ? palette.accentText : palette.textSecondary} />
          </Pressable>

          {recording ? (
            <View style={styles.recordingBar}>
              <View style={styles.recDot} />
              <Text style={[styles.recText, { color: palette.text, fontFamily: Fonts.mono }]}>
                Recording {formatDuration(recordSec)}
              </Text>
              <Pressable onPress={() => { setRecording(false); setRecordSec(0); }}>
                <Text style={{ color: palette.danger, fontSize: 12, fontWeight: '700' }}>Cancel</Text>
              </Pressable>
            </View>
          ) : (
            <TextInput
              value={composer}
              onChangeText={handleComposerChange}
              placeholder={viewOnce ? 'View-once message…' : 'Message'}
              placeholderTextColor={palette.textMuted}
              multiline
              maxLength={8000}
              style={[styles.compInput, { color: palette.text }]}
            />
          )}

          {recording ? (
            <Pressable
              onPress={() => void handleStopVoice()}
              style={[styles.sendCircle, { backgroundColor: Brand.lime }]}>
              <Square size={15} color={Brand.limeInk} fill={Brand.limeInk} />
            </Pressable>
          ) : composer.trim().length > 0 ? (
            <Pressable
              onPress={() => void handleSend()}
              style={[styles.sendCircle, { backgroundColor: Brand.lime }]}>
              <Send size={17} color={Brand.limeInk} strokeWidth={2.5} />
            </Pressable>
          ) : (
            <Pressable
              onPress={() => {
                setRecordSec(0);
                setRecording(true);
              }}
              style={[styles.sendCircle, { backgroundColor: Brand.lime }]}>
              <Mic size={18} color={Brand.limeInk} strokeWidth={2.4} />
            </Pressable>
          )}
        </GlassSurface>
      </View>

      {/* In-window blurred Attachment Sheet */}
      <BlurredOverlay
        visible={attachOpen}
        onClose={() => setAttachOpen(false)}
        blurTarget={blurTargetRef}>
        <GlassSurface
          variant="deep"
          borderRadius={28}
          blurTarget={blurTargetRef}
          contentStyle={styles.sheet}>
          <Text style={[styles.sheetTitle, { color: palette.text }]}>Share</Text>
          <View style={styles.attachGrid}>
            {[
              { label: 'Gallery', Icon: ImageIcon, onPress: () => void handlePickImage(false) },
              { label: 'Camera', Icon: Camera, onPress: () => void handlePickImage(true) },
              { label: 'Document', Icon: FileText, onPress: () => void handlePickDocument() },
              { label: 'Poll', Icon: BarChart3, onPress: () => { setAttachOpen(false); setPollOpen(true); } },
              { label: 'Contact', Icon: UserPlus, onPress: () => void handleSendContact() },
              {
                label: viewOnce ? 'View-once ON' : 'View-once',
                Icon: Eye,
                onPress: () => {
                  setViewOnce((v) => !v);
                  setAttachOpen(false);
                },
              },
            ].map(({ label, Icon, onPress }) => (
              <Pressable
                key={label}
                onPress={onPress}
                style={[styles.attachTile, { backgroundColor: palette.backgroundElement }]}>
                <Icon size={22} color={palette.accentText} />
                <Text style={[styles.attachLabel, { color: palette.text }]}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </GlassSurface>
      </BlurredOverlay>

      {/* In-window blurred Create Poll Sheet */}
      <BlurredOverlay
        visible={pollOpen}
        onClose={() => setPollOpen(false)}
        blurTarget={blurTargetRef}>
        <GlassSurface
          variant="deep"
          borderRadius={28}
          blurTarget={blurTargetRef}
          contentStyle={styles.sheet}>
          <Text style={[styles.sheetTitle, { color: palette.text }]}>Create poll</Text>
          <TextInput
            value={pollQuestion}
            onChangeText={setPollQuestion}
            placeholder="Ask a question"
            placeholderTextColor={palette.textMuted}
            style={[styles.modalInput, { color: palette.text, backgroundColor: palette.input, borderColor: palette.borderStrong }]}
          />
          <TextInput
            value={pollOpt1}
            onChangeText={setPollOpt1}
            placeholder="Option 1"
            placeholderTextColor={palette.textMuted}
            style={[styles.modalInput, { color: palette.text, backgroundColor: palette.input, borderColor: palette.borderStrong }]}
          />
          <TextInput
            value={pollOpt2}
            onChangeText={setPollOpt2}
            placeholder="Option 2"
            placeholderTextColor={palette.textMuted}
            style={[styles.modalInput, { color: palette.text, backgroundColor: palette.input, borderColor: palette.borderStrong }]}
          />
          <Pressable onPress={() => void handleSendPoll()} style={[styles.primaryBtn, { backgroundColor: Brand.lime }]}>
            <Text style={[styles.primaryBtnText, { color: Brand.limeInk }]}>Send poll</Text>
          </Pressable>
        </GlassSurface>
      </BlurredOverlay>

      {/* In-window blurred Reaction & Action Menu */}
      <BlurredOverlay
        visible={Boolean(selectedMsg)}
        onClose={() => setSelectedMsg(null)}
        blurTarget={blurTargetRef}>
        {selectedMsg ? (
          <GlassSurface
            variant="deep"
            borderRadius={28}
            blurTarget={blurTargetRef}
            contentStyle={styles.sheet}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickRxnBar}>
              {QUICK_REACTIONS.map((emoji) => (
                <Pressable
                  key={emoji}
                  onPress={() => {
                    const target = selectedMsg;
                    setSelectedMsg(null);
                    void toggleReaction(target.id, emoji).then(() => loadLocalAndRemote());
                  }}
                  style={[styles.quickRxnBtn, { backgroundColor: palette.backgroundElement }]}>
                  <Text style={{ fontSize: 22 }}>{emoji}</Text>
                </Pressable>
              ))}
            </ScrollView>

            {[
              {
                label: 'Reply',
                Icon: Reply,
                show: !selectedMsg.deletedForEveryoneAt,
                onPress: () => setReplyTo(selectedMsg),
              },
              {
                label: 'Copy text',
                Icon: Copy,
                show: Boolean(selectedMsg.body) && !selectedMsg.deletedForEveryoneAt,
                onPress: () => void Clipboard.setStringAsync(selectedMsg.body),
              },
              {
                label: selectedMsg.starred ? 'Unstar message' : 'Star message',
                Icon: Star,
                show: !selectedMsg.deletedForEveryoneAt,
                onPress: () =>
                  void relayDb
                    .markMessageStarred(selectedMsg.id, !selectedMsg.starred)
                    .then(() => loadLocalAndRemote()),
              },
              {
                label: selectedMsg.pinned ? 'Unpin message' : 'Pin message',
                Icon: Pin,
                show: !selectedMsg.deletedForEveryoneAt,
                onPress: () =>
                  void editMessage(selectedMsg.id, { pinned: !selectedMsg.pinned }).then(() =>
                    loadLocalAndRemote()
                  ),
              },
              {
                label: 'Edit message',
                Icon: Pencil,
                show:
                  selectedMsg.senderId === user?.id &&
                  selectedMsg.kind === 'text' &&
                  !selectedMsg.deletedForEveryoneAt,
                onPress: () => {
                  setEditing(selectedMsg);
                  setComposer(selectedMsg.body);
                },
              },
              {
                label: 'Retry send',
                Icon: RotateCcw,
                show: selectedMsg.status === 'failed',
                onPress: () =>
                  void sendMessage({
                    conversationId,
                    kind: selectedMsg.kind,
                    body: selectedMsg.body,
                    existingId: selectedMsg.id,
                  }).then(() => loadLocalAndRemote()),
              },
              {
                label: 'Delete for me',
                Icon: Trash2,
                show: true,
                danger: true,
                onPress: () =>
                  void relayDb.markMessageDeletedForMe(selectedMsg.id).then(() => loadLocalAndRemote()),
              },
              {
                label: 'Delete for everyone',
                Icon: Trash2,
                show:
                  !selectedMsg.deletedForEveryoneAt &&
                  (selectedMsg.senderId === user?.id || conversation?.myRole === 'admin'),
                danger: true,
                onPress: () =>
                  void deleteMessageForEveryone(selectedMsg.id).then(() => loadLocalAndRemote()),
              },
            ]
              .filter((a) => a.show)
              .map(({ label, Icon, onPress, danger }) => (
                <Pressable
                  key={label}
                  onPress={() => {
                    setSelectedMsg(null);
                    onPress();
                  }}
                  style={styles.menuRow}>
                  <Icon size={18} color={danger ? palette.danger : palette.text} />
                  <Text style={[styles.menuText, { color: danger ? palette.danger : palette.text }]}>
                    {label}
                  </Text>
                </Pressable>
              ))}
          </GlassSurface>
        ) : null}
      </BlurredOverlay>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  plainHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  pinBannerWrap: {
    paddingHorizontal: 14,
    paddingBottom: 4,
  },
  headerBack: {
    padding: 4,
  },
  headerCenter: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  headerSub: {
    fontSize: 11,
  },
  timerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  timerText: {
    fontSize: 10,
    fontWeight: '800',
  },
  callBtns: {
    flexDirection: 'row',
    gap: 4,
  },
  headerIconBtn: {
    padding: 7,
  },
  pinBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  pinText: {
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
  },
  msgWrap: {
    gap: 4,
  },
  datePillWrap: {
    alignItems: 'center',
    marginVertical: 8,
  },
  datePill: {
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  dateText: {
    fontSize: 11,
    fontWeight: '700',
  },
  bubbleAlign: {
    width: '100%',
  },
  bubble: {
    maxWidth: '82%',
    borderRadius: 20,
    paddingHorizontal: 13,
    paddingVertical: 9,
    gap: 4,
  },
  stickerBubble: {
    backgroundColor: 'transparent',
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  stickerEmoji: {
    fontSize: 54,
  },
  msgText: {
    fontSize: 15,
    lineHeight: 20,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
    marginTop: 1,
  },
  metaLabel: {
    fontSize: 10,
    fontWeight: '600',
  },
  quoteBox: {
    borderLeftWidth: 3,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginBottom: 2,
  },
  quoteText: {
    fontSize: 12,
  },
  linkCard: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    marginTop: 3,
    gap: 2,
  },
  linkHost: {
    fontSize: 11,
    fontWeight: '700',
  },
  pollBox: {
    minWidth: 220,
    gap: 7,
  },
  pollHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pollQ: {
    fontSize: 14,
    fontWeight: '800',
    flex: 1,
  },
  pollOpt: {
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pollFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  pollOptText: {
    fontSize: 13,
    fontWeight: '600',
  },
  pollPct: {
    fontSize: 11,
    fontWeight: '700',
  },
  voiceBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 210,
  },
  voicePlay: {
    width: 34,
    height: 34,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  waveform: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    flex: 1,
  },
  waveBar: {
    width: 3,
    borderRadius: 999,
  },
  speedBadge: {
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  speedText: {
    fontSize: 11,
    fontWeight: '800',
  },
  mediaThumb: {
    width: 220,
    height: 170,
    borderRadius: 14,
  },
  docBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 180,
  },
  docIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  docTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  rxnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 2,
  },
  rxnChip: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  rxnText: {
    fontSize: 12,
  },
  scrollDownWrap: {
    position: 'absolute',
    right: 16,
    zIndex: 55,
  },
  scrollDownBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerWrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 60,
  },
  replyStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  replyText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  stickerTray: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 10,
    justifyContent: 'space-around',
  },
  stickerBtn: {
    padding: 8,
  },
  composerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 8,
    paddingVertical: 7,
    gap: 6,
  },
  compIconBtn: {
    width: 36,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compInput: {
    flex: 1,
    fontSize: 15,
    maxHeight: 110,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  recordingBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 9,
    paddingHorizontal: 8,
  },
  recDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: '#FB7185',
  },
  recText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  sendCircle: {
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  sheetWrap: {
    width: '100%',
    maxWidth: 380,
  },
  sheet: {
    padding: 18,
    gap: 10,
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '800',
    marginBottom: 4,
  },
  attachGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  attachTile: {
    width: '30.5%',
    borderRadius: 18,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 6,
  },
  attachLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  modalInput: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 14,
  },
  primaryBtn: {
    borderRadius: Radii.pill,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '800',
  },
  quickRxnBar: {
    flexDirection: 'row',
    gap: 8,
    paddingBottom: 6,
  },
  quickRxnBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 11,
    borderRadius: 14,
  },
  menuText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
