import { BlurTargetView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import {
  AlertCircle,
  Bookmark,
  Check,
  ExternalLink,
  FileAudio,
  FileText,
  Film,
  Link2,
  RefreshCw,
  Search,
  Send,
  Share2,
  X,
} from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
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
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { useIncomingShare } from '@/hooks/use-incoming-share-safe';
import { deepLinkToInternalHref } from '@/lib/deep-link';
import {
  formatBytes,
  getConversationDisplayTitle,
  getConversationPeer,
} from '@/lib/format';
import { hapticError, hapticImpact, hapticSelection, hapticSuccess } from '@/lib/haptics';
import {
  extractShareText,
  findSharedInviteLink,
  isMediaSharePayload,
  payloadToMessageKind,
  persistSharedFile,
} from '@/lib/share-media';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { AttachmentMeta } from '@/types/relay';

type TargetSelection =
  | { key: string; kind: 'self'; label: string }
  | { key: string; kind: 'conversation'; conversationId: string; label: string }
  | { key: string; kind: 'user'; userId: string; label: string };

export default function ShareScreen() {
  const {
    user,
    users,
    conversations,
    onlineUserIds,
    createConversation,
    sendMessage,
    pushBanner,
  } = useRelay();
  const { palette, isDark } = useRelayTheme();
  const insets = useSafeAreaInsets();
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);

  const {
    sharedPayloads,
    resolvedSharedPayloads,
    clearSharedPayloads,
    isResolving,
    error: resolveError,
    refreshSharePayloads,
  } = useIncomingShare();

  const [query, setQuery] = useState('');
  const [caption, setCaption] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [sendProgress, setSendProgress] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const payloadSignature = useMemo(
    () =>
      resolvedSharedPayloads
        .map((p) => `${p.shareType}:${p.contentType ?? ''}:${p.contentUri ?? p.value}`)
        .join('|'),
    [resolvedSharedPayloads]
  );

  // Pre-fill caption once per new batch of shared payloads so user edits stay intact.
  const seededSignatureRef = useRef('');
  useEffect(() => {
    if (!payloadSignature || seededSignatureRef.current === payloadSignature) return;
    seededSignatureRef.current = payloadSignature;
    const text = extractShareText(resolvedSharedPayloads);
    setCaption(text);
    setSendError(null);
  }, [payloadSignature, resolvedSharedPayloads]);

  const mediaPayloads = useMemo(
    () => resolvedSharedPayloads.filter(isMediaSharePayload),
    [resolvedSharedPayloads]
  );
  const hasMedia = mediaPayloads.length > 0;
  const detectedInvite = useMemo(
    () => findSharedInviteLink(resolvedSharedPayloads),
    [resolvedSharedPayloads]
  );

  const totalItems =
    resolvedSharedPayloads.length > 0 ? resolvedSharedPayloads.length : sharedPayloads.length;

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);

  const selfConv = useMemo(
    () => conversations.find((c) => c.kind === 'self') ?? null,
    [conversations]
  );

  const filteredChats = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...conversations]
      .filter((c) => c.kind !== 'self')
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      })
      .filter((c) => {
        if (!q) return true;
        const title = getConversationDisplayTitle(c, user?.id).toLowerCase();
        const peer = getConversationPeer(c, user?.id);
        const handle = (peer?.username ?? '').toLowerCase();
        return title.includes(q) || handle.includes(q);
      });
  }, [conversations, query, user?.id]);

  const existingDirectPeerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of conversations) {
      if (c.kind === 'direct') {
        const peer = getConversationPeer(c, user?.id);
        if (peer) ids.add(peer.id);
      }
    }
    return ids;
  }, [conversations, user?.id]);

  const extraContacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users
      .filter((u) => u.id !== user?.id && !u.isBlocked && !existingDirectPeerIds.has(u.id))
      .filter((u) => {
        if (!q) return true;
        return (
          u.name.toLowerCase().includes(q) ||
          (u.username ?? u.displayUsername ?? '').toLowerCase().includes(q)
        );
      });
  }, [existingDirectPeerIds, query, user?.id, users]);

  const targetMap = useMemo(() => {
    const map = new Map<string, TargetSelection>();
    map.set('self', {
      key: 'self',
      kind: 'self',
      label: selfConv?.title || 'Saved Notes',
    });
    for (const c of conversations) {
      if (c.kind === 'self') continue;
      map.set(`conv:${c.id}`, {
        key: `conv:${c.id}`,
        kind: 'conversation',
        conversationId: c.id,
        label: getConversationDisplayTitle(c, user?.id),
      });
    }
    for (const u of users) {
      if (u.id === user?.id || u.isBlocked) continue;
      map.set(`user:${u.id}`, {
        key: `user:${u.id}`,
        kind: 'user',
        userId: u.id,
        label: u.name || u.displayUsername,
      });
    }
    return map;
  }, [conversations, selfConv?.title, user?.id, users]);

  const toggleTarget = (key: string) => {
    hapticSelection();
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  };

  const handleCancel = () => {
    clearSharedPayloads();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/chats');
    }
  };

  const handleOpenDetectedInvite = () => {
    if (!detectedInvite) return;
    const href = deepLinkToInternalHref(detectedInvite);
    if (!href) return;
    hapticSelection();
    clearSharedPayloads();
    router.replace(href);
  };

  const handleSend = async () => {
    const trimmedCaption = caption.trim();
    if (selectedKeys.length === 0) {
      setSendError('Choose at least one chat or contact.');
      return;
    }
    if (!hasMedia && !trimmedCaption) {
      setSendError('Nothing to send yet.');
      return;
    }

    hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
    setSending(true);
    setSendError(null);

    try {
      // Copy shared files from the temporary OS share cache into persistent
      // app storage once before sending and before calling clearSharedPayloads().
      const persistedAttachments: {
        kind: ReturnType<typeof payloadToMessageKind>;
        meta: AttachmentMeta;
      }[] = [];

      if (mediaPayloads.length > 0) {
        if (mountedRef.current) {
          setSendProgress(
            `Saving ${mediaPayloads.length} item${mediaPayloads.length > 1 ? 's' : ''}…`
          );
        }
        for (const payload of mediaPayloads) {
          const kind = payloadToMessageKind(payload);
          let saved;
          try {
            saved = await persistSharedFile(payload);
          } catch (err) {
            hapticError();
            if (mountedRef.current) {
              const reason =
                err instanceof Error ? err.message : 'Unable to save shared file to Relay storage.';
              setSendError(`Could not save "${payload.originalName || 'shared file'}": ${reason}`);
            }
            return;
          }
          persistedAttachments.push({
            kind,
            meta: {
              uri: saved.uri,
              localUri: saved.uri,
              fileName: saved.fileName,
              mimeType: saved.mimeType,
              sizeBytes: saved.sizeBytes,
              sha256: saved.sha256,
              downloadState: 'local',
              uploadState: 'local',
              encryptionMode: 'transport_only',
            },
          });
        }
      }

      const targets = selectedKeys
        .map((k) => targetMap.get(k))
        .filter((t): t is TargetSelection => Boolean(t));

      let sentCount = 0;
      let lastConversationId: string | null = null;
      const failures: string[] = [];

      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        const target = targets[tIdx];
        if (!target) continue;
        if (mountedRef.current) {
          setSendProgress(`Sending to ${target.label} (${tIdx + 1}/${targets.length})…`);
        }

        let conversationId: string | null = null;
        if (target.kind === 'conversation') {
          conversationId = target.conversationId;
        } else if (target.kind === 'self') {
          if (selfConv) {
            conversationId = selfConv.id;
          } else {
            const res = await createConversation({ kind: 'self' });
            if (res.ok) conversationId = res.conversationId;
            else failures.push(target.label);
          }
        } else {
          const res = await createConversation({ kind: 'direct', peerUserId: target.userId });
          if (res.ok) conversationId = res.conversationId;
          else failures.push(target.label);
        }

        if (!conversationId) continue;

        let targetOk = true;
        if (persistedAttachments.length > 0) {
          for (let i = 0; i < persistedAttachments.length; i += 1) {
            const item = persistedAttachments[i];
            if (!item) continue;
            const res = await sendMessage({
              conversationId,
              kind: item.kind,
              body: i === 0 ? trimmedCaption : '',
              attachmentJson: JSON.stringify(item.meta),
            });
            if (!res.ok) {
              targetOk = false;
            }
          }
        } else if (trimmedCaption) {
          const res = await sendMessage({
            conversationId,
            kind: 'text',
            body: trimmedCaption,
          });
          if (!res.ok) {
            targetOk = false;
          }
        }

        if (targetOk) {
          sentCount += 1;
          lastConversationId = conversationId;
        } else {
          failures.push(target.label);
        }
      }

      if (sentCount > 0) {
        hapticSuccess();
        clearSharedPayloads();
        if (failures.length > 0) {
          pushBanner({
            title: 'Partially shared',
            body: `Sent to ${sentCount} chat${sentCount > 1 ? 's' : ''}; failed for ${failures.length}.`,
          });
        } else if (sentCount > 1) {
          pushBanner({
            title: 'Shared to Relay',
            body: `Sent to ${sentCount} chats`,
          });
        }

        if (!mountedRef.current) return;
        if (sentCount === 1 && lastConversationId && failures.length === 0) {
          router.replace({ pathname: '/chat/[id]', params: { id: lastConversationId } });
        } else {
          router.replace('/(tabs)/chats');
        }
      } else {
        hapticError();
        if (mountedRef.current) {
          setSendError('Could not send right now. Check your connection and try again.');
        }
      }
    } finally {
      if (mountedRef.current) {
        setSending(false);
        setSendProgress(null);
      }
    }
  };

  const canSend = !isResolving && !sending && selectedKeys.length > 0 && (hasMedia || caption.trim().length > 0);
  const showEmpty = !isResolving && !resolveError && totalItems === 0;

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: palette.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <BlurTargetView ref={blurTargetRef} style={{ flex: 1 }}>
        {/* Plain background-free header */}
        <View style={[styles.header, { paddingTop: Math.max(insets.top + 14, 24) }]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: palette.text }]}>Share to Relay</Text>
            {totalItems > 0 ? (
              <Text style={[styles.subtitle, { color: palette.textSecondary }]}>
                {totalItems} item{totalItems > 1 ? 's' : ''} ready to send
              </Text>
            ) : null}
          </View>
          <Pressable
            onPress={handleCancel}
            hitSlop={10}
            accessibilityLabel="Cancel sharing"
            style={({ pressed }) => [styles.closeBtn, { opacity: pressed ? 0.6 : 1 }]}>
            <X size={22} color={palette.text} strokeWidth={2.2} />
          </Pressable>
        </View>

        {isResolving ? (
          <View style={styles.stateCenter}>
            <ActivityIndicator size="large" color={Brand.lime} />
            <Text style={[styles.stateTitle, { color: palette.text }]}>
              Preparing shared items…
            </Text>
          </View>
        ) : resolveError ? (
          <View style={styles.stateCenter}>
            <View style={[styles.stateIcon, { backgroundColor: palette.dangerSoft }]}>
              <AlertCircle size={28} color={palette.danger} />
            </View>
            <Text style={[styles.stateTitle, { color: palette.text }]}>
              Couldn&apos;t read shared content
            </Text>
            <Text style={[styles.stateSub, { color: palette.textSecondary }]}>
              {resolveError.message || 'Try sharing it from the other app again.'}
            </Text>
            <View style={styles.stateActions}>
              <Pressable
                onPress={() => refreshSharePayloads()}
                style={[
                  styles.secondaryBtn,
                  { backgroundColor: palette.card, borderColor: palette.borderStrong },
                ]}>
                <RefreshCw size={15} color={palette.text} />
                <Text style={[styles.secondaryBtnText, { color: palette.text }]}>Try again</Text>
              </Pressable>
              <Pressable
                onPress={handleCancel}
                style={[styles.primaryPillBtn, { backgroundColor: Brand.lime }]}>
                <Text style={[styles.primaryPillText, { color: Brand.limeInk }]}>Close</Text>
              </Pressable>
            </View>
          </View>
        ) : showEmpty ? (
          <View style={styles.stateCenter}>
            <View style={[styles.stateIcon, { backgroundColor: palette.accentSoft }]}>
              <Share2 size={28} color={palette.accentText} />
            </View>
            <Text style={[styles.stateTitle, { color: palette.text }]}>
              Nothing to share yet
            </Text>
            <Text style={[styles.stateSub, { color: palette.textSecondary }]}>
              Share photos, videos, audio, files, links, or text from another app and choose Relay.
            </Text>
            <Pressable
              onPress={() => router.replace('/(tabs)/chats')}
              style={[styles.primaryPillBtn, { backgroundColor: Brand.lime }]}>
              <Text style={[styles.primaryPillText, { color: Brand.limeInk }]}>Back to chats</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.scrollBody,
              { paddingBottom: Math.max(insets.bottom + 148, 168) },
            ]}>
            {/* Quick action if someone shared a Relay invite link */}
            {detectedInvite ? (
              <Pressable
                onPress={handleOpenDetectedInvite}
                style={[
                  styles.inviteCard,
                  { backgroundColor: palette.accentSoft, borderColor: Brand.lime },
                ]}>
                <Link2 size={18} color={palette.accentText} />
                <View style={{ flex: 1, gap: 1 }}>
                  <Text style={[styles.inviteTitle, { color: palette.text }]}>
                    Relay invite link detected
                  </Text>
                  <Text style={[styles.inviteSub, { color: palette.textSecondary }]}>
                    Open directly or forward it to a chat below
                  </Text>
                </View>
                <View style={[styles.openBadge, { backgroundColor: Brand.lime }]}>
                  <ExternalLink size={13} color={Brand.limeInk} strokeWidth={2.5} />
                  <Text style={[styles.openBadgeText, { color: Brand.limeInk }]}>Open</Text>
                </View>
              </Pressable>
            ) : null}

            {/* Preview of shared media/files */}
            {mediaPayloads.length > 0 ? (
              <View style={[styles.previewCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.mediaStrip}>
                  {mediaPayloads.map((item, idx) => {
                    const kind = payloadToMessageKind(item);
                    const uri = item.contentUri || item.value;
                    if (kind === 'image' && uri) {
                      return (
                        <View key={`${uri}-${idx}`} style={styles.thumbWrap}>
                          <Image
                            source={{ uri }}
                            style={styles.thumbImg}
                            contentFit="cover"
                          />
                          {item.contentSize ? (
                            <View style={styles.thumbSizeBadge}>
                              <Text style={styles.thumbSizeText}>
                                {formatBytes(item.contentSize)}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      );
                    }
                    const Icon =
                      kind === 'video' ? Film : kind === 'audio' ? FileAudio : FileText;
                    return (
                      <View
                        key={`${uri}-${idx}`}
                        style={[
                          styles.filePreview,
                          {
                            backgroundColor: palette.backgroundElement,
                            borderColor: palette.borderStrong,
                          },
                        ]}>
                        <View style={[styles.fileIconBox, { backgroundColor: palette.accentSoft }]}>
                          <Icon size={20} color={palette.accentText} />
                        </View>
                        <Text
                          numberOfLines={2}
                          style={[styles.fileName, { color: palette.text }]}>
                          {item.originalName || `${kind} attachment`}
                        </Text>
                        <Text style={[styles.fileMeta, { color: palette.textMuted }]}>
                          {item.contentSize ? formatBytes(item.contentSize) : kind}
                        </Text>
                      </View>
                    );
                  })}
                </ScrollView>
              </View>
            ) : (
              <View style={[styles.previewCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                <Text style={[styles.sectionLabel, { color: palette.textMuted }]}>
                  SHARED MESSAGE
                </Text>
                <TextInput
                  value={caption}
                  onChangeText={setCaption}
                  multiline
                  placeholder="Edit message before sending…"
                  placeholderTextColor={palette.textMuted}
                  style={[
                    styles.textEditor,
                    {
                      color: palette.text,
                      backgroundColor: palette.input,
                      borderColor: palette.borderStrong,
                    },
                  ]}
                />
              </View>
            )}

            {/* Selected chips */}
            {selectedKeys.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chipsRow}>
                {selectedKeys.map((key) => {
                  const target = targetMap.get(key);
                  if (!target) return null;
                  return (
                    <Pressable
                      key={key}
                      onPress={() => toggleTarget(key)}
                      style={[
                        styles.chip,
                        { backgroundColor: palette.accentSoft, borderColor: Brand.lime },
                      ]}>
                      <Text style={[styles.chipText, { color: palette.text }]}>
                        {target.label}
                      </Text>
                      <X size={12} color={palette.textSecondary} />
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            {/* Search bar */}
            <View style={[styles.searchBox, { backgroundColor: palette.card, borderColor: palette.border }]}>
              <Search size={16} color={palette.textMuted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search chats or people…"
                placeholderTextColor={palette.textMuted}
                style={[styles.searchInput, { color: palette.text }]}
              />
            </View>

            {/* Saved Notes quick destination */}
            <Text style={[styles.sectionLabel, { color: palette.textMuted }]}>SEND TO</Text>
            <Pressable
              onPress={() => toggleTarget('self')}
              style={[
                styles.row,
                {
                  backgroundColor: palette.card,
                  borderColor: selectedKeys.includes('self') ? Brand.lime : palette.border,
                },
              ]}>
              <View style={[styles.selfIcon, { backgroundColor: Brand.lime }]}>
                <Bookmark size={18} color={Brand.limeInk} strokeWidth={2.4} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowName, { color: palette.text }]}>Saved Notes</Text>
                <Text style={[styles.rowSub, { color: palette.textSecondary }]}>
                  Save privately to yourself
                </Text>
              </View>
              <View
                style={[
                  styles.checkCircle,
                  {
                    backgroundColor: selectedKeys.includes('self')
                      ? Brand.lime
                      : palette.backgroundElement,
                  },
                ]}>
                {selectedKeys.includes('self') ? (
                  <Check size={14} color={Brand.limeInk} strokeWidth={3} />
                ) : null}
              </View>
            </Pressable>

            {/* Recent chats */}
            {filteredChats.length > 0 ? (
              <>
                <Text style={[styles.sectionLabel, { color: palette.textMuted, marginTop: 6 }]}>
                  CHATS
                </Text>
                {filteredChats.map((conv) => {
                  const key = `conv:${conv.id}`;
                  const selected = selectedKeys.includes(key);
                  const peer = getConversationPeer(conv, user?.id);
                  const title = getConversationDisplayTitle(conv, user?.id);
                  return (
                    <Pressable
                      key={conv.id}
                      onPress={() => toggleTarget(key)}
                      style={[
                        styles.row,
                        {
                          backgroundColor: palette.card,
                          borderColor: selected ? Brand.lime : palette.border,
                        },
                      ]}>
                      <RelayAvatar
                        name={title}
                        image={conv.avatar || peer?.image}
                        seed={conv.id}
                        kind={conv.kind}
                        size={42}
                        online={peer ? onlineSet.has(peer.id) : false}
                      />
                      <View style={{ flex: 1 }}>
                        <Text numberOfLines={1} style={[styles.rowName, { color: palette.text }]}>
                          {title}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.rowSub,
                            {
                              color: palette.textSecondary,
                              fontFamily: peer?.username ? Fonts.mono : undefined,
                            },
                          ]}>
                          {conv.kind === 'group'
                            ? `${conv.members.length} members`
                            : peer?.username
                              ? `@${peer.username}`
                              : 'Direct chat'}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.checkCircle,
                          { backgroundColor: selected ? Brand.lime : palette.backgroundElement },
                        ]}>
                        {selected ? (
                          <Check size={14} color={Brand.limeInk} strokeWidth={3} />
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </>
            ) : null}

            {/* Contacts without existing 1:1 chat */}
            {extraContacts.length > 0 ? (
              <>
                <Text style={[styles.sectionLabel, { color: palette.textMuted, marginTop: 6 }]}>
                  PEOPLE
                </Text>
                {extraContacts.map((person) => {
                  const key = `user:${person.id}`;
                  const selected = selectedKeys.includes(key);
                  return (
                    <Pressable
                      key={person.id}
                      onPress={() => toggleTarget(key)}
                      style={[
                        styles.row,
                        {
                          backgroundColor: palette.card,
                          borderColor: selected ? Brand.lime : palette.border,
                        },
                      ]}>
                      <RelayAvatar
                        name={person.name}
                        image={person.image}
                        seed={person.id}
                        size={42}
                        online={onlineSet.has(person.id)}
                      />
                      <View style={{ flex: 1 }}>
                        <Text numberOfLines={1} style={[styles.rowName, { color: palette.text }]}>
                          {person.name}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.rowSub,
                            { color: palette.textSecondary, fontFamily: Fonts.mono },
                          ]}>
                          @{person.username || person.displayUsername}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.checkCircle,
                          { backgroundColor: selected ? Brand.lime : palette.backgroundElement },
                        ]}>
                        {selected ? (
                          <Check size={14} color={Brand.limeInk} strokeWidth={3} />
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </>
            ) : null}
          </ScrollView>
        )}
      </BlurTargetView>

      {/* Floating blurred send bar */}
      {!isResolving && !resolveError && !showEmpty ? (
        <View
          style={[
            styles.bottomWrap,
            { paddingBottom: Math.max(insets.bottom + 10, 14) },
          ]}>
          <GlassSurface
            variant="deep"
            borderRadius={26}
            blurTarget={blurTargetRef}
            contentStyle={styles.bottomBar}>
            {hasMedia ? (
              <TextInput
                value={caption}
                onChangeText={setCaption}
                placeholder="Add a caption… (optional)"
                placeholderTextColor={palette.textMuted}
                style={[
                  styles.captionInput,
                  {
                    color: palette.text,
                    backgroundColor: isDark
                      ? 'rgba(255,255,255,0.06)'
                      : 'rgba(14,15,19,0.05)',
                  },
                ]}
              />
            ) : null}

            {sendError ? (
              <Text style={[styles.errorText, { color: palette.danger }]}>{sendError}</Text>
            ) : null}

            <View style={styles.sendRow}>
              <Text
                numberOfLines={1}
                style={[styles.sendHint, { color: palette.textSecondary }]}>
                {sendProgress
                  ? sendProgress
                  : selectedKeys.length === 0
                    ? 'Select one or more chats'
                    : `${selectedKeys.length} selected`}
              </Text>
              <Pressable
                disabled={!canSend}
                onPress={() => void handleSend()}
                style={[
                  styles.sendBtn,
                  {
                    backgroundColor: canSend ? Brand.lime : palette.backgroundElement,
                    opacity: sending ? 0.75 : 1,
                  },
                ]}>
                {sending ? (
                  <ActivityIndicator size="small" color={Brand.limeInk} />
                ) : (
                  <>
                    <Send
                      size={15}
                      color={canSend ? Brand.limeInk : palette.textMuted}
                      strokeWidth={2.4}
                    />
                    <Text
                      style={[
                        styles.sendBtnText,
                        { color: canSend ? Brand.limeInk : palette.textMuted },
                      ]}>
                      {selectedKeys.length > 1
                        ? `Send (${selectedKeys.length})`
                        : 'Send'}
                    </Text>
                  </>
                )}
              </Pressable>
            </View>
          </GlassSurface>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 14,
  },
  title: {
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: -0.9,
  },
  subtitle: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  closeBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 12,
  },
  stateIcon: {
    width: 68,
    height: 68,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateTitle: {
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: -0.4,
    textAlign: 'center',
  },
  stateSub: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    maxWidth: 300,
  },
  stateActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  primaryPillBtn: {
    borderRadius: Radii.pill,
    paddingHorizontal: 22,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryPillText: {
    fontSize: 14,
    fontWeight: '800',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  scrollBody: {
    paddingHorizontal: 16,
    gap: 10,
  },
  inviteCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 13,
    borderRadius: 20,
    borderWidth: 1,
  },
  inviteTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
  inviteSub: {
    fontSize: 12,
  },
  openBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radii.pill,
  },
  openBadgeText: {
    fontSize: 12,
    fontWeight: '800',
  },
  previewCard: {
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
  },
  mediaStrip: {
    gap: 10,
  },
  thumbWrap: {
    width: 108,
    height: 108,
    borderRadius: 16,
    overflow: 'hidden',
    position: 'relative',
  },
  thumbImg: {
    width: '100%',
    height: '100%',
  },
  thumbSizeBadge: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    backgroundColor: 'rgba(0,0,0,0.68)',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  thumbSizeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  filePreview: {
    width: 152,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 6,
  },
  fileIconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileName: {
    fontSize: 12,
    fontWeight: '700',
  },
  fileMeta: {
    fontSize: 11,
  },
  textEditor: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 74,
    maxHeight: 150,
    fontSize: 14,
    textAlignVertical: 'top',
  },
  chipsRow: {
    gap: 6,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '700',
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
  searchInput: {
    flex: 1,
    fontSize: 14,
    padding: 0,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  selfIcon: {
    width: 42,
    height: 42,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowName: {
    fontSize: 15,
    fontWeight: '800',
  },
  rowSub: {
    fontSize: 12,
  },
  checkCircle: {
    width: 24,
    height: 24,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomWrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 0,
  },
  bottomBar: {
    padding: 12,
    gap: 9,
  },
  captionInput: {
    borderRadius: 14,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 14,
  },
  sendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  sendHint: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  sendBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: Radii.pill,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  sendBtnText: {
    fontSize: 14,
    fontWeight: '800',
  },
  errorText: {
    fontSize: 12,
    fontWeight: '600',
  },
});
