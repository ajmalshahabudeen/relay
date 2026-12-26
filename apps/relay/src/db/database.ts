import * as SQLite from 'expo-sqlite';

import type {
  AttachmentRecord,
  CallItem,
  ChatMessage,
  Conversation,
  JobState,
  MessageReceiptRecord,
  PersistedJobRecord,
  StatusItem,
} from '@/types/relay';
import {
  ALTER_MESSAGES_V2_STATEMENTS,
  BACKFILL_MESSAGES_V2_SQL,
  compareSeqStrings,
  CREATE_FTS5_V2_SQL,
  CREATE_SCHEMA_V1_SQL,
  CREATE_SCHEMA_V2_SQL,
  DB_SCHEMA_VERSION,
  parseSeqNum,
  type JobQueryFilter,
  type RelayDatabaseAdapter,
} from './schema';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let ftsAvailable = false;
// Serializes all SQLite write transactions and mutations so concurrent calls from
// refreshAll() / WebSocket events never trigger nested BEGIN or missing-COMMIT errors.
let writeQueue: Promise<void> = Promise.resolve();

async function runSerializedWrite<T>(task: (db: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  const prev = writeQueue;
  let release!: () => void;
  writeQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    const db = await getDb();
    return await task(db);
  } finally {
    release();
  }
}

async function runSerializedTransaction<T>(
  task: (db: SQLite.SQLiteDatabase) => Promise<T>
): Promise<T> {
  return runSerializedWrite(async (db) => {
    let result!: T;
    await db.withTransactionAsync(async () => {
      result = await task(db);
    });
    return result;
  });
}

async function migrateDb(db: SQLite.SQLiteDatabase): Promise<void> {
  const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const current = version?.user_version ?? 0;

  if (current < 1) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(CREATE_SCHEMA_V1_SQL);
      await db.execAsync('PRAGMA user_version = 1');
    });
  }

  if (current < 2) {
    await db.withTransactionAsync(async () => {
      for (const stmt of ALTER_MESSAGES_V2_STATEMENTS) {
        try {
          await db.execAsync(stmt);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!/duplicate column/i.test(msg)) {
            throw err;
          }
        }
      }
      await db.execAsync(CREATE_SCHEMA_V2_SQL);
      await db.execAsync(BACKFILL_MESSAGES_V2_SQL);
      await db.execAsync(`PRAGMA user_version = ${DB_SCHEMA_VERSION}`);
    });
  }

  // Optional FTS5 full-text search index (gracefully falls back to LIKE if unavailable).
  try {
    await db.execAsync(CREATE_FTS5_V2_SQL);
    ftsAvailable = true;
    const ftsCount = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) as n FROM messages_fts');
    if ((ftsCount?.n ?? 0) === 0) {
      await db.execAsync(
        `INSERT INTO messages_fts (body, message_id, conversation_id)
         SELECT body, id, conversation_id FROM messages
         WHERE deleted_for_me = 0 AND deleted_for_everyone_at IS NULL AND body != ''`
      );
    }
  } catch {
    ftsAvailable = false;
  }
}

async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync('relay.db');
      await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      await migrateDb(db);
      return db;
    })();
  }
  return dbPromise;
}

function safeParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildFtsQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-zA-Z0-9_\u00C0-\uFFFF]/g, ''))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' ');
}

type MessageRow = {
  id: string;
  seq: string;
  seq_num?: number;
  client_message_id?: string | null;
  sender_device_id?: string | null;
  version?: number;
  conversation_id: string;
  sender_id: string;
  kind: string;
  body: string;
  reply_to_id: string | null;
  forwarded_from_id: string | null;
  attachment_json: string | null;
  poll_json: string | null;
  view_once: number;
  viewed_at: string | null;
  pinned: number;
  starred: number;
  deleted_for_me: number;
  expires_at: string | null;
  edited_at: string | null;
  deleted_for_everyone_at: string | null;
  status: string;
  reactions_json: string;
  receipts_json: string;
  created_at: string;
};

function rowToMessage(r: MessageRow): ChatMessage {
  return {
    id: r.id,
    seq: r.seq,
    clientMessageId: r.client_message_id ?? null,
    senderDeviceId: r.sender_device_id ?? null,
    version: r.version ?? 1,
    conversationId: r.conversation_id,
    senderId: r.sender_id,
    kind: r.kind as ChatMessage['kind'],
    body: r.body,
    replyToId: r.reply_to_id,
    forwardedFromId: r.forwarded_from_id,
    attachmentJson: r.attachment_json,
    pollJson: r.poll_json,
    viewOnce: r.view_once === 1,
    viewedAt: r.viewed_at,
    pinned: r.pinned === 1,
    starred: r.starred === 1,
    deletedForMe: r.deleted_for_me === 1,
    expiresAt: r.expires_at,
    editedAt: r.edited_at,
    deletedForEveryoneAt: r.deleted_for_everyone_at,
    status: r.status as ChatMessage['status'],
    reactions: safeParse(r.reactions_json, []),
    receipts: safeParse(r.receipts_json, []),
    createdAt: r.created_at,
  };
}

type JobRow = {
  id: string;
  account_id: string;
  type: string;
  conversation_id: string | null;
  payload_ref: string;
  payload_json: string;
  depends_on_json: string;
  attempt: number;
  max_attempts: number;
  next_attempt_at: number;
  state: string;
  lease_owner: string | null;
  lease_expires_at: number | null;
  idempotency_key: string | null;
  last_error: string | null;
  http_status: number | null;
  created_at: number;
  updated_at: number;
};

function rowToJob(r: JobRow): PersistedJobRecord {
  return {
    id: r.id,
    accountId: r.account_id,
    type: r.type as PersistedJobRecord['type'],
    conversationId: r.conversation_id,
    payloadRef: r.payload_ref,
    payloadJson: r.payload_json,
    dependsOn: safeParse<string[]>(r.depends_on_json, []),
    attempt: r.attempt,
    maxAttempts: r.max_attempts,
    nextAttemptAt: r.next_attempt_at,
    state: r.state as JobState,
    leaseOwner: r.lease_owner,
    leaseExpiresAt: r.lease_expires_at,
    idempotencyKey: r.idempotency_key,
    lastError: r.last_error,
    httpStatus: r.http_status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const UPSERT_MESSAGE_SQL = `
INSERT INTO messages (
  id, seq, seq_num, client_message_id, sender_device_id, version,
  conversation_id, sender_id, kind, body, reply_to_id, forwarded_from_id,
  attachment_json, poll_json, view_once, viewed_at, pinned, starred, deleted_for_me,
  expires_at, edited_at, deleted_for_everyone_at, status, reactions_json, receipts_json, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  seq = CASE WHEN CAST(excluded.seq AS INTEGER) >= CAST(messages.seq AS INTEGER) THEN excluded.seq ELSE messages.seq END,
  seq_num = MAX(messages.seq_num, excluded.seq_num),
  client_message_id = COALESCE(excluded.client_message_id, messages.client_message_id),
  sender_device_id = COALESCE(excluded.sender_device_id, messages.sender_device_id),
  version = MAX(messages.version, excluded.version),
  body = excluded.body,
  attachment_json = COALESCE(excluded.attachment_json, messages.attachment_json),
  poll_json = COALESCE(excluded.poll_json, messages.poll_json),
  pinned = excluded.pinned,
  expires_at = excluded.expires_at,
  edited_at = excluded.edited_at,
  deleted_for_everyone_at = COALESCE(excluded.deleted_for_everyone_at, messages.deleted_for_everyone_at),
  status = CASE
    WHEN excluded.status = 'failed' THEN
      CASE WHEN messages.status IN ('pending', 'failed') THEN 'failed' ELSE messages.status END
    WHEN messages.status = 'failed' THEN excluded.status
    WHEN (CASE excluded.status WHEN 'played' THEN 4 WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 WHEN 'sent' THEN 1 ELSE 0 END)
      >= (CASE messages.status WHEN 'played' THEN 4 WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 WHEN 'sent' THEN 1 ELSE 0 END)
      THEN excluded.status
    ELSE messages.status
  END,
  reactions_json = excluded.reactions_json,
  receipts_json = excluded.receipts_json
`;

const UPSERT_JOB_SQL = `
INSERT INTO jobs (
  id, account_id, type, conversation_id, payload_ref, payload_json, depends_on_json,
  attempt, max_attempts, next_attempt_at, state, lease_owner, lease_expires_at,
  idempotency_key, last_error, http_status, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  payload_ref = excluded.payload_ref,
  payload_json = excluded.payload_json,
  depends_on_json = excluded.depends_on_json,
  attempt = excluded.attempt,
  max_attempts = excluded.max_attempts,
  next_attempt_at = excluded.next_attempt_at,
  state = excluded.state,
  lease_owner = excluded.lease_owner,
  lease_expires_at = excluded.lease_expires_at,
  idempotency_key = excluded.idempotency_key,
  last_error = excluded.last_error,
  http_status = excluded.http_status,
  updated_at = excluded.updated_at
`;

function messageToParams(m: ChatMessage): (string | number | null)[] {
  const seqStr = m.seq ?? '0';
  return [
    m.id,
    seqStr,
    parseSeqNum(seqStr),
    m.clientMessageId ?? m.id,
    m.senderDeviceId ?? null,
    m.version ?? 1,
    m.conversationId,
    m.senderId,
    m.kind,
    m.body,
    m.replyToId,
    m.forwardedFromId,
    m.attachmentJson,
    m.pollJson,
    m.viewOnce ? 1 : 0,
    m.viewedAt ?? null,
    m.pinned ? 1 : 0,
    m.starred ? 1 : 0,
    m.deletedForMe ? 1 : 0,
    m.expiresAt,
    m.editedAt,
    m.deletedForEveryoneAt,
    m.status,
    JSON.stringify(m.reactions ?? []),
    JSON.stringify(m.receipts ?? []),
    m.createdAt,
  ];
}

function jobToParams(j: PersistedJobRecord): (string | number | null)[] {
  return [
    j.id,
    j.accountId || 'default',
    j.type,
    j.conversationId,
    j.payloadRef ?? '',
    j.payloadJson ?? '{}',
    JSON.stringify(j.dependsOn ?? []),
    j.attempt,
    j.maxAttempts,
    j.nextAttemptAt,
    j.state,
    j.leaseOwner,
    j.leaseExpiresAt,
    j.idempotencyKey,
    j.lastError,
    j.httpStatus,
    j.createdAt,
    j.updatedAt,
  ];
}

async function syncFtsForMessage(db: SQLite.SQLiteDatabase, m: ChatMessage): Promise<void> {
  if (!ftsAvailable) return;
  try {
    await db.runAsync('DELETE FROM messages_fts WHERE message_id = ?', m.id);
    if (!m.deletedForMe && !m.deletedForEveryoneAt && m.body) {
      await db.runAsync(
        'INSERT INTO messages_fts (body, message_id, conversation_id) VALUES (?, ?, ?)',
        m.body,
        m.id,
        m.conversationId
      );
    }
  } catch {
    // Keep writes safe even if FTS5 triggers an unexpected error.
  }
}

async function advanceCursorMonotonicInTx(
  db: SQLite.SQLiteDatabase,
  candidateSeq: string
): Promise<string> {
  const row = await db.getFirstAsync<{ cursor_seq: string }>(
    'SELECT cursor_seq FROM sync_state WHERE id = ?',
    'default'
  );
  const current = row?.cursor_seq ?? '0';
  if (compareSeqStrings(candidateSeq, current) > 0) {
    await db.runAsync(
      `INSERT INTO sync_state (id, cursor_seq, last_sync_at) VALUES ('default', ?, ?)
       ON CONFLICT(id) DO UPDATE SET cursor_seq = excluded.cursor_seq, last_sync_at = excluded.last_sync_at`,
      candidateSeq,
      Date.now()
    );
    return candidateSeq;
  }
  return current;
}

export const relayDb: RelayDatabaseAdapter = {
  async getSetting(key) {
    const db = await getDb();
    const row = await db.getFirstAsync<{ value: string }>(
      'SELECT value FROM kv_settings WHERE key = ?',
      key
    );
    return row?.value ?? null;
  },

  async setSetting(key, value) {
    await runSerializedWrite(async (db) => {
      await db.runAsync(
        `INSERT INTO kv_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        key,
        value,
        Date.now()
      );
    });
  },

  async getSyncCursor() {
    const db = await getDb();
    const row = await db.getFirstAsync<{ cursor_seq: string }>(
      'SELECT cursor_seq FROM sync_state WHERE id = ?',
      'default'
    );
    return row?.cursor_seq ?? '0';
  },

  async setSyncCursor(cursorSeq) {
    await runSerializedWrite(async (db) => {
      await advanceCursorMonotonicInTx(db, cursorSeq);
    });
  },

  async resetCursorForSnapshot(cursorSeq) {
    await runSerializedWrite(async (db) => {
      await db.runAsync(
        `INSERT INTO sync_state (id, cursor_seq, last_sync_at) VALUES ('default', ?, ?)
         ON CONFLICT(id) DO UPDATE SET cursor_seq = excluded.cursor_seq, last_sync_at = excluded.last_sync_at`,
        cursorSeq,
        Date.now()
      );
    });
  },

  async upsertUsers(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const now = Date.now();
      const stmt = await db.prepareAsync(
        `INSERT INTO users_cache (
          id, name, username, display_username, image, age, bio, role, last_seen_at, is_blocked, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          username = excluded.username,
          display_username = excluded.display_username,
          image = excluded.image,
          age = excluded.age,
          bio = excluded.bio,
          role = excluded.role,
          last_seen_at = excluded.last_seen_at,
          is_blocked = excluded.is_blocked,
          updated_at = excluded.updated_at`
      );
      try {
        for (const u of items) {
          await stmt.executeAsync([
            u.id,
            u.name,
            u.username ?? null,
            u.displayUsername,
            u.image ?? null,
            u.age ?? null,
            u.bio ?? null,
            u.role,
            u.lastSeenAt ?? null,
            u.isBlocked ? 1 : 0,
            now,
          ]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async getUsers() {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      id: string;
      name: string;
      username: string | null;
      display_username: string;
      image: string | null;
      age: number | null;
      bio: string | null;
      role: string;
      last_seen_at: string | null;
      is_blocked: number;
    }>('SELECT * FROM users_cache ORDER BY name ASC');
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      username: r.username,
      displayUsername: r.display_username,
      image: r.image,
      age: r.age,
      bio: r.bio,
      role: (r.role === 'admin' ? 'admin' : 'user') as 'admin' | 'user',
      lastSeenAt: r.last_seen_at,
      isBlocked: r.is_blocked === 1,
    }));
  },

  async upsertConversations(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const stmt = await db.prepareAsync(
        `INSERT INTO conversations (
          id, kind, title, description, avatar, invite_code, disappearing_seconds,
          permissions_json, created_by_id, my_role, pinned, archived, muted_until,
          last_read_seq, unread_count, draft, members_json, last_message_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          kind = excluded.kind,
          title = excluded.title,
          description = excluded.description,
          avatar = excluded.avatar,
          invite_code = excluded.invite_code,
          disappearing_seconds = excluded.disappearing_seconds,
          permissions_json = excluded.permissions_json,
          my_role = excluded.my_role,
          pinned = excluded.pinned,
          archived = excluded.archived,
          muted_until = excluded.muted_until,
          last_read_seq = excluded.last_read_seq,
          unread_count = excluded.unread_count,
          members_json = excluded.members_json,
          last_message_json = excluded.last_message_json,
          updated_at = excluded.updated_at`
      );
      try {
        for (const c of items) {
          await stmt.executeAsync([
            c.id,
            c.kind,
            c.title,
            c.description,
            c.avatar,
            c.inviteCode,
            c.disappearingSeconds,
            c.permissionsJson,
            c.createdById,
            c.myRole,
            c.pinned ? 1 : 0,
            c.archived ? 1 : 0,
            c.mutedUntil,
            c.lastReadSeq,
            c.unreadCount,
            c.draft ?? '',
            JSON.stringify(c.members ?? []),
            c.lastMessage ? JSON.stringify(c.lastMessage) : null,
            c.createdAt,
            c.updatedAt,
          ]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async listConversations() {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      id: string;
      kind: string;
      title: string | null;
      description: string | null;
      avatar: string | null;
      invite_code: string | null;
      disappearing_seconds: number | null;
      permissions_json: string | null;
      created_by_id: string | null;
      my_role: string;
      pinned: number;
      archived: number;
      muted_until: string | null;
      last_read_seq: string;
      unread_count: number;
      draft: string;
      members_json: string;
      last_message_json: string | null;
      created_at: string;
      updated_at: string;
    }>('SELECT * FROM conversations ORDER BY pinned DESC, updated_at DESC');

    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as Conversation['kind'],
      title: r.title,
      description: r.description,
      avatar: r.avatar,
      inviteCode: r.invite_code,
      disappearingSeconds: r.disappearing_seconds,
      permissionsJson: r.permissions_json,
      createdById: r.created_by_id,
      myRole: (r.my_role === 'admin' ? 'admin' : 'member') as 'admin' | 'member',
      pinned: r.pinned === 1,
      archived: r.archived === 1,
      mutedUntil: r.muted_until,
      lastReadSeq: r.last_read_seq,
      unreadCount: r.unread_count,
      draft: r.draft,
      members: safeParse(r.members_json, []),
      lastMessage: safeParse(r.last_message_json, null),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  },

  async updateDraft(conversationId, draft) {
    await runSerializedWrite(async (db) => {
      await db.runAsync('UPDATE conversations SET draft = ? WHERE id = ?', draft, conversationId);
    });
  },

  async upsertMembers(conversationId, items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const stmt = await db.prepareAsync(
        `INSERT INTO members (conversation_id, user_id, role, joined_at, history_visible_from_seq)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, user_id) DO UPDATE SET
           role = excluded.role,
           history_visible_from_seq = excluded.history_visible_from_seq`
      );
      try {
        for (const m of items) {
          await stmt.executeAsync([
            conversationId,
            m.userId,
            m.role,
            m.joinedAt,
            m.historyVisibleFromSeq ?? '0',
          ]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async listMembers(conversationId) {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      conversation_id: string;
      user_id: string;
      role: string;
      joined_at: string;
      history_visible_from_seq: string;
    }>('SELECT * FROM members WHERE conversation_id = ? ORDER BY joined_at ASC', conversationId);
    return rows.map((r) => ({
      conversationId: r.conversation_id,
      userId: r.user_id,
      role: (r.role === 'admin' ? 'admin' : 'member') as 'admin' | 'member',
      joinedAt: r.joined_at,
      historyVisibleFromSeq: r.history_visible_from_seq,
    }));
  },

  async upsertMessages(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const stmt = await db.prepareAsync(UPSERT_MESSAGE_SQL);
      try {
        for (const m of items) {
          await stmt.executeAsync(messageToParams(m));
          await syncFtsForMessage(db, m);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async getMessages(conversationId, limit = 100) {
    const db = await getDb();
    const rows = await db.getAllAsync<MessageRow>(
      `SELECT * FROM messages
       WHERE conversation_id = ? AND deleted_for_me = 0
         AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY
         CASE WHEN seq_num = 0 AND status IN ('pending', 'failed') THEN 1 ELSE 0 END DESC,
         seq_num DESC,
         created_at DESC
       LIMIT ?`,
      conversationId,
      new Date().toISOString(),
      limit
    );
    return rows.reverse().map(rowToMessage);
  },

  async getMessagesPage(conversationId, options = {}) {
    const db = await getDb();
    const limit = Math.max(1, Math.min(200, options.limit ?? 40));
    const fetchLimit = limit + 1;
    const nowIso = new Date().toISOString();
    const beforeCreatedAt = options.beforeCreatedAt;
    const beforeSeqNum = parseSeqNum(options.beforeSeq);

    let rows: MessageRow[];
    if (beforeSeqNum > 0) {
      rows = await db.getAllAsync<MessageRow>(
        `SELECT * FROM messages
         WHERE conversation_id = ? AND deleted_for_me = 0
           AND (expires_at IS NULL OR expires_at > ?)
           AND seq_num > 0
           AND (seq_num < ? OR (seq_num = ? AND created_at < ?))
         ORDER BY seq_num DESC, created_at DESC
         LIMIT ?`,
        conversationId,
        nowIso,
        beforeSeqNum,
        beforeSeqNum,
        beforeCreatedAt ?? '9999-12-31T23:59:59.999Z',
        fetchLimit
      );
    } else if (beforeCreatedAt) {
      rows = await db.getAllAsync<MessageRow>(
        `SELECT * FROM messages
         WHERE conversation_id = ? AND deleted_for_me = 0
           AND (expires_at IS NULL OR expires_at > ?)
           AND ((seq_num = 0 AND created_at < ?) OR seq_num > 0)
         ORDER BY
           CASE WHEN seq_num = 0 AND status IN ('pending', 'failed') THEN 1 ELSE 0 END DESC,
           seq_num DESC,
           created_at DESC
         LIMIT ?`,
        conversationId,
        nowIso,
        beforeCreatedAt,
        fetchLimit
      );
    } else {
      rows = await db.getAllAsync<MessageRow>(
        `SELECT * FROM messages
         WHERE conversation_id = ? AND deleted_for_me = 0
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY
           CASE WHEN seq_num = 0 AND status IN ('pending', 'failed') THEN 1 ELSE 0 END DESC,
           seq_num DESC,
           created_at DESC
         LIMIT ?`,
        conversationId,
        nowIso,
        fetchLimit
      );
    }

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    return {
      messages: sliced.map(rowToMessage),
      hasMore,
    };
  },

  async markMessageStarred(messageId, starred) {
    await runSerializedWrite(async (db) => {
      await db.runAsync('UPDATE messages SET starred = ? WHERE id = ?', starred ? 1 : 0, messageId);
    });
  },

  async markMessageDeletedForMe(messageId) {
    await runSerializedTransaction(async (db) => {
      await db.runAsync('UPDATE messages SET deleted_for_me = 1 WHERE id = ?', messageId);
      if (ftsAvailable) {
        try {
          await db.runAsync('DELETE FROM messages_fts WHERE message_id = ?', messageId);
        } catch {
          // Ignore FTS cleanup error.
        }
      }
    });
  },

  async markMessagesDeletedForMe(messageIds) {
    if (messageIds.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const stmt = await db.prepareAsync('UPDATE messages SET deleted_for_me = 1 WHERE id = ?');
      try {
        for (const messageId of messageIds) {
          await stmt.executeAsync([messageId]);
          if (ftsAvailable) {
            try {
              await db.runAsync('DELETE FROM messages_fts WHERE message_id = ?', messageId);
            } catch {
              // Ignore FTS cleanup error.
            }
          }
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async markMessageViewed(messageId) {
    await runSerializedWrite(async (db) => {
      await db.runAsync(
        'UPDATE messages SET viewed_at = ? WHERE id = ?',
        new Date().toISOString(),
        messageId
      );
    });
  },

  async searchMessages(query, starredOnly = false) {
    const db = await getDb();
    const ftsQuery = ftsAvailable ? buildFtsQuery(query) : null;
    if (ftsQuery) {
      try {
        const rows = starredOnly
          ? await db.getAllAsync<MessageRow>(
              `SELECT m.* FROM messages_fts f
               JOIN messages m ON m.id = f.message_id
               WHERE f.messages_fts MATCH ? AND m.starred = 1 AND m.deleted_for_me = 0
               ORDER BY m.created_at DESC LIMIT 80`,
              ftsQuery
            )
          : await db.getAllAsync<MessageRow>(
              `SELECT m.* FROM messages_fts f
               JOIN messages m ON m.id = f.message_id
               WHERE f.messages_fts MATCH ? AND m.deleted_for_me = 0 AND m.deleted_for_everyone_at IS NULL
               ORDER BY m.created_at DESC LIMIT 80`,
              ftsQuery
            );
        return rows.map(rowToMessage);
      } catch {
        // Fall back to LIKE below.
      }
    }

    const q = `%${query.trim()}%`;
    if (starredOnly) {
      const rows = await db.getAllAsync<MessageRow>(
        `SELECT * FROM messages WHERE starred = 1 AND deleted_for_me = 0 AND body LIKE ? ORDER BY created_at DESC LIMIT 80`,
        q
      );
      return rows.map(rowToMessage);
    }
    const rows = await db.getAllAsync<MessageRow>(
      `SELECT * FROM messages WHERE deleted_for_me = 0 AND deleted_for_everyone_at IS NULL AND body LIKE ? ORDER BY created_at DESC LIMIT 80`,
      q
    );
    return rows.map(rowToMessage);
  },

  async enqueueOutbox(messageId, conversationId, payloadJson) {
    await runSerializedWrite(async (db) => {
      await db.runAsync(
        `INSERT INTO outbox (message_id, conversation_id, payload_json, attempts, created_at)
         VALUES (?, ?, ?, 0, ?)
         ON CONFLICT(message_id) DO UPDATE SET attempts = attempts + 1, payload_json = excluded.payload_json`,
        messageId,
        conversationId,
        payloadJson,
        Date.now()
      );
    });
  },

  async removeOutbox(messageId) {
    await runSerializedWrite(async (db) => {
      await db.runAsync('DELETE FROM outbox WHERE message_id = ?', messageId);
    });
  },

  async listOutbox() {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      message_id: string;
      conversation_id: string;
      payload_json: string;
      attempts: number;
    }>('SELECT message_id, conversation_id, payload_json, attempts FROM outbox ORDER BY created_at ASC');
    return rows.map((r) => ({
      messageId: r.message_id,
      conversationId: r.conversation_id,
      payloadJson: r.payload_json,
      attempts: r.attempts,
    }));
  },

  async enqueueMessageWithOutbox(message, payloadJson) {
    await runSerializedTransaction(async (db) => {
      await db.runAsync(UPSERT_MESSAGE_SQL, ...messageToParams(message));
      await syncFtsForMessage(db, message);
      await db.runAsync(
        `INSERT INTO outbox (message_id, conversation_id, payload_json, attempts, created_at)
         VALUES (?, ?, ?, 0, ?)
         ON CONFLICT(message_id) DO UPDATE SET attempts = attempts + 1, payload_json = excluded.payload_json`,
        message.id,
        message.conversationId,
        payloadJson,
        Date.now()
      );
    });
  },

  async enqueueMessageWithJob(message, job) {
    await runSerializedTransaction(async (db) => {
      await db.runAsync(UPSERT_MESSAGE_SQL, ...messageToParams(message));
      await syncFtsForMessage(db, message);
      await db.runAsync(UPSERT_JOB_SQL, ...jobToParams(job));
    });
  },

  async upsertReceipts(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const stmt = await db.prepareAsync(
        `INSERT INTO receipts (message_id, user_id, delivered_at, read_at, played_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(message_id, user_id) DO UPDATE SET
           delivered_at = COALESCE(receipts.delivered_at, excluded.delivered_at),
           read_at = COALESCE(receipts.read_at, excluded.read_at),
           played_at = COALESCE(receipts.played_at, excluded.played_at)`
      );
      try {
        for (const r of items) {
          await stmt.executeAsync([
            r.messageId,
            r.userId,
            r.deliveredAt ?? null,
            r.readAt ?? null,
            r.playedAt ?? null,
          ]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async listReceipts(messageId) {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      message_id: string;
      user_id: string;
      delivered_at: string | null;
      read_at: string | null;
      played_at: string | null;
    }>('SELECT * FROM receipts WHERE message_id = ?', messageId);
    return rows.map((r) => ({
      messageId: r.message_id,
      userId: r.user_id,
      deliveredAt: r.delivered_at,
      readAt: r.read_at,
      playedAt: r.played_at,
    }));
  },

  async getAggregateMessageStatus(messageId, expectedRecipientIds, options = {}) {
    const receipts = await this.listReceipts(messageId);
    const byUser = new Map<string, MessageReceiptRecord>(receipts.map((r) => [r.userId, r]));
    const targets = expectedRecipientIds.filter(Boolean);
    if (targets.length === 0) {
      const values = [...byUser.values()];
      if (values.length === 0) return 'sent';
      if (options.isVoiceOrAudio && values.every((r) => r.playedAt)) return 'played';
      if (values.every((r) => r.readAt)) return 'read';
      if (values.every((r) => r.deliveredAt || r.readAt || r.playedAt)) return 'delivered';
      return 'sent';
    }
    const matched = targets.map((uid) => byUser.get(uid));
    if (options.isVoiceOrAudio && matched.every((r) => r?.playedAt)) return 'played';
    if (matched.every((r) => r?.readAt || r?.playedAt)) return 'read';
    if (matched.every((r) => r?.deliveredAt || r?.readAt || r?.playedAt)) return 'delivered';
    return 'sent';
  },

  async upsertReactions(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const stmt = await db.prepareAsync(
        `INSERT INTO reactions (message_id, user_id, emoji, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id, user_id) DO UPDATE SET
           emoji = excluded.emoji,
           updated_at = excluded.updated_at`
      );
      try {
        for (const r of items) {
          await stmt.executeAsync([r.messageId, r.userId, r.emoji, r.updatedAt]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async deleteReaction(messageId, userId) {
    await runSerializedWrite(async (db) => {
      await db.runAsync(
        'DELETE FROM reactions WHERE message_id = ? AND user_id = ?',
        messageId,
        userId
      );
    });
  },

  async listReactions(messageId) {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      message_id: string;
      user_id: string;
      emoji: string;
      updated_at: number;
    }>('SELECT * FROM reactions WHERE message_id = ?', messageId);
    return rows.map((r) => ({
      messageId: r.message_id,
      userId: r.user_id,
      emoji: r.emoji,
      updatedAt: r.updated_at,
    }));
  },

  async upsertAttachment(item) {
    await runSerializedWrite(async (db) => {
      await db.runAsync(
        `INSERT INTO attachments (
          id, message_id, conversation_id, remote_file_id, upload_id, local_uri, thumbnail_uri,
          mime_type, file_name, size_bytes, sha256, download_state, upload_state, ref_count, expires_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          message_id = COALESCE(excluded.message_id, attachments.message_id),
          remote_file_id = COALESCE(excluded.remote_file_id, attachments.remote_file_id),
          upload_id = COALESCE(excluded.upload_id, attachments.upload_id),
          local_uri = COALESCE(excluded.local_uri, attachments.local_uri),
          thumbnail_uri = COALESCE(excluded.thumbnail_uri, attachments.thumbnail_uri),
          sha256 = COALESCE(excluded.sha256, attachments.sha256),
          download_state = excluded.download_state,
          upload_state = excluded.upload_state,
          ref_count = excluded.ref_count,
          expires_at = COALESCE(excluded.expires_at, attachments.expires_at),
          updated_at = excluded.updated_at`,
        item.id,
        item.messageId,
        item.conversationId,
        item.remoteFileId,
        item.uploadId,
        item.localUri,
        item.thumbnailUri,
        item.mimeType,
        item.fileName,
        item.sizeBytes,
        item.sha256,
        item.downloadState,
        item.uploadState,
        item.refCount,
        item.expiresAt,
        item.updatedAt
      );
    });
  },

  async getAttachment(id) {
    const db = await getDb();
    const r = await db.getFirstAsync<{
      id: string;
      message_id: string | null;
      conversation_id: string;
      remote_file_id: string | null;
      upload_id: string | null;
      local_uri: string | null;
      thumbnail_uri: string | null;
      mime_type: string;
      file_name: string;
      size_bytes: number;
      sha256: string | null;
      download_state: string;
      upload_state: string;
      ref_count: number;
      expires_at: string | null;
      updated_at: number;
    }>('SELECT * FROM attachments WHERE id = ?', id);
    if (!r) return null;
    return {
      id: r.id,
      messageId: r.message_id,
      conversationId: r.conversation_id,
      remoteFileId: r.remote_file_id,
      uploadId: r.upload_id,
      localUri: r.local_uri,
      thumbnailUri: r.thumbnail_uri,
      mimeType: r.mime_type,
      fileName: r.file_name,
      sizeBytes: r.size_bytes,
      sha256: r.sha256,
      downloadState: r.download_state as AttachmentRecord['downloadState'],
      uploadState: r.upload_state as AttachmentRecord['uploadState'],
      refCount: r.ref_count,
      expiresAt: r.expires_at,
      updatedAt: r.updated_at,
    };
  },

  async listAttachmentsByMessage(messageId) {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      id: string;
      message_id: string | null;
      conversation_id: string;
      remote_file_id: string | null;
      upload_id: string | null;
      local_uri: string | null;
      thumbnail_uri: string | null;
      mime_type: string;
      file_name: string;
      size_bytes: number;
      sha256: string | null;
      download_state: string;
      upload_state: string;
      ref_count: number;
      expires_at: string | null;
      updated_at: number;
    }>('SELECT * FROM attachments WHERE message_id = ?', messageId);
    return rows.map((r) => ({
      id: r.id,
      messageId: r.message_id,
      conversationId: r.conversation_id,
      remoteFileId: r.remote_file_id,
      uploadId: r.upload_id,
      localUri: r.local_uri,
      thumbnailUri: r.thumbnail_uri,
      mimeType: r.mime_type,
      fileName: r.file_name,
      sizeBytes: r.size_bytes,
      sha256: r.sha256,
      downloadState: r.download_state as AttachmentRecord['downloadState'],
      uploadState: r.upload_state as AttachmentRecord['uploadState'],
      refCount: r.ref_count,
      expiresAt: r.expires_at,
      updatedAt: r.updated_at,
    }));
  },

  async deleteAttachmentRecord(id) {
    await runSerializedWrite(async (db) => {
      await db.runAsync('DELETE FROM attachments WHERE id = ?', id);
    });
  },

  async applyEventInTx(event, messageToUpsert = null) {
    return runSerializedTransaction(async (db) => {
      const insertRes = await db.runAsync(
        `INSERT OR IGNORE INTO message_events (
          event_id, event_seq, conversation_id, message_id, kind, payload_json, applied_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        event.eventId,
        parseSeqNum(event.eventSeq),
        event.conversationId,
        event.messageId,
        event.kind,
        event.payloadJson,
        event.appliedAt || Date.now()
      );
      if (insertRes.changes === 0) {
        const cur = await db.getFirstAsync<{ cursor_seq: string }>(
          'SELECT cursor_seq FROM sync_state WHERE id = ?',
          'default'
        );
        return { applied: false, cursorSeq: cur?.cursor_seq ?? '0' };
      }
      if (messageToUpsert) {
        await db.runAsync(UPSERT_MESSAGE_SQL, ...messageToParams(messageToUpsert));
        await syncFtsForMessage(db, messageToUpsert);
      }
      const cursorSeq = await advanceCursorMonotonicInTx(db, event.eventSeq);
      return { applied: true, cursorSeq };
    });
  },

  async listAppliedEventIds(limit = 200) {
    const db = await getDb();
    const rows = await db.getAllAsync<{ event_id: string }>(
      'SELECT event_id FROM message_events ORDER BY applied_at DESC LIMIT ?',
      limit
    );
    return rows.map((r) => r.event_id);
  },

  async enqueueJob(job) {
    await runSerializedWrite(async (db) => {
      await db.runAsync(UPSERT_JOB_SQL, ...jobToParams(job));
    });
  },

  async insertJob(job) {
    await this.enqueueJob(job);
  },

  async getJob(id) {
    const db = await getDb();
    const row = await db.getFirstAsync<JobRow>('SELECT * FROM jobs WHERE id = ?', id);
    return row ? rowToJob(row) : null;
  },

  async findActiveByIdempotencyKey(key) {
    if (!key) return null;
    const db = await getDb();
    const row = await db.getFirstAsync<JobRow>(
      `SELECT * FROM jobs
       WHERE idempotency_key = ? AND state IN ('queued', 'running', 'retry')
       ORDER BY created_at DESC LIMIT 1`,
      key
    );
    return row ? rowToJob(row) : null;
  },

  async listAllJobs() {
    const db = await getDb();
    const rows = await db.getAllAsync<JobRow>('SELECT * FROM jobs ORDER BY created_at ASC');
    return rows.map(rowToJob);
  },

  async listJobs(filter: JobQueryFilter = {}) {
    const db = await getDb();
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter.states && filter.states.length > 0) {
      clauses.push(`state IN (${filter.states.map(() => '?').join(', ')})`);
      params.push(...filter.states);
    }
    if (filter.types && filter.types.length > 0) {
      clauses.push(`type IN (${filter.types.map(() => '?').join(', ')})`);
      params.push(...filter.types);
    }
    if (filter.conversationId) {
      clauses.push('conversation_id = ?');
      params.push(filter.conversationId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limitSql = filter.limit ? `LIMIT ${Math.max(1, Math.trunc(filter.limit))}` : '';
    const rows = await db.getAllAsync<JobRow>(
      `SELECT * FROM jobs ${where} ORDER BY next_attempt_at ASC, created_at ASC ${limitSql}`,
      ...params
    );
    return rows.map(rowToJob);
  },

  async claimDueJobs(owner, limit, leaseMs, nowMs = Date.now()) {
    const safeLimit = Math.max(1, Math.trunc(limit));
    return runSerializedTransaction(async (db) => {
      const due = await db.getAllAsync<JobRow>(
        `SELECT * FROM jobs
         WHERE (state IN ('queued', 'retry') AND next_attempt_at <= ?)
            OR (state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
         ORDER BY next_attempt_at ASC, created_at ASC
         LIMIT ?`,
        nowMs,
        nowMs,
        safeLimit
      );
      if (due.length === 0) return [];
      const leaseUntil = nowMs + leaseMs;
      const stmt = await db.prepareAsync(
        `UPDATE jobs
         SET state = 'running', lease_owner = ?, lease_expires_at = ?, updated_at = ?
         WHERE id = ?`
      );
      try {
        for (const row of due) {
          await stmt.executeAsync([owner, leaseUntil, nowMs, row.id]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
      return due.map((r) => ({
        ...rowToJob(r),
        state: 'running' as JobState,
        leaseOwner: owner,
        leaseExpiresAt: leaseUntil,
        updatedAt: nowMs,
      }));
    });
  },

  async updateJob(id, patch) {
    return runSerializedTransaction(async (db) => {
      const existing = await db.getFirstAsync<JobRow>('SELECT * FROM jobs WHERE id = ?', id);
      if (!existing) return null;
      const current = rowToJob(existing);
      const next: PersistedJobRecord = {
        ...current,
        ...patch,
        id: current.id,
        updatedAt: patch.updatedAt ?? Date.now(),
      };
      await db.runAsync(UPSERT_JOB_SQL, ...jobToParams(next));
      return next;
    });
  },

  async recoverExpiredLeases(nowMs = Date.now()) {
    return runSerializedWrite(async (db) => {
      const res = await db.runAsync(
        `UPDATE jobs
         SET state = 'retry', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE state = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        nowMs,
        nowMs
      );
      return res.changes;
    });
  },

  async countActiveJobs() {
    const db = await getDb();
    const row = await db.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) as n FROM jobs WHERE state IN ('queued', 'running', 'retry')`
    );
    return row?.n ?? 0;
  },

  async pruneDoneJobs(olderThanMs = Date.now() - 7 * 24 * 60 * 60 * 1000) {
    return runSerializedWrite(async (db) => {
      const res = await db.runAsync(
        `DELETE FROM jobs WHERE state IN ('done', 'cancelled') AND updated_at < ?`,
        olderThanMs
      );
      return res.changes;
    });
  },

  async upsertStatuses(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const stmt = await db.prepareAsync(
        `INSERT INTO status_updates (
          id, author_id, author_json, kind, text, bg_color, media_uri, audience, viewed, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET text = excluded.text, bg_color = excluded.bg_color, author_json = excluded.author_json`
      );
      try {
        for (const s of items) {
          await stmt.executeAsync([
            s.id,
            s.authorId,
            s.author ? JSON.stringify(s.author) : null,
            s.kind,
            s.text,
            s.bgColor,
            s.mediaUri ?? null,
            s.audience,
            s.viewed ? 1 : 0,
            s.expiresAt,
            s.createdAt,
          ]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async listStatuses() {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      id: string;
      author_id: string;
      author_json: string | null;
      kind: string;
      text: string;
      bg_color: string;
      media_uri: string | null;
      audience: string;
      viewed: number;
      expires_at: string;
      created_at: string;
    }>('SELECT * FROM status_updates WHERE expires_at > ? ORDER BY created_at DESC', new Date().toISOString());
    return rows.map((r) => ({
      id: r.id,
      authorId: r.author_id,
      author: safeParse(r.author_json, undefined),
      kind: r.kind as StatusItem['kind'],
      text: r.text,
      bgColor: r.bg_color,
      mediaUri: r.media_uri,
      audience: r.audience as StatusItem['audience'],
      viewed: r.viewed === 1,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    }));
  },

  async markStatusViewed(statusId) {
    await runSerializedWrite(async (db) => {
      await db.runAsync('UPDATE status_updates SET viewed = 1 WHERE id = ?', statusId);
    });
  },

  async upsertCalls(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      const stmt = await db.prepareAsync(
        `INSERT INTO call_logs (
          id, conversation_id, caller_id, callee_id, direction, peer_json, kind, status, duration_sec, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status = excluded.status, duration_sec = excluded.duration_sec, ended_at = excluded.ended_at`
      );
      try {
        for (const c of items) {
          await stmt.executeAsync([
            c.id,
            c.conversationId,
            c.callerId,
            c.calleeId,
            c.direction,
            c.peer ? JSON.stringify(c.peer) : null,
            c.kind,
            c.status,
            c.durationSec,
            c.startedAt,
            c.endedAt,
          ]);
        }
      } finally {
        await stmt.finalizeAsync();
      }
    });
  },

  async listCalls() {
    const db = await getDb();
    const rows = await db.getAllAsync<{
      id: string;
      conversation_id: string | null;
      caller_id: string;
      callee_id: string;
      direction: string;
      peer_json: string | null;
      kind: string;
      status: string;
      duration_sec: number;
      started_at: string;
      ended_at: string | null;
    }>('SELECT * FROM call_logs ORDER BY started_at DESC LIMIT 100');
    return rows.map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      callerId: r.caller_id,
      calleeId: r.callee_id,
      direction: r.direction as CallItem['direction'],
      peer: safeParse(r.peer_json, undefined),
      kind: r.kind as CallItem['kind'],
      status: r.status as CallItem['status'],
      durationSec: r.duration_sec,
      startedAt: r.started_at,
      endedAt: r.ended_at,
    }));
  },

  async purgeExpiredDisappearingMessages(nowIso = new Date().toISOString()) {
    return runSerializedTransaction(async (db) => {
      const expired = await db.getAllAsync<{ id: string }>(
        'SELECT id FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ?',
        nowIso
      );
      if (expired.length === 0) return 0;
      const delMsg = await db.prepareAsync('DELETE FROM messages WHERE id = ?');
      const delRxn = await db.prepareAsync('DELETE FROM reactions WHERE message_id = ?');
      const delRec = await db.prepareAsync('DELETE FROM receipts WHERE message_id = ?');
      try {
        for (const row of expired) {
          await delMsg.executeAsync([row.id]);
          await delRxn.executeAsync([row.id]);
          await delRec.executeAsync([row.id]);
          if (ftsAvailable) {
            try {
              await db.runAsync('DELETE FROM messages_fts WHERE message_id = ?', row.id);
            } catch {
              // Ignore FTS cleanup error.
            }
          }
        }
      } finally {
        await delMsg.finalizeAsync();
        await delRxn.finalizeAsync();
        await delRec.finalizeAsync();
      }
      return expired.length;
    });
  },

  async estimateStats() {
    const db = await getDb();
    const m = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) as n FROM messages');
    const c = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) as n FROM conversations');
    const o = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) as n FROM outbox');
    return { messages: m?.n ?? 0, conversations: c?.n ?? 0, outbox: o?.n ?? 0 };
  },

  async resetAllForLogout(options = {}) {
    await runSerializedTransaction(async (db) => {
      await db.execAsync(`
        DELETE FROM messages;
        DELETE FROM conversations;
        DELETE FROM members;
        DELETE FROM message_events;
        DELETE FROM receipts;
        DELETE FROM reactions;
        DELETE FROM attachments;
        DELETE FROM outbox;
        DELETE FROM jobs;
        DELETE FROM status_updates;
        DELETE FROM call_logs;
        DELETE FROM users_cache;
        DELETE FROM sync_state;
      `);
      if (options.includeSettings) {
        await db.execAsync('DELETE FROM kv_settings;');
      }
      if (ftsAvailable) {
        try {
          await db.execAsync('DELETE FROM messages_fts;');
        } catch {
          // Ignore FTS cleanup error.
        }
      }
    });
  },

  async clearAllData() {
    await this.resetAllForLogout({ includeSettings: false });
  },
};
