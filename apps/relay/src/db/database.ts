import * as SQLite from 'expo-sqlite';

import type { CallItem, ChatMessage, Conversation, StatusItem } from '@/types/relay';
import { CREATE_SCHEMA_V1_SQL, DB_SCHEMA_VERSION, type RelayDatabaseAdapter } from './schema';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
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

async function runSerializedTransaction(
  task: (db: SQLite.SQLiteDatabase) => Promise<void>
): Promise<void> {
  await runSerializedWrite(async (db) => {
    await db.withTransactionAsync(async () => {
      await task(db);
    });
  });
}

async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync('relay.db');
      await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
      const current = version?.user_version ?? 0;
      if (current < DB_SCHEMA_VERSION) {
        await db.withTransactionAsync(async () => {
          await db.execAsync(CREATE_SCHEMA_V1_SQL);
          await db.execAsync(`PRAGMA user_version = ${DB_SCHEMA_VERSION}`);
        });
      }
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

type MessageRow = {
  id: string;
  seq: string;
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
      await db.runAsync(
        `INSERT INTO sync_state (id, cursor_seq, last_sync_at) VALUES ('default', ?, ?)
         ON CONFLICT(id) DO UPDATE SET cursor_seq = excluded.cursor_seq, last_sync_at = excluded.last_sync_at`,
        cursorSeq,
        Date.now()
      );
    });
  },

  async upsertConversations(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      for (const c of items) {
        await db.runAsync(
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
            updated_at = excluded.updated_at`,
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
          c.updatedAt
        );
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

  async upsertMessages(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      for (const m of items) {
        await db.runAsync(
          `INSERT INTO messages (
            id, seq, conversation_id, sender_id, kind, body, reply_to_id, forwarded_from_id,
            attachment_json, poll_json, view_once, viewed_at, pinned, starred, deleted_for_me,
            expires_at, edited_at, deleted_for_everyone_at, status, reactions_json, receipts_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            seq = excluded.seq,
            body = excluded.body,
            attachment_json = excluded.attachment_json,
            poll_json = excluded.poll_json,
            pinned = excluded.pinned,
            expires_at = excluded.expires_at,
            edited_at = excluded.edited_at,
            deleted_for_everyone_at = excluded.deleted_for_everyone_at,
            status = excluded.status,
            reactions_json = excluded.reactions_json,
            receipts_json = excluded.receipts_json`,
          m.id,
          m.seq ?? '0',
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
          m.createdAt
        );
      }
    });
  },

  async getMessages(conversationId, limit = 100) {
    const db = await getDb();
    const rows = await db.getAllAsync<MessageRow>(
      `SELECT * FROM messages
       WHERE conversation_id = ? AND deleted_for_me = 0
         AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at DESC LIMIT ?`,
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

    const rows = beforeCreatedAt
      ? await db.getAllAsync<MessageRow>(
          `SELECT * FROM messages
           WHERE conversation_id = ? AND deleted_for_me = 0
             AND (expires_at IS NULL OR expires_at > ?)
             AND (
               created_at < ?
               OR (created_at = ? AND CAST(seq AS INTEGER) < CAST(? AS INTEGER))
             )
           ORDER BY created_at DESC, CAST(seq AS INTEGER) DESC
           LIMIT ?`,
          conversationId,
          nowIso,
          beforeCreatedAt,
          beforeCreatedAt,
          options.beforeSeq ?? '0',
          fetchLimit
        )
      : await db.getAllAsync<MessageRow>(
          `SELECT * FROM messages
           WHERE conversation_id = ? AND deleted_for_me = 0
             AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY created_at DESC, CAST(seq AS INTEGER) DESC
           LIMIT ?`,
          conversationId,
          nowIso,
          fetchLimit
        );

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
    await runSerializedWrite(async (db) => {
      await db.runAsync('UPDATE messages SET deleted_for_me = 1 WHERE id = ?', messageId);
    });
  },

  async markMessagesDeletedForMe(messageIds) {
    if (messageIds.length === 0) return;
    await runSerializedTransaction(async (db) => {
      for (const messageId of messageIds) {
        await db.runAsync('UPDATE messages SET deleted_for_me = 1 WHERE id = ?', messageId);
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

  async upsertStatuses(items) {
    if (items.length === 0) return;
    await runSerializedTransaction(async (db) => {
      for (const s of items) {
        await db.runAsync(
          `INSERT INTO status_updates (
            id, author_id, author_json, kind, text, bg_color, media_uri, audience, viewed, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET text = excluded.text, bg_color = excluded.bg_color, author_json = excluded.author_json`,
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
          s.createdAt
        );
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
      for (const c of items) {
        await db.runAsync(
          `INSERT INTO call_logs (
            id, conversation_id, caller_id, callee_id, direction, peer_json, kind, status, duration_sec, started_at, ended_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = excluded.status, duration_sec = excluded.duration_sec, ended_at = excluded.ended_at`,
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
          c.endedAt
        );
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

  async estimateStats() {
    const db = await getDb();
    const m = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) as n FROM messages');
    const c = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) as n FROM conversations');
    const o = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) as n FROM outbox');
    return { messages: m?.n ?? 0, conversations: c?.n ?? 0, outbox: o?.n ?? 0 };
  },

  async clearAllData() {
    await runSerializedTransaction(async (db) => {
      await db.execAsync(`
        DELETE FROM messages;
        DELETE FROM conversations;
        DELETE FROM outbox;
        DELETE FROM status_updates;
        DELETE FROM call_logs;
        DELETE FROM users_cache;
        DELETE FROM sync_state;
      `);
    });
  },
};
