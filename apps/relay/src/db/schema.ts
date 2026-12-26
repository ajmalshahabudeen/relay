import type {
  AttachmentRecord,
  CallItem,
  ChatMessage,
  Conversation,
  JobState,
  JobType,
  MemberRecord,
  MessageDeliveryStatus,
  MessageEventRecord,
  MessageReceiptRecord,
  PersistedJobRecord,
  ReactionRecord,
  RelayUser,
  StatusItem,
} from '@/types/relay';

export const DB_SCHEMA_VERSION = 2;
export const SCHEMA_VERSION = DB_SCHEMA_VERSION;

export const MESSAGE_STATUS_RANK: Record<Exclude<MessageDeliveryStatus, 'failed'>, number> = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  played: 4,
};

export function statusRank(status: MessageDeliveryStatus | string): number {
  switch (status) {
    case 'played':
      return 4;
    case 'read':
      return 3;
    case 'delivered':
      return 2;
    case 'sent':
      return 1;
    default:
      return 0;
  }
}

export function mergeMessageStatus(
  existing: MessageDeliveryStatus | undefined,
  incoming: MessageDeliveryStatus
): MessageDeliveryStatus {
  if (!existing) return incoming;
  if (incoming === 'failed') {
    return existing === 'pending' || existing === 'failed' ? 'failed' : existing;
  }
  if (existing === 'failed') {
    return incoming;
  }
  return statusRank(incoming) >= statusRank(existing) ? incoming : existing;
}

export function parseSeqNum(seq: string | number | null | undefined): number {
  if (typeof seq === 'number') {
    return Number.isFinite(seq) && seq > 0 ? Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(seq)) : 0;
  }
  if (!seq) return 0;
  const trimmed = String(seq).trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  try {
    const big = BigInt(trimmed);
    if (big <= BigInt(0)) return 0;
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    return Number(big > max ? max : big);
  } catch {
    return 0;
  }
}

export function compareSeqStrings(a: string | null | undefined, b: string | null | undefined): number {
  const toBig = (val: string | null | undefined): bigint => {
    if (!val) return BigInt(0);
    const trimmed = String(val).trim();
    if (!/^\d+$/.test(trimmed)) return BigInt(0);
    try {
      return BigInt(trimmed);
    } catch {
      return BigInt(0);
    }
  };
  const ba = toBig(a);
  const bb = toBig(b);
  return ba > bb ? 1 : ba < bb ? -1 : 0;
}

export const CREATE_SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS kv_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users_cache (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  username TEXT,
  display_username TEXT NOT NULL,
  image TEXT,
  age INTEGER,
  bio TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  last_seen_at TEXT,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL DEFAULT 'direct',
  title TEXT,
  description TEXT,
  avatar TEXT,
  invite_code TEXT,
  disappearing_seconds INTEGER,
  permissions_json TEXT,
  created_by_id TEXT,
  my_role TEXT NOT NULL DEFAULT 'member',
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  muted_until TEXT,
  last_read_seq TEXT NOT NULL DEFAULT '0',
  unread_count INTEGER NOT NULL DEFAULT 0,
  draft TEXT NOT NULL DEFAULT '',
  members_json TEXT NOT NULL DEFAULT '[]',
  last_message_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations (pinned DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  seq TEXT NOT NULL DEFAULT '0',
  conversation_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  body TEXT NOT NULL DEFAULT '',
  reply_to_id TEXT,
  forwarded_from_id TEXT,
  attachment_json TEXT,
  poll_json TEXT,
  view_once INTEGER NOT NULL DEFAULT 0,
  viewed_at TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  starred INTEGER NOT NULL DEFAULT 0,
  deleted_for_me INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  edited_at TEXT,
  deleted_for_everyone_at TEXT,
  status TEXT NOT NULL DEFAULT 'sent',
  reactions_json TEXT NOT NULL DEFAULT '[]',
  receipts_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_starred ON messages (starred);
CREATE INDEX IF NOT EXISTS idx_messages_status ON messages (status);
CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages (expires_at);

CREATE TABLE IF NOT EXISTS outbox (
  message_id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS status_updates (
  id TEXT PRIMARY KEY NOT NULL,
  author_id TEXT NOT NULL,
  author_json TEXT,
  kind TEXT NOT NULL DEFAULT 'text',
  text TEXT NOT NULL DEFAULT '',
  bg_color TEXT NOT NULL DEFAULT '#0E0F13',
  media_uri TEXT,
  audience TEXT NOT NULL DEFAULT 'contacts',
  viewed INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS call_logs (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT,
  caller_id TEXT NOT NULL,
  callee_id TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'outgoing',
  peer_json TEXT,
  kind TEXT NOT NULL DEFAULT 'voice',
  status TEXT NOT NULL DEFAULT 'missed',
  duration_sec INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_state (
  id TEXT PRIMARY KEY NOT NULL,
  cursor_seq TEXT NOT NULL DEFAULT '0',
  last_sync_at INTEGER NOT NULL
);
`;

export const ALTER_MESSAGES_V2_STATEMENTS: string[] = [
  'ALTER TABLE messages ADD COLUMN seq_num INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE messages ADD COLUMN client_message_id TEXT',
  'ALTER TABLE messages ADD COLUMN version INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE messages ADD COLUMN sender_device_id TEXT',
  'ALTER TABLE messages ADD COLUMN expires_at TEXT',
  'ALTER TABLE messages ADD COLUMN edited_at TEXT',
];

export const CREATE_SCHEMA_V2_SQL = `
CREATE TABLE IF NOT EXISTS members (
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at TEXT NOT NULL,
  history_visible_from_seq TEXT NOT NULL DEFAULT '0',
  PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_members_user ON members (user_id);

CREATE TABLE IF NOT EXISTS message_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  event_seq INTEGER NOT NULL DEFAULT 0,
  conversation_id TEXT NOT NULL,
  message_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_message_events_seq ON message_events (event_seq DESC);
CREATE INDEX IF NOT EXISTS idx_message_events_conv_seq ON message_events (conversation_id, event_seq DESC);

CREATE TABLE IF NOT EXISTS receipts (
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  delivered_at TEXT,
  read_at TEXT,
  played_at TEXT,
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_receipts_user ON receipts (user_id);

CREATE TABLE IF NOT EXISTS reactions (
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT,
  conversation_id TEXT NOT NULL,
  remote_file_id TEXT,
  upload_id TEXT,
  local_uri TEXT,
  thumbnail_uri TEXT,
  mime_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  download_state TEXT NOT NULL DEFAULT 'local',
  upload_state TEXT NOT NULL DEFAULT 'local',
  ref_count INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_msg ON attachments (message_id);
CREATE INDEX IF NOT EXISTS idx_attachments_conv ON attachments (conversation_id);
CREATE INDEX IF NOT EXISTS idx_attachments_remote ON attachments (remote_file_id);
CREATE INDEX IF NOT EXISTS idx_attachments_expires ON attachments (expires_at);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL DEFAULT 'default',
  type TEXT NOT NULL,
  conversation_id TEXT,
  payload_ref TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 8,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'queued',
  lease_owner TEXT,
  lease_expires_at INTEGER,
  idempotency_key TEXT,
  last_error TEXT,
  http_status INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_state_due ON jobs (state, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_jobs_conv_created ON jobs (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_idempotency ON jobs (idempotency_key);
`;

export const BACKFILL_MESSAGES_V2_SQL = `
UPDATE messages
SET seq_num = CAST(seq AS INTEGER)
WHERE seq_num = 0 AND seq IS NOT NULL AND seq != '0' AND seq GLOB '[0-9]*';

CREATE INDEX IF NOT EXISTS idx_messages_conv_seq_num
  ON messages (conversation_id, seq_num DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_client_id
  ON messages (client_message_id);
`;

export const CREATE_FTS5_V2_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  body,
  message_id UNINDEXED,
  conversation_id UNINDEXED
);
`;

export type JobQueryFilter = {
  states?: JobState[];
  types?: JobType[];
  conversationId?: string;
  limit?: number;
};

export type RelayDatabaseAdapter = {
  getSetting: (key: string) => Promise<string | null>;
  setSetting: (key: string, value: string) => Promise<void>;
  getSyncCursor: () => Promise<string>;
  setSyncCursor: (cursorSeq: string) => Promise<void>;
  resetCursorForSnapshot: (cursorSeq: string) => Promise<void>;
  upsertUsers: (items: RelayUser[]) => Promise<void>;
  getUsers: () => Promise<RelayUser[]>;
  upsertConversations: (items: Conversation[]) => Promise<void>;
  listConversations: () => Promise<Conversation[]>;
  updateDraft: (conversationId: string, draft: string) => Promise<void>;
  upsertMembers: (conversationId: string, items: MemberRecord[]) => Promise<void>;
  listMembers: (conversationId: string) => Promise<MemberRecord[]>;
  upsertMessages: (items: ChatMessage[]) => Promise<void>;
  getMessages: (conversationId: string, limit?: number) => Promise<ChatMessage[]>;
  getMessagesPage: (
    conversationId: string,
    options?: { limit?: number; beforeCreatedAt?: string; beforeSeq?: string }
  ) => Promise<{ messages: ChatMessage[]; hasMore: boolean }>;
  markMessageStarred: (messageId: string, starred: boolean) => Promise<void>;
  markMessageDeletedForMe: (messageId: string) => Promise<void>;
  markMessagesDeletedForMe: (messageIds: string[]) => Promise<void>;
  markMessageViewed: (messageId: string) => Promise<void>;
  searchMessages: (query: string, starredOnly?: boolean) => Promise<ChatMessage[]>;
  enqueueOutbox: (messageId: string, conversationId: string, payloadJson: string) => Promise<void>;
  removeOutbox: (messageId: string) => Promise<void>;
  listOutbox: () => Promise<{ messageId: string; conversationId: string; payloadJson: string; attempts: number }[]>;
  enqueueMessageWithOutbox: (message: ChatMessage, payloadJson: string) => Promise<void>;
  enqueueMessageWithJob: (message: ChatMessage, job: PersistedJobRecord) => Promise<void>;
  upsertReceipts: (items: MessageReceiptRecord[]) => Promise<void>;
  listReceipts: (messageId: string) => Promise<MessageReceiptRecord[]>;
  getAggregateMessageStatus: (
    messageId: string,
    expectedRecipientIds: string[],
    options?: { isVoiceOrAudio?: boolean }
  ) => Promise<MessageDeliveryStatus>;
  upsertReactions: (items: ReactionRecord[]) => Promise<void>;
  deleteReaction: (messageId: string, userId: string) => Promise<void>;
  listReactions: (messageId: string) => Promise<ReactionRecord[]>;
  upsertAttachment: (item: AttachmentRecord) => Promise<void>;
  getAttachment: (id: string) => Promise<AttachmentRecord | null>;
  listAttachmentsByMessage: (messageId: string) => Promise<AttachmentRecord[]>;
  deleteAttachmentRecord: (id: string) => Promise<void>;
  applyEventInTx: (
    event: MessageEventRecord,
    messageToUpsert?: ChatMessage | null
  ) => Promise<{ applied: boolean; cursorSeq: string }>;
  listAppliedEventIds: (limit?: number) => Promise<string[]>;
  enqueueJob: (job: PersistedJobRecord) => Promise<void>;
  insertJob: (job: PersistedJobRecord) => Promise<void>;
  getJob: (id: string) => Promise<PersistedJobRecord | null>;
  findActiveByIdempotencyKey: (key: string) => Promise<PersistedJobRecord | null>;
  listAllJobs: () => Promise<PersistedJobRecord[]>;
  listJobs: (filter?: JobQueryFilter) => Promise<PersistedJobRecord[]>;
  claimDueJobs: (
    owner: string,
    limit: number,
    leaseMs: number,
    nowMs?: number
  ) => Promise<PersistedJobRecord[]>;
  updateJob: (
    id: string,
    patch: Partial<PersistedJobRecord>
  ) => Promise<PersistedJobRecord | null>;
  recoverExpiredLeases: (nowMs?: number) => Promise<number>;
  countActiveJobs: () => Promise<number>;
  pruneDoneJobs: (olderThanMs?: number) => Promise<number>;
  upsertStatuses: (items: StatusItem[]) => Promise<void>;
  listStatuses: () => Promise<StatusItem[]>;
  markStatusViewed: (statusId: string) => Promise<void>;
  upsertCalls: (items: CallItem[]) => Promise<void>;
  listCalls: () => Promise<CallItem[]>;
  purgeExpiredDisappearingMessages: (nowIso?: string) => Promise<number>;
  estimateStats: () => Promise<{ messages: number; conversations: number; outbox: number }>;
  resetAllForLogout: (options?: { includeSettings?: boolean }) => Promise<void>;
  clearAllData: () => Promise<void>;
};
