import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';

import { relayDb } from '@/db/database';
import {
  extractAuthToken,
  getWsUrlCandidates,
  relayFetch,
  relayUploadAvatar,
} from '@/lib/api-client';
import { isAppCurrentlyLocked } from '@/lib/app-lock';
import { generateClientId } from '@/lib/format';
import { setHapticsEnabled } from '@/lib/haptics';
import {
  configureNotificationChannelsAndHandler,
  fetchPendingNotifications,
  fetchPushStatus,
  isInQuietHours,
  presentLocalNotification,
  registerPushDevice,
  unregisterPushDevice,
} from '@/lib/push-notifications';
import { SECURE_KEYS, secureDelete, secureGet, secureSet } from '@/lib/secure-storage';
import { normalizeServerUrl } from '@/lib/server-scanner';
import type {
  ActiveCallSignal,
  CallItem,
  ChatMessage,
  Conversation,
  DeviceSession,
  InAppBanner,
  MessageKind,
  NotificationPrefs,
  PrivacyLastSeen,
  PushCapabilities,
  PushTransportKind,
  RelayUser,
  ServiceProbeState,
  StatusItem,
  WsConnectionStatus,
} from '@/types/relay';

const DEFAULT_PREFS: NotificationPrefs = {
  inAppAlerts: true,
  pushNotificationsEnabled: true,
  hapticsEnabled: true,
  autoCheckUpdates: true,
  genericPreviewOnly: false,
  mentionOnlyGroups: false,
  quietHoursEnabled: false,
  quietStart: '22:00',
  quietEnd: '07:00',
  reducedMotion: false,
  linkPreviews: true,
  fontScale: 'md',
  language: 'English',
};

const PREFS_KEY = 'relay.notification_prefs';
const MAX_SAMPLES = 12;
const PING_INTERVAL_MS = 3500;

export type WsDiagnostics = {
  status: WsConnectionStatus;
  pingMs: number | null;
  avgPingMs: number | null;
  jitterMs: number | null;
  samples: number[];
  wsUrl: string | null;
  connectionId: string | null;
  clientAddress: string | null;
  serverVersion: string | null;
  connectedAt: string | null;
  lastPongAt: string | null;
  reconnectCount: number;
  activeConnections: number;
  services: ServiceProbeState | null;
  healthMonitorStatus: string | null;
  error: string | null;
};

type RelayEventListener = (type: string, data: Record<string, unknown>) => void;

type RelayContextValue = {
  hydrated: boolean;
  serverUrl: string | null;
  setServerUrl: (url: string | null) => Promise<void>;
  token: string | null;
  user: RelayUser | null;
  sessionId: string | null;
  users: RelayUser[];
  conversations: Conversation[];
  statuses: StatusItem[];
  calls: CallItem[];
  devices: DeviceSession[];
  onlineUserIds: string[];
  typingByConversation: Record<string, { userId: string; name: string }[]>;
  prefs: NotificationPrefs;
  updatePrefs: (patch: Partial<NotificationPrefs>) => Promise<void>;
  banners: InAppBanner[];
  pushBanner: (banner: Omit<InAppBanner, 'id' | 'createdAt'>) => void;
  dismissBanner: (id: string) => void;
  activeCall: ActiveCallSignal | null;
  clearActiveCall: () => void;
  sendCallSignal: (
    targetUserId: string,
    callId: string,
    signal: string,
    payload?: Record<string, unknown>
  ) => void;
  startCall: (peer: RelayUser, kind: 'voice' | 'video', conversationId?: string | null) => ActiveCallSignal;
  sendTyping: (conversationId: string, isTyping: boolean) => void;
  ws: WsDiagnostics;
  pingWsNow: () => void;
  reconnectWs: () => void;
  subscribeEvent: (listener: RelayEventListener) => () => void;
  register: (input: {
    username: string;
    fullName: string;
    age: number;
    email?: string;
    password: string;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  login: (input: {
    identifier: string;
    password: string;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  logout: () => Promise<void>;
  updateProfile: (patch: {
    name?: string;
    age?: number | null;
    bio?: string | null;
    privacyLastSeen?: PrivacyLastSeen;
    privacyReadReceipts?: boolean;
    privacyTyping?: boolean;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  uploadAvatar: (asset: {
    uri: string;
    fileName?: string | null;
    mimeType?: string | null;
  }) => Promise<{ ok: true; image: string } | { ok: false; error: string }>;
  removeAvatar: () => Promise<{ ok: true } | { ok: false; error: string }>;
  refreshAll: () => Promise<void>;
  refreshUsers: () => Promise<void>;
  refreshConversations: () => Promise<void>;
  refreshStatuses: () => Promise<void>;
  markStatusViewed: (statusId: string) => Promise<void>;
  refreshCalls: () => Promise<void>;
  refreshDevices: () => Promise<void>;
  revokeDevice: (sessionId: string) => Promise<void>;
  toggleBlockUser: (userId: string, block: boolean) => Promise<void>;
  createConversation: (input: {
    kind: 'direct' | 'group' | 'self';
    peerUserId?: string;
    title?: string;
    description?: string;
    memberIds?: string[];
    inviteCode?: string;
  }) => Promise<{ ok: true; conversationId: string } | { ok: false; error: string }>;
  updateConversation: (
    conversationId: string,
    patch: {
      title?: string;
      description?: string | null;
      disappearingSeconds?: number | null;
      permissionsJson?: string;
      pinned?: boolean;
      archived?: boolean;
      mutedUntil?: string | null;
    }
  ) => Promise<void>;
  manageGroupMember: (
    conversationId: string,
    userId: string,
    action: 'add' | 'promote' | 'demote' | 'remove'
  ) => Promise<void>;
  sendMessage: (input: {
    conversationId: string;
    kind?: MessageKind;
    body: string;
    replyToId?: string | null;
    forwardedFromId?: string | null;
    attachmentJson?: string | null;
    pollJson?: string | null;
    viewOnce?: boolean;
    existingId?: string;
  }) => Promise<{ ok: true; message: ChatMessage } | { ok: false; error: string }>;
  editMessage: (messageId: string, patch: { body?: string; pinned?: boolean }) => Promise<void>;
  deleteMessageForEveryone: (messageId: string) => Promise<void>;
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  votePoll: (messageId: string, optionId: string) => Promise<void>;
  sendReceipts: (
    conversationId: string,
    messageIds: string[],
    kind: 'delivered' | 'read'
  ) => Promise<void>;
  createStatus: (input: {
    text: string;
    bgColor: string;
    audience: 'contacts' | 'selected' | 'except';
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  logCall: (input: {
    id?: string;
    conversationId?: string | null;
    calleeId: string;
    kind: 'voice' | 'video';
    status: CallItem['status'];
    durationSec: number;
  }) => Promise<void>;
  activeConversationIdRef: React.MutableRefObject<string | null>;
  pushCapabilities: PushCapabilities | null;
  activePushTransport: PushTransportKind;
  syncPushRegistration: (overrideEndpoint?: string | null) => Promise<{ ok: true; transport: PushTransportKind } | { ok: false; error: string }>;
};

const RelayContext = createContext<RelayContextValue | null>(null);

function computeAvg(samples: number[]): number | null {
  if (samples.length === 0) return null;
  return Math.round(samples.reduce((s, v) => s + v, 0) / samples.length);
}

function computeJitter(samples: number[]): number | null {
  if (samples.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < samples.length; i += 1) {
    sum += Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0));
  }
  return Math.round(sum / (samples.length - 1));
}

function mapServerMessage(raw: Record<string, unknown>): ChatMessage {
  return {
    id: String(raw.id ?? ''),
    seq: String(raw.seq ?? '0'),
    conversationId: String(raw.conversationId ?? ''),
    senderId: String(raw.senderId ?? ''),
    kind: (raw.kind as MessageKind) ?? 'text',
    body: String(raw.body ?? ''),
    replyToId: raw.replyToId ? String(raw.replyToId) : null,
    forwardedFromId: raw.forwardedFromId ? String(raw.forwardedFromId) : null,
    attachmentJson: raw.attachmentJson ? String(raw.attachmentJson) : null,
    pollJson: raw.pollJson ? String(raw.pollJson) : null,
    viewOnce: Boolean(raw.viewOnce),
    pinned: Boolean(raw.pinned),
    expiresAt: raw.expiresAt ? String(raw.expiresAt) : null,
    editedAt: raw.editedAt ? String(raw.editedAt) : null,
    deletedForEveryoneAt: raw.deletedForEveryoneAt ? String(raw.deletedForEveryoneAt) : null,
    status: 'sent',
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    reactions: Array.isArray(raw.reactions) ? (raw.reactions as ChatMessage['reactions']) : [],
    receipts: Array.isArray(raw.receipts) ? (raw.receipts as ChatMessage['receipts']) : [],
  };
}

export function RelayProvider({ children }: { children: ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [serverUrl, setServerUrlState] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<RelayUser | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [users, setUsers] = useState<RelayUser[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [statuses, setStatuses] = useState<StatusItem[]>([]);
  const [calls, setCalls] = useState<CallItem[]>([]);
  const [devices, setDevices] = useState<DeviceSession[]>([]);
  const [onlineUserIds, setOnlineUserIds] = useState<string[]>([]);
  const [typingByConversation, setTypingByConversation] = useState<
    Record<string, { userId: string; name: string }[]>
  >({});
  const [prefs, setPrefs] = useState<NotificationPrefs>(DEFAULT_PREFS);
  const [banners, setBanners] = useState<InAppBanner[]>([]);
  const [activeCall, setActiveCall] = useState<ActiveCallSignal | null>(null);
  const [pushCapabilities, setPushCapabilities] = useState<PushCapabilities | null>(null);
  const [activePushTransport, setActivePushTransport] = useState<PushTransportKind>('relay_local');

  // WebSocket diagnostics state
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('offline');
  const [samples, setSamples] = useState<number[]>([]);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [wsUrl, setWsUrl] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [clientAddress, setClientAddress] = useState<string | null>(null);
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [connectedAt, setConnectedAt] = useState<string | null>(null);
  const [lastPongAt, setLastPongAt] = useState<string | null>(null);
  const [reconnectCount, setReconnectCount] = useState(0);
  const [activeConnections, setActiveConnections] = useState(0);
  const [services, setServices] = useState<ServiceProbeState | null>(null);
  const [healthMonitorStatus, setHealthMonitorStatus] = useState<string | null>(null);
  const [wsError, setWsError] = useState<string | null>(null);

  const socketRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handshakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pendingPingTsRef = useRef<number | null>(null);
  const pingCountRef = useRef(0);
  const attemptRef = useRef(0);
  const hasConnectedOnceRef = useRef(false);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const eventListenersRef = useRef<Set<RelayEventListener>>(new Set());
  const activeConversationIdRef = useRef<string | null>(null);
  const prefsRef = useRef<NotificationPrefs>(DEFAULT_PREFS);
  const userRef = useRef<RelayUser | null>(null);
  const serverUrlRef = useRef<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const seenNotificationIdsRef = useRef<Set<string>>(new Set());
  const pushCapabilitiesRef = useRef<PushCapabilities | null>(null);

  prefsRef.current = prefs;
  setHapticsEnabled(prefs.hapticsEnabled);
  userRef.current = user;
  serverUrlRef.current = serverUrl;
  tokenRef.current = token;
  pushCapabilitiesRef.current = pushCapabilities;

  const markNotificationSeen = useCallback((id: string): boolean => {
    if (!id) return true;
    const set = seenNotificationIdsRef.current;
    if (set.has(id)) return false;
    set.add(id);
    if (set.size > 200) {
      const oldest = set.values().next().value;
      if (oldest) set.delete(oldest);
    }
    return true;
  }, []);

  const pushBanner = useCallback((banner: Omit<InAppBanner, 'id' | 'createdAt'>) => {
    if (!prefsRef.current.inAppAlerts) return;
    if (isInQuietHours(prefsRef.current)) return;
    const item: InAppBanner = {
      ...banner,
      id: generateClientId('bnr'),
      createdAt: Date.now(),
    };
    setBanners((prev) => [item, ...prev].slice(0, 3));
    setTimeout(() => {
      setBanners((prev) => prev.filter((b) => b.id !== item.id));
    }, 4200);
  }, []);

  const deliverNotificationAlert = useCallback(
    (input: {
      notificationId: string;
      kind: 'message' | 'call' | 'test' | 'system';
      title: string;
      body: string;
      conversationId?: string | null;
      callId?: string | null;
      channelId?: string;
    }) => {
      if (prefsRef.current.pushNotificationsEnabled === false && input.kind !== 'test') return;
      if (input.kind !== 'test' && isInQuietHours(prefsRef.current)) return;
      if (!markNotificationSeen(input.notificationId)) return;

      const isLockedNow = isAppCurrentlyLocked();
      const mask = isLockedNow || prefsRef.current.genericPreviewOnly;
      const safeTitle = mask ? 'Relay' : input.title || 'Relay';
      const safeBody = mask
        ? input.kind === 'call'
          ? 'Incoming call'
          : input.kind === 'test'
            ? 'Test notification delivered'
            : 'New message'
        : input.body || 'New message';

      const isViewingChat =
        input.kind === 'message' &&
        Boolean(input.conversationId) &&
        activeConversationIdRef.current === input.conversationId;

      if (input.kind === 'test') {
        pushBanner({
          title: safeTitle,
          body: safeBody,
        });
        void presentLocalNotification({
          title: safeTitle,
          body: safeBody,
          kind: 'test',
          channelId: input.channelId,
          forceBanner: true,
        });
        return;
      }

      if (AppState.currentState !== 'active' || isLockedNow) {
        void presentLocalNotification({
          title: safeTitle,
          body: safeBody,
          conversationId: input.conversationId,
          callId: input.callId,
          kind: input.kind,
          channelId: input.channelId,
          forceBanner: true,
        });
        return;
      }

      if (!isViewingChat) {
        pushBanner({
          title: safeTitle,
          body: safeBody,
          conversationId: input.conversationId ?? undefined,
        });
      }
    },
    [markNotificationSeen, pushBanner]
  );

  const syncPushRegistration = useCallback(
    async (
      overrideEndpoint?: string | null
    ): Promise<{ ok: true; transport: PushTransportKind } | { ok: false; error: string }> => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) {
        return { ok: false, error: 'Sign in first to configure notifications.' };
      }

      let caps = pushCapabilitiesRef.current;
      const statusRes = await fetchPushStatus(url, tok);
      if (statusRes.ok) {
        caps = statusRes.capabilities;
        setPushCapabilities(statusRes.capabilities);
      }

      const res = await registerPushDevice(url, tok, {
        enabled: prefsRef.current.pushNotificationsEnabled !== false,
        hidePreview: prefsRef.current.genericPreviewOnly,
        customEndpoint: overrideEndpoint,
        capabilities: caps,
      });
      if (res.ok) {
        setActivePushTransport(res.transport);
      }
      return res;
    },
    []
  );

  const syncPendingNotifications = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;

    const savedCursor = await secureGet(SECURE_KEYS.lastNotifyCursor);
    const result = await fetchPendingNotifications(url, tok, {
      afterSeq: savedCursor ?? '0',
      hidePreview: prefsRef.current.genericPreviewOnly || isAppCurrentlyLocked(),
    });
    if (!result) return;

    // On first run with no cursor, seed cursor silently instead of spamming old chat history.
    if (savedCursor === null) {
      if (result.nextCursor) {
        await secureSet(SECURE_KEYS.lastNotifyCursor, result.nextCursor);
      }
      return;
    }

    if (result.nextCursor && result.nextCursor !== savedCursor) {
      await secureSet(SECURE_KEYS.lastNotifyCursor, result.nextCursor);
    }

    for (const item of result.notifications.slice(-3)) {
      deliverNotificationAlert({
        notificationId: item.notificationId,
        kind: 'message',
        title: item.title,
        body: item.body,
        conversationId: item.conversationId,
      });
    }
  }, [deliverNotificationAlert]);

  const dismissBanner = useCallback((id: string) => {
    setBanners((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const subscribeEvent = useCallback((listener: RelayEventListener) => {
    eventListenersRef.current.add(listener);
    return () => {
      eventListenersRef.current.delete(listener);
    };
  }, []);

  const emitEvent = useCallback((type: string, data: Record<string, unknown>) => {
    for (const listener of eventListenersRef.current) {
      listener(type, data);
    }
  }, []);

  const setServerUrl = useCallback(async (url: string | null) => {
    const normalized = url ? normalizeServerUrl(url) : null;
    setServerUrlState(normalized);
    if (normalized) {
      await secureSet(SECURE_KEYS.serverUrl, normalized);
    } else {
      await secureDelete(SECURE_KEYS.serverUrl);
    }
  }, []);

  const updatePrefs = useCallback(async (patch: Partial<NotificationPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      void relayDb.setSetting(PREFS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const refreshConversations = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    const res = await relayFetch<{ conversations: Conversation[] }>(
      url,
      '/api/client/conversations',
      { token: tok }
    );
    if (res.ok && Array.isArray(res.data.conversations)) {
      const localExisting = await relayDb.listConversations();
      const draftMap = new Map(localExisting.map((c) => [c.id, c.draft || '']));
      const merged = res.data.conversations.map((c) => ({
        ...c,
        draft: draftMap.get(c.id) ?? '',
        lastMessage: c.lastMessage
          ? mapServerMessage(c.lastMessage as unknown as Record<string, unknown>)
          : null,
      }));
      await relayDb.upsertConversations(merged);
      const updated = await relayDb.listConversations();
      setConversations(updated);
    }
  }, []);

  const refreshUsers = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    const res = await relayFetch<{ users: RelayUser[] }>(url, '/api/client/users', {
      token: tok,
    });
    if (res.ok && Array.isArray(res.data.users)) {
      setUsers(res.data.users);
    }
  }, []);

  const refreshStatuses = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    const res = await relayFetch<{ statuses: StatusItem[] }>(url, '/api/client/status', {
      token: tok,
    });
    if (res.ok && Array.isArray(res.data.statuses)) {
      await relayDb.upsertStatuses(res.data.statuses);
      setStatuses(await relayDb.listStatuses());
    }
  }, []);

  const markStatusViewed = useCallback(async (statusId: string) => {
    if (!statusId) return;
    setStatuses((prev) =>
      prev.map((s) => (s.id === statusId ? { ...s, viewed: true } : s))
    );
    await relayDb.markStatusViewed(statusId);
  }, []);

  const refreshCalls = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    const res = await relayFetch<{ calls: CallItem[] }>(url, '/api/client/calls', {
      token: tok,
    });
    if (res.ok && Array.isArray(res.data.calls)) {
      await relayDb.upsertCalls(res.data.calls);
      setCalls(await relayDb.listCalls());
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    const res = await relayFetch<{ devices: DeviceSession[] }>(url, '/api/client/devices', {
      token: tok,
    });
    if (res.ok && Array.isArray(res.data.devices)) {
      setDevices(res.data.devices);
    }
  }, []);

  const flushOutbox = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    const pending = await relayDb.listOutbox();
    for (const item of pending) {
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(item.payloadJson) as Record<string, unknown>;
      } catch {
        await relayDb.removeOutbox(item.messageId);
        continue;
      }
      const res = await relayFetch<{ message: Record<string, unknown> }>(
        url,
        `/api/client/conversations/${encodeURIComponent(item.conversationId)}/messages`,
        {
          method: 'POST',
          token: tok,
          body: { ...payload, id: item.messageId },
        }
      );
      if (res.ok && res.data.message) {
        const saved = mapServerMessage(res.data.message);
        await relayDb.upsertMessages([{ ...saved, status: 'sent' }]);
        await relayDb.removeOutbox(item.messageId);
        emitEvent('chat.message', { conversationId: saved.conversationId, message: saved });
      }
    }
  }, [emitEvent]);

  const syncMissedEvents = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    let cursor = await relayDb.getSyncCursor();
    let hasMore = true;
    let loops = 0;
    while (hasMore && loops < 10) {
      loops += 1;
      const res = await relayFetch<{
        events: {
          seq: string;
          type: string;
          conversationId: string;
          payload: Record<string, unknown>;
        }[];
        nextCursor: string;
        hasMore: boolean;
      }>(url, `/api/client/sync?afterSeq=${encodeURIComponent(cursor)}&limit=100`, {
        token: tok,
      });
      if (!res.ok) break;
      for (const ev of res.data.events) {
        if (ev.type === 'message.created' && ev.payload.id) {
          const msg = mapServerMessage(ev.payload);
          await relayDb.upsertMessages([msg]);
        }
      }
      if (res.data.nextCursor && res.data.nextCursor !== cursor) {
        cursor = res.data.nextCursor;
        await relayDb.setSyncCursor(cursor);
      }
      hasMore = res.data.hasMore;
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([
      refreshConversations(),
      refreshUsers(),
      refreshStatuses(),
      refreshCalls(),
      refreshDevices(),
    ]);
    await flushOutbox();
    await syncMissedEvents();
  }, [
    flushOutbox,
    refreshCalls,
    refreshConversations,
    refreshDevices,
    refreshStatuses,
    refreshUsers,
    syncMissedEvents,
  ]);

  // Initial hydration from SecureStore & local SQLite
  useEffect(() => {
    let active = true;
    (async () => {
      const [savedUrl, savedToken, savedPrefs, cachedConvs, cachedStatuses, cachedCalls] =
        await Promise.all([
          secureGet(SECURE_KEYS.serverUrl),
          secureGet(SECURE_KEYS.sessionToken),
          relayDb.getSetting(PREFS_KEY),
          relayDb.listConversations(),
          relayDb.listStatuses(),
          relayDb.listCalls(),
        ]);

      if (!active) return;
      if (savedUrl) setServerUrlState(normalizeServerUrl(savedUrl));
      if (savedPrefs) {
        try {
          setPrefs({ ...DEFAULT_PREFS, ...(JSON.parse(savedPrefs) as Partial<NotificationPrefs>) });
        } catch {
          // Keep defaults.
        }
      }
      setConversations(cachedConvs);
      setStatuses(cachedStatuses);
      setCalls(cachedCalls);

      if (savedUrl && savedToken) {
        const me = await relayFetch<{ user: RelayUser; sessionId: string }>(
          savedUrl,
          '/api/client/me',
          { token: savedToken, timeoutMs: 5000 }
        );
        if (!active) return;
        if (me.ok && me.data.user) {
          setToken(savedToken);
          setUser(me.data.user);
          setSessionId(me.data.sessionId);
        } else if (me.status === 401 || me.status === 403) {
          await secureDelete(SECURE_KEYS.sessionToken);
        } else {
          // Offline but keep token so user can view cached SQLite chats!
          setToken(savedToken);
        }
      }
      setHydrated(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  // Load fresh server data once authenticated & register push device
  useEffect(() => {
    if (hydrated && serverUrl && token && user) {
      void configureNotificationChannelsAndHandler();
      void refreshAll();
      void syncPushRegistration();
      void syncPendingNotifications();
    }
  }, [hydrated, refreshAll, serverUrl, syncPendingNotifications, syncPushRegistration, token, user]);

  // Keep server-side push privacy & enabled state synced when notification settings change
  useEffect(() => {
    if (!hydrated || !serverUrl || !token || !user) return;
    const timer = setTimeout(() => {
      void syncPushRegistration();
    }, 400);
    return () => clearTimeout(timer);
  }, [
    hydrated,
    prefs.genericPreviewOnly,
    prefs.pushNotificationsEnabled,
    serverUrl,
    syncPushRegistration,
    token,
    user,
  ]);

  // WebSocket lifecycle with exponential backoff + jitter
  const sendRawWs = useCallback((payload: Record<string, unknown>) => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }, []);

  const sendPing = useCallback(
    (includeProbes = false) => {
      const now = Date.now();
      pendingPingTsRef.current = now;
      sendRawWs({ type: 'ping', clientTs: now, includeProbes });
    },
    [sendRawWs]
  );

  const connectWsRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!hydrated || !serverUrl || !token || !user) {
      setWsStatus('offline');
      if (socketRef.current) {
        socketRef.current.close();
        socketRef.current = null;
      }
      return;
    }

    let disposed = false;
    let wsCandidateIdx = 0;
    let connectedOnCurrentOpen = false;

    const cleanupSocket = () => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (handshakeTimerRef.current) {
        clearTimeout(handshakeTimerRef.current);
        handshakeTimerRef.current = null;
      }
      if (pingTimerRef.current) {
        clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (socketRef.current) {
        try {
          socketRef.current.close();
        } catch {
          // Ignore.
        }
        socketRef.current = null;
      }
    };

    const scheduleReconnect = (fastRetry = false) => {
      if (disposed) return;
      if (!fastRetry) {
        attemptRef.current += 1;
      }
      const baseDelay = fastRetry
        ? 450
        : Math.min(15000, 1000 * 1.55 ** Math.min(attemptRef.current, 7));
      const jitter = fastRetry ? 0 : baseDelay * (Math.random() * 0.4 - 0.2);
      const delay = fastRetry ? 450 : Math.max(800, Math.round(baseDelay + jitter));
      setWsStatus('reconnecting');
      reconnectTimerRef.current = setTimeout(() => {
        if (!disposed) {
          void openSocket();
        }
      }, delay);
    };

    const openSocket = async () => {
      cleanupSocket();
      setWsStatus(hasConnectedOnceRef.current ? 'reconnecting' : 'connecting');

      const ticketRes = await relayFetch<{
        ticket: string;
        wsPort: number;
        wsUrlOverride: string | null;
      }>(serverUrl, '/api/client/ws-ticket', { token, timeoutMs: 7000 });

      if (disposed) return;

      if (!ticketRes.ok || !ticketRes.data.ticket) {
        setWsError(ticketRes.ok ? 'Could not verify your live connection.' : ticketRes.error);
        scheduleReconnect();
        return;
      }

      const candidates = getWsUrlCandidates(
        serverUrl,
        ticketRes.data.wsPort || 38491,
        ticketRes.data.wsUrlOverride
      );
      const base = candidates[wsCandidateIdx % Math.max(1, candidates.length)] ?? '';
      if (!base) {
        setWsError('Could not determine live updates address.');
        scheduleReconnect();
        return;
      }
      connectedOnCurrentOpen = false;
      setWsUrl(base);

      try {
        const ws = new WebSocket(`${base}?ticket=${encodeURIComponent(ticketRes.data.ticket)}`);
        socketRef.current = ws;
        let handedOff = false;

        // Fail fast if a reverse proxy hangs a WebSocket upgrade (e.g. /relay/ws hitting Next.js).
        handshakeTimerRef.current = setTimeout(() => {
          if (disposed || connectedOnCurrentOpen || handedOff) return;
          handedOff = true;
          setWsError('Live updates handshake timed out. Trying alternate route…');
          try {
            ws.close();
          } catch {
            // Ignore.
          }
          if (candidates.length > 1) {
            wsCandidateIdx = (wsCandidateIdx + 1) % candidates.length;
            scheduleReconnect(true);
          } else {
            scheduleReconnect(false);
          }
        }, 5000);

        ws.onopen = () => {
          if (disposed || handedOff) return;
          if (handshakeTimerRef.current) {
            clearTimeout(handshakeTimerRef.current);
            handshakeTimerRef.current = null;
          }
          connectedOnCurrentOpen = true;
          if (hasConnectedOnceRef.current) {
            setReconnectCount((c) => c + 1);
          }
          hasConnectedOnceRef.current = true;
          attemptRef.current = 0;
          pingCountRef.current = 0;
          setWsStatus('connected');
          setWsError(null);
          sendPing(true);
          void flushOutbox();
          void syncMissedEvents();
          void syncPendingNotifications();
          void refreshConversations();

          pingTimerRef.current = setInterval(() => {
            pingCountRef.current += 1;
            sendPing(pingCountRef.current % 4 === 0);
          }, PING_INTERVAL_MS);
        };

        ws.onmessage = (event) => {
          if (disposed || typeof event.data !== 'string') return;
          let parsed: { type?: string; timestamp?: string; data?: Record<string, unknown> };
          try {
            parsed = JSON.parse(event.data) as typeof parsed;
          } catch {
            return;
          }
          const type = String(parsed.type ?? '');
          const data = parsed.data ?? {};

          if (type === 'pong') {
            const clientTs =
              typeof data.clientTs === 'number' ? data.clientTs : pendingPingTsRef.current;
            if (typeof clientTs === 'number') {
              const rtt = Math.max(1, Date.now() - clientTs);
              setPingMs(rtt);
              setSamples((prev) => [...prev.slice(-(MAX_SAMPLES - 1)), rtt]);
            }
            setLastPongAt(parsed.timestamp || new Date().toISOString());
            if (typeof data.activeConnections === 'number') {
              setActiveConnections(data.activeConnections);
            }
            if (data.services && typeof data.services === 'object') {
              setServices(data.services as ServiceProbeState);
            }
            return;
          }

          if (type === 'welcome') {
            setConnectionId(String(data.connectionId ?? ''));
            setClientAddress(String(data.clientAddress ?? ''));
            setServerVersion(String(data.serverVersion ?? ''));
            setConnectedAt(String(data.connectedAt ?? parsed.timestamp ?? ''));
            if (Array.isArray(data.onlineUserIds)) {
              setOnlineUserIds(data.onlineUserIds.map(String));
            }
            if (data.services && typeof data.services === 'object') {
              const svc = data.services as ServiceProbeState;
              setServices(svc);
              setActiveConnections(svc.realtime?.activeConnections ?? 0);
            }
            if (data.healthMonitor && typeof data.healthMonitor === 'object') {
              setHealthMonitorStatus(
                String((data.healthMonitor as { status?: string }).status ?? 'unknown')
              );
            }
          } else if (type === 'presence.count') {
            if (typeof data.activeConnections === 'number') {
              setActiveConnections(data.activeConnections);
            }
          } else if (type === 'presence.snapshot') {
            if (Array.isArray(data.onlineUserIds)) {
              setOnlineUserIds(data.onlineUserIds.map(String));
            }
          } else if (type === 'telemetry.tick') {
            const svc = data as unknown as ServiceProbeState;
            if (svc.postgres && svc.redis && svc.realtime) {
              setServices({
                postgres: svc.postgres,
                redis: svc.redis,
                realtime: svc.realtime,
              });
              setActiveConnections(svc.realtime.activeConnections);
            }
            if (Array.isArray(data.onlineUserIds)) {
              setOnlineUserIds(data.onlineUserIds.map(String));
            }
            if (data.healthMonitor && typeof data.healthMonitor === 'object') {
              setHealthMonitorStatus(
                String((data.healthMonitor as { status?: string }).status ?? 'unknown')
              );
            }
          } else if (type === 'health.update') {
            setHealthMonitorStatus(String(data.status ?? 'unknown'));
          } else if (type === 'users.changed') {
            void refreshUsers();
          } else if (type === 'chat.conversation') {
            void refreshConversations();
          } else if (type === 'chat.message' && data.message && typeof data.message === 'object') {
            const msg = mapServerMessage(data.message as Record<string, unknown>);
            void relayDb.upsertMessages([msg]);
            if (data.eventSeq) {
              void relayDb.setSyncCursor(String(data.eventSeq));
            }
            void refreshConversations();
            if (
              msg.senderId !== userRef.current?.id &&
              activeConversationIdRef.current !== msg.conversationId
            ) {
              deliverNotificationAlert({
                notificationId: msg.id,
                kind: 'message',
                title: 'New Relay message',
                body: msg.body || `New ${msg.kind}`,
                conversationId: msg.conversationId,
              });
            }
            emitEvent('chat.message', { ...data, message: msg });
          } else if (type === 'push.notify') {
            const rawKind = String(data.kind ?? 'message');
            const kind =
              rawKind === 'call' || rawKind === 'test' || rawKind === 'system'
                ? rawKind
                : 'message';
            deliverNotificationAlert({
              notificationId: String(data.notificationId ?? data.messageId ?? data.callId ?? ''),
              kind,
              title: String(data.title ?? 'Relay'),
              body: String(data.body ?? ''),
              conversationId: data.conversationId ? String(data.conversationId) : null,
              callId: data.callId ? String(data.callId) : null,
              channelId: data.channelId ? String(data.channelId) : undefined,
            });
          } else if (type === 'chat.event') {
            if (data.eventSeq) {
              void relayDb.setSyncCursor(String(data.eventSeq));
            }
            void refreshConversations();
            emitEvent('chat.event', data);
          } else if (type === 'chat.typing') {
            const convId = String(data.conversationId ?? '');
            const uid = String(data.userId ?? '');
            const uname = String(data.name ?? 'Someone');
            const isTyping = Boolean(data.isTyping);
            if (convId && uid && uid !== userRef.current?.id) {
              const timerKey = `${convId}:${uid}`;
              const existingTimer = typingTimersRef.current.get(timerKey);
              if (existingTimer) clearTimeout(existingTimer);

              setTypingByConversation((prev) => {
                const list = (prev[convId] ?? []).filter((t) => t.userId !== uid);
                return {
                  ...prev,
                  [convId]: isTyping ? [...list, { userId: uid, name: uname }] : list,
                };
              });

              if (isTyping) {
                typingTimersRef.current.set(
                  timerKey,
                  setTimeout(() => {
                    setTypingByConversation((prev) => ({
                      ...prev,
                      [convId]: (prev[convId] ?? []).filter((t) => t.userId !== uid),
                    }));
                  }, 5200)
                );
              }
            }
          } else if (type === 'call.signal') {
            const signal = String(data.signal ?? '');
            const callId = String(data.callId ?? '');
            const fromUserId = String(data.fromUserId ?? '');
            const fromName = String(data.fromName ?? 'Relay User');
            const payload = (data.payload as Record<string, unknown>) ?? {};

            if (signal === 'invite' && fromUserId !== userRef.current?.id) {
              setActiveCall({
                callId,
                peerUserId: fromUserId,
                peerName: fromName,
                peerImage: payload.peerImage ? String(payload.peerImage) : null,
                conversationId: payload.conversationId ? String(payload.conversationId) : null,
                kind: payload.kind === 'video' ? 'video' : 'voice',
                direction: 'incoming',
                state: 'ringing',
              });
            } else if (signal === 'accept') {
              setActiveCall((prev) =>
                prev && prev.callId === callId
                  ? { ...prev, state: 'connected', startedAt: Date.now() }
                  : prev
              );
            } else if (signal === 'decline') {
              setActiveCall((prev) =>
                prev && prev.callId === callId ? { ...prev, state: 'declined' } : prev
              );
            } else if (signal === 'busy') {
              setActiveCall((prev) =>
                prev && prev.callId === callId ? { ...prev, state: 'busy' } : prev
              );
            } else if (signal === 'hangup') {
              setActiveCall((prev) =>
                prev && prev.callId === callId ? { ...prev, state: 'ended' } : prev
              );
            }
            emitEvent('call.signal', data);
          }
        };

        ws.onerror = () => {
          if (disposed) return;
          setWsError('Connection interrupted. Reconnecting…');
        };

        ws.onclose = () => {
          if (disposed || handedOff) return;
          handedOff = true;
          if (handshakeTimerRef.current) {
            clearTimeout(handshakeTimerRef.current);
            handshakeTimerRef.current = null;
          }
          if (pingTimerRef.current) {
            clearInterval(pingTimerRef.current);
            pingTimerRef.current = null;
          }
          // Try the next WebSocket path candidate immediately if initial handshake failed.
          if (!connectedOnCurrentOpen && candidates.length > 1) {
            wsCandidateIdx = (wsCandidateIdx + 1) % candidates.length;
            scheduleReconnect(true);
            return;
          }
          scheduleReconnect(false);
        };
      } catch (err) {
        setWsError(err instanceof Error ? err.message : 'Could not connect for live updates.');
        scheduleReconnect();
      }
    };

    connectWsRef.current = () => {
      void openSocket();
    };
    void openSocket();

    const typingTimers = typingTimersRef.current;
    return () => {
      disposed = true;
      connectWsRef.current = null;
      cleanupSocket();
      for (const t of typingTimers.values()) clearTimeout(t);
      typingTimers.clear();
    };
  }, [
    deliverNotificationAlert,
    emitEvent,
    flushOutbox,
    hydrated,
    refreshConversations,
    refreshUsers,
    sendPing,
    serverUrl,
    syncMissedEvents,
    syncPendingNotifications,
    token,
    user,
  ]);

  const pingWsNow = useCallback(() => {
    sendPing(true);
    sendRawWs({ type: 'presence.query' });
  }, [sendPing, sendRawWs]);

  const reconnectWs = useCallback(() => {
    connectWsRef.current?.();
  }, []);

  const sendTyping = useCallback(
    (conversationId: string, isTyping: boolean) => {
      if (userRef.current?.privacyTyping === false) return;
      sendRawWs({ type: 'typing', conversationId, isTyping });
    },
    [sendRawWs]
  );

  const sendCallSignal = useCallback(
    (
      targetUserId: string,
      callId: string,
      signal: string,
      payload: Record<string, unknown> = {}
    ) => {
      sendRawWs({ type: 'call.signal', targetUserId, callId, signal, payload });
    },
    [sendRawWs]
  );

  const startCall = useCallback(
    (peer: RelayUser, kind: 'voice' | 'video', conversationId?: string | null): ActiveCallSignal => {
      const call: ActiveCallSignal = {
        callId: generateClientId('cal'),
        peerUserId: peer.id,
        peerName: peer.name || peer.displayUsername,
        peerImage: peer.image ?? null,
        conversationId: conversationId ?? null,
        kind,
        direction: 'outgoing',
        state: 'ringing',
      };
      setActiveCall(call);
      sendCallSignal(peer.id, call.callId, 'invite', {
        kind,
        conversationId: conversationId ?? null,
        peerImage: userRef.current?.image ?? null,
      });
      return call;
    },
    [sendCallSignal]
  );

  const clearActiveCall = useCallback(() => {
    setActiveCall(null);
  }, []);

  const register = useCallback(
    async (input: {
      username: string;
      fullName: string;
      age: number;
      email?: string;
      password: string;
    }): Promise<{ ok: true } | { ok: false; error: string }> => {
      const url = serverUrlRef.current;
      if (!url) return { ok: false, error: 'Connect to a Relay server first.' };
      const normalizedUsername = input.username.trim().toLowerCase();
      const cleanedEmail = input.email?.trim().toLowerCase();
      const accountEmail =
        cleanedEmail && cleanedEmail.includes('@')
          ? cleanedEmail
          : `${normalizedUsername}@username.relay.local`;

      const res = await relayFetch<Record<string, unknown>>(url, '/api/auth/sign-up/email', {
        method: 'POST',
        body: {
          name: input.fullName.trim(),
          email: accountEmail,
          username: normalizedUsername,
          displayUsername: input.username.trim(),
          age: input.age,
          password: input.password,
        },
      });
      if (!res.ok) {
        return { ok: false, error: res.error };
      }

      let sessionToken = extractAuthToken(res.data);

      // Better Auth keeps autoSignIn off for web safety; sign in right after registering on mobile.
      if (!sessionToken) {
        const signInRes = await relayFetch<Record<string, unknown>>(
          url,
          '/api/auth/sign-in/username',
          {
            method: 'POST',
            body: {
              username: normalizedUsername,
              password: input.password,
            },
          }
        );
        if (!signInRes.ok) {
          return { ok: false, error: signInRes.error };
        }
        sessionToken = extractAuthToken(signInRes.data);
      }

      if (sessionToken) {
        await secureSet(SECURE_KEYS.sessionToken, sessionToken);
        setToken(sessionToken);
      }

      const me = await relayFetch<{ user: RelayUser; sessionId: string }>(url, '/api/client/me', {
        token: sessionToken,
      });
      if (me.ok && me.data.user) {
        setUser(me.data.user);
        setSessionId(me.data.sessionId);
        // Ensure age persisted even if auth endpoint ignored optional custom field.
        if (me.data.user.age !== input.age) {
          void relayFetch(url, '/api/client/me', {
            method: 'PATCH',
            token: sessionToken,
            body: { age: input.age },
          });
        }
        return { ok: true };
      }

      return {
        ok: false,
        error: me.ok ? 'Unable to load account profile.' : me.error,
      };
    },
    []
  );

  const login = useCallback(
    async (input: {
      identifier: string;
      password: string;
    }): Promise<{ ok: true } | { ok: false; error: string }> => {
      const url = serverUrlRef.current;
      if (!url) return { ok: false, error: 'Connect to a Relay server first.' };
      const cleaned = input.identifier.trim().replace(/^@/, '');
      const isEmail = cleaned.includes('@');

      const res = await relayFetch<Record<string, unknown>>(
        url,
        isEmail ? '/api/auth/sign-in/email' : '/api/auth/sign-in/username',
        {
          method: 'POST',
          body: isEmail
            ? { email: cleaned.toLowerCase(), password: input.password }
            : { username: cleaned.toLowerCase(), password: input.password },
        }
      );

      if (!res.ok) {
        return { ok: false, error: res.error };
      }

      const sessionToken = extractAuthToken(res.data);
      if (sessionToken) {
        await secureSet(SECURE_KEYS.sessionToken, sessionToken);
        setToken(sessionToken);
      }

      const me = await relayFetch<{ user: RelayUser; sessionId: string }>(url, '/api/client/me', {
        token: sessionToken,
      });
      if (me.ok && me.data.user) {
        setUser(me.data.user);
        setSessionId(me.data.sessionId);
        return { ok: true };
      }

      return {
        ok: false,
        error: me.ok ? 'Unable to initialize Relay session.' : me.error,
      };
    },
    []
  );

  const logout = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (url && tok) {
      await unregisterPushDevice(url, tok).catch(() => {});
      await relayFetch(url, '/api/auth/sign-out', { method: 'POST', token: tok }).catch(() => {});
    }
    await secureDelete(SECURE_KEYS.sessionToken);
    await secureDelete(SECURE_KEYS.lastNotifyCursor);
    setToken(null);
    setUser(null);
    setSessionId(null);
    setOnlineUserIds([]);
    setActiveCall(null);
    setPushCapabilities(null);
    setActivePushTransport('relay_local');
    seenNotificationIdsRef.current.clear();
  }, []);

  const updateProfile = useCallback<RelayContextValue['updateProfile']>(async (patch) => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return { ok: false, error: 'Not signed in.' };
    const res = await relayFetch<{ user: RelayUser }>(url, '/api/client/me', {
      method: 'PATCH',
      token: tok,
      body: patch,
    });
    if (!res.ok) return { ok: false, error: res.error };
    setUser(res.data.user);
    return { ok: true };
  }, []);

  const uploadAvatar = useCallback<RelayContextValue['uploadAvatar']>(
    async (asset) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return { ok: false, error: 'Not signed in.' };
      const res = await relayUploadAvatar<{ ok: boolean; image: string; user: RelayUser }>(
        url,
        tok,
        asset
      );
      if (!res.ok || !res.data.image) {
        return { ok: false, error: res.ok ? 'Unable to upload profile photo.' : res.error };
      }
      if (res.data.user) {
        setUser(res.data.user);
      } else {
        setUser((prev) => (prev ? { ...prev, image: res.data.image } : prev));
      }
      void refreshUsers();
      void refreshConversations();
      return { ok: true, image: res.data.image };
    },
    [refreshConversations, refreshUsers]
  );

  const removeAvatar = useCallback<RelayContextValue['removeAvatar']>(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return { ok: false, error: 'Not signed in.' };
    const res = await relayFetch<{ ok: boolean; image: null; user: RelayUser }>(
      url,
      '/api/client/me/avatar',
      { method: 'DELETE', token: tok }
    );
    if (!res.ok) return { ok: false, error: res.error };
    if (res.data.user) {
      setUser(res.data.user);
    } else {
      setUser((prev) => (prev ? { ...prev, image: null } : prev));
    }
    void refreshUsers();
    void refreshConversations();
    return { ok: true };
  }, [refreshConversations, refreshUsers]);

  const revokeDevice = useCallback(
    async (sid: string) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return;
      await relayFetch(url, `/api/client/devices/${encodeURIComponent(sid)}`, {
        method: 'DELETE',
        token: tok,
      });
      if (sid === sessionId) {
        await logout();
      } else {
        await refreshDevices();
      }
    },
    [logout, refreshDevices, sessionId]
  );

  const toggleBlockUser = useCallback(
    async (userId: string, block: boolean) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return;
      if (block) {
        await relayFetch(url, '/api/client/blocks', {
          method: 'POST',
          token: tok,
          body: { userId },
        });
      } else {
        await relayFetch(url, `/api/client/blocks/${encodeURIComponent(userId)}`, {
          method: 'DELETE',
          token: tok,
        });
      }
      await refreshUsers();
    },
    [refreshUsers]
  );

  const createConversation = useCallback<RelayContextValue['createConversation']>(
    async (input) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return { ok: false, error: 'Not connected.' };
      const res = await relayFetch<{ conversationId: string }>(url, '/api/client/conversations', {
        method: 'POST',
        token: tok,
        body: input,
      });
      if (!res.ok) return { ok: false, error: res.error };
      await refreshConversations();
      return { ok: true, conversationId: res.data.conversationId };
    },
    [refreshConversations]
  );

  const updateConversation = useCallback<RelayContextValue['updateConversation']>(
    async (conversationId, patch) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return;
      await relayFetch(url, `/api/client/conversations/${encodeURIComponent(conversationId)}`, {
        method: 'PATCH',
        token: tok,
        body: patch,
      });
      await refreshConversations();
    },
    [refreshConversations]
  );

  const manageGroupMember = useCallback<RelayContextValue['manageGroupMember']>(
    async (conversationId, userId, action) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return;
      if (action === 'remove') {
        await relayFetch(
          url,
          `/api/client/conversations/${encodeURIComponent(conversationId)}/members?userId=${encodeURIComponent(userId)}`,
          { method: 'DELETE', token: tok }
        );
      } else {
        await relayFetch(
          url,
          `/api/client/conversations/${encodeURIComponent(conversationId)}/members`,
          {
            method: 'POST',
            token: tok,
            body: {
              userId,
              role: action === 'promote' ? 'admin' : 'member',
            },
          }
        );
      }
      await refreshConversations();
    },
    [refreshConversations]
  );

  const sendMessage = useCallback<RelayContextValue['sendMessage']>(
    async (input) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      const me = userRef.current;
      if (!me) return { ok: false, error: 'Not signed in.' };

      const id = input.existingId || generateClientId('msg');
      const nowIso = new Date().toISOString();
      const pendingMsg: ChatMessage = {
        id,
        seq: '0',
        conversationId: input.conversationId,
        senderId: me.id,
        kind: input.kind ?? 'text',
        body: input.body,
        replyToId: input.replyToId ?? null,
        forwardedFromId: input.forwardedFromId ?? null,
        attachmentJson: input.attachmentJson ?? null,
        pollJson: input.pollJson ?? null,
        viewOnce: Boolean(input.viewOnce),
        pinned: false,
        expiresAt: null,
        editedAt: null,
        deletedForEveryoneAt: null,
        status: 'pending',
        createdAt: nowIso,
        reactions: [],
        receipts: [],
      };

      const payload = {
        id,
        kind: pendingMsg.kind,
        body: pendingMsg.body,
        replyToId: pendingMsg.replyToId,
        forwardedFromId: pendingMsg.forwardedFromId,
        attachmentJson: pendingMsg.attachmentJson,
        pollJson: pendingMsg.pollJson,
        viewOnce: pendingMsg.viewOnce,
      };

      await relayDb.upsertMessages([pendingMsg]);
      await relayDb.enqueueOutbox(id, input.conversationId, JSON.stringify(payload));
      emitEvent('chat.message', { conversationId: input.conversationId, message: pendingMsg });

      if (!url || !tok) {
        return { ok: true, message: pendingMsg };
      }

      const res = await relayFetch<{ message: Record<string, unknown> }>(
        url,
        `/api/client/conversations/${encodeURIComponent(input.conversationId)}/messages`,
        {
          method: 'POST',
          token: tok,
          body: payload,
        }
      );

      if (!res.ok || !res.data.message) {
        const failedMsg = { ...pendingMsg, status: 'failed' as const };
        await relayDb.upsertMessages([failedMsg]);
        emitEvent('chat.message', { conversationId: input.conversationId, message: failedMsg });
        return { ok: false, error: res.ok ? 'Unable to send message.' : res.error };
      }

      const saved = mapServerMessage(res.data.message);
      await relayDb.upsertMessages([{ ...saved, status: 'sent' }]);
      await relayDb.removeOutbox(id);
      void refreshConversations();
      emitEvent('chat.message', { conversationId: saved.conversationId, message: saved });
      return { ok: true, message: saved };
    },
    [emitEvent, refreshConversations]
  );

  const editMessage = useCallback(
    async (messageId: string, patch: { body?: string; pinned?: boolean }) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return;
      await relayFetch(url, `/api/client/messages/${encodeURIComponent(messageId)}`, {
        method: 'PATCH',
        token: tok,
        body: patch,
      });
    },
    []
  );

  const deleteMessageForEveryone = useCallback(async (messageId: string) => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    await relayFetch(url, `/api/client/messages/${encodeURIComponent(messageId)}`, {
      method: 'DELETE',
      token: tok,
    });
  }, []);

  const toggleReaction = useCallback(async (messageId: string, emoji: string) => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    await relayFetch(url, `/api/client/messages/${encodeURIComponent(messageId)}/react`, {
      method: 'POST',
      token: tok,
      body: { emoji },
    });
  }, []);

  const votePoll = useCallback(async (messageId: string, optionId: string) => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    await relayFetch(url, `/api/client/messages/${encodeURIComponent(messageId)}/poll-vote`, {
      method: 'POST',
      token: tok,
      body: { optionId },
    });
  }, []);

  const sendReceipts = useCallback(
    async (conversationId: string, messageIds: string[], kind: 'delivered' | 'read') => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok || messageIds.length === 0) return;
      await relayFetch(url, '/api/client/receipts', {
        method: 'POST',
        token: tok,
        body: { conversationId, messageIds, kind },
      });
      void refreshConversations();
    },
    [refreshConversations]
  );

  const createStatus = useCallback<RelayContextValue['createStatus']>(
    async (input) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return { ok: false, error: 'Not signed in.' };
      const res = await relayFetch(url, '/api/client/status', {
        method: 'POST',
        token: tok,
        body: { kind: 'text', ...input },
      });
      if (!res.ok) return { ok: false, error: res.error };
      await refreshStatuses();
      return { ok: true };
    },
    [refreshStatuses]
  );

  const logCall = useCallback<RelayContextValue['logCall']>(
    async (input) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return;
      await relayFetch(url, '/api/client/calls', {
        method: 'POST',
        token: tok,
        body: input,
      });
      await refreshCalls();
    },
    [refreshCalls]
  );

  const ws = useMemo<WsDiagnostics>(
    () => ({
      status: wsStatus,
      pingMs,
      avgPingMs: computeAvg(samples),
      jitterMs: computeJitter(samples),
      samples,
      wsUrl,
      connectionId,
      clientAddress,
      serverVersion,
      connectedAt,
      lastPongAt,
      reconnectCount,
      activeConnections,
      services,
      healthMonitorStatus,
      error: wsError,
    }),
    [
      activeConnections,
      clientAddress,
      connectedAt,
      connectionId,
      healthMonitorStatus,
      lastPongAt,
      pingMs,
      reconnectCount,
      samples,
      serverVersion,
      services,
      wsError,
      wsStatus,
      wsUrl,
    ]
  );

  const value = useMemo<RelayContextValue>(
    () => ({
      hydrated,
      serverUrl,
      setServerUrl,
      token,
      user,
      sessionId,
      users,
      conversations,
      statuses,
      calls,
      devices,
      onlineUserIds,
      typingByConversation,
      prefs,
      updatePrefs,
      banners,
      pushBanner,
      dismissBanner,
      activeCall,
      clearActiveCall,
      sendCallSignal,
      startCall,
      sendTyping,
      ws,
      pingWsNow,
      reconnectWs,
      subscribeEvent,
      register,
      login,
      logout,
      updateProfile,
      uploadAvatar,
      removeAvatar,
      refreshAll,
      refreshUsers,
      refreshConversations,
      refreshStatuses,
      markStatusViewed,
      refreshCalls,
      refreshDevices,
      revokeDevice,
      toggleBlockUser,
      createConversation,
      updateConversation,
      manageGroupMember,
      sendMessage,
      editMessage,
      deleteMessageForEveryone,
      toggleReaction,
      votePoll,
      sendReceipts,
      createStatus,
      logCall,
      activeConversationIdRef,
      pushCapabilities,
      activePushTransport,
      syncPushRegistration,
    }),
    [
      activeCall,
      activePushTransport,
      banners,
      calls,
      clearActiveCall,
      conversations,
      createConversation,
      createStatus,
      deleteMessageForEveryone,
      devices,
      dismissBanner,
      editMessage,
      hydrated,
      logCall,
      login,
      logout,
      manageGroupMember,
      markStatusViewed,
      onlineUserIds,
      pingWsNow,
      prefs,
      pushBanner,
      pushCapabilities,
      reconnectWs,
      refreshAll,
      refreshCalls,
      refreshConversations,
      refreshDevices,
      refreshStatuses,
      refreshUsers,
      register,
      removeAvatar,
      revokeDevice,
      sendCallSignal,
      sendMessage,
      sendReceipts,
      sendTyping,
      serverUrl,
      sessionId,
      setServerUrl,
      startCall,
      statuses,
      subscribeEvent,
      syncPushRegistration,
      toggleBlockUser,
      toggleReaction,
      typingByConversation,
      updateConversation,
      updatePrefs,
      updateProfile,
      uploadAvatar,
      user,
      users,
      votePoll,
      ws,
      token,
    ]
  );

  return <RelayContext.Provider value={value}>{children}</RelayContext.Provider>;
}

export function useRelay(): RelayContextValue {
  const ctx = useContext(RelayContext);
  if (!ctx) {
    throw new Error('useRelay must be used inside <RelayProvider>.');
  }
  return ctx;
}
