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

export type JobPauseReason = 'auth_revoked' | 'manual' | 'offline' | null;

export type JobRecord = {
  id: string;
  type: JobType;
  conversationId: string | null;
  payloadRef: string;
  dependsOn: string[];
  idempotencyKey: string | null;
  attempt: number;
  maxAttempts: number;
  nextAttemptAt: number;
  state: JobState;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
};

export type NewJobInput = {
  id?: string;
  type: JobType;
  conversationId?: string | null;
  payloadRef: string;
  dependsOn?: string[];
  idempotencyKey?: string | null;
  maxAttempts?: number;
  nextAttemptAt?: number;
  allowQueueOverflow?: boolean;
};

export type JobExecutionOutcome =
  | { ok: true }
  | {
      ok: false;
      error: string;
      status?: number;
      retryAfterHeader?: string | null;
      retryAfterMs?: number | null;
      permanent?: boolean;
      authRevoked?: boolean;
      retryable?: boolean;
    };

export type JobExecutionContext = {
  job: JobRecord;
  signal: AbortSignal;
  extendLease: (ms?: number) => Promise<void>;
};

export type JobExecutor = (ctx: JobExecutionContext) => Promise<JobExecutionOutcome>;
export type JobExecutorMap = Partial<Record<JobType, JobExecutor>>;

export interface JobStorageAdapter {
  getJob: (id: string) => Promise<JobRecord | null>;
  findActiveByIdempotencyKey: (key: string) => Promise<JobRecord | null>;
  listAllJobs: () => Promise<JobRecord[]>;
  insertJob: (job: JobRecord) => Promise<void>;
  updateJob: (id: string, patch: Partial<JobRecord>) => Promise<JobRecord | null>;
  countActiveJobs: () => Promise<number>;
}

export type JobSchedulerMetrics = {
  total: number;
  queued: number;
  running: number;
  retry: number;
  failed: number;
  done: number;
  cancelled: number;
  paused: boolean;
  pausedReason: JobPauseReason;
  activeByType: Partial<Record<JobType, number>>;
  oldestQueuedAgeMs: number | null;
  workerRunning: boolean;
  leaseOwner: string;
};

export class JobQueueFullError extends Error {
  readonly code = 'JOB_QUEUE_FULL';
  readonly limit: number;
  constructor(limit: number) {
    super(`Relay job queue is full (${limit} active jobs).`);
    this.name = 'JobQueueFullError';
    this.limit = limit;
  }
}

export type JobSchedulerOptions = {
  storage: JobStorageAdapter;
  executors: JobExecutorMap;
  leaseOwner?: string;
  leaseDurationMs?: number;
  maxAttempts?: number;
  backoffBaseMs?: number;
  backoffCapMs?: number;
  maxParallel?: number;
  maxActiveJobs?: number;
  now?: () => number;
  random?: () => number;
  idGenerator?: (prefix: string) => string;
  onAuthRefresh?: () => Promise<boolean>;
  onPausedChange?: (pausedReason: JobPauseReason) => void;
  onJobDone?: (job: JobRecord) => void | Promise<void>;
  onJobFailed?: (job: JobRecord, cascaded: boolean) => void | Promise<void>;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
};

const FIFO_MUTATION_TYPES = new Set<JobType>([
  'send_message',
  'send_edit',
  'send_delete',
  'send_reaction',
  'poll_vote',
]);

const PERMANENT_HTTP_STATUSES = new Set<number>([
  400, 404, 405, 406, 409, 410, 411, 412, 413, 414, 415, 416, 417, 422, 451,
]);

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_BACKOFF_BASE_MS = 1_000;
const DEFAULT_BACKOFF_CAP_MS = 300_000;
const DEFAULT_MAX_PARALLEL = 3;
const DEFAULT_MAX_ACTIVE_JOBS = 500;
const DEPENDENCY_FAILURE_PREFIX = 'Dependency failed:';

let localIdSeq = 0;
function defaultIdGenerator(prefix: string): string {
  localIdSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${localIdSeq.toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

export function isActiveJobState(state: JobState): boolean {
  return state === 'queued' || state === 'running' || state === 'retry';
}

export function parseRetryAfterMs(
  header: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;

  // Delta-seconds (RFC 9110 §10.2.3)
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.ceil(seconds * 1_000);
  }

  // HTTP-date
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, parsed - nowMs);
}

/**
 * Full-jitter exponential backoff: random value in [0, min(capMs, baseMs * 2^(attempt - 1))].
 */
export function computeFullJitterBackoffMs(
  attempt: number,
  options: {
    baseMs?: number;
    capMs?: number;
    random?: () => number;
  } = {}
): number {
  const baseMs = options.baseMs ?? DEFAULT_BACKOFF_BASE_MS;
  const capMs = options.capMs ?? DEFAULT_BACKOFF_CAP_MS;
  const rand = options.random ?? Math.random;
  const exp = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const clamped = Math.max(0, Math.min(1, rand()));
  return Math.floor(exp * clamped);
}

export function createInMemoryJobStorage(initialJobs: JobRecord[] = []): JobStorageAdapter {
  const map = new Map<string, JobRecord>();
  for (const job of initialJobs) {
    map.set(job.id, { ...job, dependsOn: [...job.dependsOn] });
  }
  const clone = (job: JobRecord): JobRecord => ({
    ...job,
    dependsOn: [...job.dependsOn],
  });

  return {
    getJob: async (id) => {
      const found = map.get(id);
      return found ? clone(found) : null;
    },
    findActiveByIdempotencyKey: async (key) => {
      for (const job of map.values()) {
        if (job.idempotencyKey === key && isActiveJobState(job.state)) {
          return clone(job);
        }
      }
      return null;
    },
    listAllJobs: async () => [...map.values()].map(clone),
    insertJob: async (job) => {
      map.set(job.id, clone(job));
    },
    updateJob: async (id, patch) => {
      const existing = map.get(id);
      if (!existing) return null;
      const updated: JobRecord = {
        ...existing,
        ...patch,
        dependsOn: patch.dependsOn ? [...patch.dependsOn] : [...existing.dependsOn],
      };
      map.set(id, clone(updated));
      return clone(updated);
    },
    countActiveJobs: async () => {
      let count = 0;
      for (const job of map.values()) {
        if (isActiveJobState(job.state)) count += 1;
      }
      return count;
    },
  };
}

function isFifoMutation(job: JobRecord): boolean {
  return Boolean(job.conversationId) && FIFO_MUTATION_TYPES.has(job.type);
}

/**
 * Persistent single-worker job scheduler with transactional leases, DAG dependencies,
 * per-conversation FIFO mutation serialization, parallel media/receipt lanes,
 * Retry-After + full-jitter exponential backoff, single-flight 401 refresh, and 403 pause.
 */
export class JobScheduler {
  private readonly storage: JobStorageAdapter;
  private readonly executors: JobExecutorMap;
  private readonly leaseOwner: string;
  private readonly leaseDurationMs: number;
  private readonly defaultMaxAttempts: number;
  private readonly backoffBaseMs: number;
  private readonly backoffCapMs: number;
  private readonly maxParallel: number;
  private readonly maxActiveJobs: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly idGenerator: (prefix: string) => string;
  private readonly onAuthRefresh?: () => Promise<boolean>;
  private readonly onPausedChange?: (pausedReason: JobPauseReason) => void;
  private readonly onJobDone?: (job: JobRecord) => void | Promise<void>;
  private readonly onJobFailed?: (job: JobRecord, cascaded: boolean) => void | Promise<void>;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (handle: ReturnType<typeof setTimeout>) => void;

  private readonly runningControllers = new Map<string, AbortController>();
  private readonly runningTasks = new Set<Promise<void>>();
  private readonly authRetriedIds = new Set<string>();
  private authRefreshPromise: Promise<boolean> | null = null;
  private pausedReason: JobPauseReason = null;
  private pumpActive = false;
  private pumpRequested = false;
  private destroyed = false;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: JobSchedulerOptions) {
    this.storage = options.storage;
    this.executors = options.executors;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.leaseOwner = options.leaseOwner ?? this.idGenerator('worker');
    this.leaseDurationMs = Math.max(1_000, options.leaseDurationMs ?? DEFAULT_LEASE_MS);
    this.defaultMaxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.backoffBaseMs = Math.max(50, options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS);
    this.backoffCapMs = Math.max(this.backoffBaseMs, options.backoffCapMs ?? DEFAULT_BACKOFF_CAP_MS);
    this.maxParallel = Math.max(1, options.maxParallel ?? DEFAULT_MAX_PARALLEL);
    this.maxActiveJobs = Math.max(1, options.maxActiveJobs ?? DEFAULT_MAX_ACTIVE_JOBS);
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.onAuthRefresh = options.onAuthRefresh;
    this.onPausedChange = options.onPausedChange;
    this.onJobDone = options.onJobDone;
    this.onJobFailed = options.onJobFailed;
    this.setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((h) => clearTimeout(h));
  }

  getPausedReason(): JobPauseReason {
    return this.pausedReason;
  }

  pause(reason: Exclude<JobPauseReason, null> = 'manual'): void {
    if (this.pausedReason === reason) return;
    this.pausedReason = reason;
    this.clearWakeTimer();
    this.onPausedChange?.(this.pausedReason);
  }

  resume(expectedReason?: Exclude<JobPauseReason, null>): void {
    if (this.pausedReason === null) return;
    if (expectedReason && this.pausedReason !== expectedReason) return;
    this.pausedReason = null;
    this.onPausedChange?.(null);
    if (!this.destroyed) {
      void this.pump();
    }
  }

  async enqueue(input: NewJobInput): Promise<JobRecord> {
    if (input.idempotencyKey) {
      const existing = await this.storage.findActiveByIdempotencyKey(input.idempotencyKey);
      if (existing) return existing;
    }

    const canBypassBound = Boolean(input.allowQueueOverflow && input.type === 'call_end');
    if (!canBypassBound) {
      const activeCount = await this.storage.countActiveJobs();
      if (activeCount >= this.maxActiveJobs) {
        throw new JobQueueFullError(this.maxActiveJobs);
      }
    }

    const id = input.id ?? this.idGenerator('job');
    const ts = this.now();
    const deps = (input.dependsOn ?? []).filter((depId) => depId && depId !== id);
    const job: JobRecord = {
      id,
      type: input.type,
      conversationId: input.conversationId ?? null,
      payloadRef: input.payloadRef,
      dependsOn: [...new Set(deps)],
      idempotencyKey: input.idempotencyKey ?? null,
      attempt: 0,
      maxAttempts: Math.max(1, input.maxAttempts ?? this.defaultMaxAttempts),
      nextAttemptAt: input.nextAttemptAt ?? ts,
      state: 'queued',
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: null,
      createdAt: ts,
      updatedAt: ts,
    };

    await this.storage.insertJob(job);
    if (!this.pausedReason && !this.destroyed) {
      void this.pump();
    }
    return job;
  }

  async recoverExpiredLeases(): Promise<number> {
    const ts = this.now();
    const all = await this.storage.listAllJobs();
    let recovered = 0;
    for (const job of all) {
      if (job.state !== 'running') continue;
      if (this.runningControllers.has(job.id)) continue;
      if (job.leaseExpiresAt !== null && job.leaseExpiresAt > ts) continue;

      recovered += 1;
      if (job.attempt >= job.maxAttempts) {
        const failed = await this.storage.updateJob(job.id, {
          state: 'failed',
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: job.lastError ?? 'Lease expired after maximum attempts.',
          updatedAt: ts,
        });
        if (failed) {
          await this.onJobFailed?.(failed, false);
        }
      } else {
        await this.storage.updateJob(job.id, {
          state: 'retry',
          leaseOwner: null,
          leaseExpiresAt: null,
          nextAttemptAt: ts,
          lastError: job.lastError ?? 'Recovered after expired lease.',
          updatedAt: ts,
        });
      }
    }
    return recovered;
  }

  async retryJob(id: string): Promise<boolean> {
    const job = await this.storage.getJob(id);
    if (!job || (job.state !== 'failed' && job.state !== 'cancelled')) return false;

    const ts = this.now();
    this.authRetriedIds.delete(id);
    await this.storage.updateJob(id, {
      state: 'queued',
      attempt: 0,
      nextAttemptAt: ts,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: null,
      updatedAt: ts,
    });

    // Also re-queue downstream jobs that only cascade-failed due to this dependency.
    const all = await this.storage.listAllJobs();
    const byId = new Map(all.map((j) => [j.id, j]));
    const queue = [id];
    const visited = new Set<string>(queue);
    while (queue.length > 0) {
      const parentId = queue.shift()!;
      for (const candidate of all) {
        if (visited.has(candidate.id)) continue;
        if (!candidate.dependsOn.includes(parentId)) continue;
        if (
          candidate.state === 'failed' &&
          candidate.lastError?.startsWith(DEPENDENCY_FAILURE_PREFIX)
        ) {
          const hasOtherHardFailure = candidate.dependsOn.some((depId) => {
            if (depId === parentId) return false;
            const dep = byId.get(depId);
            return (
              dep &&
              (dep.state === 'failed' || dep.state === 'cancelled') &&
              !visited.has(depId)
            );
          });
          if (!hasOtherHardFailure) {
            this.authRetriedIds.delete(candidate.id);
            await this.storage.updateJob(candidate.id, {
              state: 'queued',
              attempt: 0,
              nextAttemptAt: ts,
              leaseOwner: null,
              leaseExpiresAt: null,
              lastError: null,
              updatedAt: ts,
            });
            visited.add(candidate.id);
            queue.push(candidate.id);
          }
        }
      }
    }

    if (!this.pausedReason && !this.destroyed) {
      void this.pump();
    }
    return true;
  }

  async retryAllFailed(): Promise<number> {
    const all = await this.storage.listAllJobs();
    const ts = this.now();
    let count = 0;
    for (const job of all) {
      if (job.state !== 'failed') continue;
      this.authRetriedIds.delete(job.id);
      await this.storage.updateJob(job.id, {
        state: 'queued',
        attempt: 0,
        nextAttemptAt: ts,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: null,
        updatedAt: ts,
      });
      count += 1;
    }
    if (count > 0 && !this.pausedReason && !this.destroyed) {
      void this.pump();
    }
    return count;
  }

  async cancelJob(id: string): Promise<boolean> {
    const job = await this.storage.getJob(id);
    if (!job || job.state === 'done' || job.state === 'cancelled') return false;

    const controller = this.runningControllers.get(id);
    if (controller) {
      controller.abort();
      this.runningControllers.delete(id);
    }

    await this.storage.updateJob(id, {
      state: 'cancelled',
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: this.now(),
    });
    if (!this.pausedReason && !this.destroyed) {
      void this.pump();
    }
    return true;
  }

  async getMetrics(): Promise<JobSchedulerMetrics> {
    const all = await this.storage.listAllJobs();
    const ts = this.now();
    const metrics: JobSchedulerMetrics = {
      total: all.length,
      queued: 0,
      running: 0,
      retry: 0,
      failed: 0,
      done: 0,
      cancelled: 0,
      paused: this.pausedReason !== null,
      pausedReason: this.pausedReason,
      activeByType: {},
      oldestQueuedAgeMs: null,
      workerRunning: this.runningControllers.size > 0,
      leaseOwner: this.leaseOwner,
    };

    for (const job of all) {
      metrics[job.state] += 1;
      if (isActiveJobState(job.state)) {
        metrics.activeByType[job.type] = (metrics.activeByType[job.type] ?? 0) + 1;
        if (job.state === 'queued' || job.state === 'retry') {
          const age = Math.max(0, ts - job.createdAt);
          metrics.oldestQueuedAgeMs =
            metrics.oldestQueuedAgeMs === null ? age : Math.max(metrics.oldestQueuedAgeMs, age);
        }
      }
    }
    return metrics;
  }

  async pump(): Promise<void> {
    if (this.destroyed || this.pausedReason !== null) return;
    if (this.pumpActive) {
      this.pumpRequested = true;
      return;
    }

    this.pumpActive = true;
    try {
      do {
        this.pumpRequested = false;
        this.clearWakeTimer();
        await this.recoverExpiredLeases();

        while (!this.destroyed && this.pausedReason === null) {
          const all = await this.storage.listAllJobs();
          const cascaded = await this.cascadeDependencyFailures(all);
          if (cascaded > 0) continue;

          const ts = this.now();
          const eligible = this.selectNextBatch(all, ts);
          if (eligible.length === 0) {
            this.scheduleNextWake(all, ts);
            break;
          }

          let leasedCount = 0;
          for (const job of eligible) {
            const leased = await this.acquireLease(job, ts);
            if (!leased) continue;
            leasedCount += 1;
            const task = this.executeJob(leased).finally(() => {
              this.runningTasks.delete(task);
              if (!this.destroyed && this.pausedReason === null) {
                void this.pump();
              }
            });
            this.runningTasks.add(task);
          }
          if (leasedCount === 0) break;
        }
      } while (this.pumpRequested && !this.destroyed && this.pausedReason === null);
    } finally {
      this.pumpActive = false;
    }
  }

  /** Resolves once all currently dispatched jobs finish (handy for graceful shutdown and tests). */
  async waitForRunning(): Promise<void> {
    while (this.runningTasks.size > 0) {
      await Promise.allSettled([...this.runningTasks]);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.clearWakeTimer();
    for (const controller of this.runningControllers.values()) {
      controller.abort();
    }
    this.runningControllers.clear();
  }

  private async cascadeDependencyFailures(all: JobRecord[]): Promise<number> {
    const byId = new Map(all.map((j) => [j.id, j]));
    const ts = this.now();
    let count = 0;

    for (const job of all) {
      if (job.state !== 'queued' && job.state !== 'retry') continue;
      if (job.dependsOn.length === 0) continue;

      const failedDep = job.dependsOn
        .map((depId) => byId.get(depId))
        .find((dep) => dep && (dep.state === 'failed' || dep.state === 'cancelled'));

      if (failedDep) {
        const updated = await this.storage.updateJob(job.id, {
          state: 'failed',
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: `${DEPENDENCY_FAILURE_PREFIX} ${failedDep.id} (${failedDep.lastError ?? failedDep.state})`,
          updatedAt: ts,
        });
        if (updated) {
          byId.set(updated.id, updated);
          count += 1;
          await this.onJobFailed?.(updated, true);
        }
      }
    }
    return count;
  }

  private selectNextBatch(all: JobRecord[], nowMs: number): JobRecord[] {
    const byId = new Map(all.map((j) => [j.id, j]));
    const runningFifoConvs = new Set<string>();
    let runningParallelCount = 0;

    for (const job of all) {
      if (job.state !== 'running') continue;
      if (isFifoMutation(job) && job.conversationId) {
        runningFifoConvs.add(job.conversationId);
      } else {
        runningParallelCount += 1;
      }
    }

    const candidates = all
      .filter((j) => (j.state === 'queued' || j.state === 'retry') && j.nextAttemptAt <= nowMs)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

    // Track earliest pending FIFO mutation per conversation so later mutations never overtake earlier ones.
    const headFifoByConv = new Map<string, string>();
    for (const job of all) {
      if (!isFifoMutation(job) || !job.conversationId) continue;
      if (!isActiveJobState(job.state)) continue;
      const existingId = headFifoByConv.get(job.conversationId);
      if (!existingId) {
        headFifoByConv.set(job.conversationId, job.id);
      } else {
        const existing = byId.get(existingId)!;
        if (
          job.createdAt < existing.createdAt ||
          (job.createdAt === existing.createdAt && job.id.localeCompare(existing.id) < 0)
        ) {
          headFifoByConv.set(job.conversationId, job.id);
        }
      }
    }

    const chosen: JobRecord[] = [];
    for (const job of candidates) {
      const depsDone = job.dependsOn.every((depId) => byId.get(depId)?.state === 'done');
      if (!depsDone) continue;

      if (isFifoMutation(job) && job.conversationId) {
        if (runningFifoConvs.has(job.conversationId)) continue;
        if (headFifoByConv.get(job.conversationId) !== job.id) continue;
        runningFifoConvs.add(job.conversationId);
        chosen.push(job);
      } else {
        if (runningParallelCount >= this.maxParallel) continue;
        runningParallelCount += 1;
        chosen.push(job);
      }
    }
    return chosen;
  }

  private async acquireLease(job: JobRecord, nowMs: number): Promise<JobRecord | null> {
    const updated = await this.storage.updateJob(job.id, {
      state: 'running',
      attempt: job.attempt + 1,
      leaseOwner: this.leaseOwner,
      leaseExpiresAt: nowMs + this.leaseDurationMs,
      updatedAt: nowMs,
    });
    return updated;
  }

  private async executeJob(job: JobRecord): Promise<void> {
    const executor = this.executors[job.type];
    if (!executor) {
      const failed = await this.storage.updateJob(job.id, {
        state: 'failed',
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: `No executor registered for job type '${job.type}'.`,
        updatedAt: this.now(),
      });
      if (failed) await this.onJobFailed?.(failed, false);
      return;
    }

    const controller = new AbortController();
    this.runningControllers.set(job.id, controller);

    const extendLease = async (ms: number = this.leaseDurationMs) => {
      if (this.destroyed || controller.signal.aborted) return;
      await this.storage.updateJob(job.id, {
        leaseExpiresAt: this.now() + Math.max(1_000, ms),
        updatedAt: this.now(),
      });
    };

    let outcome: JobExecutionOutcome;
    try {
      outcome = await executor({ job, signal: controller.signal, extendLease });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      outcome = { ok: false, error: message, retryable: true };
    } finally {
      this.runningControllers.delete(job.id);
    }

    // If cancelled while executing, keep terminal cancelled state.
    const current = await this.storage.getJob(job.id);
    if (!current || current.state === 'cancelled') return;

    const ts = this.now();
    if (outcome.ok) {
      this.authRetriedIds.delete(job.id);
      const done = await this.storage.updateJob(job.id, {
        state: 'done',
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: null,
        updatedAt: ts,
      });
      if (done) await this.onJobDone?.(done);
      return;
    }

    // 403 / revoked access pauses queue immediately without burning retries.
    if (outcome.status === 403 || outcome.authRevoked) {
      await this.storage.updateJob(job.id, {
        state: 'retry',
        attempt: Math.max(0, current.attempt - 1),
        leaseOwner: null,
        leaseExpiresAt: null,
        nextAttemptAt: ts,
        lastError: outcome.error || 'Access revoked (403).',
        updatedAt: ts,
      });
      this.pause('auth_revoked');
      return;
    }

    // 401 triggers single-flight token refresh once per job.
    if (outcome.status === 401) {
      if (this.onAuthRefresh && !this.authRetriedIds.has(job.id)) {
        this.authRetriedIds.add(job.id);
        const refreshed = await this.runSingleFlightAuthRefresh();
        if (refreshed) {
          await this.storage.updateJob(job.id, {
            state: 'queued',
            attempt: Math.max(0, current.attempt - 1),
            leaseOwner: null,
            leaseExpiresAt: null,
            nextAttemptAt: ts,
            lastError: 'Auth refreshed; retrying.',
            updatedAt: ts,
          });
          return;
        }
      }
      await this.storage.updateJob(job.id, {
        state: 'retry',
        attempt: Math.max(0, current.attempt - 1),
        leaseOwner: null,
        leaseExpiresAt: null,
        nextAttemptAt: ts,
        lastError: outcome.error || 'Authentication expired (401).',
        updatedAt: ts,
      });
      this.pause('auth_revoked');
      return;
    }

    const isPermanent =
      outcome.permanent === true ||
      outcome.retryable === false ||
      (typeof outcome.status === 'number' && PERMANENT_HTTP_STATUSES.has(outcome.status));

    if (isPermanent || current.attempt >= current.maxAttempts) {
      const failed = await this.storage.updateJob(job.id, {
        state: 'failed',
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: outcome.error || 'Job failed permanently.',
        updatedAt: ts,
      });
      if (failed) await this.onJobFailed?.(failed, false);
      return;
    }

    const retryAfter =
      outcome.retryAfterMs !== undefined && outcome.retryAfterMs !== null
        ? Math.max(0, outcome.retryAfterMs)
        : parseRetryAfterMs(outcome.retryAfterHeader, ts);

    const delayMs =
      retryAfter !== null
        ? retryAfter
        : computeFullJitterBackoffMs(current.attempt, {
            baseMs: this.backoffBaseMs,
            capMs: this.backoffCapMs,
            random: this.random,
          });

    await this.storage.updateJob(job.id, {
      state: 'retry',
      leaseOwner: null,
      leaseExpiresAt: null,
      nextAttemptAt: ts + delayMs,
      lastError: outcome.error || 'Transient error; scheduled for retry.',
      updatedAt: ts,
    });
  }

  private async runSingleFlightAuthRefresh(): Promise<boolean> {
    if (!this.onAuthRefresh) return false;
    if (this.authRefreshPromise) return this.authRefreshPromise;
    const p = this.onAuthRefresh()
      .catch(() => false)
      .finally(() => {
        if (this.authRefreshPromise === p) {
          this.authRefreshPromise = null;
        }
      });
    this.authRefreshPromise = p;
    return p;
  }

  private scheduleNextWake(all: JobRecord[], nowMs: number): void {
    if (this.destroyed || this.pausedReason !== null) return;
    let earliest: number | null = null;
    for (const job of all) {
      if (job.state === 'queued' || job.state === 'retry') {
        const at = Math.max(nowMs, job.nextAttemptAt);
        earliest = earliest === null ? at : Math.min(earliest, at);
      } else if (
        job.state === 'running' &&
        !this.runningControllers.has(job.id) &&
        job.leaseExpiresAt !== null
      ) {
        const at = Math.max(nowMs, job.leaseExpiresAt);
        earliest = earliest === null ? at : Math.min(earliest, at);
      }
    }
    if (earliest === null) return;
    const delayMs = Math.max(0, earliest - nowMs);
    this.wakeTimer = this.setTimeoutFn(() => {
      this.wakeTimer = null;
      if (!this.destroyed && this.pausedReason === null) {
        void this.pump();
      }
    }, delayMs);
  }

  private clearWakeTimer(): void {
    if (this.wakeTimer !== null) {
      this.clearTimeoutFn(this.wakeTimer);
      this.wakeTimer = null;
    }
  }
}
