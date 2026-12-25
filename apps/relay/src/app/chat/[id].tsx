import { BlurTargetView } from 'expo-blur';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import * as Linking from 'expo-linking';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft,
  BarChart3,
  Camera,
  Check,
  CheckSquare,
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
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type FlatList as RNFlatList,
} from 'react-native';
import { FlatList } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { BlurredOverlay } from '@/components/blurred-overlay';
import { EmojiPicker } from '@/components/emoji-picker';
import { GlassSurface } from '@/components/glass-surface';
import { MediaViewerModal, type MediaPreviewItem } from '@/components/media-viewer-modal';
import { MessageTicks } from '@/components/message-ticks';
import { SwipeReplyRow } from '@/components/swipe-reply-row';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { relayDb } from '@/db/database';
import { relayFetch } from '@/lib/api-client';
import { withAppLockSuppressed } from '@/lib/app-lock';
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
import { hapticImpact, hapticSelection } from '@/lib/haptics';
import {
  DEFAULT_WALLPAPER,
  getEffectiveChatWallpaper,
  getPresetColors,
  resolveOverlayColor,
} from '@/lib/wallpaper';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { AttachmentMeta, ChatMessage, ChatWallpaperConfig, PollData } from '@/types/relay';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const PAGE_SIZE = 40;

function parseSeqBigInt(seq: string | null | undefined): bigint {
  if (!seq) return BigInt(0);
  try {
    return BigInt(seq);
  } catch {
    return BigInt(0);
  }
}

function sortMessagesDesc(list: ChatMessage[]): ChatMessage[] {
  return [...list].sort((a, b) => {
    const tDiff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    if (tDiff !== 0) return tDiff;
    const sb = parseSeqBigInt(b.seq);
    const sa = parseSeqBigInt(a.seq);
    return sb > sa ? 1 : sb < sa ? -1 : 0;
  });
}

function mergeMessagesDesc(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const map = new Map<string, ChatMessage>();
  for (const m of existing) {
    if (!m.deletedForMe) map.set(m.id, m);
  }
  for (const m of incoming) {
    if (m.deletedForMe) {
      map.delete(m.id);
      continue;
    }
    const prev = map.get(m.id);
    map.set(m.id, {
      ...prev,
      ...m,
      starred: m.starred ?? prev?.starred ?? false,
      viewedAt: m.viewedAt ?? prev?.viewedAt ?? null,
    });
  }
  return sortMessagesDesc([...map.values()]);
}

function findOldestServerSeq(list: ChatMessage[]): string | null {
  let minSeq: bigint | null = null;
  for (const m of list) {
    const s = parseSeqBigInt(m.seq);
    if (s > BigInt(0) && (minSeq === null || s < minSeq)) {
      minSeq = s;
    }
  }
  return minSeq !== null ? minSeq.toString() : null;
}

function mapRemoteMessage(m: ChatMessage, currentUserId?: string): ChatMessage {
  return {
    ...m,
    status: m.receipts?.some((r) => r.userId !== currentUserId && r.readAt)
      ? ('read' as const)
      : m.receipts?.some((r) => r.userId !== currentUserId && r.deliveredAt)
        ? ('delivered' as const)
        : ('sent' as const),
  };
}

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
                void withAppLockSuppressed(() => Linking.openURL(seg.value).catch(() => {}));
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
  const { width: screenWidth } = useWindowDimensions();
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);
  const flatListRef = useRef<RNFlatList<ChatMessage> | null>(null);
  const composerInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  const conversation = useMemo(
    () => conversations.find((c) => c.id === conversationId) ?? null,
    [conversationId, conversations]
  );
  const peer = conversation ? getConversationPeer(conversation, user?.id) : null;
  const title = conversation ? getConversationDisplayTitle(conversation, user?.id) : 'Chat';
  const isPeerOnline = peer ? onlineUserIds.includes(peer.id) : false;
  const typingList = typingByConversation[conversationId] ?? [];

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [unseenNewCount, setUnseenNewCount] = useState(0);
  const [composer, setComposer] = useState(conversation?.draft ?? '');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [selectedMsg, setSelectedMsg] = useState<ChatMessage | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [reactionPickerTarget, setReactionPickerTarget] = useState<ChatMessage | null>(null);
  const [pollOpen, setPollOpen] = useState(false);
  const [viewOnce, setViewOnce] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Gesture intelligence: prevents swipe-to-reply from activating during scroll/momentum.
  const isListScrolling = useSharedValue(false);
  const scrollClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isScrolledUpRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const hasMoreLocalRef = useRef(false);
  const hasMoreRemoteRef = useRef(true);
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;

  // Media viewer & local wallpaper state
  const [viewerItemId, setViewerItemId] = useState<string | null>(null);
  const [wallpaper, setWallpaper] = useState<ChatWallpaperConfig>(DEFAULT_WALLPAPER);

  // Multi-select deletion state
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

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
      if (scrollClearTimerRef.current) clearTimeout(scrollClearTimerRef.current);
      if (activeConversationIdRef.current === conversationId) {
        activeConversationIdRef.current = null;
      }
    };
  }, [activeConversationIdRef, conversationId]);

  const scrollToLatest = useCallback((animated = true) => {
    setUnseenNewCount(0);
    setShowScrollBottom(false);
    isScrolledUpRef.current = false;
    flatListRef.current?.scrollToOffset({ offset: 0, animated });
  }, []);

  const markVisibleUnreadRead = useCallback(
    (items: ChatMessage[]) => {
      const unreadIds = items
        .filter((m) => m.senderId !== user?.id && !m.deletedForEveryoneAt)
        .map((m) => m.id);
      if (unreadIds.length > 0) {
        void sendReceipts(conversationId, unreadIds, 'read');
      }
    },
    [conversationId, sendReceipts, user?.id]
  );

  // Initial load: instant latest page from local DB, then delta sync head from server.
  const loadInitial = useCallback(async () => {
    if (!conversationId) return;
    loadingOlderRef.current = false;
    isScrolledUpRef.current = false;
    setLoadingInitial(true);
    setLoadingOlder(false);
    setUnseenNewCount(0);
    hasMoreLocalRef.current = false;
    hasMoreRemoteRef.current = Boolean(serverUrl && token);

    const localPage = await relayDb.getMessagesPage(conversationId, { limit: PAGE_SIZE });
    hasMoreLocalRef.current = localPage.hasMore;
    setMessages(localPage.messages);
    setHasMoreOlder(localPage.hasMore || Boolean(serverUrl && token));
    setLoadingInitial(false);

    if (serverUrl && token) {
      const res = await relayFetch<{ messages: ChatMessage[]; hasMore?: boolean }>(
        serverUrl,
        `/api/client/conversations/${encodeURIComponent(conversationId)}/messages?limit=${PAGE_SIZE}`,
        { token }
      );
      if (res.ok && Array.isArray(res.data.messages)) {
        const mapped = res.data.messages.map((m) => mapRemoteMessage(m, user?.id));
        await relayDb.upsertMessages(mapped);
        const remoteHasMore = Boolean(res.data.hasMore);
        hasMoreRemoteRef.current = remoteHasMore;

        const refreshedLocal = await relayDb.getMessagesPage(conversationId, {
          limit: PAGE_SIZE,
        });
        hasMoreLocalRef.current = refreshedLocal.hasMore;
        setMessages((prev) => mergeMessagesDesc(prev, refreshedLocal.messages));
        setHasMoreOlder(refreshedLocal.hasMore || remoteHasMore);
        markVisibleUnreadRead(mapped);
      }
    }
  }, [conversationId, markVisibleUnreadRead, serverUrl, token, user?.id]);

  // Refreshes latest head without collapsing older pages the user already loaded.
  const loadLocalAndRemote = useCallback(async () => {
    if (!conversationId) return;
    const prevIds = new Set(messagesRef.current.map((m) => m.id));
    const localPage = await relayDb.getMessagesPage(conversationId, { limit: PAGE_SIZE });
    setMessages((prev) => mergeMessagesDesc(prev, localPage.messages));

    if (serverUrl && token) {
      const res = await relayFetch<{ messages: ChatMessage[]; hasMore?: boolean }>(
        serverUrl,
        `/api/client/conversations/${encodeURIComponent(conversationId)}/messages?limit=${PAGE_SIZE}`,
        { token }
      );
      if (res.ok && Array.isArray(res.data.messages)) {
        const mapped = res.data.messages.map((m) => mapRemoteMessage(m, user?.id));
        await relayDb.upsertMessages(mapped);
        const refreshedLocal = await relayDb.getMessagesPage(conversationId, {
          limit: PAGE_SIZE,
        });
        setMessages((prev) => mergeMessagesDesc(prev, refreshedLocal.messages));

        const newlyArrivedOthers = mapped.filter(
          (m) =>
            !prevIds.has(m.id) &&
            m.senderId !== user?.id &&
            !m.deletedForEveryoneAt
        );
        if (newlyArrivedOthers.length > 0 && isScrolledUpRef.current) {
          setUnseenNewCount((c) => c + newlyArrivedOthers.length);
        } else {
          markVisibleUnreadRead(mapped);
        }
      }
    }
  }, [conversationId, markVisibleUnreadRead, serverUrl, token, user?.id]);

  // Progressive older-message loader (latest -> oldest as user scrolls up).
  const loadOlderMessages = useCallback(async () => {
    if (!conversationId || loadingOlderRef.current) return;
    if (!hasMoreLocalRef.current && !hasMoreRemoteRef.current) return;

    const current = messagesRef.current;
    const oldest = current[current.length - 1];
    if (!oldest) return;

    loadingOlderRef.current = true;
    setLoadingOlder(true);

    try {
      let appendedCount = 0;

      // 1. Expand from on-device cache first for zero-latency scrolling.
      const localOlder = await relayDb.getMessagesPage(conversationId, {
        limit: PAGE_SIZE,
        beforeCreatedAt: oldest.createdAt,
        beforeSeq: oldest.seq,
      });
      hasMoreLocalRef.current = localOlder.hasMore;
      if (localOlder.messages.length > 0) {
        appendedCount += localOlder.messages.length;
        setMessages((prev) => mergeMessagesDesc(prev, localOlder.messages));
      }

      // 2. If cache ran dry (or returned less than a full page), fetch older page from server.
      if (
        serverUrl &&
        token &&
        hasMoreRemoteRef.current &&
        localOlder.messages.length < PAGE_SIZE
      ) {
        const mergedSoFar =
          localOlder.messages.length > 0
            ? mergeMessagesDesc(current, localOlder.messages)
            : current;
        const oldestSeq = findOldestServerSeq(mergedSoFar);
        if (oldestSeq) {
          const res = await relayFetch<{ messages: ChatMessage[]; hasMore?: boolean }>(
            serverUrl,
            `/api/client/conversations/${encodeURIComponent(conversationId)}/messages?limit=${PAGE_SIZE}&beforeSeq=${encodeURIComponent(oldestSeq)}`,
            { token }
          );
          if (res.ok && Array.isArray(res.data.messages)) {
            const mapped = res.data.messages.map((m) => mapRemoteMessage(m, user?.id));
            hasMoreRemoteRef.current = Boolean(res.data.hasMore) && mapped.length > 0;
            if (mapped.length > 0) {
              await relayDb.upsertMessages(mapped);
              const knownIds = new Set(mergedSoFar.map((m) => m.id));
              appendedCount += mapped.filter((m) => !knownIds.has(m.id)).length;
              setMessages((prev) => mergeMessagesDesc(prev, mapped));
            }
          } else {
            hasMoreRemoteRef.current = false;
          }
        } else {
          hasMoreRemoteRef.current = false;
        }
      }

      setHasMoreOlder(hasMoreLocalRef.current || hasMoreRemoteRef.current);
      if (appendedCount === 0 && !hasMoreLocalRef.current && !hasMoreRemoteRef.current) {
        setHasMoreOlder(false);
      }
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [conversationId, serverUrl, token, user?.id]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  // Refresh local-only wallpaper whenever returning from Chat Info or Settings.
  useFocusEffect(
    useCallback(() => {
      if (!conversationId) return;
      void getEffectiveChatWallpaper(conversationId).then((res) => {
        setWallpaper(res.config);
      });
    }, [conversationId])
  );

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
      scrollToLatest(true);
    }
  };

  const handlePickImage = async (useCamera: boolean) => {
    setAttachOpen(false);
    const perm = await withAppLockSuppressed(() =>
      useCamera
        ? ImagePicker.requestCameraPermissionsAsync()
        : ImagePicker.requestMediaLibraryPermissionsAsync()
    );
    if (!perm.granted) return;
    const result = await withAppLockSuppressed(() =>
      useCamera
        ? ImagePicker.launchCameraAsync({
            mediaTypes: ['images', 'videos'],
            quality: 0.85,
          })
        : ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images', 'videos'],
            quality: 0.85,
          })
    );
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    const isVideo = asset.type === 'video';
    const meta: AttachmentMeta = {
      uri: asset.uri,
      fileName: asset.fileName || `media-${Date.now()}.${isVideo ? 'mp4' : 'jpg'}`,
      mimeType: asset.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg'),
      sizeBytes: asset.fileSize || 0,
      width: asset.width,
      height: asset.height,
      durationMs: asset.duration ?? undefined,
      downloadState: 'local',
    };
    await sendMessage({
      conversationId,
      kind: isVideo ? 'video' : 'image',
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
    const res = await withAppLockSuppressed(() =>
      DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true })
    );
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
    () => messages.find((m) => m.pinned && !m.deletedForEveryoneAt) ?? null,
    [messages]
  );

  const messageById = useMemo(
    () => new Map(messages.map((m) => [m.id, m])),
    [messages]
  );

  const memberNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) map.set(u.id, u.name);
    for (const m of conversation?.members ?? []) map.set(m.userId, m.user.name);
    if (user?.id) map.set(user.id, 'You');
    return map;
  }, [conversation?.members, user?.id, users]);

  // All swipeable media items (images & videos) in chronological order (oldest -> newest).
  const mediaPreviewItems = useMemo<MediaPreviewItem[]>(() => {
    const items: MediaPreviewItem[] = [];
    const chronological = [...messages].reverse();
    for (const msg of chronological) {
      if (msg.deletedForEveryoneAt || msg.viewOnce) continue;
      if (msg.kind !== 'image' && msg.kind !== 'video') continue;
      if (!msg.attachmentJson) continue;
      try {
        const meta = JSON.parse(msg.attachmentJson) as AttachmentMeta;
        if (!meta?.uri) continue;
        items.push({
          id: msg.id,
          kind: msg.kind,
          uri: meta.uri,
          fileName: meta.fileName,
          caption: msg.body || undefined,
          senderName: memberNameMap.get(msg.senderId) || 'Relay user',
          createdAt: msg.createdAt,
        });
      } catch {
        // Ignore malformed attachment JSON.
      }
    }
    return items;
  }, [memberNameMap, messages]);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
    setBulkDeleteOpen(false);
  }, []);

  const toggleSelectMessage = useCallback((messageId: string) => {
    hapticSelection();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      if (next.size === 0) {
        setSelectionMode(false);
      }
      return next;
    });
  }, []);

  const enterSelectionWith = useCallback((messageId: string) => {
    hapticSelection();
    setSelectionMode(true);
    setSelectedIds(new Set([messageId]));
  }, []);

  const selectedMessages = useMemo(
    () => messages.filter((m) => selectedIds.has(m.id)),
    [messages, selectedIds]
  );

  const canBulkDeleteForEveryone = useMemo(
    () =>
      selectedMessages.length > 0 &&
      selectedMessages.every(
        (m) =>
          !m.deletedForEveryoneAt &&
          (m.senderId === user?.id || conversation?.myRole === 'admin')
      ),
    [conversation?.myRole, selectedMessages, user?.id]
  );

  const handleBulkCopy = async () => {
    const text = selectedMessages
      .filter((m) => !m.deletedForEveryoneAt && m.body)
      .map((m) => m.body)
      .join('\n\n');
    if (text) {
      await Clipboard.setStringAsync(text);
    }
    exitSelectionMode();
  };

  const handleBulkDeleteForMe = async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setBulkDeleting(true);
    await relayDb.markMessagesDeletedForMe(ids);
    const idSet = new Set(ids);
    setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
    setBulkDeleting(false);
    exitSelectionMode();
  };

  const handleBulkDeleteForEveryone = async () => {
    const ids = selectedMessages.map((m) => m.id);
    if (ids.length === 0) return;
    setBulkDeleting(true);
    await Promise.all(ids.map((mid) => deleteMessageForEveryone(mid)));
    setBulkDeleting(false);
    exitSelectionMode();
    await loadLocalAndRemote();
  };

  const handleBackspaceComposer = () => {
    setComposer((prev) => {
      if (!prev) return prev;
      const chars = Array.from(prev);
      chars.pop();
      const next = chars.join('');
      void relayDb.updateDraft(conversationId, next);
      return next;
    });
  };

  const mediaWidth = Math.min(266, Math.round(screenWidth * 0.68));
  const wallpaperColors = getPresetColors(wallpaper.preset, isDark);
  const wallpaperOverlay = resolveOverlayColor(wallpaper, isDark);
  const hasWallpaperBg =
    wallpaper.preset !== 'none' &&
    (wallpaper.preset !== 'custom' || Boolean(wallpaper.imageUri));

  const renderMessage = ({ item, index }: { item: ChatMessage; index: number }) => {
    const isMine = item.senderId === user?.id;
    const isSelected = selectedIds.has(item.id);
    // In an inverted (newest -> oldest) list, index + 1 is the immediately older message.
    const older = index < messages.length - 1 ? messages[index + 1] : null;
    const showDate =
      !older ||
      new Date(older.createdAt).toDateString() !== new Date(item.createdAt).toDateString();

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

    const isEdgelessImage =
      !item.deletedForEveryoneAt &&
      !(item.viewOnce && item.viewedAt) &&
      !item.viewOnce &&
      item.kind === 'image' &&
      Boolean(attachment?.uri);
    const isEdgelessVideo =
      !item.deletedForEveryoneAt &&
      !(item.viewOnce && item.viewedAt) &&
      !item.viewOnce &&
      item.kind === 'video' &&
      Boolean(attachment?.uri);
    const isEdgelessMedia = isEdgelessImage || isEdgelessVideo;
    const hasCaption = Boolean(item.body && item.body.trim().length > 0);
    const computedMediaHeight = (() => {
      if (isEdgelessImage && attachment?.width && attachment?.height && attachment.width > 0) {
        const ratio = attachment.height / attachment.width;
        const clamped = Math.max(0.68, Math.min(1.38, ratio));
        return Math.round(mediaWidth * clamped);
      }
      return isEdgelessVideo ? Math.round(mediaWidth * 0.72) : Math.round(mediaWidth * 0.78);
    })();

    const handleBubblePress = () => {
      if (selectionMode) {
        toggleSelectMessage(item.id);
        return;
      }
      if (item.status === 'failed') {
        void sendMessage({
          conversationId,
          kind: item.kind,
          body: item.body,
          existingId: item.id,
        }).then(() => loadLocalAndRemote());
        return;
      }
      if (item.viewOnce && !item.viewedAt) {
        void relayDb.markMessageViewed(item.id).then(() => loadLocalAndRemote());
        return;
      }
      if (isEdgelessMedia && attachment?.uri) {
        setViewerItemId(item.id);
      }
    };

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

        <SwipeReplyRow
          enabled={!selectionMode && !item.deletedForEveryoneAt}
          isListScrolling={isListScrolling}
          onReply={() => {
            setEditing(null);
            setReplyTo(item);
            composerInputRef.current?.focus();
          }}>
          {(() => {
            const rowInner = (
              <>
                {selectionMode ? (
                  <View
                    style={[
                      styles.selectCheck,
                      {
                        backgroundColor: isSelected ? Brand.lime : 'transparent',
                        borderColor: isSelected ? Brand.lime : palette.borderStrong,
                      },
                    ]}>
                    {isSelected ? <Check size={13} color={Brand.limeInk} strokeWidth={3} /> : null}
                  </View>
                ) : null}

                <View
                  style={[
                    styles.bubbleAlign,
                    { flex: 1 },
                    isMine ? { alignItems: 'flex-end' } : { alignItems: 'flex-start' },
                  ]}>
              <Pressable
                onLongPress={() => {
                  if (selectionMode) {
                    toggleSelectMessage(item.id);
                    return;
                  }
                  hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
                  setSelectedMsg(item);
                }}
                onPress={handleBubblePress}
                style={[
                  isEdgelessMedia ? styles.mediaBubble : styles.bubble,
                  item.kind === 'sticker' ? styles.stickerBubble : null,
                  isEdgelessMedia
                    ? {
                        width: mediaWidth,
                        backgroundColor: bubbleBg,
                        borderColor: bubbleBorder,
                        borderWidth: StyleSheet.hairlineWidth,
                      }
                    : item.kind !== 'sticker'
                      ? {
                          backgroundColor: bubbleBg,
                          borderColor: bubbleBorder,
                          borderWidth: StyleSheet.hairlineWidth,
                        }
                      : null,
                ]}>
                {item.forwardedFromId && !isEdgelessMedia ? (
                  <Text style={[styles.metaLabel, { color: palette.textMuted }]}>Forwarded</Text>
                ) : null}

                {replyTarget && !isEdgelessMedia ? (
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
                ) : item.viewOnce && (item.kind === 'image' || item.kind === 'video') ? (
                  <View style={styles.docBox}>
                    <View style={[styles.docIcon, { backgroundColor: palette.accentSoft }]}>
                      <Eye size={18} color={palette.accentText} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.docTitle, { color: bubbleText }]}>
                        View-once {item.kind === 'video' ? 'video' : 'photo'}
                      </Text>
                      <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                        Tap to open once
                      </Text>
                    </View>
                  </View>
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
                          onPress={() =>
                            selectionMode
                              ? toggleSelectMessage(item.id)
                              : void votePoll(item.id, opt.id).then(() => loadLocalAndRemote())
                          }
                          style={[
                            styles.pollOpt,
                            { borderColor: voted ? Brand.lime : palette.borderStrong },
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
                        selectionMode
                          ? toggleSelectMessage(item.id)
                          : setPlayingVoiceId((prevId) => (prevId === item.id ? null : item.id))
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
                      <Text style={[styles.speedText, { color: palette.text }]}>
                        {playbackSpeed}×
                      </Text>
                    </Pressable>
                  </View>
                ) : isEdgelessImage && attachment?.uri ? (
                  <View style={{ width: '100%' }}>
                    <View style={{ width: '100%', height: computedMediaHeight, position: 'relative' }}>
                      <Image
                        source={{ uri: attachment.uri }}
                        style={StyleSheet.absoluteFill}
                        contentFit="cover"
                        transition={120}
                      />
                      {!hasCaption ? (
                        <LinearGradient
                          colors={['transparent', 'rgba(0,0,0,0.68)']}
                          style={styles.mediaBottomScrim}>
                          {item.starred ? <Star size={10} color={Brand.lime} fill={Brand.lime} /> : null}
                          {item.pinned ? <Pin size={10} color="rgba(255,255,255,0.85)" /> : null}
                          {item.editedAt ? (
                            <Text style={styles.mediaMetaText}>edited</Text>
                          ) : null}
                          <Text style={styles.mediaMetaText}>
                            {formatShortTime(item.createdAt)}
                          </Text>
                          {isMine ? (
                            <MessageTicks status={item.status} size={13} onDarkBubble />
                          ) : null}
                        </LinearGradient>
                      ) : null}
                    </View>
                    {hasCaption ? (
                      <View style={styles.mediaCaptionWrap}>
                        <RichBody
                          text={item.body}
                          color={bubbleText}
                          accentColor={palette.accentText}
                        />
                        <View style={styles.metaRow}>
                          {item.starred ? <Star size={10} color={Brand.lime} fill={Brand.lime} /> : null}
                          {item.pinned ? <Pin size={10} color={palette.textMuted} /> : null}
                          {item.editedAt ? (
                            <Text style={[styles.metaLabel, { color: palette.textMuted }]}>edited</Text>
                          ) : null}
                          <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                            {formatShortTime(item.createdAt)}
                          </Text>
                          {isMine ? (
                            <MessageTicks
                              status={item.status}
                              size={13}
                              onDarkBubble={isMine && isDark}
                            />
                          ) : null}
                        </View>
                      </View>
                    ) : null}
                  </View>
                ) : isEdgelessVideo && attachment ? (
                  <View style={{ width: '100%' }}>
                    <View style={styles.videoTile}>
                      <LinearGradient
                        colors={['#121614', '#0A0D0B', '#050606']}
                        style={StyleSheet.absoluteFill}
                      />
                      <View style={styles.videoPlayCircle}>
                        <Play size={22} color="#FFFFFF" fill="#FFFFFF" />
                      </View>
                      <View style={styles.videoTopPill}>
                        <Film size={11} color="#FFFFFF" />
                        <Text style={styles.videoTopText}>
                          {attachment.durationMs
                            ? formatDuration(attachment.durationMs / 1000)
                            : 'Video'}
                        </Text>
                      </View>
                      {!hasCaption ? (
                        <LinearGradient
                          colors={['transparent', 'rgba(0,0,0,0.72)']}
                          style={styles.mediaBottomScrim}>
                          {item.starred ? <Star size={10} color={Brand.lime} fill={Brand.lime} /> : null}
                          {item.pinned ? <Pin size={10} color="rgba(255,255,255,0.85)" /> : null}
                          <Text style={styles.mediaMetaText}>
                            {formatShortTime(item.createdAt)}
                          </Text>
                          {isMine ? (
                            <MessageTicks status={item.status} size={13} onDarkBubble />
                          ) : null}
                        </LinearGradient>
                      ) : null}
                    </View>
                    {hasCaption ? (
                      <View style={styles.mediaCaptionWrap}>
                        <RichBody
                          text={item.body}
                          color={bubbleText}
                          accentColor={palette.accentText}
                        />
                        <View style={styles.metaRow}>
                          {item.starred ? <Star size={10} color={Brand.lime} fill={Brand.lime} /> : null}
                          <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                            {formatShortTime(item.createdAt)}
                          </Text>
                          {isMine ? (
                            <MessageTicks
                              status={item.status}
                              size={13}
                              onDarkBubble={isMine && isDark}
                            />
                          ) : null}
                        </View>
                      </View>
                    ) : null}
                  </View>
                ) : item.kind === 'audio' && attachment ? (
                  <View style={{ gap: 6 }}>
                    <View style={styles.docBox}>
                      <View style={[styles.docIcon, { backgroundColor: palette.accentSoft }]}>
                        <FileAudio size={18} color={palette.accentText} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text numberOfLines={1} style={[styles.docTitle, { color: bubbleText }]}>
                          {attachment.fileName}
                        </Text>
                        <Text style={[styles.metaLabel, { color: palette.textMuted }]}>
                          {formatBytes(attachment.sizeBytes)} · Audio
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
                        onPress={() =>
                          selectionMode
                            ? toggleSelectMessage(item.id)
                            : void withAppLockSuppressed(() =>
                                Linking.openURL(firstUrl).catch(() => {})
                              )
                        }
                        style={[
                          styles.linkCard,
                          {
                            backgroundColor: isDark
                              ? 'rgba(255,255,255,0.06)'
                              : 'rgba(14,15,19,0.05)',
                          },
                        ]}>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.linkHost,
                            { color: palette.accentText, fontFamily: Fonts.mono },
                          ]}>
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

                {!isEdgelessMedia ? (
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
                      <MessageTicks
                        status={item.status}
                        size={13}
                        onDarkBubble={isMine && isDark}
                      />
                    ) : null}
                  </View>
                ) : null}
              </Pressable>

              {groupedReactions.size > 0 ? (
                <View style={styles.rxnRow}>
                  {[...groupedReactions.entries()].map(([emoji, count]) => (
                    <Pressable
                      key={emoji}
                      onPress={() =>
                        selectionMode
                          ? toggleSelectMessage(item.id)
                          : void toggleReaction(item.id, emoji).then(() => loadLocalAndRemote())
                      }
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
              </>
            );

            if (selectionMode) {
              return (
                <Pressable
                  onPress={() => toggleSelectMessage(item.id)}
                  style={[
                    styles.selectableRow,
                    isSelected
                      ? {
                          backgroundColor: isDark
                            ? 'rgba(165, 251, 42, 0.12)'
                            : 'rgba(165, 251, 42, 0.22)',
                        }
                      : null,
                  ]}>
                  {rowInner}
                </Pressable>
              );
            }
            return <View style={styles.selectableRow}>{rowInner}</View>;
          })()}
        </SwipeReplyRow>
      </View>
    );
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={[styles.root, { backgroundColor: palette.background }]}>
      <BlurTargetView ref={blurTargetRef} style={{ flex: 1 }}>
        {/* Device-only chat wallpaper background layer */}
        {hasWallpaperBg ? (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            {wallpaper.preset === 'custom' && wallpaper.imageUri ? (
              <Image
                source={{ uri: wallpaper.imageUri }}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                blurRadius={wallpaper.blurAmount ?? 0}
              />
            ) : (
              <LinearGradient
                colors={wallpaperColors}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={StyleSheet.absoluteFill}
              />
            )}
            <View
              style={[StyleSheet.absoluteFill, { backgroundColor: wallpaperOverlay }]}
            />
          </View>
        ) : null}

        {/* Plain header OR Multi-select action bar */}
        {selectionMode ? (
          <View
            style={[
              styles.selectionHeader,
              {
                paddingTop: Math.max(insets.top + 8, 16),
                backgroundColor: isDark ? 'rgba(10,10,12,0.88)' : 'rgba(255,255,255,0.90)',
                borderBottomColor: palette.border,
              },
            ]}>
            <Pressable onPress={exitSelectionMode} hitSlop={8} style={styles.headerBack}>
              <X size={21} color={palette.text} strokeWidth={2.4} />
            </Pressable>
            <Text style={[styles.selectionCountText, { color: palette.text }]}>
              {selectedIds.size} selected
            </Text>
            <Pressable
              onPress={() => {
                if (selectedIds.size === messages.length) {
                  exitSelectionMode();
                } else {
                  setSelectedIds(new Set(messages.map((m) => m.id)));
                }
              }}
              hitSlop={6}
              style={styles.headerIconBtn}>
              <CheckSquare
                size={19}
                color={
                  selectedIds.size === messages.length ? palette.accentText : palette.textSecondary
                }
              />
            </Pressable>
            {selectedMessages.some((m) => !m.deletedForEveryoneAt && m.body) ? (
              <Pressable
                onPress={() => void handleBulkCopy()}
                hitSlop={6}
                style={styles.headerIconBtn}>
                <Copy size={19} color={palette.text} />
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => setBulkDeleteOpen(true)}
              hitSlop={6}
              style={styles.headerIconBtn}>
              <Trash2 size={19} color={palette.danger} />
            </Pressable>
          </View>
        ) : (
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
        )}

        {pinnedMessage && !selectionMode ? (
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

        <View style={{ flex: 1 }}>
          {!loadingInitial && messages.length === 0 ? (
            <View style={styles.emptyChatWrap}>
              <Text style={[styles.emptyChatText, { color: palette.textMuted }]}>
                No messages yet. Say hello!
              </Text>
            </View>
          ) : (
            <FlatList
              ref={flatListRef}
              data={messages}
              keyExtractor={(item) => item.id}
              renderItem={renderMessage}
              inverted
              directionalLockEnabled
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              onScrollBeginDrag={() => {
                if (scrollClearTimerRef.current) clearTimeout(scrollClearTimerRef.current);
                isListScrolling.value = true;
              }}
              onMomentumScrollBegin={() => {
                if (scrollClearTimerRef.current) clearTimeout(scrollClearTimerRef.current);
                isListScrolling.value = true;
              }}
              onScrollEndDrag={(e) => {
                if (scrollClearTimerRef.current) clearTimeout(scrollClearTimerRef.current);
                const vy = Math.abs(e.nativeEvent.velocity?.y ?? 0);
                // Short reset when drag ends stationary; slightly longer when coasting.
                scrollClearTimerRef.current = setTimeout(
                  () => {
                    isListScrolling.value = false;
                  },
                  vy < 0.05 ? 90 : 220
                );
              }}
              onMomentumScrollEnd={() => {
                if (scrollClearTimerRef.current) clearTimeout(scrollClearTimerRef.current);
                isListScrolling.value = false;
              }}
              onEndReached={() => {
                void loadOlderMessages();
              }}
              onEndReachedThreshold={0.35}
              onScroll={(e) => {
                const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
                const farFromLatest = contentOffset.y > 220;
                isScrolledUpRef.current = farFromLatest;
                setShowScrollBottom((prev) => (prev === farFromLatest ? prev : farFromLatest));
                if (!farFromLatest && unseenNewCount > 0) {
                  setUnseenNewCount(0);
                  markVisibleUnreadRead(messagesRef.current.slice(0, PAGE_SIZE));
                }
                const distanceToOldest =
                  contentSize.height - (layoutMeasurement.height + contentOffset.y);
                if (distanceToOldest < 260 && (hasMoreLocalRef.current || hasMoreRemoteRef.current)) {
                  void loadOlderMessages();
                }
              }}
              scrollEventThrottle={48}
              initialNumToRender={20}
              maxToRenderPerBatch={14}
              windowSize={9}
              ListFooterComponent={
                loadingOlder ? (
                  <View style={styles.historyLoader}>
                    <ActivityIndicator size="small" color={Brand.lime} />
                    <Text style={[styles.historyText, { color: palette.textMuted }]}>
                      Loading older messages…
                    </Text>
                  </View>
                ) : !hasMoreOlder && messages.length >= 10 ? (
                  <View style={styles.historyLoader}>
                    <Text style={[styles.historyText, { color: palette.textMuted }]}>
                      Beginning of conversation
                    </Text>
                  </View>
                ) : undefined
              }
              contentContainerStyle={{
                // Inverted list: paddingTop is visually at the BOTTOM (above composer),
                // paddingBottom is visually at the TOP (below header).
                paddingTop: 108 + Math.max(insets.bottom, 8),
                paddingBottom: 14,
                paddingHorizontal: 14,
                gap: 6,
              }}
            />
          )}
        </View>
      </BlurTargetView>

      {/* Scroll-to-latest pill with unseen incoming count badge */}
      {showScrollBottom ? (
        <Pressable
          accessibilityLabel="Jump to latest message"
          onPress={() => scrollToLatest(true)}
          style={[styles.scrollDownWrap, { bottom: Math.max(insets.bottom + 92, 102) }]}>
          <GlassSurface
            variant="deep"
            borderRadius={999}
            blurTarget={blurTargetRef}
            contentStyle={styles.scrollDownBtn}>
            <ChevronDown size={20} color={palette.text} />
          </GlassSurface>
          {unseenNewCount > 0 ? (
            <View style={[styles.unseenBadge, { backgroundColor: Brand.lime }]}>
              <Text style={styles.unseenBadgeText}>
                {unseenNewCount > 99 ? '99+' : unseenNewCount}
              </Text>
            </View>
          ) : null}
        </Pressable>
      ) : null}

      {/* Blurred glass bottom composer dock (hidden during multi-select) */}
      {selectionMode ? (
        <View style={[styles.composerWrap, { bottom: Math.max(insets.bottom + 8, 14) }]}>
          <GlassSurface
            variant="deep"
            borderRadius={Radii.pill}
            blurTarget={blurTargetRef}
            contentStyle={styles.selectionFooter}>
            <Text style={[styles.selectionFooterText, { color: palette.textSecondary }]}>
              Tap messages to select
            </Text>
            <Pressable
              onPress={() => setBulkDeleteOpen(true)}
              style={[styles.bulkDeleteBtn, { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder }]}>
              <Trash2 size={15} color={palette.danger} />
              <Text style={{ fontSize: 13, fontWeight: '800', color: palette.danger }}>
                Delete ({selectedIds.size})
              </Text>
            </Pressable>
          </GlassSurface>
        </View>
      ) : (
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

        {emojiOpen ? (
          <GlassSurface
            variant="deep"
            borderRadius={24}
            blurTarget={blurTargetRef}
            style={{ marginBottom: 6 }}
            contentStyle={{ padding: 12 }}>
            <EmojiPicker
              height={304}
              mode="composer"
              onSelectEmoji={(emoji) => handleComposerChange(`${composer}${emoji}`)}
              onSelectSticker={(st) => {
                setEmojiOpen(false);
                void sendMessage({ conversationId, kind: 'sticker', body: st }).then(() =>
                  loadLocalAndRemote()
                );
              }}
              onBackspace={handleBackspaceComposer}
            />
          </GlassSurface>
        ) : null}

        <GlassSurface
          variant="deep"
          borderRadius={28}
          blurTarget={blurTargetRef}
          contentStyle={styles.composerRow}>
          <Pressable
            onPress={() => {
              setEmojiOpen(false);
              setAttachOpen(true);
            }}
            style={styles.compIconBtn}>
            <Plus size={20} color={palette.text} strokeWidth={2.3} />
          </Pressable>
          <Pressable onPress={() => setEmojiOpen((v) => !v)} style={styles.compIconBtn}>
            <Smile size={20} color={emojiOpen ? palette.accentText : palette.textSecondary} />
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
              ref={composerInputRef}
              value={composer}
              onFocus={() => setEmojiOpen(false)}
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
      )}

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
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0, flexShrink: 0, height: 50 }}
              contentContainerStyle={styles.quickRxnBar}>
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
              <Pressable
                accessibilityLabel="More reaction emojis"
                onPress={() => {
                  const target = selectedMsg;
                  setSelectedMsg(null);
                  setReactionPickerTarget(target);
                }}
                style={[styles.quickRxnBtn, { backgroundColor: palette.accentSoft }]}>
                <Plus size={20} color={palette.accentText} strokeWidth={2.5} />
              </Pressable>
            </ScrollView>

            {[
              {
                label: 'Reply',
                Icon: Reply,
                show: !selectedMsg.deletedForEveryoneAt,
                onPress: () => {
                  setReplyTo(selectedMsg);
                  composerInputRef.current?.focus();
                },
              },
              {
                label: 'Select messages',
                Icon: CheckSquare,
                show: true,
                onPress: () => enterSelectionWith(selectedMsg.id),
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
                onPress: () => {
                  const targetId = selectedMsg.id;
                  void relayDb.markMessageDeletedForMe(targetId).then(() => {
                    setMessages((prev) => prev.filter((m) => m.id !== targetId));
                  });
                },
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

      {/* Full emoji picker for message reactions */}
      <BlurredOverlay
        visible={Boolean(reactionPickerTarget)}
        onClose={() => setReactionPickerTarget(null)}
        blurTarget={blurTargetRef}
        maxWidth={400}>
        {reactionPickerTarget ? (
          <GlassSurface
            variant="deep"
            borderRadius={26}
            blurTarget={blurTargetRef}
            contentStyle={styles.sheet}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={[styles.sheetTitle, { color: palette.text, marginBottom: 0 }]}>
                Pick reaction
              </Text>
              <Pressable onPress={() => setReactionPickerTarget(null)} hitSlop={8}>
                <X size={18} color={palette.textSecondary} />
              </Pressable>
            </View>
            <EmojiPicker
              height={310}
              mode="reaction"
              onSelectEmoji={(emoji) => {
                const target = reactionPickerTarget;
                setReactionPickerTarget(null);
                void toggleReaction(target.id, emoji).then(() => loadLocalAndRemote());
              }}
            />
          </GlassSurface>
        ) : null}
      </BlurredOverlay>

      {/* Multi-select Delete Confirmation */}
      <BlurredOverlay
        visible={bulkDeleteOpen}
        onClose={() => setBulkDeleteOpen(false)}
        blurTarget={blurTargetRef}
        maxWidth={340}>
        <GlassSurface
          variant="deep"
          borderRadius={26}
          blurTarget={blurTargetRef}
          contentStyle={styles.sheet}>
          <Text style={[styles.sheetTitle, { color: palette.text }]}>
            Delete {selectedIds.size} {selectedIds.size === 1 ? 'message' : 'messages'}?
          </Text>
          <Pressable
            disabled={bulkDeleting}
            onPress={() => void handleBulkDeleteForMe()}
            style={styles.menuRow}>
            <Trash2 size={18} color={palette.danger} />
            <Text style={[styles.menuText, { color: palette.danger }]}>
              Delete for me
            </Text>
          </Pressable>
          {canBulkDeleteForEveryone ? (
            <Pressable
              disabled={bulkDeleting}
              onPress={() => void handleBulkDeleteForEveryone()}
              style={styles.menuRow}>
              <Trash2 size={18} color={palette.danger} />
              <Text style={[styles.menuText, { color: palette.danger }]}>
                Delete for everyone ({selectedIds.size})
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            disabled={bulkDeleting}
            onPress={() => setBulkDeleteOpen(false)}
            style={styles.menuRow}>
            <X size={18} color={palette.textSecondary} />
            <Text style={[styles.menuText, { color: palette.text }]}>Cancel</Text>
          </Pressable>
        </GlassSurface>
      </BlurredOverlay>

      {/* Swipeable fullscreen image & video preview */}
      <MediaViewerModal
        visible={Boolean(viewerItemId)}
        items={mediaPreviewItems}
        initialId={viewerItemId}
        onClose={() => setViewerItemId(null)}
      />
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
  selectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  selectionCountText: {
    flex: 1,
    fontSize: 17,
    fontWeight: '800',
  },
  selectionFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  selectionFooterText: {
    fontSize: 13,
    fontWeight: '600',
  },
  bulkDeleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  selectableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 16,
    paddingVertical: 1,
    paddingHorizontal: 2,
  },
  selectCheck: {
    width: 22,
    height: 22,
    borderRadius: 999,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 2,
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
  mediaBubble: {
    borderRadius: 18,
    overflow: 'hidden',
    padding: 0,
  },
  mediaBottomScrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: 22,
    paddingBottom: 7,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
  },
  mediaMetaText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  mediaCaptionWrap: {
    paddingHorizontal: 11,
    paddingTop: 7,
    paddingBottom: 7,
    gap: 3,
  },
  videoTile: {
    width: '100%',
    height: 186,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  videoPlayCircle: {
    width: 52,
    height: 52,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.52)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 3,
  },
  videoTopPill: {
    position: 'absolute',
    top: 8,
    left: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.56)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  videoTopText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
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
  unseenBadge: {
    position: 'absolute',
    top: -6,
    right: -4,
    minWidth: 20,
    height: 20,
    borderRadius: 999,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unseenBadgeText: {
    color: Brand.limeInk,
    fontSize: 10,
    fontWeight: '900',
  },
  historyLoader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  historyText: {
    fontSize: 11,
    fontWeight: '700',
  },
  emptyChatWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  emptyChatText: {
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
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
    alignItems: 'center',
    gap: 8,
    paddingBottom: 6,
    flexGrow: 0,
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
