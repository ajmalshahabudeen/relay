export type ThemeMode = 'system' | 'light' | 'dark';

export type WsConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export type MessageKind =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'voice'
  | 'document'
  | 'contact'
  | 'sticker'
  | 'gif'
  | 'poll'
  | 'system';

export type MessageDeliveryStatus =
  | 'pending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'played'
  | 'failed';

export type CallStatus =
  | 'created'
  | 'ringing'
  | 'connecting'
  | 'active'
  | 'answered'
  | 'ended'
  | 'declined'
  | 'busy'
  | 'missed'
  | 'timeout'
  | 'failed';

export type PrivacyLastSeen = 'everyone' | 'contacts' | 'nobody';

export type RelayUser = {
  id: string;
  name: string;
  email?: string;
  username: string | null;
  displayUsername: string;
  image: string | null;
  age: number | null;
  bio: string | null;
  role: 'admin' | 'user';
  banned?: boolean;
  lastSeenAt: string | null;
  privacyLastSeen?: PrivacyLastSeen;
  privacyReadReceipts?: boolean;
  privacyTyping?: boolean;
  isSelf?: boolean;
  isBlocked?: boolean;
  createdAt?: string;
};

export type AttachmentMeta = {
  uri?: string;
  localUri?: string;
  thumbnailUri?: string;
  fileId?: string;
  remoteFileId?: string;
  uploadId?: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  caption?: string;
  durationMs?: number;
  waveform?: number[];
  width?: number;
  height?: number;
  contactName?: string;
  contactHandle?: string;
  downloadState?:
    | 'local'
    | 'uploading'
    | 'remote'
    | 'downloading'
    | 'downloaded'
    | 'failed'
    | 'expired';
  uploadState?: 'local' | 'staging' | 'uploading' | 'stored' | 'failed';
  progress?: number;
  sha256?: string;
  ciphertextSha256?: string;
  expiresAt?: string;
  encryptionMode?: 'transport_only' | 'e2ee';
};

export type PollOption = {
  id: string;
  text: string;
  votes: string[];
};

export type PollData = {
  question: string;
  allowMultiple?: boolean;
  options: PollOption[];
};

export type MessageReaction = {
  userId: string;
  emoji: string;
};

export type MessageReceipt = {
  userId: string;
  deliveredAt: string | null;
  readAt: string | null;
  playedAt?: string | null;
};

export type ChatMessage = {
  id: string;
  seq: string;
  clientMessageId?: string | null;
  senderDeviceId?: string | null;
  version?: number;
  conversationId: string;
  senderId: string;
  kind: MessageKind;
  body: string;
  replyToId: string | null;
  forwardedFromId: string | null;
  attachmentJson: string | null;
  pollJson: string | null;
  viewOnce: boolean;
  viewedAt?: string | null;
  pinned: boolean;
  starred?: boolean;
  deletedForMe?: boolean;
  expiresAt: string | null;
  editedAt: string | null;
  deletedForEveryoneAt: string | null;
  status: MessageDeliveryStatus;
  createdAt: string;
  reactions: MessageReaction[];
  receipts: MessageReceipt[];
};

export type MemberRecord = {
  conversationId: string;
  userId: string;
  role: 'admin' | 'member';
  joinedAt: string;
  historyVisibleFromSeq: string;
};

export type MessageReceiptRecord = {
  messageId: string;
  userId: string;
  deliveredAt: string | null;
  readAt: string | null;
  playedAt: string | null;
};

export type ReactionRecord = {
  messageId: string;
  userId: string;
  emoji: string;
  updatedAt: number;
};

export type AttachmentRecord = {
  id: string;
  messageId: string | null;
  conversationId: string;
  remoteFileId: string | null;
  uploadId: string | null;
  localUri: string | null;
  thumbnailUri: string | null;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  sha256: string | null;
  downloadState: NonNullable<AttachmentMeta['downloadState']>;
  uploadState: NonNullable<AttachmentMeta['uploadState']>;
  refCount: number;
  expiresAt: string | null;
  updatedAt: number;
};

export type MessageEventRecord = {
  eventId: string;
  eventSeq: string;
  conversationId: string;
  messageId: string | null;
  kind: string;
  payloadJson: string;
  appliedAt: number;
};

export type JobType =
  | 'upload_media'
  | 'send_message'
  | 'send_edit'
  | 'send_delete'
  | 'send_reaction'
  | 'send_receipt'
  | 'media_ack'
  | 'media_download'
  | 'poll_vote'
  | 'push_sync'
  | 'call_end';

export type JobState = 'queued' | 'running' | 'retry' | 'failed' | 'done' | 'cancelled';

export type PersistedJobRecord = {
  id: string;
  accountId: string;
  type: JobType;
  conversationId: string | null;
  payloadRef: string;
  payloadJson: string;
  dependsOn: string[];
  attempt: number;
  maxAttempts: number;
  nextAttemptAt: number;
  state: JobState;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  idempotencyKey: string | null;
  lastError: string | null;
  httpStatus: number | null;
  createdAt: number;
  updatedAt: number;
};

export type RelayStorageUsage = {
  totalBytes: number;
  imagesBytes: number;
  videoBytes: number;
  audioBytes: number;
  voiceNotesBytes: number;
  documentsBytes: number;
  stickersBytes: number;
  gifsBytes: number;
  profilePhotosBytes: number;
  statusesBytes: number;
  cacheBytes: number;
  backupsBytes: number;
};

export type CallIceCandidate = {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
};

export type DeviceRecord = {
  id: string;
  userId: string;
  sessionId?: string | null;
  deviceKey: string;
  name: string;
  platform: 'android' | 'ios' | 'web';
  lastSyncSeq: string;
  lastSeenAt: string;
  revokedAt?: string | null;
  createdAt: string;
};

export type ConversationMember = {
  userId: string;
  role: 'admin' | 'member';
  joinedAt: string;
  user: RelayUser;
};

export type GroupPermissions = {
  onlyAdminsEditInfo?: boolean;
  onlyAdminsSend?: boolean;
  onlyAdminsInvite?: boolean;
};

export type Conversation = {
  id: string;
  kind: 'direct' | 'group' | 'self';
  title: string | null;
  description: string | null;
  avatar: string | null;
  inviteCode: string | null;
  disappearingSeconds: number | null;
  permissionsJson: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
  myRole: 'admin' | 'member';
  pinned: boolean;
  archived: boolean;
  mutedUntil: string | null;
  lastReadSeq: string;
  unreadCount: number;
  draft: string;
  members: ConversationMember[];
  lastMessage: ChatMessage | null;
};

export type StatusItem = {
  id: string;
  authorId: string;
  author?: RelayUser;
  kind: 'text' | 'image';
  text: string;
  bgColor: string;
  mediaUri?: string | null;
  audience: 'contacts' | 'selected' | 'except';
  expiresAt: string;
  createdAt: string;
  viewed?: boolean;
};

export type CallItem = {
  id: string;
  conversationId: string | null;
  callerId: string;
  calleeId: string;
  direction: 'incoming' | 'outgoing';
  peer?: RelayUser;
  kind: 'voice' | 'video';
  status: CallStatus;
  durationSec: number;
  startedAt: string;
  endedAt: string | null;
};

export type DeviceSession = {
  id: string;
  isCurrent: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
};

export type DiscoveredServer = {
  url: string;
  host: string;
  port: number;
  latencyMs: number;
  service: string;
  status: 'ok' | 'ready' | 'degraded';
  uptimeSeconds?: number;
};

export type ServiceProbeState = {
  postgres: { ok: boolean; latencyMs: number; error?: string | null };
  redis: { ok: boolean; latencyMs: number; error?: string | null };
  realtime: {
    activeConnections: number;
    redisPubSub: boolean;
    postgresListen: boolean;
    uptimeSeconds: number;
  };
};

export type NotificationPrefs = {
  inAppAlerts: boolean;
  pushNotificationsEnabled?: boolean;
  hapticsEnabled: boolean;
  autoCheckUpdates?: boolean;
  genericPreviewOnly: boolean;
  mentionOnlyGroups: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  reducedMotion: boolean;
  linkPreviews: boolean;
  fontScale: 'sm' | 'md' | 'lg';
  language: string;
};

export type PushTransportKind = 'relay_local' | 'unifiedpush' | 'expo' | 'fcm' | 'apns' | 'webpush';

export type PushCapabilities = {
  enabled: boolean;
  firebaseRequired: boolean;
  transports: {
    relay_ws: { enabled: boolean; configured: boolean; requiresFirebase: boolean };
    unifiedpush: {
      enabled: boolean;
      configured: boolean;
      requiresFirebase: boolean;
      defaultServerConfigured?: boolean;
    };
    expo: { enabled: boolean; configured: boolean; requiresFirebase: boolean };
    fcm: { enabled: boolean; configured: boolean; requiresFirebase: boolean };
    apns: { enabled: boolean; configured: boolean; requiresFirebase: boolean };
  };
};

export type PushDeviceInfo = {
  id: string;
  deviceKey: string;
  isCurrent: boolean;
  platform: 'android' | 'ios' | 'web';
  transport: PushTransportKind;
  hasToken: boolean;
  endpointMasked: string | null;
  deviceName: string | null;
  appVersion: string | null;
  hidePreview: boolean;
  isActive: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastSeenAt: string;
};

export type InAppBanner = {
  id: string;
  title: string;
  body: string;
  conversationId?: string;
  createdAt: number;
};

export type ActiveCallSignal = {
  callId: string;
  peerUserId: string;
  peerName: string;
  peerImage?: string | null;
  conversationId?: string | null;
  kind: 'voice' | 'video';
  direction: 'incoming' | 'outgoing';
  state:
    | 'created'
    | 'ringing'
    | 'connecting'
    | 'active'
    | 'connected'
    | 'reconnecting'
    | 'declined'
    | 'busy'
    | 'missed'
    | 'failed'
    | 'ended';
  startedAt?: number;
  answeredAt?: number;
  endReason?: string | null;
};

export type WallpaperPresetId =
  | 'none'
  | 'midnight'
  | 'lime-dusk'
  | 'ocean'
  | 'aurora'
  | 'plum'
  | 'graphite'
  | 'sand'
  | 'custom';

export type ChatWallpaperConfig = {
  preset: WallpaperPresetId;
  imageUri?: string | null;
  overlayOpacity: number;
  overlayTone: 'auto' | 'dark' | 'light';
  blurAmount?: number;
};
