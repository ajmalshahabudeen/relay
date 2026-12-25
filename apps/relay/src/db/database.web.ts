import type { CallItem, ChatMessage, Conversation, StatusItem } from '@/types/relay';
import type { RelayDatabaseAdapter } from './schema';

const STORE_KEY = 'relay.local.db.v1';

type WebStoreState = {
  settings: Record<string, string>;
  cursorSeq: string;
  conversations: Record<string, Conversation>;
  messages: Record<string, ChatMessage>;
  outbox: Record<string, { messageId: string; conversationId: string; payloadJson: string; attempts: number }>;
  statuses: Record<string, StatusItem>;
  calls: Record<string, CallItem>;
};

const EMPTY_STATE: WebStoreState = {
  settings: {},
  cursorSeq: '0',
  conversations: {},
  messages: {},
  outbox: {},
  statuses: {},
  calls: {},
};

let cached: WebStoreState | null = null;

function readState(): WebStoreState {
  if (cached) return cached;
  try {
    const raw = globalThis.localStorage?.getItem(STORE_KEY);
    if (raw) {
      cached = { ...EMPTY_STATE, ...(JSON.parse(raw) as Partial<WebStoreState>) };
      return cached;
    }
  } catch {
    // Fallback to in-memory store.
  }
  cached = { ...EMPTY_STATE };
  return cached;
}

function writeState(state: WebStoreState): void {
  cached = state;
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors.
  }
}

export const relayDb: RelayDatabaseAdapter = {
  async getSetting(key) {
    return readState().settings[key] ?? null;
  },
  async setSetting(key, value) {
    const s = readState();
    s.settings[key] = value;
    writeState(s);
  },
  async getSyncCursor() {
    return readState().cursorSeq || '0';
  },
  async setSyncCursor(cursorSeq) {
    const s = readState();
    s.cursorSeq = cursorSeq;
    writeState(s);
  },
  async upsertConversations(items) {
    const s = readState();
    for (const c of items) {
      const existing = s.conversations[c.id];
      s.conversations[c.id] = {
        ...c,
        draft: existing?.draft ?? c.draft ?? '',
      };
    }
    writeState(s);
  },
  async listConversations() {
    const list = Object.values(readState().conversations);
    return list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  },
  async updateDraft(conversationId, draft) {
    const s = readState();
    if (s.conversations[conversationId]) {
      s.conversations[conversationId].draft = draft;
      writeState(s);
    }
  },
  async upsertMessages(items) {
    const s = readState();
    for (const m of items) {
      const prev = s.messages[m.id];
      s.messages[m.id] = {
        ...m,
        starred: m.starred ?? prev?.starred ?? false,
        deletedForMe: m.deletedForMe ?? prev?.deletedForMe ?? false,
        viewedAt: m.viewedAt ?? prev?.viewedAt ?? null,
      };
    }
    writeState(s);
  },
  async getMessages(conversationId, limit = 100) {
    const now = new Date().toISOString();
    return Object.values(readState().messages)
      .filter(
        (m) =>
          m.conversationId === conversationId &&
          !m.deletedForMe &&
          (!m.expiresAt || m.expiresAt > now)
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-limit);
  },
  async getMessagesPage(conversationId, options = {}) {
    const now = new Date().toISOString();
    const limit = Math.max(1, Math.min(200, options.limit ?? 40));
    const beforeMs = options.beforeCreatedAt
      ? new Date(options.beforeCreatedAt).getTime()
      : null;
    let beforeSeq = BigInt(0);
    if (options.beforeSeq) {
      try {
        beforeSeq = BigInt(options.beforeSeq);
      } catch {
        beforeSeq = BigInt(0);
      }
    }

    const sorted = Object.values(readState().messages)
      .filter((m) => {
        if (m.conversationId !== conversationId) return false;
        if (m.deletedForMe) return false;
        if (m.expiresAt && m.expiresAt <= now) return false;
        if (beforeMs !== null) {
          const msgMs = new Date(m.createdAt).getTime();
          if (msgMs > beforeMs) return false;
          if (msgMs === beforeMs) {
            let msgSeq = BigInt(0);
            try {
              msgSeq = BigInt(m.seq || '0');
            } catch {
              msgSeq = BigInt(0);
            }
            if (msgSeq >= beforeSeq) return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        if (diff !== 0) return diff;
        try {
          const sb = BigInt(b.seq || '0');
          const sa = BigInt(a.seq || '0');
          return sb > sa ? 1 : sb < sa ? -1 : 0;
        } catch {
          return 0;
        }
      });

    const hasMore = sorted.length > limit;
    return {
      messages: hasMore ? sorted.slice(0, limit) : sorted,
      hasMore,
    };
  },
  async markMessageStarred(messageId, starred) {
    const s = readState();
    if (s.messages[messageId]) {
      s.messages[messageId].starred = starred;
      writeState(s);
    }
  },
  async markMessageDeletedForMe(messageId) {
    const s = readState();
    if (s.messages[messageId]) {
      s.messages[messageId].deletedForMe = true;
      writeState(s);
    }
  },
  async markMessagesDeletedForMe(messageIds) {
    if (messageIds.length === 0) return;
    const s = readState();
    for (const messageId of messageIds) {
      if (s.messages[messageId]) {
        s.messages[messageId].deletedForMe = true;
      }
    }
    writeState(s);
  },
  async markMessageViewed(messageId) {
    const s = readState();
    if (s.messages[messageId]) {
      s.messages[messageId].viewedAt = new Date().toISOString();
      writeState(s);
    }
  },
  async searchMessages(query, starredOnly = false) {
    const needle = query.trim().toLowerCase();
    return Object.values(readState().messages)
      .filter((m) => {
        if (m.deletedForMe) return false;
        if (starredOnly && !m.starred) return false;
        if (!starredOnly && m.deletedForEveryoneAt) return false;
        if (!needle) return true;
        return m.body.toLowerCase().includes(needle);
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 80);
  },
  async enqueueOutbox(messageId, conversationId, payloadJson) {
    const s = readState();
    const prev = s.outbox[messageId];
    s.outbox[messageId] = {
      messageId,
      conversationId,
      payloadJson,
      attempts: (prev?.attempts ?? 0) + 1,
    };
    writeState(s);
  },
  async removeOutbox(messageId) {
    const s = readState();
    delete s.outbox[messageId];
    writeState(s);
  },
  async listOutbox() {
    return Object.values(readState().outbox);
  },
  async upsertStatuses(items) {
    const s = readState();
    for (const item of items) {
      const prev = s.statuses[item.id];
      s.statuses[item.id] = { ...item, viewed: item.viewed ?? prev?.viewed ?? false };
    }
    writeState(s);
  },
  async listStatuses() {
    const now = new Date().toISOString();
    return Object.values(readState().statuses)
      .filter((st) => st.expiresAt > now)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  async markStatusViewed(statusId) {
    const s = readState();
    if (s.statuses[statusId]) {
      s.statuses[statusId].viewed = true;
      writeState(s);
    }
  },
  async upsertCalls(items) {
    const s = readState();
    for (const c of items) {
      s.calls[c.id] = c;
    }
    writeState(s);
  },
  async listCalls() {
    return Object.values(readState().calls)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 100);
  },
  async estimateStats() {
    const s = readState();
    return {
      messages: Object.keys(s.messages).length,
      conversations: Object.keys(s.conversations).length,
      outbox: Object.keys(s.outbox).length,
    };
  },
  async clearAllData() {
    const s = readState();
    writeState({
      settings: s.settings,
      cursorSeq: '0',
      conversations: {},
      messages: {},
      outbox: {},
      statuses: {},
      calls: {},
    });
  },
};
