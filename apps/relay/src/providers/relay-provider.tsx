import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';

import { bootstrapCallAndBackgroundAdapters } from '@/calls/runtime-adapters';
import { relayDb } from '@/db/database';
import { compareSeqStrings } from '@/db/schema';
import {
  extractAuthToken,
  getWsUrlCandidates,
  relayFetch,
  relayFetchCallRecord,
  relayFetchTurnCredentials,
  relayMarkStatusViewed,
  relaySendHeartbeat,
  relaySendMessage,
  relaySendReceipt,
  relaySyncCallRecord,
  relaySyncEvents,
  relayUploadAvatar,
  setUnauthorizedHandler,
  type TurnCredentialsResponse,
} from '@/lib/api-client';
import { isAppCurrentlyLocked } from '@/lib/app-lock';
import {
  defineBackgroundSyncTask,
  registerBackgroundSyncTask,
  unregisterBackgroundSyncTask,
} from '@/lib/background-tasks';
import { generateClientId } from '@/lib/format';
import { setHapticsEnabled } from '@/lib/haptics';
import {
  JobScheduler,
  type JobExecutionOutcome,
  type JobRecord,
  type JobStorageAdapter,
} from '@/lib/job-scheduler';
import {
  downloadMediaResumable,
  uploadMediaResumable,
} from '@/lib/media-transfer';
import {
  RELAY_ACTION_IDS,
  addNotificationReceivedListenerSafe,
  addNotificationResponseListenerSafe,
  addPushTokenListenerSafe,
  configureNotificationChannelsAndHandler,
  fetchPendingNotifications,
  fetchPushStatus,
  isInQuietHours,
  presentLocalNotification,
  registerPushDevice,
  setActiveConversationForNotifications,
  unregisterPushDevice,
} from '@/lib/push-notifications';
import {
  clearAccountRelayFiles,
  setActiveRelayAccount,
  sweepRelayCache,
  type RelayMediaKind,
} from '@/lib/relay-folders';
import {
  SECURE_KEYS,
  addSeenNotificationId,
  clearSeenNotificationIds,
  getBackgroundSyncEnabled,
  getMediaCacheLimitMb,
  getOrCreateDeviceId,
  secureDelete,
  secureGet,
  secureSet,
} from '@/lib/secure-storage';
import { normalizeServerUrl } from '@/lib/server-scanner';
import { useLifecycleManager } from '@/providers/lifecycle-provider';
import { ServerUrlProvider } from '@/providers/server-url-context';
import type {
  ActiveCallSignal,
  AttachmentMeta,
  CallItem,
  ChatMessage,
  Conversation,
  DeviceSession,
  InAppBanner,
  MessageDeliveryStatus,
  MessageKind,
  NotificationPrefs,
  PersistedJobRecord,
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
const LAST_MAINTENANCE_KEY = 'relay.maintenance.last_run_at';
const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_SAMPLES = 12;
const PING_INTERVAL_MS = 15_000;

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

export type JobMetricsSummary = {
  queuedCount: number;
  runningCount: number;
  failedCount: number;
  pausedReason: string | null;
};

export type ReconciledCallState = {
  status: string;
  active: boolean;
  stateVersion?: number;
  acceptedByDeviceId?: string | null;
  answeredAt?: string | null;
  endReason?: string | null;
};

type RelayEventListener = (type: string, data: Record<string, unknown>) => void;
type CallSignalListener = (env: Record<string, unknown>) => void;

type RelayContextValue = {
  hydrated: boolean;
  deviceId: string;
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
  startCall: (
    peer: RelayUser,
    kind: 'voice' | 'video',
    conversationId?: string | null
  ) => ActiveCallSignal;
  setCallSignalListener: (fn: CallSignalListener | null) => void;
  fetchTurnCredentials: () => Promise<TurnCredentialsResponse | null>;
  syncCallRecord: (payload: Record<string, unknown>) => Promise<boolean>;
  reconcileServerCall: (callId: string) => Promise<ReconciledCallState | null>;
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
  retryMessage: (
    msg: ChatMessage
  ) => Promise<{ ok: true; message: ChatMessage } | { ok: false; error: string }>;
  downloadMessageMedia: (
    messageId: string
  ) => Promise<{ ok: true; localUri: string } | { ok: false; error: string }>;
  markVoicePlayed: (conversationId: string, messageId: string) => Promise<void>;
  editMessage: (messageId: string, patch: { body?: string; pinned?: boolean }) => Promise<void>;
  deleteMessageForEveryone: (messageId: string) => Promise<void>;
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  votePoll: (messageId: string, optionId: string) => Promise<void>;
  sendReceipts: (
    conversationId: string,
    messageIds: string[],
    kind: 'delivered' | 'read' | 'played'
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
  jobMetrics: JobMetricsSummary;
  retryAllFailedJobs: () => Promise<void>;
  sweepCacheNow: () => Promise<{ removedFiles: number; freedBytes: number }>;
  activeConversationIdRef: MutableRefObject<string | null>;
  pushCapabilities: PushCapabilities | null;
  activePushTransport: PushTransportKind;
  syncPushRegistration: (
    overrideEndpoint?: string | null
  ) => Promise<{ ok: true; transport: PushTransportKind } | { ok: false; error: string }>;
};

const EMPTY_JOB_METRICS: JobMetricsSummary = {
  queuedCount: 0,
  runningCount: 0,
  failedCount: 0,
  pausedReason: null,
};

const EMPTY_DIAGNOSTICS: WsDiagnostics = {
  status: 'offline',
  pingMs: null,
  avgPingMs: null,
  jitterMs: null,
  samples: [],
  wsUrl: null,
  connectionId: null,
  clientAddress: null,
  serverVersion: null,
  connectedAt: null,
  lastPongAt: null,
  reconnectCount: 0,
  activeConnections: 0,
  services: null,
  healthMonitorStatus: null,
  error: null,
};

const RelayContext = createContext<RelayContextValue | null>(null);
const RelayDiagnosticsContext = createContext<WsDiagnostics>(EMPTY_DIAGNOSTICS);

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

function mapServerMessage(raw: Record<string, unknown>, currentUserId?: string): ChatMessage {
  const receipts = Array.isArray(raw.receipts)
    ? (raw.receipts as ChatMessage['receipts'])
    : [];
  const otherReceipts = receipts.filter((r) => r.userId !== currentUserId);
  let status: MessageDeliveryStatus = 'sent';
  if (otherReceipts.some((r) => r.playedAt)) status = 'played';
  else if (otherReceipts.some((r) => r.readAt)) status = 'read';
  else if (otherReceipts.some((r) => r.deliveredAt)) status = 'delivered';

  return {
    id: String(raw.id ?? ''),
    seq: String(raw.seq ?? '0'),
    clientMessageId: raw.clientMessageId ? String(raw.clientMessageId) : String(raw.id ?? ''),
    senderDeviceId: raw.senderDeviceId ? String(raw.senderDeviceId) : null,
    version: typeof raw.version === 'number' ? raw.version : 1,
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
    status,
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    reactions: Array.isArray(raw.reactions) ? (raw.reactions as ChatMessage['reactions']) : [],
    receipts,
  };
}

function parseAttachmentMeta(raw: string | null | undefined): AttachmentMeta | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AttachmentMeta;
  } catch {
    return null;
  }
}

function messageKindToRelayMediaKind(kind: MessageKind): RelayMediaKind {
  switch (kind) {
    case 'image':
      return 'image';
    case 'video':
      return 'video';
    case 'audio':
      return 'audio';
    case 'voice':
      return 'voice';
    case 'sticker':
      return 'sticker';
    case 'gif':
      return 'gif';
    default:
      return 'document';
  }
}

function stripLocalUriForWire(attachmentJson: string | null | undefined): string | null {
  const meta = parseAttachmentMeta(attachmentJson);
  if (!meta) return attachmentJson ?? null;
  if (!meta.remoteFileId && !meta.fileId) {
    return attachmentJson ?? null;
  }
  const { uri: _uri, localUri: _localUri, thumbnailUri: _thumb, ...wireSafe } = meta;
  return JSON.stringify(wireSafe);
}

function isMediaUploadRequired(kind: MessageKind, meta: AttachmentMeta | null): boolean {
  if (!meta) return false;
  if (meta.remoteFileId || meta.fileId) return false;
  if (
    kind !== 'image' &&
    kind !== 'video' &&
    kind !== 'audio' &&
    kind !== 'voice' &&
    kind !== 'document' &&
    kind !== 'sticker' &&
    kind !== 'gif'
  ) {
    return false;
  }
  const localUri = meta.localUri || meta.uri;
  return Boolean(localUri && localUri.trim().length > 0 && !localUri.startsWith('http'));
}

function createDbJobStorage(getAccountId: () => string): JobStorageAdapter {
  const toJob = (r: PersistedJobRecord): JobRecord => ({
    id: r.id,
    type: r.type,
    conversationId: r.conversationId,
    payloadRef: r.payloadRef || r.payloadJson,
    dependsOn: r.dependsOn,
    idempotencyKey: r.idempotencyKey,
    attempt: r.attempt,
    maxAttempts: r.maxAttempts,
    nextAttemptAt: r.nextAttemptAt,
    state: r.state,
    leaseOwner: r.leaseOwner,
    leaseExpiresAt: r.leaseExpiresAt,
    lastError: r.lastError,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });

  return {
    getJob: async (id) => {
      const r = await relayDb.getJob(id);
      return r ? toJob(r) : null;
    },
    findActiveByIdempotencyKey: async (key) => {
      const r = await relayDb.findActiveByIdempotencyKey(key);
      return r ? toJob(r) : null;
    },
    listAllJobs: async () => (await relayDb.listAllJobs()).map(toJob),
    insertJob: async (job) => {
      await relayDb.insertJob({
        ...job,
        accountId: getAccountId() || 'default',
        payloadJson: job.payloadRef,
        httpStatus: null,
      });
    },
    updateJob: async (id, patch) => {
      const updated = await relayDb.updateJob(id, patch);
      return updated ? toJob(updated) : null;
    },
    countActiveJobs: () => relayDb.countActiveJobs(),
  };
}

function isTerminalCallStatus(status: string): boolean {
  return (
    status === 'ended' ||
    status === 'declined' ||
    status === 'busy' ||
    status === 'missed' ||
    status === 'timeout' ||
    status === 'failed'
  );
}

export function RelayProvider({ children }: { children: ReactNode }) {
  const lifecycle = useLifecycleManager();

  const [hydrated, setHydrated] = useState(false);
  const [deviceId, setDeviceId] = useState('');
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
  const [jobMetrics, setJobMetrics] = useState<JobMetricsSummary>(EMPTY_JOB_METRICS);

  // Split diagnostics state: updated on ping/pong & telemetry ticks without re-rendering RelayContext.
  const [diagnostics, setDiagnostics] = useState<WsDiagnostics>(EMPTY_DIAGNOSTICS);
  // Stable connection snapshot on RelayContext (changes only on status/wsUrl/error/connectedAt).
  const [stableWs, setStableWs] = useState<WsDiagnostics>(EMPTY_DIAGNOSTICS);

  const socketRef = useRef<WebSocket | null>(null);
  const handshakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const pendingPingTsRef = useRef<number | null>(null);
  const pingSamplesRef = useRef<number[]>([]);
  const pingCountRef = useRef(0);
  const attemptRef = useRef(0);
  const hasConnectedOnceRef = useRef(false);
  const wsConnectedRef = useRef(false);
  const wsSuspendedRef = useRef(false);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const eventListenersRef = useRef<Set<RelayEventListener>>(new Set());
  const callSignalListenerRef = useRef<CallSignalListener | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const prefsRef = useRef<NotificationPrefs>(DEFAULT_PREFS);
  const userRef = useRef<RelayUser | null>(null);
  const serverUrlRef = useRef<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const deviceIdRef = useRef('');
  const conversationsRef = useRef<Conversation[]>([]);
  const pushCapabilitiesRef = useRef<PushCapabilities | null>(null);
  const schedulerRef = useRef<JobScheduler | null>(null);
  const syncingRef = useRef(false);
  const wsEventBufferRef = useRef<{ eventId: string; eventSeq: string; type: string; conversationId: string; messageId: string | null; payload: Record<string, unknown> }[]>([]);
  const lastMaintenanceAtRef = useRef(0);
  const mountedRef = useRef(true);
  const connectWsRef = useRef<(() => void) | null>(null);
  const closeWsRef = useRef<(() => void) | null>(null);

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const handle = setTimeout(() => {
      timersRef.current.delete(handle);
      fn();
    }, ms);
    timersRef.current.add(handle);
    return handle;
  }, []);

  const clearTrackedTimeout = useCallback((handle: ReturnType<typeof setTimeout> | null) => {
    if (!handle) return;
    clearTimeout(handle);
    timersRef.current.delete(handle);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const trackedTimers = timersRef.current;
    const typingTimers = typingTimersRef.current;
    return () => {
      mountedRef.current = false;
      for (const t of trackedTimers) clearTimeout(t);
      trackedTimers.clear();
      for (const t of typingTimers.values()) clearTimeout(t);
      typingTimers.clear();
    };
  }, []);

  // Keep refs synchronized outside render body (React 19 / Compiler clean).
  useEffect(() => {
    prefsRef.current = prefs;
    setHapticsEnabled(prefs.hapticsEnabled);
  }, [prefs]);

  useEffect(() => {
    userRef.current = user;
    setActiveRelayAccount(user?.id ?? null);
  }, [user]);

  useEffect(() => {
    serverUrlRef.current = serverUrl;
  }, [serverUrl]);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    deviceIdRef.current = deviceId;
  }, [deviceId]);

  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    pushCapabilitiesRef.current = pushCapabilities;
  }, [pushCapabilities]);

  const updateConnectionMeta = useCallback(
    (
      patch: Partial<
        Pick<
          WsDiagnostics,
          'status' | 'wsUrl' | 'error' | 'connectedAt' | 'connectionId' | 'clientAddress' | 'serverVersion' | 'healthMonitorStatus' | 'reconnectCount'
        >
      >
    ) => {
      setDiagnostics((prev) => ({ ...prev, ...patch }));
      setStableWs((prev) => {
        const changed =
          (patch.status !== undefined && patch.status !== prev.status) ||
          (patch.wsUrl !== undefined && patch.wsUrl !== prev.wsUrl) ||
          (patch.error !== undefined && patch.error !== prev.error) ||
          (patch.connectedAt !== undefined && patch.connectedAt !== prev.connectedAt) ||
          (patch.connectionId !== undefined && patch.connectionId !== prev.connectionId);
        return changed ? { ...prev, ...patch } : prev;
      });
    },
    []
  );

  const pushBanner = useCallback(
    (banner: Omit<InAppBanner, 'id' | 'createdAt'>) => {
      if (!prefsRef.current.inAppAlerts) return;
      if (isInQuietHours(prefsRef.current)) return;
      const item: InAppBanner = {
        ...banner,
        id: generateClientId('bnr'),
        createdAt: Date.now(),
      };
      setBanners((prev) => [item, ...prev].slice(0, 3));
      scheduleTimeout(() => {
        if (mountedRef.current) {
          setBanners((prev) => prev.filter((b) => b.id !== item.id));
        }
      }, 4200);
    },
    [scheduleTimeout]
  );

  const deliverNotificationAlert = useCallback(
    async (input: {
      notificationId: string;
      kind: 'message' | 'group_message' | 'call' | 'test' | 'system';
      title: string;
      body: string;
      conversationId?: string | null;
      callId?: string | null;
      channelId?: string;
    }) => {
      if (prefsRef.current.pushNotificationsEnabled === false && input.kind !== 'test') return;
      if (input.kind !== 'test' && isInQuietHours(prefsRef.current)) return;
      if (input.notificationId) {
        const isNew = await addSeenNotificationId(input.notificationId);
        if (!isNew) return;
      }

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
        (input.kind === 'message' || input.kind === 'group_message') &&
        Boolean(input.conversationId) &&
        activeConversationIdRef.current === input.conversationId;

      if (input.kind === 'test') {
        pushBanner({ title: safeTitle, body: safeBody });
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
    [pushBanner]
  );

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
      try {
        listener(type, data);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }, []);

  const setCallSignalListener = useCallback((fn: CallSignalListener | null) => {
    callSignalListenerRef.current = fn;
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
    const next = { ...prefsRef.current, ...patch };
    prefsRef.current = next;
    setPrefs(next);
    await relayDb.setSetting(PREFS_KEY, JSON.stringify(next));
  }, []);

  const patchConversationWithMessage = useCallback(
    (msg: ChatMessage, isIncoming: boolean) => {
      const existing = conversationsRef.current.find((c) => c.id === msg.conversationId);
      if (!existing) return false;
      const isViewing = activeConversationIdRef.current === msg.conversationId;
      const updatedConv: Conversation = {
        ...existing,
        lastMessage: msg,
        updatedAt: msg.createdAt || new Date().toISOString(),
        unreadCount:
          isIncoming && !isViewing ? (existing.unreadCount || 0) + 1 : existing.unreadCount,
      };
      const next = [updatedConv, ...conversationsRef.current.filter((c) => c.id !== updatedConv.id)].sort(
        (a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return b.updatedAt.localeCompare(a.updatedAt);
        }
      );
      conversationsRef.current = next;
      setConversations(next);
      void relayDb.upsertConversations([updatedConv]);
      return true;
    },
    []
  );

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
          ? mapServerMessage(
              c.lastMessage as unknown as Record<string, unknown>,
              userRef.current?.id
            )
          : null,
      }));
      await relayDb.upsertConversations(merged);
      const updated = await relayDb.listConversations();
      if (mountedRef.current) {
        conversationsRef.current = updated;
        setConversations(updated);
      }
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
      await relayDb.upsertUsers(res.data.users);
      if (mountedRef.current) {
        setUsers(res.data.users);
      }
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
      const updated = await relayDb.listStatuses();
      if (mountedRef.current) setStatuses(updated);
    }
  }, []);

  const markStatusViewed = useCallback(async (statusId: string) => {
    if (!statusId) return;
    setStatuses((prev) => prev.map((s) => (s.id === statusId ? { ...s, viewed: true } : s)));
    await relayDb.markStatusViewed(statusId);
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (url && tok) {
      void relayMarkStatusViewed(url, tok, statusId);
    }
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
      const updated = await relayDb.listCalls();
      if (mountedRef.current) setCalls(updated);
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return;
    const res = await relayFetch<{ devices: DeviceSession[] }>(url, '/api/client/devices', {
      token: tok,
    });
    if (res.ok && Array.isArray(res.data.devices) && mountedRef.current) {
      setDevices(res.data.devices);
    }
  }, []);

  const refreshJobMetrics = useCallback(() => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    void scheduler.getMetrics().then((m) => {
      if (mountedRef.current) {
        setJobMetrics({
          queuedCount: m.queued,
          runningCount: m.running,
          failedCount: m.failed,
          pausedReason: m.pausedReason,
        });
      }
    });
  }, []);

  const applySyncEvent = useCallback(
    async (ev: {
      eventId: string;
      eventSeq: string;
      type: string;
      conversationId: string;
      messageId: string | null;
      payload: Record<string, unknown>;
    }): Promise<boolean> => {
      let needConvRefresh = false;
      const evRecord = {
        eventId: ev.eventId,
        eventSeq: ev.eventSeq,
        conversationId: ev.conversationId,
        messageId: ev.messageId,
        kind: ev.type,
        payloadJson: JSON.stringify(ev.payload),
        appliedAt: Date.now(),
      };

      if (ev.type === 'message.created' && ev.payload.id) {
        const msg = mapServerMessage(ev.payload, userRef.current?.id);
        const applied = await relayDb.applyEventInTx(evRecord, msg);
        if (applied.applied) {
          emitEvent('chat.message', { conversationId: msg.conversationId, message: msg });
          if (!patchConversationWithMessage(msg, msg.senderId !== userRef.current?.id)) {
            needConvRefresh = true;
          }
        }
      } else if (
        (ev.type === 'message.edited' ||
          ev.type === 'message.pinned' ||
          ev.type === 'pin.set' ||
          ev.type === 'message.deleted' ||
          ev.type === 'message.deleted_for_everyone' ||
          ev.type === 'poll.voted') &&
        (ev.payload.id || ev.messageId)
      ) {
        const targetId = String(ev.payload.id ?? ev.messageId ?? '');
        const existingPage = await relayDb.getMessagesPage(ev.conversationId, { limit: 200 });
        const existing = existingPage.messages.find((m) => m.id === targetId);
        const nextMsg: ChatMessage | null = existing
          ? {
              ...existing,
              seq: compareSeqStrings(String(ev.payload.seq ?? ev.eventSeq), existing.seq) >= 0
                ? String(ev.payload.seq ?? ev.eventSeq)
                : existing.seq,
              body:
                typeof ev.payload.body === 'string'
                  ? ev.payload.body
                  : ev.type.startsWith('message.deleted')
                    ? ''
                    : existing.body,
              editedAt:
                ev.payload.editedAt
                  ? String(ev.payload.editedAt)
                  : ev.type === 'message.edited'
                    ? new Date().toISOString()
                    : existing.editedAt,
              pinned:
                typeof ev.payload.pinned === 'boolean' ? ev.payload.pinned : existing.pinned,
              deletedForEveryoneAt:
                ev.payload.deletedForEveryoneAt
                  ? String(ev.payload.deletedForEveryoneAt)
                  : ev.type.startsWith('message.deleted')
                    ? new Date().toISOString()
                    : existing.deletedForEveryoneAt,
              pollJson:
                ev.payload.pollJson !== undefined
                  ? ev.payload.pollJson
                    ? String(ev.payload.pollJson)
                    : null
                  : existing.pollJson,
            }
          : ev.payload.id
            ? mapServerMessage(ev.payload, userRef.current?.id)
            : null;
        const applied = await relayDb.applyEventInTx(evRecord, nextMsg);
        if (applied.applied) {
          emitEvent('chat.event', {
            conversationId: ev.conversationId,
            type: ev.type,
            messageId: targetId,
            payload: ev.payload,
          });
        }
      } else if (ev.type.startsWith('reaction.')) {
        const applied = await relayDb.applyEventInTx(evRecord, null);
        if (applied.applied) {
          const msgId = String(ev.payload.messageId ?? ev.messageId ?? '');
          const uid = String(ev.payload.userId ?? '');
          const emoji = String(ev.payload.emoji ?? '');
          if (msgId && uid) {
            if (ev.type === 'reaction.removed' || !emoji) {
              await relayDb.deleteReaction(msgId, uid);
            } else {
              await relayDb.upsertReactions([
                { messageId: msgId, userId: uid, emoji, updatedAt: Date.now() },
              ]);
            }
          }
          emitEvent('chat.event', {
            conversationId: ev.conversationId,
            type: ev.type,
            payload: ev.payload,
          });
        }
      } else if (ev.type === 'receipt.updated') {
        const applied = await relayDb.applyEventInTx(evRecord, null);
        if (applied.applied) {
          const msgIds = Array.isArray(ev.payload.messageIds)
            ? ev.payload.messageIds.map(String)
            : ev.messageId
              ? [ev.messageId]
              : [];
          const uid = String(ev.payload.userId ?? '');
          const kind = String(ev.payload.kind ?? 'delivered');
          const at = ev.payload.at ? String(ev.payload.at) : new Date().toISOString();
          if (uid && msgIds.length > 0) {
            await relayDb.upsertReceipts(
              msgIds.map((messageId) => ({
                messageId,
                userId: uid,
                deliveredAt: at,
                readAt: kind === 'read' || kind === 'played' ? at : null,
                playedAt: kind === 'played' ? at : null,
              }))
            );
            const nextStatus: MessageDeliveryStatus =
              kind === 'played' ? 'played' : kind === 'read' ? 'read' : 'delivered';
            const page = await relayDb.getMessagesPage(ev.conversationId, { limit: 200 });
            const msgIdSet = new Set(msgIds);
            const updatedMsgs = page.messages
              .filter((m) => msgIdSet.has(m.id))
              .map((m) => ({ ...m, status: nextStatus }));
            if (updatedMsgs.length > 0) {
              await relayDb.upsertMessages(updatedMsgs);
            }
          }
          emitEvent('chat.event', {
            conversationId: ev.conversationId,
            type: ev.type,
            payload: ev.payload,
          });
        }
      } else if (ev.type === 'conversation.updated' || ev.type === 'member.changed') {
        const applied = await relayDb.applyEventInTx(evRecord, null);
        if (applied.applied) {
          needConvRefresh = true;
          emitEvent('chat.event', {
            conversationId: ev.conversationId,
            type: ev.type,
            payload: ev.payload,
          });
        }
      } else {
        await relayDb.applyEventInTx(evRecord, null);
      }

      return needConvRefresh;
    },
    [emitEvent, patchConversationWithMessage]
  );

  const syncMissedEvents = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok || syncingRef.current) return;
    syncingRef.current = true;
    let needConvRefresh = false;

    try {
      let cursor = await relayDb.getSyncCursor();
      let hasMore = true;
      let safetyLoops = 0;

      while (hasMore && safetyLoops < 1000) {
        safetyLoops += 1;
        const res = await relaySyncEvents(url, tok, cursor, {
          limit: 100,
          deviceId: deviceIdRef.current || undefined,
        });
        if (!res.ok) break;

        if (res.data.cursorExpired) {
          await refreshConversations();
          const snapshotCursor = res.data.highWaterSeq || res.data.nextCursor || cursor;
          await relayDb.resetCursorForSnapshot(snapshotCursor);
          cursor = snapshotCursor;
          needConvRefresh = false;
          hasMore = false;
          break;
        }

        for (const ev of res.data.events) {
          const eventId = ev.eventId || `seq_${ev.seq}`;
          const changed = await applySyncEvent({
            eventId,
            eventSeq: ev.seq,
            type: ev.type,
            conversationId: ev.conversationId,
            messageId: ev.messageId ?? null,
            payload: ev.payload ?? {},
          });
          if (changed) needConvRefresh = true;
        }

        if (res.data.nextCursor && compareSeqStrings(res.data.nextCursor, cursor) > 0) {
          cursor = res.data.nextCursor;
          await relayDb.setSyncCursor(cursor);
        } else if (res.data.events.length === 0) {
          hasMore = false;
          break;
        }
        hasMore = Boolean(res.data.hasMore);
      }

      // Replay any live WS events buffered during catch-up with seq > cursor.
      const buffered = wsEventBufferRef.current.splice(0);
      buffered.sort((a, b) => compareSeqStrings(a.eventSeq, b.eventSeq));
      for (const item of buffered) {
        if (compareSeqStrings(item.eventSeq, cursor) > 0) {
          const changed = await applySyncEvent(item);
          if (changed) needConvRefresh = true;
          cursor = item.eventSeq;
        }
      }

      if (needConvRefresh) {
        await refreshConversations();
      }
    } finally {
      syncingRef.current = false;
    }
  }, [applySyncEvent, refreshConversations]);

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
        if (mountedRef.current) setPushCapabilities(statusRes.capabilities);
      }

      const res = await registerPushDevice(url, tok, {
        enabled: prefsRef.current.pushNotificationsEnabled !== false,
        hidePreview: prefsRef.current.genericPreviewOnly,
        customEndpoint: overrideEndpoint,
        capabilities: caps,
        quietHoursStart: prefsRef.current.quietHoursEnabled ? prefsRef.current.quietStart : null,
        quietHoursEnd: prefsRef.current.quietHoursEnabled ? prefsRef.current.quietEnd : null,
      });
      if (res.ok && mountedRef.current) {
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

    if (savedCursor === null) {
      if (result.nextCursor) {
        await secureSet(SECURE_KEYS.lastNotifyCursor, result.nextCursor);
      }
      return;
    }

    if (result.nextCursor && compareSeqStrings(result.nextCursor, savedCursor) > 0) {
      await secureSet(SECURE_KEYS.lastNotifyCursor, result.nextCursor);
    }

    // Sync actual missed events into local DB so no messages > 3 are ever silently dropped.
    if (result.notifications.length > 0) {
      await syncMissedEvents();
    }

    const alerts = result.notifications;
    if (alerts.length > 3) {
      await deliverNotificationAlert({
        notificationId: alerts[alerts.length - 1]?.notificationId ?? generateClientId('sum'),
        kind: 'message',
        title: 'Relay',
        body: prefsRef.current.genericPreviewOnly
          ? 'New messages'
          : `${alerts.length} new messages`,
        conversationId: alerts[alerts.length - 1]?.conversationId ?? null,
      });
      return;
    }

    for (const item of alerts) {
      await deliverNotificationAlert({
        notificationId: item.notificationId,
        kind: item.kind === 'call' ? 'call' : 'message',
        title: item.title,
        body: item.body,
        conversationId: item.conversationId,
      });
    }
  }, [deliverNotificationAlert, syncMissedEvents]);

  const sweepCacheNow = useCallback(async (): Promise<{ removedFiles: number; freedBytes: number }> => {
    const limitMb = await getMediaCacheLimitMb();
    const res = await sweepRelayCache({
      accountId: userRef.current?.id ?? null,
      maxAgeHours: 24,
      maxCacheBytes: limitMb * 1024 * 1024,
    });
    return { removedFiles: res.deletedFiles, freedBytes: res.freedBytes };
  }, []);

  const runMaintenanceIfDue = useCallback(async () => {
    const now = Date.now();
    if (lastMaintenanceAtRef.current === 0) {
      const saved = await relayDb.getSetting(LAST_MAINTENANCE_KEY);
      lastMaintenanceAtRef.current = saved ? Number(saved) || 0 : 0;
    }
    if (now - lastMaintenanceAtRef.current < MAINTENANCE_INTERVAL_MS) return;
    lastMaintenanceAtRef.current = now;
    await relayDb.setSetting(LAST_MAINTENANCE_KEY, String(now));

    await Promise.allSettled([
      sweepCacheNow(),
      relayDb.purgeExpiredDisappearingMessages(),
      relayDb.pruneDoneJobs(),
      serverUrlRef.current && tokenRef.current
        ? relaySendHeartbeat(serverUrlRef.current, tokenRef.current)
        : Promise.resolve(),
    ]);
  }, [sweepCacheNow]);

  // Helper to mark a message failed locally without wiping attachmentJson or metadata.
  const markMessageStatusById = useCallback(
    async (conversationId: string, messageId: string, status: MessageDeliveryStatus) => {
      const page = await relayDb.getMessagesPage(conversationId, { limit: 200 });
      const target = page.messages.find((m) => m.id === messageId);
      if (!target) return;
      const updated: ChatMessage = { ...target, status };
      await relayDb.upsertMessages([updated]);
      emitEvent('chat.message', { conversationId, message: updated });
    },
    [emitEvent]
  );

  // Initialize JobScheduler backed by SQLite/web relayDb.
  useEffect(() => {
    const storage = createDbJobStorage(() => userRef.current?.id ?? 'default');

    const failFromApi = (res: { error: string; status: number; retryAfter?: string | null }): JobExecutionOutcome => ({
      ok: false,
      error: res.error,
      status: res.status,
      retryAfterHeader: res.retryAfter,
      authRevoked: res.status === 403,
    });

    const scheduler = new JobScheduler({
      storage,
      maxParallel: 3,
      maxActiveJobs: 500,
      onAuthRefresh: async () => {
        const url = serverUrlRef.current;
        const tok = tokenRef.current;
        if (!url || !tok) return false;
        const me = await relayFetch<{ user: RelayUser; sessionId: string }>(
          url,
          '/api/client/me',
          { token: tok, timeoutMs: 5000, skipUnauthorizedHook: true }
        );
        if (me.ok && me.data.user) {
          return true;
        }
        if (me.status === 401 || me.status === 403) {
          return false;
        }
        return false;
      },
      onPausedChange: () => refreshJobMetrics(),
      onJobDone: () => refreshJobMetrics(),
      onJobFailed: async (job) => {
        refreshJobMetrics();
        if (job.type === 'send_message' && job.conversationId) {
          try {
            const parsed = JSON.parse(job.payloadRef) as { messageId?: string; id?: string };
            const msgId = parsed.messageId ?? parsed.id;
            if (msgId) {
              await markMessageStatusById(job.conversationId, msgId, 'failed');
            }
          } catch {
            // Ignore malformed payload ref.
          }
        }
      },
      executors: {
        upload_media: async ({ job, signal }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          let payload: {
            messageId: string;
            conversationId: string;
            kind: MessageKind;
            localUri: string;
            fileName: string;
            mimeType: string;
            sizeBytes: number;
            sendJobId?: string;
          };
          try {
            payload = JSON.parse(job.payloadRef) as typeof payload;
          } catch {
            return { ok: false, error: 'Invalid upload job payload.', permanent: true };
          }
          try {
            const result = await uploadMediaResumable({
              baseUrl: url,
              token: tok,
              localUri: payload.localUri,
              kind: messageKindToRelayMediaKind(payload.kind),
              conversationId: payload.conversationId,
              fileName: payload.fileName,
              mimeType: payload.mimeType,
              sizeBytes: payload.sizeBytes,
              clientMessageId: payload.messageId,
              signal,
            });
            const page = await relayDb.getMessagesPage(payload.conversationId, { limit: 200 });
            const msg = page.messages.find((m) => m.id === payload.messageId);
            const existingMeta = parseAttachmentMeta(msg?.attachmentJson);
            const nextMeta: AttachmentMeta = {
              ...(existingMeta ?? {
                fileName: result.originalName || result.fileName,
                mimeType: result.mimeType,
                sizeBytes: result.sizeBytes,
              }),
              uri: result.localUri,
              localUri: result.localUri,
              fileId: result.fileId,
              remoteFileId: result.fileId,
              uploadId: result.uploadId,
              sha256: result.sha256,
              ciphertextSha256: result.sha256,
              sizeBytes: result.sizeBytes,
              mimeType: result.mimeType,
              fileName: result.originalName || result.fileName,
              uploadState: 'stored',
              downloadState: 'downloaded',
              encryptionMode: 'transport_only',
              progress: 1,
            };
            const nextAttachmentJson = JSON.stringify(nextMeta);
            if (msg) {
              const updatedMsg: ChatMessage = { ...msg, attachmentJson: nextAttachmentJson };
              await relayDb.upsertMessages([updatedMsg]);
              emitEvent('chat.message', { conversationId: payload.conversationId, message: updatedMsg });
            }
            await relayDb.upsertAttachment({
              id: result.fileId,
              messageId: payload.messageId,
              conversationId: payload.conversationId,
              remoteFileId: result.fileId,
              uploadId: result.uploadId ?? null,
              localUri: result.localUri,
              thumbnailUri: null,
              mimeType: result.mimeType,
              fileName: result.originalName || result.fileName,
              sizeBytes: result.sizeBytes,
              sha256: result.sha256,
              downloadState: 'downloaded',
              uploadState: 'stored',
              refCount: 1,
              expiresAt: null,
              updatedAt: Date.now(),
            });
            if (payload.sendJobId) {
              const sendJob = await relayDb.getJob(payload.sendJobId);
              if (sendJob) {
                try {
                  const sendPayload = JSON.parse(sendJob.payloadRef) as Record<string, unknown>;
                  const updatedSendPayload = JSON.stringify({
                    ...sendPayload,
                    attachmentJson: stripLocalUriForWire(nextAttachmentJson),
                  });
                  await relayDb.updateJob(payload.sendJobId, {
                    payloadRef: updatedSendPayload,
                    payloadJson: updatedSendPayload,
                  });
                } catch {
                  // Ignore malformed dependent job.
                }
              }
            }
            return { ok: true };
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Media upload failed.';
            return { ok: false, error: msg, retryable: true };
          }
        },
        send_message: async ({ job, signal }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          let payload: {
            id: string;
            conversationId: string;
            kind: MessageKind;
            body: string;
            replyToId?: string | null;
            forwardedFromId?: string | null;
            attachmentJson?: string | null;
            pollJson?: string | null;
            viewOnce?: boolean;
          };
          try {
            payload = JSON.parse(job.payloadRef) as typeof payload;
          } catch {
            return { ok: false, error: 'Invalid message payload.', permanent: true };
          }

          const res = await relaySendMessage(
            url,
            tok,
            payload.conversationId,
            {
              id: payload.id,
              clientMessageId: payload.id,
              senderDeviceId: deviceIdRef.current || undefined,
              kind: payload.kind,
              body: payload.body,
              replyToId: payload.replyToId ?? null,
              forwardedFromId: payload.forwardedFromId ?? null,
              attachmentJson: stripLocalUriForWire(payload.attachmentJson),
              pollJson: payload.pollJson ?? null,
              viewOnce: payload.viewOnce,
            },
            { signal }
          );
          if (!res.ok) return failFromApi(res);
          const rawMsg = res.data.message as Record<string, unknown>;
          const saved = mapServerMessage(rawMsg, userRef.current?.id);
          await relayDb.upsertMessages([{ ...saved, status: 'sent' }]);
          await relayDb.removeOutbox(payload.id);
          patchConversationWithMessage(saved, false);
          emitEvent('chat.message', { conversationId: saved.conversationId, message: saved });
          return { ok: true };
        },
        send_edit: async ({ job, signal }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          const payload = JSON.parse(job.payloadRef) as {
            messageId: string;
            body?: string;
            pinned?: boolean;
          };
          const res = await relayFetch(
            url,
            `/api/client/messages/${encodeURIComponent(payload.messageId)}`,
            { method: 'PATCH', token: tok, body: payload, signal }
          );
          return res.ok ? { ok: true } : failFromApi(res);
        },
        send_delete: async ({ job, signal }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          const payload = JSON.parse(job.payloadRef) as { messageId: string };
          const res = await relayFetch(
            url,
            `/api/client/messages/${encodeURIComponent(payload.messageId)}`,
            { method: 'DELETE', token: tok, signal }
          );
          return res.ok ? { ok: true } : failFromApi(res);
        },
        send_reaction: async ({ job, signal }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          const payload = JSON.parse(job.payloadRef) as { messageId: string; emoji: string };
          const res = await relayFetch(
            url,
            `/api/client/messages/${encodeURIComponent(payload.messageId)}/react`,
            { method: 'POST', token: tok, body: { emoji: payload.emoji }, signal }
          );
          return res.ok ? { ok: true } : failFromApi(res);
        },
        send_receipt: async ({ job }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          const payload = JSON.parse(job.payloadRef) as {
            conversationId: string;
            messageIds: string[];
            kind: 'delivered' | 'read' | 'played';
          };
          const res = await relaySendReceipt(url, tok, {
            conversationId: payload.conversationId,
            messageIds: payload.messageIds,
            status: payload.kind,
            deviceId: deviceIdRef.current || undefined,
          });
          return res.ok ? { ok: true } : failFromApi(res);
        },
        media_ack: async ({ job, signal }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          const payload = JSON.parse(job.payloadRef) as { fileId: string; sha256: string };
          const res = await relayFetch(
            url,
            `/api/client/media/${encodeURIComponent(payload.fileId)}/ack`,
            {
              method: 'POST',
              token: tok,
              body: { sha256: payload.sha256, deviceId: deviceIdRef.current || undefined },
              signal,
            }
          );
          return res.ok ? { ok: true } : failFromApi(res);
        },
        media_download: async ({ job, signal }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          const payload = JSON.parse(job.payloadRef) as {
            messageId: string;
            conversationId: string;
            fileId: string;
            kind: MessageKind;
            fileName?: string;
            mimeType?: string;
            sha256?: string;
            sizeBytes?: number;
          };
          try {
            const downloaded = await downloadMediaResumable({
              baseUrl: url,
              token: tok,
              fileId: payload.fileId,
              kind: messageKindToRelayMediaKind(payload.kind),
              fileName: payload.fileName,
              mimeType: payload.mimeType,
              expectedSha256: payload.sha256,
              expectedSize: payload.sizeBytes,
              signal,
            });
            const page = await relayDb.getMessagesPage(payload.conversationId, { limit: 200 });
            const msg = page.messages.find((m) => m.id === payload.messageId);
            if (msg) {
              const meta = parseAttachmentMeta(msg.attachmentJson) ?? {
                fileName: downloaded.fileName,
                mimeType: downloaded.mimeType,
                sizeBytes: downloaded.sizeBytes,
              };
              const updatedMsg: ChatMessage = {
                ...msg,
                attachmentJson: JSON.stringify({
                  ...meta,
                  uri: downloaded.localUri,
                  localUri: downloaded.localUri,
                  sha256: downloaded.sha256,
                  downloadState: 'downloaded',
                  progress: 1,
                }),
              };
              await relayDb.upsertMessages([updatedMsg]);
              emitEvent('chat.message', {
                conversationId: payload.conversationId,
                message: updatedMsg,
              });
            }
            if (downloaded.ackPending) {
              await scheduler.enqueue({
                type: 'media_ack',
                conversationId: payload.conversationId,
                payloadRef: JSON.stringify({
                  fileId: payload.fileId,
                  sha256: downloaded.sha256,
                }),
                idempotencyKey: `ack:${payload.fileId}`,
              });
            }
            return { ok: true };
          } catch (err) {
            return {
              ok: false,
              error: err instanceof Error ? err.message : 'Download failed.',
              retryable: true,
            };
          }
        },
        poll_vote: async ({ job, signal }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          const payload = JSON.parse(job.payloadRef) as { messageId: string; optionId: string };
          const res = await relayFetch(
            url,
            `/api/client/messages/${encodeURIComponent(payload.messageId)}/poll-vote`,
            { method: 'POST', token: tok, body: { optionId: payload.optionId }, signal }
          );
          return res.ok ? { ok: true } : failFromApi(res);
        },
        push_sync: async () => {
          await syncPendingNotifications();
          return { ok: true };
        },
        call_end: async ({ job }) => {
          const url = serverUrlRef.current;
          const tok = tokenRef.current;
          if (!url || !tok) return { ok: false, error: 'Offline', retryable: true };
          const payload = JSON.parse(job.payloadRef) as Record<string, unknown>;
          const res = await relaySyncCallRecord(url, tok, payload as Parameters<typeof relaySyncCallRecord>[2]);
          return res.ok ? { ok: true } : failFromApi(res);
        },
      },
    });

    schedulerRef.current = scheduler;
    void scheduler.recoverExpiredLeases().then(() => {
      refreshJobMetrics();
      if (serverUrlRef.current && tokenRef.current) {
        void scheduler.pump();
      }
    });

    return () => {
      scheduler.destroy();
      if (schedulerRef.current === scheduler) {
        schedulerRef.current = null;
      }
    };
  }, [
    emitEvent,
    markMessageStatusById,
    patchConversationWithMessage,
    refreshJobMetrics,
    syncPendingNotifications,
  ]);

  const flushOutbox = useCallback(async () => {
    const scheduler = schedulerRef.current;
    if (scheduler) {
      await scheduler.recoverExpiredLeases();
      await scheduler.pump();
      refreshJobMetrics();
    }

    // Legacy v1 outbox drain fallback (if any pre-upgrade rows remain).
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
      const res = await relaySendMessage(url, tok, item.conversationId, {
        id: item.messageId,
        kind: (payload.kind as MessageKind) ?? 'text',
        body: String(payload.body ?? ''),
        replyToId: (payload.replyToId as string | null) ?? null,
        forwardedFromId: (payload.forwardedFromId as string | null) ?? null,
        attachmentJson: stripLocalUriForWire(payload.attachmentJson as string | null),
        pollJson: (payload.pollJson as string | null) ?? null,
        viewOnce: Boolean(payload.viewOnce),
      });
      if (res.ok && res.data.message) {
        const saved = mapServerMessage(
          res.data.message as Record<string, unknown>,
          userRef.current?.id
        );
        await relayDb.upsertMessages([{ ...saved, status: 'sent' }]);
        await relayDb.removeOutbox(item.messageId);
        emitEvent('chat.message', { conversationId: saved.conversationId, message: saved });
      }
    }
  }, [emitEvent, refreshJobMetrics]);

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

  // Initial hydration from SecureStore & local SQLite + runtime adapter bootstrap.
  useEffect(() => {
    let active = true;
    (async () => {
      await bootstrapCallAndBackgroundAdapters();
      const [
        devId,
        savedUrl,
        savedToken,
        savedPrefs,
        cachedConvs,
        cachedUsers,
        cachedStatuses,
        cachedCalls,
      ] = await Promise.all([
        getOrCreateDeviceId(),
        secureGet(SECURE_KEYS.serverUrl),
        secureGet(SECURE_KEYS.sessionToken),
        relayDb.getSetting(PREFS_KEY),
        relayDb.listConversations(),
        relayDb.getUsers(),
        relayDb.listStatuses(),
        relayDb.listCalls(),
      ]);

      if (!active) return;
      setDeviceId(devId);
      if (savedUrl) setServerUrlState(normalizeServerUrl(savedUrl));
      if (savedPrefs) {
        try {
          setPrefs({ ...DEFAULT_PREFS, ...(JSON.parse(savedPrefs) as Partial<NotificationPrefs>) });
        } catch {
          // Keep defaults.
        }
      }
      conversationsRef.current = cachedConvs;
      setConversations(cachedConvs);
      setUsers(cachedUsers);
      setStatuses(cachedStatuses);
      setCalls(cachedCalls);

      if (savedUrl && savedToken) {
        const me = await relayFetch<{ user: RelayUser; sessionId: string }>(
          savedUrl,
          '/api/client/me',
          { token: savedToken, timeoutMs: 5000, deviceId: devId, skipUnauthorizedHook: true }
        );
        if (!active) return;
        if (me.ok && me.data.user) {
          setToken(savedToken);
          setUser(me.data.user);
          setSessionId(me.data.sessionId);
          lifecycle.setAuthenticated(true, me.data.sessionId || me.data.user.id);
        } else if (me.status === 401 || me.status === 403) {
          await secureDelete(SECURE_KEYS.sessionToken);
          lifecycle.setAuthenticated(false, null);
        } else {
          // Offline — keep token so user can browse cached SQLite chats!
          setToken(savedToken);
          lifecycle.setAuthenticated(true, 'offline');
        }
      } else {
        lifecycle.setAuthenticated(false, null);
      }
      lifecycle.markBootstrapped();
      setHydrated(true);
    })();
    return () => {
      active = false;
    };
  }, [lifecycle]);

  // Single-flight 401 session check handler wired into api-client.
  useEffect(() => {
    setUnauthorizedHandler(async () => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return;
      const verify = await relayFetch<{ user: RelayUser }>(url, '/api/client/me', {
        token: tok,
        timeoutMs: 5000,
        skipUnauthorizedHook: true,
      });
      if (verify.status === 401 || verify.status === 403) {
        schedulerRef.current?.pause('auth_revoked');
        refreshJobMetrics();
        await secureDelete(SECURE_KEYS.sessionToken);
        if (mountedRef.current) {
          setToken(null);
          setUser(null);
          setSessionId(null);
          lifecycle.setAuthenticated(false, null);
        }
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [lifecycle, refreshJobMetrics]);

  // Load fresh server data once authenticated & register push + headless background sync task.
  useEffect(() => {
    if (!hydrated || !serverUrl || !token || !user) return;
    void configureNotificationChannelsAndHandler();
    void refreshAll();
    void syncPushRegistration();
    void syncPendingNotifications();
    void runMaintenanceIfDue();

    defineBackgroundSyncTask(async () => {
      if (!serverUrlRef.current || !tokenRef.current) return 'skipped';
      try {
        await flushOutbox();
        await syncMissedEvents();
        await syncPendingNotifications();
        await runMaintenanceIfDue();
        return 'success';
      } catch {
        return 'failed';
      }
    });

    void getBackgroundSyncEnabled().then((enabled) => {
      if (enabled) {
        void registerBackgroundSyncTask({ minimumIntervalMinutes: 15 });
      }
    });
  }, [
    flushOutbox,
    hydrated,
    refreshAll,
    runMaintenanceIfDue,
    serverUrl,
    syncMissedEvents,
    syncPendingNotifications,
    syncPushRegistration,
    token,
    user,
  ]);

  // Keep server-side push privacy & enabled state synced when notification settings change.
  useEffect(() => {
    if (!hydrated || !serverUrl || !token || !user) return;
    const timer = scheduleTimeout(() => {
      void syncPushRegistration();
    }, 400);
    return () => clearTrackedTimeout(timer);
  }, [
    clearTrackedTimeout,
    hydrated,
    prefs.genericPreviewOnly,
    prefs.pushNotificationsEnabled,
    prefs.quietEnd,
    prefs.quietHoursEnabled,
    prefs.quietStart,
    scheduleTimeout,
    serverUrl,
    syncPushRegistration,
    token,
    user,
  ]);

  // Push listeners: foreground receipt, token rotation, inline message actions (reply/mark_read/mute).
  useEffect(() => {
    const receivedSub = addNotificationReceivedListenerSafe((notification) => {
      const data = (notification.request.content.data ?? {}) as Record<string, unknown>;
      if (data.kind === 'call' && data.callId && callSignalListenerRef.current) {
        callSignalListenerRef.current({
          type: 'call.signal',
          signal: 'invite',
          callId: String(data.callId),
          conversationId: data.conversationId ? String(data.conversationId) : null,
          fromUserId: data.fromUserId ? String(data.fromUserId) : undefined,
          peerName: data.fromName ? String(data.fromName) : undefined,
          callKind: data.callKind === 'video' ? 'video' : 'voice',
        });
      } else {
        void syncMissedEvents();
      }
    });

    const tokenSub = addPushTokenListenerSafe(() => {
      if (serverUrlRef.current && tokenRef.current) {
        void syncPushRegistration();
      }
    });

    const actionSub = addNotificationResponseListenerSafe((response) => {
      const actionId = response.actionIdentifier;
      const data = (response.notification.request.content.data ?? {}) as Record<string, unknown>;
      const convId = typeof data.conversationId === 'string' ? data.conversationId : '';
      const msgId = typeof data.messageId === 'string' ? data.messageId : '';

      if (actionId === RELAY_ACTION_IDS.reply && convId) {
        const replyText =
          typeof (response as { userText?: unknown }).userText === 'string'
            ? (response as { userText: string }).userText.trim()
            : '';
        if (replyText) {
          const id = generateClientId('msg');
          void schedulerRef.current?.enqueue({
            type: 'send_message',
            conversationId: convId,
            payloadRef: JSON.stringify({
              id,
              conversationId: convId,
              kind: 'text',
              body: replyText,
            }),
            idempotencyKey: `msg:${id}`,
          });
        }
      } else if (actionId === RELAY_ACTION_IDS.markRead && convId && msgId) {
        void schedulerRef.current?.enqueue({
          type: 'send_receipt',
          conversationId: convId,
          payloadRef: JSON.stringify({
            conversationId: convId,
            messageIds: [msgId],
            kind: 'read',
          }),
        });
      } else if (actionId === RELAY_ACTION_IDS.mute && convId && serverUrlRef.current && tokenRef.current) {
        void relayFetch(
          serverUrlRef.current,
          `/api/client/conversations/${encodeURIComponent(convId)}`,
          {
            method: 'PATCH',
            token: tokenRef.current,
            body: { mutedUntil: new Date(Date.now() + 8 * 3600 * 1000).toISOString() },
          }
        ).then(() => refreshConversations());
      }
    });

    return () => {
      receivedSub.remove();
      tokenSub.remove();
      actionSub.remove();
    };
  }, [refreshConversations, syncMissedEvents, syncPushRegistration]);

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

  // WebSocket lifecycle orchestrated through AppLifecycleManager (pings every 15s, paused when suspended).
  useEffect(() => {
    if (!hydrated || !serverUrl || !token || !user) {
      closeWsRef.current?.();
      return;
    }

    let disposed = false;
    let wsCandidateIdx = 0;
    let connectedOnCurrentOpen = false;
    let lastPingAt = 0;

    const cleanupSocket = () => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (handshakeTimerRef.current) {
        clearTimeout(handshakeTimerRef.current);
        handshakeTimerRef.current = null;
      }
      if (socketRef.current) {
        try {
          socketRef.current.close();
        } catch {
          // Ignore.
        }
        socketRef.current = null;
      }
      wsConnectedRef.current = false;
      lifecycle.setWsConnected(false);
    };

    const scheduleReconnect = (fastRetry = false) => {
      if (disposed || wsSuspendedRef.current) return;
      if (!fastRetry) {
        attemptRef.current += 1;
      }
      const baseDelay = fastRetry
        ? 450
        : Math.min(30_000, 1000 * 1.6 ** Math.min(attemptRef.current, 7));
      const jitter = fastRetry ? 0 : baseDelay * (Math.random() * 0.4 - 0.2);
      const delay = fastRetry ? 450 : Math.max(800, Math.round(baseDelay + jitter));
      updateConnectionMeta({ status: 'reconnecting' });
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!disposed && !wsSuspendedRef.current) {
          void openSocket();
        }
      }, delay);
    };

    const openSocket = async () => {
      if (disposed || wsSuspendedRef.current) return;
      cleanupSocket();
      updateConnectionMeta({
        status: hasConnectedOnceRef.current ? 'reconnecting' : 'connecting',
      });

      const ticketRes = await relayFetch<{
        ticket: string;
        wsPort: number;
        wsUrlOverride: string | null;
      }>(serverUrl, '/api/client/ws-ticket', {
        token,
        timeoutMs: 7000,
        deviceId: deviceIdRef.current || undefined,
      });

      if (disposed || wsSuspendedRef.current) return;

      if (!ticketRes.ok || !ticketRes.data.ticket) {
        updateConnectionMeta({
          error: ticketRes.ok ? 'Could not verify your live connection.' : ticketRes.error,
        });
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
        updateConnectionMeta({ error: 'Could not determine live updates address.' });
        scheduleReconnect();
        return;
      }
      connectedOnCurrentOpen = false;
      updateConnectionMeta({ wsUrl: base });

      try {
        const ws = new WebSocket(`${base}?ticket=${encodeURIComponent(ticketRes.data.ticket)}`);
        socketRef.current = ws;
        let handedOff = false;

        handshakeTimerRef.current = setTimeout(() => {
          handshakeTimerRef.current = null;
          if (disposed || connectedOnCurrentOpen || handedOff) return;
          handedOff = true;
          updateConnectionMeta({ error: 'Live updates handshake timed out. Trying alternate route…' });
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
          wsConnectedRef.current = true;
          lifecycle.setWsConnected(true);
          if (hasConnectedOnceRef.current) {
            setDiagnostics((prev) => ({ ...prev, reconnectCount: prev.reconnectCount + 1 }));
          }
          hasConnectedOnceRef.current = true;
          attemptRef.current = 0;
          pingCountRef.current = 0;
          lastPingAt = Date.now();
          updateConnectionMeta({ status: 'connected', error: null });
          sendPing(true);
          void flushOutbox();
          void syncMissedEvents();
          void syncPendingNotifications();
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
            const rtt = typeof clientTs === 'number' ? Math.max(1, Date.now() - clientTs) : null;
            if (rtt !== null) {
              pingSamplesRef.current = [...pingSamplesRef.current.slice(-(MAX_SAMPLES - 1)), rtt];
            }
            const nextSamples = pingSamplesRef.current;
            setDiagnostics((prev) => ({
              ...prev,
              pingMs: rtt ?? prev.pingMs,
              samples: nextSamples,
              avgPingMs: computeAvg(nextSamples),
              jitterMs: computeJitter(nextSamples),
              lastPongAt: parsed.timestamp || new Date().toISOString(),
              activeConnections:
                typeof data.activeConnections === 'number'
                  ? data.activeConnections
                  : prev.activeConnections,
              services:
                data.services && typeof data.services === 'object'
                  ? (data.services as ServiceProbeState)
                  : prev.services,
            }));
            return;
          }

          if (type === 'welcome') {
            const svc =
              data.services && typeof data.services === 'object'
                ? (data.services as ServiceProbeState)
                : null;
            if (Array.isArray(data.onlineUserIds)) {
              setOnlineUserIds(data.onlineUserIds.map(String));
            }
            setDiagnostics((prev) => ({
              ...prev,
              connectionId: String(data.connectionId ?? ''),
              clientAddress: String(data.clientAddress ?? ''),
              serverVersion: String(data.serverVersion ?? ''),
              connectedAt: String(data.connectedAt ?? parsed.timestamp ?? ''),
              services: svc ?? prev.services,
              activeConnections: svc?.realtime?.activeConnections ?? prev.activeConnections,
              healthMonitorStatus:
                data.healthMonitor && typeof data.healthMonitor === 'object'
                  ? String((data.healthMonitor as { status?: string }).status ?? 'unknown')
                  : prev.healthMonitorStatus,
            }));
            updateConnectionMeta({
              connectionId: String(data.connectionId ?? ''),
              connectedAt: String(data.connectedAt ?? parsed.timestamp ?? ''),
            });
          } else if (type === 'presence.count') {
            if (typeof data.activeConnections === 'number') {
              setDiagnostics((prev) => ({
                ...prev,
                activeConnections: data.activeConnections as number,
              }));
            }
          } else if (type === 'presence.snapshot' || type === 'presence.online') {
            if (Array.isArray(data.onlineUserIds)) {
              setOnlineUserIds(data.onlineUserIds.map(String));
            }
          } else if (type === 'telemetry.tick') {
            const svc = data as unknown as ServiceProbeState;
            setDiagnostics((prev) => ({
              ...prev,
              services:
                svc.postgres && svc.redis && svc.realtime
                  ? { postgres: svc.postgres, redis: svc.redis, realtime: svc.realtime }
                  : prev.services,
              activeConnections:
                svc.realtime?.activeConnections ?? prev.activeConnections,
              healthMonitorStatus:
                data.healthMonitor && typeof data.healthMonitor === 'object'
                  ? String((data.healthMonitor as { status?: string }).status ?? 'unknown')
                  : prev.healthMonitorStatus,
            }));
            if (Array.isArray(data.onlineUserIds)) {
              setOnlineUserIds(data.onlineUserIds.map(String));
            }
          } else if (type === 'health.update') {
            setDiagnostics((prev) => ({
              ...prev,
              healthMonitorStatus: String(data.status ?? 'unknown'),
            }));
          } else if (type === 'users.changed') {
            void refreshUsers();
          } else if (type === 'chat.conversation') {
            void refreshConversations();
          } else if (type === 'chat.message' && data.message && typeof data.message === 'object') {
            const msg = mapServerMessage(
              data.message as Record<string, unknown>,
              userRef.current?.id
            );
            const eventSeq = data.eventSeq ? String(data.eventSeq) : msg.seq;
            const eventId = data.eventId ? String(data.eventId) : `seq_${eventSeq}_${msg.id}`;
            const envelope = {
              eventId,
              eventSeq,
              type: 'message.created',
              conversationId: msg.conversationId,
              messageId: msg.id,
              payload: data.message as Record<string, unknown>,
            };
            if (syncingRef.current) {
              wsEventBufferRef.current.push(envelope);
            } else {
              void applySyncEvent(envelope).then((needRefresh) => {
                if (needRefresh) void refreshConversations();
              });
            }
            if (
              msg.senderId !== userRef.current?.id &&
              activeConversationIdRef.current !== msg.conversationId
            ) {
              void deliverNotificationAlert({
                notificationId: msg.id,
                kind: 'message',
                title: 'New Relay message',
                body: msg.body || `New ${msg.kind}`,
                conversationId: msg.conversationId,
              });
            }
          } else if (type === 'push.notify') {
            const rawKind = String(data.kind ?? 'message');
            const kind =
              rawKind === 'call' || rawKind === 'test' || rawKind === 'system'
                ? rawKind
                : 'message';
            void deliverNotificationAlert({
              notificationId: String(data.notificationId ?? data.messageId ?? data.callId ?? ''),
              kind,
              title: String(data.title ?? 'Relay'),
              body: String(data.body ?? ''),
              conversationId: data.conversationId ? String(data.conversationId) : null,
              callId: data.callId ? String(data.callId) : null,
              channelId: data.channelId ? String(data.channelId) : undefined,
            });
          } else if (type === 'chat.event') {
            const eventSeq = data.eventSeq ? String(data.eventSeq) : '0';
            const eventId = data.eventId
              ? String(data.eventId)
              : `ev_${eventSeq}_${String(data.type ?? 'evt')}`;
            const evType = String(data.type ?? 'chat.event');
            const convId = String(data.conversationId ?? '');
            const envelope = {
              eventId,
              eventSeq,
              type: evType,
              conversationId: convId,
              messageId: data.messageId ? String(data.messageId) : null,
              payload: (data.payload as Record<string, unknown>) ?? data,
            };
            if (syncingRef.current) {
              wsEventBufferRef.current.push(envelope);
            } else if (eventSeq !== '0') {
              void applySyncEvent(envelope).then((needRefresh) => {
                if (needRefresh) void refreshConversations();
              });
            } else {
              emitEvent('chat.event', data);
            }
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
                    typingTimersRef.current.delete(timerKey);
                    if (mountedRef.current) {
                      setTypingByConversation((prev) => ({
                        ...prev,
                        [convId]: (prev[convId] ?? []).filter((t) => t.userId !== uid),
                      }));
                    }
                  }, 5200)
                );
              }
            }
          } else if (type === 'call.signal' || type === 'call.state' || type === 'call.changed') {
            // Forward straight to CallProvider bridge when mounted so it remains the single source of truth.
            if (callSignalListenerRef.current) {
              callSignalListenerRef.current({ type, ...data });
            } else {
              const signal = String(data.signal ?? data.state ?? '');
              const callId = String(data.callId ?? '');
              const fromUserId = String(data.fromUserId ?? '');
              const fromName = String(data.fromName ?? data.peerName ?? 'Relay User');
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
                    ? { ...prev, state: 'connected', startedAt: Date.now(), answeredAt: Date.now() }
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
              } else if (signal === 'hangup' || signal === 'cancel' || signal === 'ended') {
                setActiveCall((prev) =>
                  prev && prev.callId === callId ? { ...prev, state: 'ended' } : prev
                );
              }
            }
            emitEvent('call.signal', data);
          }
        };

        ws.onerror = () => {
          if (disposed) return;
          updateConnectionMeta({ error: 'Connection interrupted. Reconnecting…' });
        };

        ws.onclose = () => {
          if (disposed || handedOff) return;
          handedOff = true;
          wsConnectedRef.current = false;
          lifecycle.setWsConnected(false);
          if (handshakeTimerRef.current) {
            clearTimeout(handshakeTimerRef.current);
            handshakeTimerRef.current = null;
          }
          if (!connectedOnCurrentOpen && candidates.length > 1) {
            wsCandidateIdx = (wsCandidateIdx + 1) % candidates.length;
            scheduleReconnect(true);
            return;
          }
          scheduleReconnect(false);
        };
      } catch (err) {
        updateConnectionMeta({
          error: err instanceof Error ? err.message : 'Could not connect for live updates.',
        });
        scheduleReconnect();
      }
    };

    connectWsRef.current = () => {
      wsSuspendedRef.current = false;
      void openSocket();
    };
    closeWsRef.current = () => {
      cleanupSocket();
      updateConnectionMeta({ status: 'offline' });
    };

    wsSuspendedRef.current = false;
    void openSocket();

    // Register coordinated subsystems with the single AppLifecycleManager.
    const unregWs = lifecycle.register({
      name: 'ws-gateway',
      priority: 10,
      onForeground: () => {
        wsSuspendedRef.current = false;
        if (!wsConnectedRef.current) {
          void openSocket();
        }
      },
      onStateChange: (_prev, next) => {
        if (next === 'suspended' && !lifecycle.getSnapshot().inCall) {
          wsSuspendedRef.current = true;
          cleanupSocket();
          updateConnectionMeta({ status: 'offline' });
        } else if (next === 'in_call' || next === 'foreground_connecting' || next === 'foreground_online') {
          wsSuspendedRef.current = false;
        }
      },
      onNetworkChange: (net) => {
        if (net.isConnected && !wsConnectedRef.current && !wsSuspendedRef.current) {
          void openSocket();
        }
      },
      onTick: () => {
        if (!wsConnectedRef.current || wsSuspendedRef.current) return;
        const now = Date.now();
        if (now - lastPingAt >= PING_INTERVAL_MS) {
          lastPingAt = now;
          pingCountRef.current += 1;
          sendPing(pingCountRef.current % 4 === 0);
        }
      },
      teardown: () => {
        cleanupSocket();
      },
    });

    const unregSync = lifecycle.register({
      name: 'sync-and-jobs',
      priority: 20,
      onForeground: async () => {
        await flushOutbox();
        await syncMissedEvents();
        await syncPendingNotifications();
        await runMaintenanceIfDue();
      },
      onNetworkChange: async (net) => {
        if (net.isConnected) {
          await flushOutbox();
          await syncMissedEvents();
        }
      },
      teardown: () => {},
    });

    return () => {
      disposed = true;
      connectWsRef.current = null;
      closeWsRef.current = null;
      unregWs();
      unregSync();
      cleanupSocket();
    };
  }, [
    applySyncEvent,
    deliverNotificationAlert,
    emitEvent,
    flushOutbox,
    hydrated,
    lifecycle,
    refreshConversations,
    refreshUsers,
    runMaintenanceIfDue,
    sendPing,
    serverUrl,
    syncMissedEvents,
    syncPendingNotifications,
    token,
    updateConnectionMeta,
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

  const fetchTurnCredentials = useCallback(async (): Promise<TurnCredentialsResponse | null> => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return null;
    const res = await relayFetchTurnCredentials(url, tok, deviceIdRef.current || undefined);
    return res.ok ? res.data : null;
  }, []);

  const syncCallRecord = useCallback(async (payload: Record<string, unknown>): Promise<boolean> => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    if (!url || !tok) return false;
    const res = await relaySyncCallRecord(url, tok, {
      id: payload.id ? String(payload.id) : undefined,
      conversationId: payload.conversationId ? String(payload.conversationId) : null,
      calleeId: String(payload.calleeId ?? ''),
      kind: payload.kind === 'video' ? 'video' : 'voice',
      status: (payload.status as CallItem['status']) ?? 'ringing',
      durationSec: typeof payload.durationSec === 'number' ? payload.durationSec : 0,
      stateVersion: typeof payload.stateVersion === 'number' ? payload.stateVersion : undefined,
      acceptedByDeviceId: payload.acceptedByDeviceId
        ? String(payload.acceptedByDeviceId)
        : undefined,
      answeredAt: payload.answeredAt ? String(payload.answeredAt) : undefined,
      endReason: payload.endReason ? String(payload.endReason) : undefined,
      deviceId: deviceIdRef.current || undefined,
    });
    if (res.ok) {
      void refreshCalls();
      return true;
    }
    return false;
  }, [refreshCalls]);

  const reconcileServerCall = useCallback(
    async (callId: string): Promise<ReconciledCallState | null> => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok || !callId) return null;
      const res = await relayFetchCallRecord(url, tok, callId);
      if (!res.ok || !res.data.call) return null;
      const c = res.data.call;
      return {
        status: c.status,
        active: !isTerminalCallStatus(c.status),
        stateVersion: c.stateVersion,
        acceptedByDeviceId: c.acceptedByDeviceId,
        answeredAt: c.answeredAt,
        endReason: c.endReason,
      };
    },
    []
  );

  const startCall = useCallback(
    (
      peer: RelayUser,
      kind: 'voice' | 'video',
      conversationId?: string | null
    ): ActiveCallSignal => {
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
      if (!callSignalListenerRef.current) {
        setActiveCall(call);
      }
      sendCallSignal(peer.id, call.callId, 'invite', {
        kind,
        conversationId: conversationId ?? null,
        peerImage: userRef.current?.image ?? null,
      });
      void syncCallRecord({
        id: call.callId,
        conversationId: conversationId ?? null,
        calleeId: peer.id,
        kind,
        status: 'ringing',
      });
      return call;
    },
    [sendCallSignal, syncCallRecord]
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
      if (!res.ok) return { ok: false, error: res.error };

      let sessionToken = extractAuthToken(res.data);
      if (!sessionToken) {
        const signInRes = await relayFetch<Record<string, unknown>>(
          url,
          '/api/auth/sign-in/username',
          {
            method: 'POST',
            body: { username: normalizedUsername, password: input.password },
          }
        );
        if (!signInRes.ok) return { ok: false, error: signInRes.error };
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
        lifecycle.setAuthenticated(true, me.data.sessionId || me.data.user.id);
        schedulerRef.current?.resume();
        if (me.data.user.age !== input.age) {
          void relayFetch(url, '/api/client/me', {
            method: 'PATCH',
            token: sessionToken,
            body: { age: input.age },
          });
        }
        return { ok: true };
      }

      return { ok: false, error: me.ok ? 'Unable to load account profile.' : me.error };
    },
    [lifecycle]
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

      if (!res.ok) return { ok: false, error: res.error };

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
        lifecycle.setAuthenticated(true, me.data.sessionId || me.data.user.id);
        schedulerRef.current?.resume();
        return { ok: true };
      }

      return { ok: false, error: me.ok ? 'Unable to initialize Relay session.' : me.error };
    },
    [lifecycle]
  );

  const logout = useCallback(async () => {
    const url = serverUrlRef.current;
    const tok = tokenRef.current;
    const exitingUserId = userRef.current?.id ?? null;

    await lifecycle.beginLogout();
    closeWsRef.current?.();
    schedulerRef.current?.pause('manual');

    if (url && tok) {
      await unregisterPushDevice(url, tok).catch(() => {});
      await relayFetch(url, '/api/auth/sign-out', {
        method: 'POST',
        token: tok,
        skipUnauthorizedHook: true,
      }).catch(() => {});
    }

    await unregisterBackgroundSyncTask().catch(() => {});
    await Promise.allSettled([
      relayDb.resetAllForLogout(),
      clearAccountRelayFiles(exitingUserId),
      clearSeenNotificationIds(),
      secureDelete(SECURE_KEYS.sessionToken),
      secureDelete(SECURE_KEYS.lastNotifyCursor),
    ]);

    for (const t of timersRef.current) clearTimeout(t);
    timersRef.current.clear();
    for (const t of typingTimersRef.current.values()) clearTimeout(t);
    typingTimersRef.current.clear();
    wsEventBufferRef.current = [];
    pingSamplesRef.current = [];
    conversationsRef.current = [];
    lastMaintenanceAtRef.current = 0;

    setToken(null);
    setUser(null);
    setSessionId(null);
    setUsers([]);
    setConversations([]);
    setStatuses([]);
    setCalls([]);
    setDevices([]);
    setOnlineUserIds([]);
    setTypingByConversation({});
    setBanners([]);
    setActiveCall(null);
    setPushCapabilities(null);
    setActivePushTransport('relay_local');
    setJobMetrics(EMPTY_JOB_METRICS);
    setDiagnostics(EMPTY_DIAGNOSTICS);
    setStableWs(EMPTY_DIAGNOSTICS);

    lifecycle.completeLogout();
  }, [lifecycle]);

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
            body: { userId, role: action === 'promote' ? 'admin' : 'member' },
          }
        );
      }
      await refreshConversations();
    },
    [refreshConversations]
  );

  const sendMessage = useCallback<RelayContextValue['sendMessage']>(
    async (input) => {
      const me = userRef.current;
      if (!me) return { ok: false, error: 'Not signed in.' };

      const id = input.existingId || generateClientId('msg');
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const kind: MessageKind = input.kind ?? 'text';
      const meta = parseAttachmentMeta(input.attachmentJson);
      const needsUpload = isMediaUploadRequired(kind, meta);

      const pendingMsg: ChatMessage = {
        id,
        seq: '0',
        clientMessageId: id,
        senderDeviceId: deviceIdRef.current || null,
        version: 1,
        conversationId: input.conversationId,
        senderId: me.id,
        kind,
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

      const sendJobId = `job_send_${id}`;
      const uploadJobId = needsUpload ? `job_up_${id}` : null;
      const sendPayload = JSON.stringify({
        id,
        messageId: id,
        conversationId: pendingMsg.conversationId,
        kind: pendingMsg.kind,
        body: pendingMsg.body,
        replyToId: pendingMsg.replyToId,
        forwardedFromId: pendingMsg.forwardedFromId,
        attachmentJson: needsUpload
          ? pendingMsg.attachmentJson
          : stripLocalUriForWire(pendingMsg.attachmentJson),
        pollJson: pendingMsg.pollJson,
        viewOnce: pendingMsg.viewOnce,
      });

      const sendJob: PersistedJobRecord = {
        id: sendJobId,
        accountId: me.id,
        type: 'send_message',
        conversationId: pendingMsg.conversationId,
        payloadRef: sendPayload,
        payloadJson: sendPayload,
        dependsOn: uploadJobId ? [uploadJobId] : [],
        attempt: 0,
        maxAttempts: 8,
        nextAttemptAt: nowMs,
        state: 'queued',
        leaseOwner: null,
        leaseExpiresAt: null,
        idempotencyKey: `msg:${id}`,
        lastError: null,
        httpStatus: null,
        createdAt: nowMs,
        updatedAt: nowMs,
      };

      if (needsUpload && uploadJobId && meta) {
        const uploadPayload = JSON.stringify({
          messageId: id,
          conversationId: pendingMsg.conversationId,
          kind,
          localUri: meta.localUri || meta.uri,
          fileName: meta.fileName,
          mimeType: meta.mimeType,
          sizeBytes: meta.sizeBytes,
          sendJobId,
        });
        await relayDb.insertJob({
          id: uploadJobId,
          accountId: me.id,
          type: 'upload_media',
          conversationId: pendingMsg.conversationId,
          payloadRef: uploadPayload,
          payloadJson: uploadPayload,
          dependsOn: [],
          attempt: 0,
          maxAttempts: 5,
          nextAttemptAt: nowMs,
          state: 'queued',
          leaseOwner: null,
          leaseExpiresAt: null,
          idempotencyKey: `upload:${id}`,
          lastError: null,
          httpStatus: null,
          createdAt: nowMs,
          updatedAt: nowMs,
        });
      }

      // Persist message + send job atomically in ONE transaction before emitting UI update.
      await relayDb.enqueueMessageWithJob(pendingMsg, sendJob);
      patchConversationWithMessage(pendingMsg, false);
      emitEvent('chat.message', { conversationId: pendingMsg.conversationId, message: pendingMsg });
      refreshJobMetrics();

      if (serverUrlRef.current && tokenRef.current && schedulerRef.current) {
        void schedulerRef.current.pump();
      }
      return { ok: true, message: pendingMsg };
    },
    [emitEvent, patchConversationWithMessage, refreshJobMetrics]
  );

  const retryMessage = useCallback<RelayContextValue['retryMessage']>(
    async (msg) => {
      // Preserve ALL original metadata (attachmentJson, replyToId, pollJson, viewOnce).
      const uploadJobId = `job_up_${msg.id}`;
      const sendJobId = `job_send_${msg.id}`;
      const existingUpload = await relayDb.getJob(uploadJobId);
      const existingSend = await relayDb.getJob(sendJobId);

      if (existingUpload?.state === 'failed' && schedulerRef.current) {
        await markMessageStatusById(msg.conversationId, msg.id, 'pending');
        await schedulerRef.current.retryJob(uploadJobId);
        refreshJobMetrics();
        return { ok: true, message: { ...msg, status: 'pending' } };
      }
      if (existingSend?.state === 'failed' && schedulerRef.current) {
        await markMessageStatusById(msg.conversationId, msg.id, 'pending');
        await schedulerRef.current.retryJob(sendJobId);
        refreshJobMetrics();
        return { ok: true, message: { ...msg, status: 'pending' } };
      }

      return sendMessage({
        conversationId: msg.conversationId,
        kind: msg.kind,
        body: msg.body,
        replyToId: msg.replyToId,
        forwardedFromId: msg.forwardedFromId,
        attachmentJson: msg.attachmentJson,
        pollJson: msg.pollJson,
        viewOnce: msg.viewOnce,
        existingId: msg.id,
      });
    },
    [markMessageStatusById, refreshJobMetrics, sendMessage]
  );

  const downloadMessageMedia = useCallback<RelayContextValue['downloadMessageMedia']>(
    async (messageId) => {
      const url = serverUrlRef.current;
      const tok = tokenRef.current;
      if (!url || !tok) return { ok: false, error: 'Offline. Cannot download media.' };

      const convs = conversationsRef.current;
      let targetMsg: ChatMessage | null = null;
      for (const c of convs) {
        const page = await relayDb.getMessagesPage(c.id, { limit: 200 });
        const found = page.messages.find((m) => m.id === messageId);
        if (found) {
          targetMsg = found;
          break;
        }
      }
      if (!targetMsg) return { ok: false, error: 'Message not found on this device.' };
      const meta = parseAttachmentMeta(targetMsg.attachmentJson);
      const fileId = meta?.remoteFileId || meta?.fileId;
      if (!fileId) {
        const existingLocal = meta?.localUri || meta?.uri;
        if (existingLocal) return { ok: true, localUri: existingLocal };
        return { ok: false, error: 'No remote file is attached to this message.' };
      }

      try {
        const downloaded = await downloadMediaResumable({
          baseUrl: url,
          token: tok,
          fileId,
          kind: messageKindToRelayMediaKind(targetMsg.kind),
          fileName: meta?.fileName,
          mimeType: meta?.mimeType,
          expectedSha256: meta?.ciphertextSha256 || meta?.sha256,
          expectedSize: meta?.sizeBytes,
        });
        const updatedMeta: AttachmentMeta = {
          ...(meta ?? {
            fileName: downloaded.fileName,
            mimeType: downloaded.mimeType,
            sizeBytes: downloaded.sizeBytes,
          }),
          uri: downloaded.localUri,
          localUri: downloaded.localUri,
          sha256: downloaded.sha256,
          downloadState: 'downloaded',
          progress: 1,
        };
        const updatedMsg: ChatMessage = {
          ...targetMsg,
          attachmentJson: JSON.stringify(updatedMeta),
        };
        await relayDb.upsertMessages([updatedMsg]);
        emitEvent('chat.message', { conversationId: targetMsg.conversationId, message: updatedMsg });
        if (downloaded.ackPending && schedulerRef.current) {
          await schedulerRef.current.enqueue({
            type: 'media_ack',
            conversationId: targetMsg.conversationId,
            payloadRef: JSON.stringify({ fileId, sha256: downloaded.sha256 }),
            idempotencyKey: `ack:${fileId}`,
          });
        }
        return { ok: true, localUri: downloaded.localUri };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to download media right now.',
        };
      }
    },
    [emitEvent]
  );

  const retryAllFailedJobs = useCallback(async () => {
    if (!schedulerRef.current) return;
    await schedulerRef.current.retryAllFailed();
    refreshJobMetrics();
  }, [refreshJobMetrics]);

  const editMessage = useCallback(
    async (messageId: string, patch: { body?: string; pinned?: boolean }) => {
      if (schedulerRef.current) {
        await schedulerRef.current.enqueue({
          type: 'send_edit',
          payloadRef: JSON.stringify({ messageId, ...patch }),
        });
        void schedulerRef.current.pump();
      }
    },
    []
  );

  const deleteMessageForEveryone = useCallback(async (messageId: string) => {
    if (schedulerRef.current) {
      await schedulerRef.current.enqueue({
        type: 'send_delete',
        payloadRef: JSON.stringify({ messageId }),
      });
      void schedulerRef.current.pump();
    }
  }, []);

  const toggleReaction = useCallback(async (messageId: string, emoji: string) => {
    if (schedulerRef.current) {
      await schedulerRef.current.enqueue({
        type: 'send_reaction',
        payloadRef: JSON.stringify({ messageId, emoji }),
      });
      void schedulerRef.current.pump();
    }
  }, []);

  const votePoll = useCallback(async (messageId: string, optionId: string) => {
    if (schedulerRef.current) {
      await schedulerRef.current.enqueue({
        type: 'poll_vote',
        payloadRef: JSON.stringify({ messageId, optionId }),
      });
      void schedulerRef.current.pump();
    }
  }, []);

  const sendReceipts = useCallback(
    async (conversationId: string, messageIds: string[], kind: 'delivered' | 'read' | 'played') => {
      if (messageIds.length === 0) return;
      if (schedulerRef.current) {
        await schedulerRef.current.enqueue({
          type: 'send_receipt',
          conversationId,
          payloadRef: JSON.stringify({ conversationId, messageIds, kind }),
        });
        void schedulerRef.current.pump();
      }
    },
    []
  );

  const markVoicePlayed = useCallback(
    async (conversationId: string, messageId: string) => {
      await sendReceipts(conversationId, [messageId], 'played');
    },
    [sendReceipts]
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
      await syncCallRecord({
        id: input.id,
        conversationId: input.conversationId ?? null,
        calleeId: input.calleeId,
        kind: input.kind,
        status: input.status,
        durationSec: input.durationSec,
      });
    },
    [syncCallRecord]
  );

  // Sync active conversation helper for notification suppression.
  useEffect(() => {
    setActiveConversationForNotifications(activeConversationIdRef.current);
  }, [conversations]);

  const value = useMemo<RelayContextValue>(
    () => ({
      hydrated,
      deviceId,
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
      setCallSignalListener,
      fetchTurnCredentials,
      syncCallRecord,
      reconcileServerCall,
      sendTyping,
      ws: stableWs,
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
      retryMessage,
      downloadMessageMedia,
      markVoicePlayed,
      editMessage,
      deleteMessageForEveryone,
      toggleReaction,
      votePoll,
      sendReceipts,
      createStatus,
      logCall,
      jobMetrics,
      retryAllFailedJobs,
      sweepCacheNow,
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
      deviceId,
      devices,
      dismissBanner,
      downloadMessageMedia,
      editMessage,
      fetchTurnCredentials,
      hydrated,
      jobMetrics,
      logCall,
      login,
      logout,
      manageGroupMember,
      markStatusViewed,
      markVoicePlayed,
      onlineUserIds,
      pingWsNow,
      prefs,
      pushBanner,
      pushCapabilities,
      reconcileServerCall,
      reconnectWs,
      refreshAll,
      refreshCalls,
      refreshConversations,
      refreshDevices,
      refreshStatuses,
      refreshUsers,
      register,
      removeAvatar,
      retryAllFailedJobs,
      retryMessage,
      revokeDevice,
      sendCallSignal,
      sendMessage,
      sendReceipts,
      sendTyping,
      serverUrl,
      sessionId,
      setCallSignalListener,
      setServerUrl,
      stableWs,
      startCall,
      statuses,
      subscribeEvent,
      sweepCacheNow,
      syncCallRecord,
      syncPushRegistration,
      toggleBlockUser,
      toggleReaction,
      token,
      typingByConversation,
      updateConversation,
      updatePrefs,
      updateProfile,
      uploadAvatar,
      user,
      users,
      votePoll,
    ]
  );

  return (
    <ServerUrlProvider value={serverUrl}>
      <RelayContext.Provider value={value}>
        <RelayDiagnosticsContext.Provider value={diagnostics}>
          {children}
        </RelayDiagnosticsContext.Provider>
      </RelayContext.Provider>
    </ServerUrlProvider>
  );
}

export function useRelay(): RelayContextValue {
  const ctx = useContext(RelayContext);
  if (!ctx) {
    throw new Error('useRelay must be used inside <RelayProvider>.');
  }
  return ctx;
}

export function useRelayDiagnostics(): WsDiagnostics {
  return useContext(RelayDiagnosticsContext);
}
