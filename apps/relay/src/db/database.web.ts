import type {
  AttachmentRecord,
  CallItem,
  ChatMessage,
  Conversation,
  JobState,
  MemberRecord,
  MessageEventRecord,
  MessageReceiptRecord,
  PersistedJobRecord,
  ReactionRecord,
  RelayUser,
  StatusItem,
} from '@/types/relay';
import {
  compareSeqStrings,
  mergeMessageStatus,
  parseSeqNum,
  type JobQueryFilter,
  type RelayDatabaseAdapter,
} from './schema';

const STORE_KEY = 'relay.local.db.v1';

type WebStoreState = {
  schemaVersion: number;
  settings: Record<string, string>;
  cursorSeq: string;
  users: Record<string, RelayUser>;
  conversations: Record<string, Conversation>;
  members: Record<string, Record<string, MemberRecord>>;
  messages: Record<string, ChatMessage>;
  messageEvents: Record<string, MessageEventRecord>;
  receipts: Record<string, Record<string, MessageReceiptRecord>>;
  reactions: Record<string, Record<string, ReactionRecord>>;
  attachments: Record<string, AttachmentRecord>;
  outbox: Record<string, { messageId: string; conversationId: string; payloadJson: string; attempts: number }>;
  jobs: Record<string, PersistedJobRecord>;
  statuses: Record<string, StatusItem>;
  calls: Record<string, CallItem>;
};

function createEmptyState(): WebStoreState {
  return {
    schemaVersion: 2,
    settings: {},
    cursorSeq: '0',
    users: {},
    conversations: {},
    members: {},
    messages: {},
    messageEvents: {},
    receipts: {},
    reactions: {},
    attachments: {},
    outbox: {},
    jobs: {},
    statuses: {},
    calls: {},
  };
}

let cached: WebStoreState | null = null;

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22;
}

function pruneForQuota(state: WebStoreState): void {
  // Prune completed/cancelled jobs and oldest event dedup records first.
  const jobEntries = Object.values(state.jobs);
  for (const j of jobEntries) {
    if (j.state === 'done' || j.state === 'cancelled') {
      delete state.jobs[j.id];
    }
  }
  const events = Object.values(state.messageEvents).sort((a, b) => b.appliedAt - a.appliedAt);
  if (events.length > 250) {
    const keep = new Set(events.slice(0, 250).map((e) => e.eventId));
    for (const id of Object.keys(state.messageEvents)) {
      if (!keep.has(id)) delete state.messageEvents[id];
    }
  }
}

function readState(): WebStoreState {
  if (cached) return cached;
  try {
    const raw = globalThis.localStorage?.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WebStoreState>;
      cached = {
        ...createEmptyState(),
        ...parsed,
        schemaVersion: 2,
        users: parsed.users ?? {},
        members: parsed.members ?? {},
        messageEvents: parsed.messageEvents ?? {},
        receipts: parsed.receipts ?? {},
        reactions: parsed.reactions ?? {},
        attachments: parsed.attachments ?? {},
        jobs: parsed.jobs ?? {},
      };
      return cached;
    }
  } catch {
    // Fallback to in-memory store.
  }
  cached = createEmptyState();
  return cached;
}

function writeState(state: WebStoreState): void {
  cached = state;
  const storage = globalThis.localStorage;
  if (!storage) return;
  try {
    storage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (err) {
    if (isQuotaExceededError(err)) {
      console.warn('[relayDb.web] localStorage quota reached; pruning old done jobs and events.');
      pruneForQuota(state);
      try {
        storage.setItem(STORE_KEY, JSON.stringify(state));
      } catch {
        console.warn('[relayDb.web] localStorage still full after pruning; keeping changes in memory.');
      }
    }
  }
}

function upsertMessageIntoState(state: WebStoreState, m: ChatMessage): void {
  const prev = state.messages[m.id];
  if (!prev) {
    state.messages[m.id] = {
      ...m,
      clientMessageId: m.clientMessageId ?? m.id,
      version: m.version ?? 1,
      starred: m.starred ?? false,
      deletedForMe: m.deletedForMe ?? false,
      viewedAt: m.viewedAt ?? null,
    };
    return;
  }
  const nextSeq = compareSeqStrings(m.seq, prev.seq) >= 0 ? m.seq : prev.seq;
  state.messages[m.id] = {
    ...prev,
    ...m,
    seq: nextSeq,
    clientMessageId: m.clientMessageId ?? prev.clientMessageId ?? m.id,
    senderDeviceId: m.senderDeviceId ?? prev.senderDeviceId ?? null,
    version: Math.max(prev.version ?? 1, m.version ?? 1),
    attachmentJson: m.attachmentJson ?? prev.attachmentJson,
    pollJson: m.pollJson ?? prev.pollJson,
    deletedForEveryoneAt: m.deletedForEveryoneAt ?? prev.deletedForEveryoneAt,
    starred: prev.starred ?? m.starred ?? false,
    deletedForMe: prev.deletedForMe ?? m.deletedForMe ?? false,
    viewedAt: prev.viewedAt ?? m.viewedAt ?? null,
    status: mergeMessageStatus(prev.status, m.status),
  };
}

function compareMessagesDesc(a: ChatMessage, b: ChatMessage): number {
  const seqA = parseSeqNum(a.seq);
  const seqB = parseSeqNum(b.seq);
  const pendingA = seqA === 0 && (a.status === 'pending' || a.status === 'failed') ? 1 : 0;
  const pendingB = seqB === 0 && (b.status === 'pending' || b.status === 'failed') ? 1 : 0;
  if (pendingA !== pendingB) return pendingB - pendingA;
  if (seqA !== seqB) return seqB - seqA;
  return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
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
    if (compareSeqStrings(cursorSeq, s.cursorSeq) > 0) {
      s.cursorSeq = cursorSeq;
      writeState(s);
    }
  },

  async resetCursorForSnapshot(cursorSeq) {
    const s = readState();
    s.cursorSeq = cursorSeq;
    writeState(s);
  },

  async upsertUsers(items) {
    if (items.length === 0) return;
    const s = readState();
    for (const u of items) {
      s.users[u.id] = u;
    }
    writeState(s);
  },

  async getUsers() {
    return Object.values(readState().users).sort((a, b) => a.name.localeCompare(b.name));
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

  async upsertMembers(conversationId, items) {
    if (items.length === 0) return;
    const s = readState();
    const bucket = s.members[conversationId] ?? (s.members[conversationId] = {});
    for (const m of items) {
      bucket[m.userId] = { ...m, conversationId };
    }
    writeState(s);
  },

  async listMembers(conversationId) {
    return Object.values(readState().members[conversationId] ?? {}).sort((a, b) =>
      a.joinedAt.localeCompare(b.joinedAt)
    );
  },

  async upsertMessages(items) {
    if (items.length === 0) return;
    const s = readState();
    for (const m of items) {
      upsertMessageIntoState(s, m);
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
      .sort(compareMessagesDesc)
      .slice(0, limit)
      .reverse();
  },

  async getMessagesPage(conversationId, options = {}) {
    const now = new Date().toISOString();
    const limit = Math.max(1, Math.min(200, options.limit ?? 40));
    const beforeSeqNum = parseSeqNum(options.beforeSeq);
    const beforeMs = options.beforeCreatedAt
      ? new Date(options.beforeCreatedAt).getTime()
      : null;

    const sorted = Object.values(readState().messages)
      .filter((m) => {
        if (m.conversationId !== conversationId) return false;
        if (m.deletedForMe) return false;
        if (m.expiresAt && m.expiresAt <= now) return false;
        const msgSeq = parseSeqNum(m.seq);
        const msgMs = new Date(m.createdAt).getTime();
        if (beforeSeqNum > 0) {
          if (msgSeq <= 0) return false;
          if (msgSeq > beforeSeqNum) return false;
          if (msgSeq === beforeSeqNum && beforeMs !== null && msgMs >= beforeMs) return false;
        } else if (beforeMs !== null) {
          if (msgSeq === 0 && msgMs >= beforeMs) return false;
        }
        return true;
      })
      .sort(compareMessagesDesc);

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
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return Object.values(readState().messages)
      .filter((m) => {
        if (m.deletedForMe) return false;
        if (starredOnly && !m.starred) return false;
        if (!starredOnly && m.deletedForEveryoneAt) return false;
        if (tokens.length === 0) return true;
        const body = m.body.toLowerCase();
        return tokens.every((tok) => body.includes(tok));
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

  async enqueueMessageWithOutbox(message, payloadJson) {
    const s = readState();
    upsertMessageIntoState(s, message);
    const prev = s.outbox[message.id];
    s.outbox[message.id] = {
      messageId: message.id,
      conversationId: message.conversationId,
      payloadJson,
      attempts: (prev?.attempts ?? 0) + 1,
    };
    writeState(s);
  },

  async enqueueMessageWithJob(message, job) {
    const s = readState();
    upsertMessageIntoState(s, message);
    s.jobs[job.id] = { ...job };
    writeState(s);
  },

  async upsertReceipts(items) {
    if (items.length === 0) return;
    const s = readState();
    for (const r of items) {
      const bucket = s.receipts[r.messageId] ?? (s.receipts[r.messageId] = {});
      const prev = bucket[r.userId];
      bucket[r.userId] = {
        messageId: r.messageId,
        userId: r.userId,
        deliveredAt: prev?.deliveredAt ?? r.deliveredAt ?? null,
        readAt: prev?.readAt ?? r.readAt ?? null,
        playedAt: prev?.playedAt ?? r.playedAt ?? null,
      };
    }
    writeState(s);
  },

  async listReceipts(messageId) {
    return Object.values(readState().receipts[messageId] ?? {});
  },

  async getAggregateMessageStatus(messageId, expectedRecipientIds, options = {}) {
    const receipts = readState().receipts[messageId] ?? {};
    const targets = expectedRecipientIds.filter(Boolean);
    if (targets.length === 0) {
      const values = Object.values(receipts);
      if (values.length === 0) return 'sent';
      if (options.isVoiceOrAudio && values.every((r) => r.playedAt)) return 'played';
      if (values.every((r) => r.readAt)) return 'read';
      if (values.every((r) => r.deliveredAt || r.readAt || r.playedAt)) return 'delivered';
      return 'sent';
    }
    const matched = targets.map((uid) => receipts[uid]);
    if (options.isVoiceOrAudio && matched.every((r) => r?.playedAt)) return 'played';
    if (matched.every((r) => r?.readAt || r?.playedAt)) return 'read';
    if (matched.every((r) => r?.deliveredAt || r?.readAt || r?.playedAt)) return 'delivered';
    return 'sent';
  },

  async upsertReactions(items) {
    if (items.length === 0) return;
    const s = readState();
    for (const r of items) {
      const bucket = s.reactions[r.messageId] ?? (s.reactions[r.messageId] = {});
      bucket[r.userId] = { ...r };
    }
    writeState(s);
  },

  async deleteReaction(messageId, userId) {
    const s = readState();
    if (s.reactions[messageId]) {
      delete s.reactions[messageId][userId];
      writeState(s);
    }
  },

  async listReactions(messageId) {
    return Object.values(readState().reactions[messageId] ?? {});
  },

  async upsertAttachment(item) {
    const s = readState();
    const prev = s.attachments[item.id];
    s.attachments[item.id] = {
      ...prev,
      ...item,
      messageId: item.messageId ?? prev?.messageId ?? null,
      remoteFileId: item.remoteFileId ?? prev?.remoteFileId ?? null,
      uploadId: item.uploadId ?? prev?.uploadId ?? null,
      localUri: item.localUri ?? prev?.localUri ?? null,
      thumbnailUri: item.thumbnailUri ?? prev?.thumbnailUri ?? null,
      sha256: item.sha256 ?? prev?.sha256 ?? null,
      expiresAt: item.expiresAt ?? prev?.expiresAt ?? null,
    };
    writeState(s);
  },

  async getAttachment(id) {
    return readState().attachments[id] ?? null;
  },

  async listAttachmentsByMessage(messageId) {
    return Object.values(readState().attachments).filter((a) => a.messageId === messageId);
  },

  async deleteAttachmentRecord(id) {
    const s = readState();
    delete s.attachments[id];
    writeState(s);
  },

  async applyEventInTx(event, messageToUpsert = null) {
    const s = readState();
    if (s.messageEvents[event.eventId]) {
      return { applied: false, cursorSeq: s.cursorSeq || '0' };
    }
    s.messageEvents[event.eventId] = { ...event, appliedAt: event.appliedAt || Date.now() };
    if (messageToUpsert) {
      upsertMessageIntoState(s, messageToUpsert);
    }
    if (compareSeqStrings(event.eventSeq, s.cursorSeq) > 0) {
      s.cursorSeq = event.eventSeq;
    }
    writeState(s);
    return { applied: true, cursorSeq: s.cursorSeq || '0' };
  },

  async listAppliedEventIds(limit = 200) {
    return Object.values(readState().messageEvents)
      .sort((a, b) => b.appliedAt - a.appliedAt)
      .slice(0, limit)
      .map((e) => e.eventId);
  },

  async enqueueJob(job) {
    const s = readState();
    s.jobs[job.id] = { ...job };
    writeState(s);
  },

  async insertJob(job) {
    await this.enqueueJob(job);
  },

  async getJob(id) {
    return readState().jobs[id] ?? null;
  },

  async findActiveByIdempotencyKey(key) {
    if (!key) return null;
    const active = Object.values(readState().jobs)
      .filter(
        (j) =>
          j.idempotencyKey === key &&
          (j.state === 'queued' || j.state === 'running' || j.state === 'retry')
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    return active[0] ?? null;
  },

  async listAllJobs() {
    return Object.values(readState().jobs).sort((a, b) => a.createdAt - b.createdAt);
  },

  async listJobs(filter: JobQueryFilter = {}) {
    let rows = Object.values(readState().jobs);
    if (filter.states && filter.states.length > 0) {
      const set = new Set(filter.states);
      rows = rows.filter((j) => set.has(j.state));
    }
    if (filter.types && filter.types.length > 0) {
      const set = new Set(filter.types);
      rows = rows.filter((j) => set.has(j.type));
    }
    if (filter.conversationId) {
      rows = rows.filter((j) => j.conversationId === filter.conversationId);
    }
    rows.sort((a, b) => a.nextAttemptAt - b.nextAttemptAt || a.createdAt - b.createdAt);
    if (filter.limit) {
      rows = rows.slice(0, Math.max(1, Math.trunc(filter.limit)));
    }
    return rows;
  },

  async claimDueJobs(owner, limit, leaseMs, nowMs = Date.now()) {
    const s = readState();
    const safeLimit = Math.max(1, Math.trunc(limit));
    const due = Object.values(s.jobs)
      .filter(
        (j) =>
          ((j.state === 'queued' || j.state === 'retry') && j.nextAttemptAt <= nowMs) ||
          (j.state === 'running' && j.leaseExpiresAt !== null && j.leaseExpiresAt <= nowMs)
      )
      .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt || a.createdAt - b.createdAt)
      .slice(0, safeLimit);

    if (due.length === 0) return [];
    const leaseUntil = nowMs + leaseMs;
    const claimed = due.map((j) => {
      const updated: PersistedJobRecord = {
        ...j,
        state: 'running' as JobState,
        leaseOwner: owner,
        leaseExpiresAt: leaseUntil,
        updatedAt: nowMs,
      };
      s.jobs[j.id] = updated;
      return updated;
    });
    writeState(s);
    return claimed;
  },

  async updateJob(id, patch) {
    const s = readState();
    const cur = s.jobs[id];
    if (!cur) return null;
    const next: PersistedJobRecord = {
      ...cur,
      ...patch,
      id: cur.id,
      updatedAt: patch.updatedAt ?? Date.now(),
    };
    s.jobs[id] = next;
    writeState(s);
    return next;
  },

  async recoverExpiredLeases(nowMs = Date.now()) {
    const s = readState();
    let count = 0;
    for (const j of Object.values(s.jobs)) {
      if (j.state === 'running' && (j.leaseExpiresAt === null || j.leaseExpiresAt <= nowMs)) {
        s.jobs[j.id] = {
          ...j,
          state: 'retry',
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: nowMs,
        };
        count += 1;
      }
    }
    if (count > 0) writeState(s);
    return count;
  },

  async countActiveJobs() {
    return Object.values(readState().jobs).filter(
      (j) => j.state === 'queued' || j.state === 'running' || j.state === 'retry'
    ).length;
  },

  async pruneDoneJobs(olderThanMs = Date.now() - 7 * 24 * 60 * 60 * 1000) {
    const s = readState();
    let count = 0;
    for (const j of Object.values(s.jobs)) {
      if ((j.state === 'done' || j.state === 'cancelled') && j.updatedAt < olderThanMs) {
        delete s.jobs[j.id];
        count += 1;
      }
    }
    if (count > 0) writeState(s);
    return count;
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

  async purgeExpiredDisappearingMessages(nowIso = new Date().toISOString()) {
    const s = readState();
    let count = 0;
    for (const m of Object.values(s.messages)) {
      if (m.expiresAt && m.expiresAt <= nowIso) {
        delete s.messages[m.id];
        delete s.reactions[m.id];
        delete s.receipts[m.id];
        count += 1;
      }
    }
    if (count > 0) writeState(s);
    return count;
  },

  async estimateStats() {
    const s = readState();
    return {
      messages: Object.keys(s.messages).length,
      conversations: Object.keys(s.conversations).length,
      outbox: Object.keys(s.outbox).length,
    };
  },

  async resetAllForLogout(options = {}) {
    const s = readState();
    writeState({
      ...createEmptyState(),
      settings: options.includeSettings ? {} : s.settings,
    });
  },

  async clearAllData() {
    await this.resetAllForLogout({ includeSettings: false });
  },
};
