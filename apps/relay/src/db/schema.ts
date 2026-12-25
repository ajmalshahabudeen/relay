export const DB_SCHEMA_VERSION = 1;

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

export type RelayDatabaseAdapter = {
  getSetting: (key: string) => Promise<string | null>;
  setSetting: (key: string, value: string) => Promise<void>;
  getSyncCursor: () => Promise<string>;
  setSyncCursor: (cursorSeq: string) => Promise<void>;
  upsertConversations: (items: import('@/types/relay').Conversation[]) => Promise<void>;
  listConversations: () => Promise<import('@/types/relay').Conversation[]>;
  updateDraft: (conversationId: string, draft: string) => Promise<void>;
  upsertMessages: (items: import('@/types/relay').ChatMessage[]) => Promise<void>;
  getMessages: (conversationId: string, limit?: number) => Promise<import('@/types/relay').ChatMessage[]>;
  getMessagesPage: (
    conversationId: string,
    options?: { limit?: number; beforeCreatedAt?: string; beforeSeq?: string }
  ) => Promise<{ messages: import('@/types/relay').ChatMessage[]; hasMore: boolean }>;
  markMessageStarred: (messageId: string, starred: boolean) => Promise<void>;
  markMessageDeletedForMe: (messageId: string) => Promise<void>;
  markMessagesDeletedForMe: (messageIds: string[]) => Promise<void>;
  markMessageViewed: (messageId: string) => Promise<void>;
  searchMessages: (query: string, starredOnly?: boolean) => Promise<import('@/types/relay').ChatMessage[]>;
  enqueueOutbox: (messageId: string, conversationId: string, payloadJson: string) => Promise<void>;
  removeOutbox: (messageId: string) => Promise<void>;
  listOutbox: () => Promise<{ messageId: string; conversationId: string; payloadJson: string; attempts: number }[]>;
  upsertStatuses: (items: import('@/types/relay').StatusItem[]) => Promise<void>;
  listStatuses: () => Promise<import('@/types/relay').StatusItem[]>;
  markStatusViewed: (statusId: string) => Promise<void>;
  upsertCalls: (items: import('@/types/relay').CallItem[]) => Promise<void>;
  listCalls: () => Promise<import('@/types/relay').CallItem[]>;
  estimateStats: () => Promise<{ messages: number; conversations: number; outbox: number }>;
  clearAllData: () => Promise<void>;
};
