import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import * as Linking from 'expo-linking';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft,
  Ban,
  Check,
  ChevronRight,
  Copy,
  Crown,
  ExternalLink,
  FileAudio,
  FileText,
  Film,
  Image as ImageIcon,
  Link2,
  Lock,
  LogOut,
  Palette,
  Play,
  Share2,
  Shield,
  Timer,
  Trash2,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { ChatWallpaperSheet } from '@/components/chat-wallpaper-sheet';
import { MediaViewerModal, type MediaPreviewItem } from '@/components/media-viewer-modal';
import { ProfilePhotoViewer } from '@/components/profile-photo-viewer';
import { InviteMatrix } from '@/components/qr-matrix';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { relayDb } from '@/db/database';
import { relayFetch } from '@/lib/api-client';
import { withAppLockSuppressed } from '@/lib/app-lock';
import { getActiveCipherMetadata } from '@/lib/cipher';
import { buildGroupInviteLink, deepLinkToInternalHref, parseRelayDeepLink } from '@/lib/deep-link';
import {
  formatBytes,
  formatConversationTime,
  formatDisappearingLabel,
  formatDuration,
  getConversationDisplayTitle,
  getConversationPeer,
} from '@/lib/format';
import { exportToDeviceGallery, shareLocalFile } from '@/lib/relay-folders';
import {
  DEFAULT_WALLPAPER,
  describeWallpaper,
  getEffectiveChatWallpaper,
  setChatWallpaperOverride,
} from '@/lib/wallpaper';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { AttachmentMeta, ChatMessage, ChatWallpaperConfig } from '@/types/relay';

type MediaTab = 'images' | 'videos' | 'files' | 'links';

const TIMERS = [
  { label: 'Off', seconds: 0 },
  { label: '24h', seconds: 86400 },
  { label: '7d', seconds: 604800 },
  { label: '90d', seconds: 7776000 },
];

const URL_REGEX = /(?:https?|relay):\/\/[^\s<>()]+/gi;

function extractAllUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(URL_REGEX);
  return matches ? [...new Set(matches)] : [];
}

function getLinkHost(url: string): string {
  try {
    if (url.startsWith('relay://')) return 'Relay link';
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export default function ChatInfoScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = String(id ?? '');
  const {
    user,
    users,
    serverUrl,
    token,
    conversations,
    updateConversation,
    manageGroupMember,
    toggleBlockUser,
    pushBanner,
  } = useRelay();
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  const [copied, setCopied] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [wallpaperOpen, setWallpaperOpen] = useState(false);
  const [wallpaperConfig, setWallpaperConfig] = useState<ChatWallpaperConfig>(DEFAULT_WALLPAPER);
  const [hasChatWallpaper, setHasChatWallpaper] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [mediaTab, setMediaTab] = useState<MediaTab>('images');
  const [viewerItemId, setViewerItemId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cipherMeta = useMemo(() => getActiveCipherMetadata(), []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const conv = conversations.find((c) => c.id === conversationId);

  const loadMediaHistory = useCallback(async () => {
    if (!conversationId) return;
    const local = await relayDb.getMessages(conversationId, 1000);
    if (mountedRef.current) {
      setMessages(local);
    }

    if (!serverUrl || !token) return;

    const MAX_PAGES = 5;
    const PAGE_SIZE = 100;
    let beforeSeq: string | null = null;
    const fetched: ChatMessage[] = [];
    const seenIds = new Set<string>();

    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (!mountedRef.current) return;
      const currentBefore: string | null = beforeSeq;
      const query: string = currentBefore
        ? `?limit=${PAGE_SIZE}&beforeSeq=${encodeURIComponent(currentBefore)}`
        : `?limit=${PAGE_SIZE}`;
      const res = await relayFetch<{ messages: ChatMessage[]; hasMore?: boolean }>(
        serverUrl,
        `/api/client/conversations/${encodeURIComponent(conversationId)}/messages${query}`,
        { token }
      );
      if (!res.ok || !Array.isArray(res.data.messages) || res.data.messages.length === 0) {
        break;
      }

      let added = 0;
      let oldestSeq: bigint | null = null;
      const pageMessages: ChatMessage[] = res.data.messages;
      for (const m of pageMessages) {
        if (!seenIds.has(m.id)) {
          seenIds.add(m.id);
          fetched.push({
            ...m,
            status: m.status || ('sent' as const),
          });
          added += 1;
        }
        try {
          if (m.seq && /^\d+$/.test(m.seq)) {
            const parsed = BigInt(m.seq);
            if (parsed > BigInt(0) && (oldestSeq === null || parsed < oldestSeq)) {
              oldestSeq = parsed;
            }
          }
        } catch {
          // Ignore malformed seq values.
        }
      }

      if (res.data.hasMore === false || pageMessages.length < PAGE_SIZE || added === 0) {
        break;
      }
      if (oldestSeq === null || oldestSeq <= BigInt(1)) {
        break;
      }
      const nextBefore: string = oldestSeq.toString();
      if (nextBefore === currentBefore) break;
      beforeSeq = nextBefore;
    }

    if (fetched.length > 0) {
      await relayDb.upsertMessages(fetched);
      const merged = await relayDb.getMessages(conversationId, 1000);
      if (mountedRef.current) {
        setMessages(merged);
      }
    }
  }, [conversationId, serverUrl, token]);

  useEffect(() => {
    void loadMediaHistory();
    void getEffectiveChatWallpaper(conversationId).then((res) => {
      if (!mountedRef.current) return;
      setWallpaperConfig(res.config);
      setHasChatWallpaper(res.isCustomForChat);
    });
  }, [conversationId, loadMediaHistory]);

  const handleShareMedia = useCallback(
    async (item: { uri?: string; mimeType?: string; fileName?: string; caption?: string }) => {
      if (!item.uri) {
        pushBanner({
          title: 'File unavailable',
          body: 'Download this attachment to your device before sharing it.',
        });
        return;
      }
      const res = await shareLocalFile(item.uri, item.mimeType, item.fileName || item.caption);
      if (!res.ok) {
        pushBanner({
          title: 'Unable to share',
          body: res.error,
        });
      }
    },
    [pushBanner]
  );

  const handleSaveToGallery = useCallback(
    async (item: MediaPreviewItem) => {
      const res = await exportToDeviceGallery(item.uri, item.kind);
      if (res.ok) {
        pushBanner({
          title: 'Saved to gallery',
          body: res.album ? `Exported to "${res.album}".` : 'Exported to your device gallery.',
        });
      } else {
        pushBanner({
          title: 'Could not save',
          body: res.error,
        });
      }
    },
    [pushBanner]
  );

  const memberNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) map.set(u.id, u.name);
    for (const m of conv?.members ?? []) map.set(m.userId, m.user.name);
    if (user?.id) map.set(user.id, 'You');
    return map;
  }, [conv, user, users]);

  const shared = useMemo(() => {
    const images: (MediaPreviewItem & { sizeBytes?: number })[] = [];
    const videos: (MediaPreviewItem & { durationMs?: number; sizeBytes?: number })[] = [];
      const files: {
        id: string;
        kind: 'document' | 'audio' | 'voice';
        fileName: string;
        mimeType?: string;
        sizeBytes: number;
        uri?: string;
        createdAt: string;
        senderName: string;
        durationMs?: number;
      }[] = [];
    const links: {
      key: string;
      url: string;
      host: string;
      snippet: string;
      createdAt: string;
      senderName: string;
    }[] = [];

    const ordered = [...messages].reverse();
    for (const msg of ordered) {
      if (msg.deletedForEveryoneAt || msg.viewOnce) continue;
      const senderName = memberNameMap.get(msg.senderId) || 'Relay user';
      let meta: AttachmentMeta | null = null;
      if (msg.attachmentJson) {
        try {
          meta = JSON.parse(msg.attachmentJson) as AttachmentMeta;
        } catch {
          meta = null;
        }
      }

      const resolvedUri = meta?.localUri || meta?.uri;
      if (msg.kind === 'image' && resolvedUri) {
        images.push({
          id: msg.id,
          kind: 'image',
          uri: resolvedUri,
          fileName: meta?.fileName,
          caption: msg.body || undefined,
          senderName,
          createdAt: msg.createdAt,
          sizeBytes: meta?.sizeBytes,
        });
      } else if (msg.kind === 'video' && resolvedUri) {
        videos.push({
          id: msg.id,
          kind: 'video',
          uri: resolvedUri,
          fileName: meta?.fileName,
          caption: msg.body || undefined,
          senderName,
          createdAt: msg.createdAt,
          durationMs: meta?.durationMs,
          sizeBytes: meta?.sizeBytes,
        });
      } else if ((msg.kind === 'document' || msg.kind === 'audio' || msg.kind === 'voice') && meta) {
        files.push({
          id: msg.id,
          kind: msg.kind,
          fileName: meta.fileName || msg.body || (msg.kind === 'voice' ? 'Voice note' : 'File'),
          mimeType: meta.mimeType,
          sizeBytes: meta.sizeBytes || 0,
          uri: resolvedUri,
          createdAt: msg.createdAt,
          senderName,
          durationMs: meta.durationMs,
        });
      }

      if (msg.body) {
        const urls = extractAllUrls(msg.body);
        for (const u of urls) {
          links.push({
            key: `${msg.id}-${u}`,
            url: u,
            host: getLinkHost(u),
            snippet: msg.body,
            createdAt: msg.createdAt,
            senderName,
          });
        }
      }
    }

    return { images, videos, files, links };
  }, [memberNameMap, messages]);

  const combinedViewerItems = useMemo<MediaPreviewItem[]>(
    () => (mediaTab === 'videos' ? shared.videos : shared.images),
    [mediaTab, shared.images, shared.videos]
  );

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
  const tileSize = Math.floor((Math.min(width, 640) - 32 - 32 - 12) / 3);

  const tabs: { id: MediaTab; label: string; count: number; Icon: typeof ImageIcon }[] = [
    { id: 'images', label: 'Images', count: shared.images.length, Icon: ImageIcon },
    { id: 'videos', label: 'Videos', count: shared.videos.length, Icon: Film },
    { id: 'files', label: 'Files', count: shared.files.length, Icon: FileText },
    { id: 'links', label: 'Links', count: shared.links.length, Icon: Link2 },
  ];

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <ScrollView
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
          <RelayAvatar
            name={title}
            image={conv.avatar || peer?.image}
            serverUrl={serverUrl}
            seed={conv.id}
            kind={conv.kind}
            size={84}
            onPress={() => setPhotoOpen(true)}
          />
          <Text style={[styles.heroTitle, { color: palette.text }]}>{title}</Text>
          <Text style={[styles.heroSub, { color: palette.textSecondary }]}>
            {isGroup
              ? `${conv.members.length} members`
              : peer?.username
                ? `@${peer.username}`
                : conv.description || 'Private chat'}
          </Text>
          {peer?.bio ? (
            <Text style={[styles.heroBio, { color: palette.textMuted }]}>{peer.bio}</Text>
          ) : null}
        </View>

        {/* Shared media tabs (WhatsApp-style Images / Videos / Files / Links) */}
        <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>Shared in this chat</Text>

          <View style={[styles.mediaTabsBar, { backgroundColor: palette.backgroundElement }]}>
            {tabs.map(({ id: tabId, label, count, Icon }) => {
              const active = mediaTab === tabId;
              return (
                <Pressable
                  key={tabId}
                  onPress={() => setMediaTab(tabId)}
                  style={[
                    styles.mediaTabBtn,
                    active ? { backgroundColor: Brand.lime } : null,
                  ]}>
                  <Icon
                    size={13}
                    color={active ? Brand.limeInk : palette.textSecondary}
                    strokeWidth={2.3}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.mediaTabText,
                      {
                        color: active ? Brand.limeInk : palette.textSecondary,
                        fontWeight: active ? '800' : '600',
                      },
                    ]}>
                    {label} ({count})
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {mediaTab === 'images' ? (
            shared.images.length === 0 ? (
              <Text style={[styles.emptyMedia, { color: palette.textMuted }]}>
                No images shared in this chat yet.
              </Text>
            ) : (
              <View style={styles.mediaGrid}>
                {shared.images.map((item) => (
                  <Pressable
                    key={item.id}
                    onPress={() => setViewerItemId(item.id)}
                    style={[
                      styles.gridTile,
                      {
                        width: tileSize,
                        height: tileSize,
                        backgroundColor: palette.backgroundElement,
                      },
                    ]}>
                    <Image
                      source={{ uri: item.uri }}
                      recyclingKey={item.uri}
                      cachePolicy="memory-disk"
                      style={StyleSheet.absoluteFill}
                      contentFit="cover"
                      transition={120}
                    />
                  </Pressable>
                ))}
              </View>
            )
          ) : null}

          {mediaTab === 'videos' ? (
            shared.videos.length === 0 ? (
              <Text style={[styles.emptyMedia, { color: palette.textMuted }]}>
                No videos shared in this chat yet.
              </Text>
            ) : (
              <View style={styles.mediaGrid}>
                {shared.videos.map((item) => (
                  <Pressable
                    key={item.id}
                    onPress={() => setViewerItemId(item.id)}
                    style={[
                      styles.gridTile,
                      {
                        width: tileSize,
                        height: tileSize,
                        backgroundColor: '#121316',
                        alignItems: 'center',
                        justifyContent: 'center',
                      },
                    ]}>
                    <View style={styles.videoPlayBadge}>
                      <Play size={18} color="#FFFFFF" fill="#FFFFFF" />
                    </View>
                    {item.durationMs ? (
                      <Text style={styles.videoDurBadge}>
                        {formatDuration(item.durationMs / 1000)}
                      </Text>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            )
          ) : null}

          {mediaTab === 'files' ? (
            shared.files.length === 0 ? (
              <Text style={[styles.emptyMedia, { color: palette.textMuted }]}>
                No files or audio clips shared yet.
              </Text>
            ) : (
              <View style={{ gap: 8 }}>
                {shared.files.map((f) => (
                  <Pressable
                    key={f.id}
                    onPress={() => {
                      void handleShareMedia({
                        uri: f.uri,
                        mimeType: f.mimeType,
                        fileName: f.fileName,
                      });
                    }}
                    style={[
                      styles.listItem,
                      {
                        backgroundColor: palette.backgroundElement,
                        borderColor: palette.border,
                      },
                    ]}>
                    <View style={[styles.itemIcon, { backgroundColor: palette.accentSoft }]}>
                      {f.kind === 'audio' || f.kind === 'voice' ? (
                        <FileAudio size={17} color={palette.accentText} />
                      ) : (
                        <FileText size={17} color={palette.accentText} />
                      )}
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text numberOfLines={1} style={[styles.itemTitle, { color: palette.text }]}>
                        {f.fileName}
                      </Text>
                      <Text numberOfLines={1} style={[styles.itemSub, { color: palette.textMuted }]}>
                        {f.kind === 'voice' && f.durationMs
                          ? formatDuration(f.durationMs / 1000)
                          : formatBytes(f.sizeBytes)}
                        {' · '}
                        {f.senderName}
                        {' · '}
                        {formatConversationTime(f.createdAt)}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            )
          ) : null}

          {mediaTab === 'links' ? (
            shared.links.length === 0 ? (
              <Text style={[styles.emptyMedia, { color: palette.textMuted }]}>
                No links shared in this chat yet.
              </Text>
            ) : (
              <View style={{ gap: 8 }}>
                {shared.links.map((lk) => (
                  <Pressable
                    key={lk.key}
                    onPress={() => {
                      const parsed = parseRelayDeepLink(lk.url);
                      const internalHref = deepLinkToInternalHref(parsed);
                      if (internalHref) {
                        router.push(internalHref);
                        return;
                      }
                      void withAppLockSuppressed(() => Linking.openURL(lk.url).catch(() => {}));
                    }}
                    style={[
                      styles.listItem,
                      {
                        backgroundColor: palette.backgroundElement,
                        borderColor: palette.border,
                      },
                    ]}>
                    <View style={[styles.itemIcon, { backgroundColor: palette.accentSoft }]}>
                      <Link2 size={16} color={palette.accentText} />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text numberOfLines={1} style={[styles.itemTitle, { color: palette.accentText }]}>
                        {lk.host}
                      </Text>
                      <Text numberOfLines={1} style={[styles.itemSub, { color: palette.text }]}>
                        {lk.url}
                      </Text>
                      <Text numberOfLines={1} style={[styles.itemSub, { color: palette.textMuted }]}>
                        {lk.senderName} · {formatConversationTime(lk.createdAt)}
                      </Text>
                    </View>
                    <ExternalLink size={14} color={palette.textMuted} />
                  </Pressable>
                ))}
              </View>
            )
          ) : null}
        </View>

        {/* Per-chat Wallpaper (device-only) */}
        <Pressable
          onPress={() => setWallpaperOpen(true)}
          style={[styles.card, styles.rowCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <Palette size={18} color={palette.accentText} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>Chat wallpaper</Text>
            <Text numberOfLines={1} style={[styles.heroSub, { color: palette.textSecondary }]}>
              {describeWallpaper(wallpaperConfig, hasChatWallpaper)} · Saved on device
            </Text>
          </View>
          <ChevronRight size={16} color={palette.textMuted} />
        </Pressable>

        {/* Honest Transport Security Status */}
        <View style={[styles.card, styles.rowCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <Lock size={18} color={palette.textSecondary} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>{cipherMeta.label}</Text>
            <Text style={[styles.heroSub, { color: palette.textSecondary, lineHeight: 18 }]}>
              {cipherMeta.detail}
            </Text>
          </View>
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
                  if (!mountedRef.current) return;
                  setCopied(true);
                  if (copiedTimerRef.current) {
                    clearTimeout(copiedTimerRef.current);
                  }
                  copiedTimerRef.current = setTimeout(() => {
                    copiedTimerRef.current = null;
                    if (mountedRef.current) {
                      setCopied(false);
                    }
                  }, 1500);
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
                  void withAppLockSuppressed(() =>
                    Share.share({
                      message: `Join "${title}" on Relay: ${link}`,
                    }).catch(() => {})
                  );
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
                <RelayAvatar
                  name={m.user.name}
                  image={m.user.image}
                  serverUrl={serverUrl}
                  seed={m.userId}
                  size={38}
                />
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

      <ProfilePhotoViewer
        visible={photoOpen}
        name={title}
        subtitle={
          isGroup
            ? `${conv.members.length} members`
            : peer?.username
              ? `@${peer.username}`
              : null
        }
        image={conv.avatar || peer?.image}
        seed={conv.id}
        kind={conv.kind}
        onClose={() => setPhotoOpen(false)}
      />

      <MediaViewerModal
        visible={Boolean(viewerItemId)}
        items={combinedViewerItems}
        initialId={viewerItemId}
        onClose={() => setViewerItemId(null)}
        onShare={handleShareMedia}
        onSaveToGallery={handleSaveToGallery}
      />

      <ChatWallpaperSheet
        visible={wallpaperOpen}
        onClose={() => setWallpaperOpen(false)}
        scopeKey={conversationId}
        scopeLabel={title}
        initialConfig={wallpaperConfig}
        hasOverride={hasChatWallpaper}
        onSave={async (cfg) => {
          await setChatWallpaperOverride(conversationId, cfg);
          setWallpaperConfig(cfg);
          setHasChatWallpaper(true);
        }}
        onResetOverride={async () => {
          await setChatWallpaperOverride(conversationId, null);
          const refreshed = await getEffectiveChatWallpaper(conversationId);
          setWallpaperConfig(refreshed.config);
          setHasChatWallpaper(false);
        }}
      />
    </View>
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
  heroTitle: { fontSize: 22, fontWeight: '900', letterSpacing: -0.5, textAlign: 'center' },
  heroSub: { fontSize: 13 },
  heroBio: { fontSize: 12, textAlign: 'center', marginTop: 2 },
  card: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
    gap: 12,
  },
  rowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { fontSize: 14, fontWeight: '800' },
  mediaTabsBar: {
    flexDirection: 'row',
    borderRadius: Radii.pill,
    padding: 4,
    gap: 3,
  },
  mediaTabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: Radii.pill,
  },
  mediaTabText: {
    fontSize: 10.5,
  },
  mediaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  gridTile: {
    borderRadius: 12,
    overflow: 'hidden',
  },
  videoPlayBadge: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.58)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 2,
  },
  videoDurBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    backgroundColor: 'rgba(0,0,0,0.62)',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  listItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 11,
  },
  itemIcon: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  itemSub: {
    fontSize: 11,
  },
  emptyMedia: {
    fontSize: 12,
    textAlign: 'center',
    paddingVertical: 14,
  },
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
