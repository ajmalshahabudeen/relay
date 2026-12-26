// @ts-expect-error -- bun:test types are provided by Bun runtime (@types/bun not installed in apps/relay yet)
import { describe, expect, test } from 'bun:test';

import {
  CallEngine,
  type CallSignalMessage,
} from '@/calls/call-engine';
import {
  buildIceConfiguration,
  detectCallCapabilities,
  registerCallTelecomAdapter,
  registerWebRtcAdapter,
  resetCallNativeBridgeForTests,
  type RtcIceCandidateInitLike,
  type RtcMediaStreamTrackLike,
  type RtcPeerConnectionLike,
  type RtcSessionDescriptionInitLike,
  type WebRtcAdapter,
} from '@/calls/native-bridge';
import {
  clampBackgroundIntervalMinutes,
  defineBackgroundSyncTask,
  getBackgroundTaskStatus,
  MIN_BACKGROUND_INTERVAL_MINUTES,
  registerBackgroundSyncTask,
  registerBackgroundTaskModules,
  RELAY_BACKGROUND_SYNC_TASK,
  resetBackgroundTaskBridgeForTests,
  triggerBackgroundSyncForTesting,
} from '@/lib/background-tasks';
import {
  computeFullJitterBackoffMs,
  createInMemoryJobStorage,
  JobQueueFullError,
  JobScheduler,
  parseRetryAfterMs,
} from '@/lib/job-scheduler';
import {
  AppLifecycleManager,
  type LifecycleAppState,
  type LifecycleNetworkState,
  type TimerHandle,
} from '@/lib/lifecycle';

class FakeClock {
  nowMs = 1_700_000_000_000;
  private nextId = 1;
  private timeouts = new Map<number, { due: number; fn: () => void }>();
  private intervals = new Map<number, { due: number; every: number; fn: () => void }>();

  now = () => this.nowMs;

  setTimeout = (fn: () => void, ms: number): TimerHandle => {
    const id = this.nextId++;
    this.timeouts.set(id, { due: this.nowMs + Math.max(0, ms), fn });
    return id as unknown as TimerHandle;
  };

  clearTimeout = (handle: TimerHandle) => {
    this.timeouts.delete(handle as unknown as number);
  };

  setInterval = (fn: () => void, ms: number): TimerHandle => {
    const id = this.nextId++;
    this.intervals.set(id, { due: this.nowMs + Math.max(1, ms), every: Math.max(1, ms), fn });
    return id as unknown as TimerHandle;
  };

  clearInterval = (handle: TimerHandle) => {
    this.intervals.delete(handle as unknown as number);
  };

  advance(ms: number) {
    const target = this.nowMs + ms;
    while (true) {
      let nextTime = Infinity;
      let nextKind: 'timeout' | 'interval' | null = null;
      let nextKey = -1;

      for (const [id, t] of this.timeouts) {
        if (t.due <= target && t.due < nextTime) {
          nextTime = t.due;
          nextKind = 'timeout';
          nextKey = id;
        }
      }
      for (const [id, it] of this.intervals) {
        if (it.due <= target && it.due < nextTime) {
          nextTime = it.due;
          nextKind = 'interval';
          nextKey = id;
        }
      }

      if (nextKind === null) break;
      this.nowMs = nextTime;
      if (nextKind === 'timeout') {
        const entry = this.timeouts.get(nextKey);
        this.timeouts.delete(nextKey);
        entry?.fn();
      } else {
        const entry = this.intervals.get(nextKey);
        if (entry) {
          entry.due += entry.every;
          entry.fn();
        }
      }
    }
    this.nowMs = target;
  }

  activeTimerCount(): number {
    return this.timeouts.size + this.intervals.size;
  }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('AppLifecycleManager', () => {
  test('transitions through boot, auth, network, lock, background_grace, suspended, and logout', async () => {
    const clock = new FakeClock();
    let appStateListeners = 0;
    let netListeners = 0;
    let emitApp: ((next: LifecycleAppState) => void) | null = null;
    let emitNet: ((next: LifecycleNetworkState) => void) | null = null;

    const manager = new AppLifecycleManager({
      backgroundGraceMs: 8_000,
      tickIntervalMs: 5_000,
      now: clock.now,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
      setIntervalFn: clock.setInterval,
      clearIntervalFn: clock.clearInterval,
      platform: {
        getInitialAppState: () => 'active',
        subscribeAppState: (cb) => {
          appStateListeners += 1;
          emitApp = cb;
          return () => {
            emitApp = null;
          };
        },
        subscribeNetworkState: (cb) => {
          netListeners += 1;
          emitNet = cb;
          return () => {
            emitNet = null;
          };
        },
      },
    });

    const states: string[] = [];
    const unsub1 = manager.subscribe(() => states.push(manager.getState()));
    const unsub2 = manager.subscribe(() => {});
    const ticks: string[] = [];

    manager.register({
      name: 'ticker',
      onTick: (reason) => {
        ticks.push(reason);
      },
    });

    await manager.start();
    expect(appStateListeners).toBe(1);
    expect(netListeners).toBe(1);
    expect(manager.getState()).toBe('bootstrapping');

    manager.markBootstrapped();
    expect(manager.getState()).toBe('unauthenticated');

    const epochBeforeAuth = manager.getEpoch();
    manager.setAuthenticated(true, 'acct-1');
    expect(manager.getEpoch()).toBe(epochBeforeAuth + 1);
    expect(manager.getState()).toBe('foreground_connecting');

    manager.setWsConnected(true);
    expect(manager.getState()).toBe('foreground_online');

    clock.advance(10_000);
    expect(ticks.length).toBe(2);

    emitNet!({ isConnected: false, isInternetReachable: false, type: 'none' });
    expect(manager.getState()).toBe('foreground_offline');

    emitNet!({ isConnected: true, isInternetReachable: true, type: 'wifi' });
    expect(manager.getState()).toBe('foreground_online');

    manager.setLocked(true);
    expect(manager.getState()).toBe('locked');
    manager.setLocked(false);
    expect(manager.getState()).toBe('foreground_online');

    // Entering background starts grace window; returning early cancels suspension.
    emitApp!('background');
    expect(manager.getState()).toBe('background_grace');
    clock.advance(4_000);
    expect(manager.getState()).toBe('background_grace');
    emitApp!('active');
    expect(manager.getState()).toBe('foreground_online');
    clock.advance(10_000);
    expect(manager.getState()).toBe('foreground_online');

    // Staying in background past grace enters suspended and pauses ticks.
    emitApp!('background');
    expect(manager.getState()).toBe('background_grace');
    const ticksBeforeSuspend = ticks.length;
    clock.advance(8_000);
    expect(manager.getState()).toBe('suspended');
    clock.advance(20_000);
    expect(ticks.length).toBe(ticksBeforeSuspend);

    unsub1();
    unsub2();
    expect(states).toContain('background_grace');
    expect(states).toContain('suspended');
    await manager.destroy();
    expect(clock.activeTimerCount()).toBe(0);
  });

  test('in_call bypasses lock overlay and prevents background suspension', async () => {
    const clock = new FakeClock();
    const manager = new AppLifecycleManager({
      backgroundGraceMs: 5_000,
      now: clock.now,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
      setIntervalFn: clock.setInterval,
      clearIntervalFn: clock.clearInterval,
    });
    await manager.start();
    manager.setAuthenticated(true, 'acct-1');
    manager.setWsConnected(true);
    manager.setLocked(true);
    expect(manager.getState()).toBe('locked');

    manager.setInCall(true);
    expect(manager.getState()).toBe('in_call');

    manager.setAppState('background');
    clock.advance(30_000);
    expect(manager.getState()).toBe('in_call');

    // Ending the call while still backgrounded starts background_grace -> suspended.
    manager.setInCall(false);
    expect(manager.getState()).toBe('background_grace');
    clock.advance(5_000);
    expect(manager.getState()).toBe('suspended');
    await manager.destroy();
  });

  test('priority-ordered init, reverse-order idempotent teardown, error isolation, and epoch abort', async () => {
    const events: string[] = [];
    const errors: string[] = [];
    const manager = new AppLifecycleManager({
      onError: (sub, hook) => errors.push(`${sub}:${hook}`),
    });

    manager.register({
      name: 'db',
      priority: 10,
      init: () => {
        events.push('init:db');
      },
      teardown: (reason) => {
        events.push(`down:db:${reason}`);
      },
    });
    manager.register({
      name: 'broken',
      priority: 20,
      init: () => {
        events.push('init:broken');
        throw new Error('boom');
      },
      teardown: (reason) => {
        events.push(`down:broken:${reason}`);
      },
    });
    manager.register({
      name: 'ws',
      priority: 30,
      init: () => {
        events.push('init:ws');
      },
      teardown: (reason) => {
        events.push(`down:ws:${reason}`);
      },
    });

    await manager.start();
    expect(events).toEqual(['init:db', 'init:broken', 'init:ws']);
    expect(errors).toEqual(['broken:init']);

    manager.setAuthenticated(true, 'user-a');
    const signalA = manager.getSignal();
    expect(signalA.aborted).toBe(false);

    await manager.beginLogout();
    expect(signalA.aborted).toBe(true);
    expect(events.slice(3)).toEqual([
      'down:ws:logout',
      'down:broken:logout',
      'down:db:logout',
    ]);

    // Second logout / destroy must not re-run already-torn-down subsystems.
    await manager.destroy();
    expect(events.length).toBe(6);
  });
});

describe('JobScheduler', () => {
  test('DAG blocks send_message until upload_media completes, cascades failure, and retries dependent', async () => {
    const storage = createInMemoryJobStorage();
    const order: string[] = [];
    let failUpload = true;

    const scheduler = new JobScheduler({
      storage,
      executors: {
        upload_media: async () => {
          order.push('upload');
          if (failUpload) return { ok: false, error: 'Bad file', status: 400 };
          return { ok: true };
        },
        send_message: async () => {
          order.push('send');
          return { ok: true };
        },
      },
    });

    const uploadJob = await scheduler.enqueue({
      type: 'upload_media',
      conversationId: 'c1',
      payloadRef: 'file:1',
    });
    const sendJob = await scheduler.enqueue({
      type: 'send_message',
      conversationId: 'c1',
      payloadRef: 'msg:1',
      dependsOn: [uploadJob.id],
    });

    await flushMicrotasks(20);
    expect(order).toEqual(['upload']);
    expect((await storage.getJob(uploadJob.id))?.state).toBe('failed');
    const cascaded = await storage.getJob(sendJob.id);
    expect(cascaded?.state).toBe('failed');
    expect(cascaded?.lastError).toContain('Dependency failed:');

    // Fix upload and manually retry; dependent should re-queue and succeed in order.
    failUpload = false;
    await scheduler.retryJob(uploadJob.id);
    await flushMicrotasks(25);
    expect(order).toEqual(['upload', 'upload', 'send']);
    expect((await storage.getJob(uploadJob.id))?.state).toBe('done');
    expect((await storage.getJob(sendJob.id))?.state).toBe('done');
    scheduler.destroy();
  });

  test('serializes FIFO per conversation while allowing parallel media/receipt lanes capped at 3', async () => {
    const clock = new FakeClock();
    const storage = createInMemoryJobStorage();
    const fifoLog: string[] = [];
    let inFlightReceipts = 0;
    let maxInFlightReceipts = 0;

    const resolvers: Record<string, () => void> = {};

    const scheduler = new JobScheduler({
      storage,
      maxParallel: 3,
      now: clock.now,
      executors: {
        send_message: async ({ job }) => {
          fifoLog.push(`start:${job.payloadRef}`);
          await new Promise<void>((res) => {
            resolvers[job.payloadRef] = res;
          });
          fifoLog.push(`end:${job.payloadRef}`);
          return { ok: true };
        },
        send_receipt: async ({ job }) => {
          inFlightReceipts += 1;
          maxInFlightReceipts = Math.max(maxInFlightReceipts, inFlightReceipts);
          await new Promise<void>((res) => {
            resolvers[job.payloadRef] = res;
          });
          inFlightReceipts -= 1;
          return { ok: true };
        },
      },
    });

    await scheduler.enqueue({ type: 'send_message', conversationId: 'c1', payloadRef: 'm1' });
    clock.advance(1);
    await scheduler.enqueue({ type: 'send_message', conversationId: 'c1', payloadRef: 'm2' });
    for (let i = 1; i <= 5; i += 1) {
      await scheduler.enqueue({ type: 'send_receipt', payloadRef: `r${i}` });
    }

    await flushMicrotasks(20);
    expect(fifoLog).toEqual(['start:m1']);
    expect(maxInFlightReceipts).toBe(3);

    resolvers.m1();
    resolvers.r1();
    resolvers.r2();
    resolvers.r3();
    await flushMicrotasks(25);
    expect(fifoLog).toEqual(['start:m1', 'end:m1', 'start:m2']);

    resolvers.m2();
    resolvers.r4();
    resolvers.r5();
    await flushMicrotasks(25);
    expect(fifoLog).toEqual(['start:m1', 'end:m1', 'start:m2', 'end:m2']);
    expect(maxInFlightReceipts).toBe(3);
    scheduler.destroy();
  });

  test('recovers expired leases, parses Retry-After, and computes full-jitter backoff', async () => {
    const clock = new FakeClock();
    expect(parseRetryAfterMs('12', clock.now())).toBe(12_000);
    const futureDate = new Date(clock.now() + 7_500).toUTCString();
    expect(parseRetryAfterMs(futureDate, clock.now())).toBeGreaterThanOrEqual(6_500);
    expect(parseRetryAfterMs(futureDate, clock.now())).toBeLessThanOrEqual(8_000);
    expect(computeFullJitterBackoffMs(1, { baseMs: 1000, capMs: 300_000, random: () => 0.5 })).toBe(500);
    expect(computeFullJitterBackoffMs(20, { baseMs: 1000, capMs: 300_000, random: () => 1 })).toBe(300_000);

    const storage = createInMemoryJobStorage([
      {
        id: 'stale-job',
        type: 'push_sync',
        conversationId: null,
        payloadRef: 'sync:1',
        dependsOn: [],
        idempotencyKey: null,
        attempt: 1,
        maxAttempts: 3,
        nextAttemptAt: clock.now(),
        state: 'running',
        leaseOwner: 'dead-worker',
        leaseExpiresAt: clock.now() - 1000,
        lastError: null,
        createdAt: clock.now() - 40_000,
        updatedAt: clock.now() - 40_000,
      },
    ]);

    let calls = 0;
    const scheduler = new JobScheduler({
      storage,
      now: clock.now,
      random: () => 1,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
      executors: {
        push_sync: async () => {
          calls += 1;
          if (calls === 1) {
            return { ok: false, error: 'Too many requests', status: 429, retryAfterHeader: '5' };
          }
          return { ok: true };
        },
      },
    });

    await scheduler.pump();
    expect(calls).toBe(1);
    const retrying = await storage.getJob('stale-job');
    expect(retrying?.state).toBe('retry');
    expect(retrying?.nextAttemptAt).toBe(clock.now() + 5_000);

    clock.advance(5_000);
    await flushMicrotasks(20);
    expect(calls).toBe(2);
    expect((await storage.getJob('stale-job'))?.state).toBe('done');
    scheduler.destroy();
  });

  test('single-flight 401 refresh, 403 pauses queue, permanent 4xx stops immediately, queue bound, dedup', async () => {
    const storage = createInMemoryJobStorage();
    let refreshCalls = 0;
    let refreshedOnce = false;

    const scheduler = new JobScheduler({
      storage,
      maxActiveJobs: 3,
      onAuthRefresh: async () => {
        refreshCalls += 1;
        await flushMicrotasks(2);
        refreshedOnce = true;
        return true;
      },
      executors: {
        send_receipt: async ({ job }) => {
          if (job.payloadRef === 'needs-refresh' && !refreshedOnce) {
            return { ok: false, error: 'Expired', status: 401 };
          }
          if (job.payloadRef === 'forbidden') {
            return { ok: false, error: 'Revoked', status: 403 };
          }
          if (job.payloadRef === 'bad') {
            return { ok: false, error: 'Invalid', status: 422 };
          }
          return { ok: true };
        },
      },
    });

    // Idempotency key dedup returns the same active job.
    const a = await scheduler.enqueue({
      type: 'send_receipt',
      payloadRef: 'needs-refresh',
      idempotencyKey: 'idem-1',
    });
    const b = await scheduler.enqueue({
      type: 'send_receipt',
      payloadRef: 'needs-refresh',
      idempotencyKey: 'idem-1',
    });
    expect(b.id).toBe(a.id);

    await flushMicrotasks(30);
    expect(refreshCalls).toBe(1);
    expect((await storage.getJob(a.id))?.state).toBe('done');

    const bad = await scheduler.enqueue({ type: 'send_receipt', payloadRef: 'bad' });
    await flushMicrotasks(20);
    expect((await storage.getJob(bad.id))?.state).toBe('failed');
    expect((await storage.getJob(bad.id))?.attempt).toBe(1);

    await scheduler.enqueue({ type: 'send_receipt', payloadRef: 'forbidden' });
    await flushMicrotasks(20);
    expect(scheduler.getPausedReason()).toBe('auth_revoked');

    // Fill remaining capacity and verify JobQueueFullError.
    scheduler.pause('manual');
    await scheduler.enqueue({ type: 'send_receipt', payloadRef: 'q2' });
    await scheduler.enqueue({ type: 'send_receipt', payloadRef: 'q3' });
    await expect(
      scheduler.enqueue({ type: 'send_receipt', payloadRef: 'overflow' })
    ).rejects.toBeInstanceOf(JobQueueFullError);

    const metrics = await scheduler.getMetrics();
    expect(metrics.failed).toBe(1);
    expect(metrics.done).toBe(1);
    expect(metrics.paused).toBe(true);
    expect(await scheduler.retryAllFailed()).toBe(1);
    scheduler.destroy();
  });
});

describe('background-tasks & native-bridge', () => {
  test('clamps Android minimum interval to 15 min and safely no-ops on Expo Go / Web', async () => {
    resetBackgroundTaskBridgeForTests();
    expect(clampBackgroundIntervalMinutes(2)).toBe(MIN_BACKGROUND_INTERVAL_MINUTES);
    expect(clampBackgroundIntervalMinutes(30)).toBe(30);

    expect(await getBackgroundTaskStatus({ platformOS: 'web', isExpoGo: false })).toBe('web');
    expect(await getBackgroundTaskStatus({ platformOS: 'android', isExpoGo: true })).toBe('expo_go');
    expect(await getBackgroundTaskStatus({ platformOS: 'android', isExpoGo: false })).toBe(
      'not_installed'
    );

    const regCalls: { name: string; min?: number }[] = [];
    let definedTaskFn: ((body: { error?: unknown }) => Promise<unknown> | unknown) | null = null;
    registerBackgroundTaskModules({
      taskManager: {
        isTaskDefined: () => definedTaskFn !== null,
        isTaskRegisteredAsync: async () => false,
        defineTask: (_name, fn) => {
          definedTaskFn = fn;
        },
      },
      backgroundTask: {
        BackgroundTaskResult: { Success: 1, Failed: 2 },
        BackgroundTaskStatus: { Available: 2, Restricted: 1 },
        getStatusAsync: async () => 2,
        registerTaskAsync: async (name, opts) => {
          regCalls.push({ name, min: opts?.minimumInterval });
        },
        unregisterTaskAsync: async () => {},
      },
    });

    const def = defineBackgroundSyncTask(async () => 'success', {
      env: { platformOS: 'android', isExpoGo: false },
    });
    expect(def.defined).toBe(true);

    const reg = await registerBackgroundSyncTask({
      minimumIntervalMinutes: 5,
      env: { platformOS: 'android', isExpoGo: false },
    });
    expect(reg.registered).toBe(true);
    expect(regCalls).toEqual([{ name: RELAY_BACKGROUND_SYNC_TASK, min: 15 }]);
    expect(await triggerBackgroundSyncForTesting({ env: { platformOS: 'android', isExpoGo: false } })).toBe('success');
    resetBackgroundTaskBridgeForTests();
  });

  test('detectCallCapabilities returns Expo Go fallback safely and respects relayOnly ICE config', () => {
    resetCallNativeBridgeForTests();
    const goCaps = detectCallCapabilities({ platform: 'android', isExpoGo: true });
    expect(goCaps.webrtc).toBe(false);
    expect(goCaps.nativeCallUi).toBe(false);
    expect(goCaps.fallbackReason).toContain('Expo Go');

    const cfg = buildIceConfiguration({
      iceServers: [{ urls: 'turn:relay.local:3478' }],
      relayOnly: true,
    });
    expect(cfg.iceTransportPolicy).toBe('relay');

    registerCallTelecomAdapter({});
    registerWebRtcAdapter({
      source: 'livekit',
      createPeerConnection: () => {
        throw new Error('not called');
      },
      getUserMedia: async () => {
        throw new Error('not called');
      },
    });
    const nativeCaps = detectCallCapabilities({ platform: 'android', isExpoGo: false });
    expect(nativeCaps.webrtc).toBe(true);
    expect(nativeCaps.webrtcSource).toBe('livekit');
    expect(nativeCaps.nativeCallUi).toBe(true);
    resetCallNativeBridgeForTests();
  });
});

function createFakeWebRtc() {
  const createdPcs: {
    pc: RtcPeerConnectionLike;
    addedIce: RtcIceCandidateInitLike[];
    closed: boolean;
    iceRestartCalls: number;
    setRemoteDescCalls: RtcSessionDescriptionInitLike[];
    lastConfig: unknown;
  }[] = [];
  const stoppedTracks: string[] = [];
  let trackSeq = 0;

  const adapter: WebRtcAdapter = {
    source: 'livekit',
    createPeerConnection: (config) => {
      const record = {
        addedIce: [] as RtcIceCandidateInitLike[],
        closed: false,
        iceRestartCalls: 0,
        setRemoteDescCalls: [] as RtcSessionDescriptionInitLike[],
        lastConfig: config,
        pc: null as unknown as RtcPeerConnectionLike,
      };
      const pc: RtcPeerConnectionLike = {
        signalingState: 'stable',
        connectionState: 'new',
        iceConnectionState: 'new',
        remoteDescription: null,
        onicecandidate: null,
        ontrack: null,
        onconnectionstatechange: null,
        oniceconnectionstatechange: null,
        addTrack: () => {},
        createOffer: async (opts) => ({
          type: 'offer',
          sdp: opts?.iceRestart ? 'v=0-restart-offer' : 'v=0-offer',
        }),
        createAnswer: async () => ({ type: 'answer', sdp: 'v=0-answer' }),
        setLocalDescription: async () => {},
        setRemoteDescription: async (desc) => {
          pc.remoteDescription = desc;
          record.setRemoteDescCalls.push(desc);
        },
        addIceCandidate: async (cand) => {
          record.addedIce.push(cand);
        },
        restartIce: () => {
          record.iceRestartCalls += 1;
        },
        close: () => {
          record.closed = true;
        },
      };
      record.pc = pc;
      createdPcs.push(record);
      return pc;
    },
    getUserMedia: async (constraints) => {
      const tracks: RtcMediaStreamTrackLike[] = [];
      if (constraints.audio) {
        const id = `audio-${++trackSeq}`;
        tracks.push({ id, kind: 'audio', enabled: true, stop: () => stoppedTracks.push(id) });
      }
      if (constraints.video) {
        const id = `video-${++trackSeq}`;
        tracks.push({ id, kind: 'video', enabled: true, stop: () => stoppedTracks.push(id) });
      }
      return {
        getTracks: () => tracks,
        getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
        getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
      };
    },
  };

  return { adapter, createdPcs, stoppedTracks };
}

describe('CallEngine', () => {
  test('full outgoing lifecycle, duration from answeredAt, controls, and idempotent hangup', async () => {
    const clock = new FakeClock();
    const sent: CallSignalMessage[] = [];
    const { adapter, createdPcs, stoppedTracks } = createFakeWebRtc();

    const engine = new CallEngine({
      selfUserId: 'u1',
      selfDeviceId: 'd1',
      sendSignal: (msg) => {
        sent.push(msg);
      },
      getWebRtc: () => adapter,
      getTelecom: () => null,
      now: clock.now,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
      defaultRelayOnly: true,
    });

    const startRes = await engine.startOutgoingCall({
      callId: 'call-1',
      peerUserId: 'u2',
      peerName: 'Bob',
      kind: 'video',
    });
    expect(startRes.ok).toBe(true);
    expect(engine.getSnapshot().state).toBe('ringing');
    expect((createdPcs[0].lastConfig as { iceTransportPolicy: string }).iceTransportPolicy).toBe('relay');

    // Remote accepts -> caller sends offer.
    await engine.handleSignal({ callId: 'call-1', kind: 'accept', toUserId: 'u1', fromUserId: 'u2' });
    expect(engine.getSnapshot().state).toBe('connecting');
    expect(sent.some((s) => s.kind === 'offer')).toBe(true);

    // Queue ICE before remote answer arrives, then verify it flushes after setRemoteDescription.
    await engine.handleSignal({
      callId: 'call-1',
      kind: 'ice',
      toUserId: 'u1',
      candidate: { candidate: 'cand-1', sdpMid: '0', sdpMLineIndex: 0 },
    });
    expect(createdPcs[0].addedIce.length).toBe(0);
    expect(engine.getSnapshot().pendingIceCount).toBe(1);

    await engine.handleSignal({
      callId: 'call-1',
      kind: 'answer',
      toUserId: 'u1',
      sdp: { type: 'answer', sdp: 'v=0-ans' },
    });
    expect(createdPcs[0].addedIce.length).toBe(1);
    expect(engine.getSnapshot().pendingIceCount).toBe(0);

    clock.advance(4_000);
    engine.handleConnectionStateChange('connected');
    expect(engine.getSnapshot().state).toBe('active');
    expect(engine.getSnapshot().durationSec).toBe(0);

    engine.setMuted(true);
    engine.setCameraEnabled(false);
    engine.flipCamera();
    expect(engine.getSnapshot().muted).toBe(true);
    expect(engine.getSnapshot().cameraEnabled).toBe(false);
    expect(engine.getSnapshot().facingMode).toBe('environment');

    clock.advance(12_000);
    expect(engine.getSnapshot().durationSec).toBe(12);

    await engine.hangup();
    await engine.hangup();
    expect(engine.getSnapshot().state).toBe('ended');
    expect(engine.getSnapshot().durationSec).toBe(12);
    expect(sent.filter((s) => s.kind === 'hangup').length).toBe(1);
    expect(createdPcs[0].closed).toBe(true);
    expect(stoppedTracks.length).toBe(2);
    expect(clock.activeTimerCount()).toBe(0);
  });

  test('auto-sends busy while active, times out ringing at 45s -> missed, and reconciles stale invites', async () => {
    const clock = new FakeClock();
    const sent: CallSignalMessage[] = [];
    const { adapter } = createFakeWebRtc();

    const engine = new CallEngine({
      selfUserId: 'u1',
      selfDeviceId: 'd1',
      sendSignal: (msg) => {
        sent.push(msg);
      },
      getWebRtc: () => adapter,
      getTelecom: () => null,
      reconcileServerCall: async (id) =>
        id === 'stale-1' ? { status: 'ended', expired: true } : { status: 'ringing' },
      now: clock.now,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
    });

    // Stale invite suppressed.
    const stale = await engine.handleIncomingInvite({
      callId: 'stale-1',
      peerUserId: 'u2',
      peerName: 'Bob',
      kind: 'voice',
    });
    expect(stale.acceptedToRing).toBe(false);
    expect(engine.getSnapshot().state).toBe('idle');

    // Valid invite rings; duplicate ignored; second call gets busy.
    await engine.handleIncomingInvite({
      callId: 'c-ring',
      peerUserId: 'u2',
      peerName: 'Bob',
      kind: 'voice',
    });
    expect(engine.getSnapshot().state).toBe('ringing');
    const dup = await engine.handleIncomingInvite({
      callId: 'c-ring',
      peerUserId: 'u2',
      peerName: 'Bob',
      kind: 'voice',
    });
    expect(dup.reason).toBe('duplicate_invite');

    const busyRes = await engine.handleIncomingInvite({
      callId: 'c-second',
      peerUserId: 'u3',
      peerName: 'Carol',
      kind: 'voice',
    });
    expect(busyRes.reason).toBe('busy');
    expect(sent.some((s) => s.callId === 'c-second' && s.kind === 'busy')).toBe(true);

    // 45s timeout -> missed.
    clock.advance(45_000);
    await flushMicrotasks(10);
    expect(engine.getSnapshot().state).toBe('missed');
    expect(engine.getSnapshot().endReason).toBe('missed_timeout');
  });

  test('atomic first-accept loss ends answered_elsewhere without opening mic, glare resolves politely, ICE restart times out at 10s', async () => {
    const clock = new FakeClock();
    const sent: CallSignalMessage[] = [];
    const { adapter, createdPcs } = createFakeWebRtc();

    const loserEngine = new CallEngine({
      selfUserId: 'u2',
      selfDeviceId: 'd2',
      sendSignal: (msg) => {
        sent.push(msg);
      },
      getWebRtc: () => adapter,
      getTelecom: () => null,
      tryAtomicAccept: async () => ({ won: false, acceptedByDeviceId: 'd1' }),
      now: clock.now,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
    });
    await loserEngine.handleIncomingInvite({
      callId: 'race-1',
      peerUserId: 'u1',
      peerName: 'Alice',
      kind: 'voice',
    });
    const acceptLose = await loserEngine.acceptIncomingCall('race-1');
    expect(acceptLose.ok).toBe(false);
    expect(loserEngine.getSnapshot().endReason).toBe('answered_elsewhere');
    expect(createdPcs.length).toBe(0);

    // Impolite caller ignores offer collision; polite callee handles offer and ICE restart times out after 10s.
    const caller = new CallEngine({
      selfUserId: 'u1',
      selfDeviceId: 'd1',
      sendSignal: (msg) => {
        sent.push(msg);
      },
      getWebRtc: () => adapter,
      getTelecom: () => null,
      now: clock.now,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
    });
    await caller.startOutgoingCall({
      callId: 'glare-1',
      peerUserId: 'u2',
      peerName: 'Bob',
      kind: 'voice',
    });
    await caller.handleSignal({ callId: 'glare-1', kind: 'accept', toUserId: 'u1' });
    createdPcs[0].pc.signalingState = 'have-local-offer';
    const beforeRemoteCalls = createdPcs[0].setRemoteDescCalls.length;
    await caller.handleSignal({
      callId: 'glare-1',
      kind: 'offer',
      toUserId: 'u1',
      sdp: { type: 'offer', sdp: 'colliding-offer' },
    });
    // Impolite peer ignored colliding offer!
    expect(createdPcs[0].setRemoteDescCalls.length).toBe(beforeRemoteCalls);

    caller.handleConnectionStateChange('connected');
    expect(caller.getSnapshot().state).toBe('active');

    await caller.handleNetworkChange();
    expect(caller.getSnapshot().state).toBe('reconnecting');
    expect(createdPcs[0].iceRestartCalls).toBe(1);

    clock.advance(10_000);
    await flushMicrotasks(10);
    expect(caller.getSnapshot().state).toBe('failed');
    expect(caller.getSnapshot().endReason).toBe('ice_restart_timeout');
  });
});
