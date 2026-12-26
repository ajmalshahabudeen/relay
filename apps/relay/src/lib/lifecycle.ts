export type AppLifecycleState =
  | 'bootstrapping'
  | 'unauthenticated'
  | 'locked'
  | 'foreground_offline'
  | 'foreground_connecting'
  | 'foreground_online'
  | 'in_call'
  | 'background_grace'
  | 'suspended'
  | 'logging_out';

export type LifecycleAppState = 'active' | 'background' | 'inactive' | 'unknown';

export type LifecycleNetworkState = {
  isConnected: boolean;
  isInternetReachable: boolean | null;
  type: string;
};

export type LifecycleContext = {
  readonly epoch: number;
  readonly signal: AbortSignal;
  readonly state: AppLifecycleState;
  readonly appState: LifecycleAppState;
  readonly network: LifecycleNetworkState;
  readonly authenticated: boolean;
  readonly locked: boolean;
  readonly inCall: boolean;
  readonly wsConnected: boolean;
};

export type LifecycleSnapshot = {
  readonly epoch: number;
  readonly state: AppLifecycleState;
  readonly prevState: AppLifecycleState | null;
  readonly appState: LifecycleAppState;
  readonly network: LifecycleNetworkState;
  readonly authenticated: boolean;
  readonly sessionKey: string | null;
  readonly locked: boolean;
  readonly inCall: boolean;
  readonly wsConnected: boolean;
  readonly bootstrapped: boolean;
  readonly destroyed: boolean;
  readonly updatedAt: number;
};

export type LifecycleTeardownReason = 'logout' | 'destroy' | 'unregister' | 'session_switch';

export type LifecycleSubsystem = {
  readonly name: string;
  /** Lower values initialize first and tear down last. Defaults to 100. */
  readonly priority?: number;
  init?: (ctx: LifecycleContext) => void | Promise<void>;
  onStateChange?: (
    next: AppLifecycleState,
    prev: AppLifecycleState,
    ctx: LifecycleContext
  ) => void | Promise<void>;
  onForeground?: (ctx: LifecycleContext) => void | Promise<void>;
  onBackground?: (ctx: LifecycleContext, phase: 'grace' | 'suspended') => void | Promise<void>;
  onNetworkChange?: (
    network: LifecycleNetworkState,
    prev: LifecycleNetworkState,
    ctx: LifecycleContext
  ) => void | Promise<void>;
  onCallStateChange?: (inCall: boolean, ctx: LifecycleContext) => void | Promise<void>;
  onTick?: (reason: 'interval' | 'manual', ctx: LifecycleContext) => void | Promise<void>;
  onLowMemory?: (ctx: LifecycleContext) => void | Promise<void>;
  teardown?: (reason: LifecycleTeardownReason, ctx: LifecycleContext) => void | Promise<void>;
};

export type AppStateLike = {
  currentState?: string | null;
  addEventListener: (
    event: 'change' | 'memoryWarning',
    listener: (...args: unknown[]) => void
  ) => { remove: () => void } | (() => void);
};

export type NetworkModuleLike = {
  getNetworkStateAsync?: () => Promise<{
    isConnected?: boolean | null;
    isInternetReachable?: boolean | null;
    type?: string | null;
  }>;
  addNetworkStateListener?: (
    listener: (state: {
      isConnected?: boolean | null;
      isInternetReachable?: boolean | null;
      type?: string | null;
    }) => void
  ) => { remove: () => void } | (() => void);
};

export type LifecyclePlatformAdapter = {
  getInitialAppState?: () => LifecycleAppState;
  subscribeAppState?: (listener: (next: LifecycleAppState) => void) => () => void;
  subscribeLowMemory?: (listener: () => void) => () => void;
  getInitialNetworkState?: () => Promise<LifecycleNetworkState>;
  subscribeNetworkState?: (listener: (next: LifecycleNetworkState) => void) => () => void;
};

export type TimerHandle = ReturnType<typeof setTimeout>;

export type AppLifecycleManagerOptions = {
  backgroundGraceMs?: number;
  tickIntervalMs?: number;
  platform?: LifecyclePlatformAdapter;
  initialNetwork?: Partial<LifecycleNetworkState>;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => TimerHandle;
  clearTimeoutFn?: (handle: TimerHandle) => void;
  setIntervalFn?: (fn: () => void, ms: number) => TimerHandle;
  clearIntervalFn?: (handle: TimerHandle) => void;
  onError?: (subsystemName: string, hook: string, error: unknown) => void;
};

const DEFAULT_BACKGROUND_GRACE_MS = 8_000;
const DEFAULT_TICK_INTERVAL_MS = 15_000;

const DEFAULT_NETWORK: LifecycleNetworkState = {
  isConnected: true,
  isInternetReachable: null,
  type: 'unknown',
};

function normalizeAppState(raw: string | null | undefined): LifecycleAppState {
  if (raw === 'active' || raw === 'background' || raw === 'inactive') return raw;
  return 'unknown';
}

function normalizeNetworkState(
  raw:
    | {
        isConnected?: boolean | null;
        isInternetReachable?: boolean | null;
        type?: string | null;
      }
    | null
    | undefined,
  fallback: LifecycleNetworkState = DEFAULT_NETWORK
): LifecycleNetworkState {
  if (!raw) return { ...fallback };
  return {
    isConnected: raw.isConnected ?? true,
    isInternetReachable: raw.isInternetReachable ?? null,
    type: typeof raw.type === 'string' && raw.type.length > 0 ? raw.type : 'unknown',
  };
}

function networksEqual(a: LifecycleNetworkState, b: LifecycleNetworkState): boolean {
  return (
    a.isConnected === b.isConnected &&
    a.isInternetReachable === b.isInternetReachable &&
    a.type === b.type
  );
}

function toUnsubscribe(sub: { remove: () => void } | (() => void) | null | undefined): () => void {
  if (!sub) return () => {};
  if (typeof sub === 'function') return sub;
  return () => {
    try {
      sub.remove();
    } catch {
      // Ignore double-removal errors from native listeners.
    }
  };
}

function isWebDomRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof document.addEventListener === 'function'
  );
}

function isForegroundState(state: AppLifecycleState): boolean {
  return (
    state === 'foreground_offline' ||
    state === 'foreground_connecting' ||
    state === 'foreground_online' ||
    state === 'in_call' ||
    state === 'locked'
  );
}

function isTickActiveState(state: AppLifecycleState): boolean {
  return (
    state === 'foreground_offline' ||
    state === 'foreground_connecting' ||
    state === 'foreground_online' ||
    state === 'in_call'
  );
}

export function createReactNativeLifecyclePlatform(deps: {
  appState?: AppStateLike | null;
  network?: NetworkModuleLike | null;
}): LifecyclePlatformAdapter {
  const { appState, network } = deps;
  return {
    getInitialAppState: appState
      ? () => normalizeAppState(appState.currentState)
      : undefined,
    subscribeAppState: appState
      ? (listener) =>
          toUnsubscribe(
            appState.addEventListener('change', (next) => {
              listener(normalizeAppState(typeof next === 'string' ? next : 'unknown'));
            })
          )
      : undefined,
    subscribeLowMemory: appState
      ? (listener) =>
          toUnsubscribe(
            appState.addEventListener('memoryWarning', () => {
              listener();
            })
          )
      : undefined,
    getInitialNetworkState: network?.getNetworkStateAsync
      ? async () => normalizeNetworkState(await network.getNetworkStateAsync!())
      : undefined,
    subscribeNetworkState: network?.addNetworkStateListener
      ? (listener) =>
          toUnsubscribe(
            network.addNetworkStateListener!((next) => {
              listener(normalizeNetworkState(next));
            })
          )
      : undefined,
  };
}

export function createWebLifecyclePlatform(): LifecyclePlatformAdapter {
  if (!isWebDomRuntime()) return {};
  return {
    getInitialAppState: () =>
      document.visibilityState === 'hidden' ? 'background' : 'active',
    subscribeAppState: (listener) => {
      const handleVisibility = () => {
        listener(document.visibilityState === 'hidden' ? 'background' : 'active');
      };
      document.addEventListener('visibilitychange', handleVisibility);
      return () => document.removeEventListener('visibilitychange', handleVisibility);
    },
    getInitialNetworkState: async () => ({
      isConnected: typeof navigator !== 'undefined' ? navigator.onLine : true,
      isInternetReachable: typeof navigator !== 'undefined' ? navigator.onLine : null,
      type: 'web',
    }),
    subscribeNetworkState: (listener) => {
      const emit = (online: boolean) =>
        listener({ isConnected: online, isInternetReachable: online, type: 'web' });
      const onOnline = () => emit(true);
      const onOffline = () => emit(false);
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      return () => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      };
    },
  };
}

type RegisteredEntry = {
  subsystem: LifecycleSubsystem;
  order: number;
  initialized: boolean;
};

/**
 * Single reusable app lifecycle coordinator owning exactly one AppState listener,
 * one Network listener, one tick loop, a monotonic session epoch + AbortController,
 * and priority-ordered, error-isolated subsystem hooks.
 */
export class AppLifecycleManager {
  private readonly backgroundGraceMs: number;
  private readonly tickIntervalMs: number;
  private readonly now: () => number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => TimerHandle;
  private readonly clearTimeoutFn: (handle: TimerHandle) => void;
  private readonly setIntervalFn: (fn: () => void, ms: number) => TimerHandle;
  private readonly clearIntervalFn: (handle: TimerHandle) => void;
  private readonly onError: (subsystemName: string, hook: string, error: unknown) => void;

  private readonly entries = new Map<string, RegisteredEntry>();
  private readonly subscribers = new Set<() => void>();
  private platformUnsubscribes: (() => void)[] = [];
  private registerCounter = 0;

  private platformAttached = false;
  private started = false;
  private destroyed = false;
  private bootstrapping = true;
  private loggingOut = false;
  private authenticated = false;
  private sessionKey: string | null = null;
  private locked = false;
  private inCall = false;
  private wsConnected = false;
  private appState: LifecycleAppState = 'active';
  private network: LifecycleNetworkState;
  private graceActive = false;

  private epoch = 0;
  private sessionAbort = new AbortController();
  private state: AppLifecycleState = 'bootstrapping';
  private prevState: AppLifecycleState | null = null;
  private snapshot: LifecycleSnapshot;

  private graceTimer: TimerHandle | null = null;
  private tickTimer: TimerHandle | null = null;
  private activeTeardownPromise: Promise<void> | null = null;

  private platform: LifecyclePlatformAdapter | null = null;

  constructor(options: AppLifecycleManagerOptions = {}) {
    this.backgroundGraceMs = Math.max(0, options.backgroundGraceMs ?? DEFAULT_BACKGROUND_GRACE_MS);
    this.tickIntervalMs = Math.max(100, options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS);
    this.now = options.now ?? (() => Date.now());
    this.setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((h) => clearTimeout(h));
    this.setIntervalFn = options.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
    this.clearIntervalFn = options.clearIntervalFn ?? ((h) => clearInterval(h));
    this.onError = options.onError ?? (() => {});
    this.network = normalizeNetworkState(options.initialNetwork, DEFAULT_NETWORK);
    this.platform = options.platform ?? (isWebDomRuntime() ? createWebLifecyclePlatform() : null);

    if (this.platform?.getInitialAppState) {
      this.appState = this.platform.getInitialAppState();
    }

    this.snapshot = this.buildSnapshot();
  }

  getState(): AppLifecycleState {
    return this.state;
  }

  getEpoch(): number {
    return this.epoch;
  }

  getSignal(): AbortSignal {
    return this.sessionAbort.signal;
  }

  getContext(): LifecycleContext {
    return {
      epoch: this.epoch,
      signal: this.sessionAbort.signal,
      state: this.state,
      appState: this.appState,
      network: this.network,
      authenticated: this.authenticated,
      locked: this.locked,
      inCall: this.inCall,
      wsConnected: this.wsConnected,
    };
  }

  getSnapshot = (): LifecycleSnapshot => {
    return this.snapshot;
  };

  subscribe = (listener: () => void): (() => void) => {
    if (this.destroyed) return () => {};
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  };

  /** Attach or replace the platform listener adapter (always keeps at most 1 set of listeners). */
  attachPlatform(platform: LifecyclePlatformAdapter): void {
    if (this.destroyed) return;
    this.detachPlatformListeners();
    this.platform = platform;
    if (platform.getInitialAppState) {
      this.appState = platform.getInitialAppState();
    }
    if (this.started) {
      this.bindPlatformListeners();
      this.reconcileState();
    }
  }

  register(subsystem: LifecycleSubsystem): () => void {
    if (this.destroyed) return () => {};
    const existing = this.entries.get(subsystem.name);
    if (existing) {
      // Idempotent replace: tear down prior registration silently only if different instance.
      if (existing.subsystem === subsystem) {
        return () => this.unregister(subsystem.name);
      }
      void this.teardownEntry(existing, 'unregister', this.getContext());
    }

    const entry: RegisteredEntry = {
      subsystem,
      order: this.registerCounter++,
      initialized: false,
    };
    this.entries.set(subsystem.name, entry);

    if (this.started && !this.destroyed) {
      void this.initEntry(entry, this.getContext());
    }

    return () => this.unregister(subsystem.name);
  }

  async unregister(name: string): Promise<void> {
    const entry = this.entries.get(name);
    if (!entry) return;
    this.entries.delete(name);
    await this.teardownEntry(entry, 'unregister', this.getContext());
  }

  async start(): Promise<void> {
    if (this.destroyed || this.started) return;
    this.started = true;
    this.bindPlatformListeners();
    this.syncTickLoop();

    const ordered = this.getSortedEntries('asc');
    const ctx = this.getContext();
    for (const entry of ordered) {
      if (this.destroyed) break;
      await this.initEntry(entry, ctx);
    }
    this.reconcileState();
  }

  markBootstrapped(): void {
    if (this.destroyed || !this.bootstrapping) return;
    this.bootstrapping = false;
    this.reconcileState();
  }

  setAuthenticated(authenticated: boolean, sessionKey?: string | null): void {
    if (this.destroyed) return;
    const nextSessionKey = authenticated ? (sessionKey ?? this.sessionKey ?? 'default') : null;
    const accountSwitched =
      authenticated &&
      this.authenticated &&
      this.sessionKey !== null &&
      nextSessionKey !== this.sessionKey;
    const authChanged =
      this.authenticated !== authenticated || accountSwitched;

    if (!authChanged && this.sessionKey === nextSessionKey && !this.loggingOut) {
      return;
    }

    if (accountSwitched) {
      this.rotateEpoch();
      void this.teardownAll('session_switch');
    } else if (authenticated && !this.authenticated) {
      this.rotateEpoch();
    } else if (!authenticated && this.authenticated) {
      this.rotateEpoch();
    }

    this.authenticated = authenticated;
    this.sessionKey = nextSessionKey;
    this.loggingOut = false;
    this.bootstrapping = false;
    if (!authenticated) {
      this.wsConnected = false;
      this.locked = false;
      this.inCall = false;
      this.clearGraceTimer();
    }
    this.reconcileState();
  }

  setLocked(locked: boolean): void {
    if (this.destroyed || this.locked === locked) return;
    this.locked = locked;
    this.reconcileState();
  }

  setWsConnected(connected: boolean): void {
    if (this.destroyed || this.wsConnected === connected) return;
    this.wsConnected = connected;
    this.reconcileState();
  }

  setInCall(inCall: boolean): void {
    if (this.destroyed || this.inCall === inCall) return;
    const wasInCall = this.inCall;
    this.inCall = inCall;

    if (inCall) {
      // Never suspend or lock while a call is ringing/active.
      this.clearGraceTimer();
    } else if (this.appState !== 'active' && this.authenticated && !this.loggingOut) {
      this.enterBackgroundGraceOrSuspend();
    }

    this.reconcileState();

    if (wasInCall !== inCall) {
      const ctx = this.getContext();
      for (const entry of this.getSortedEntries('asc')) {
        this.invokeHook(entry.subsystem, 'onCallStateChange', () =>
          entry.subsystem.onCallStateChange?.(inCall, ctx)
        );
      }
    }
  }

  setAppState(next: LifecycleAppState): void {
    if (this.destroyed || this.appState === next) return;
    const prev = this.appState;
    this.appState = next;

    if (next === 'active') {
      this.clearGraceTimer();
    } else if (prev === 'active' && !this.inCall && this.authenticated && !this.loggingOut) {
      this.enterBackgroundGraceOrSuspend();
    } else if (!this.inCall && !this.graceActive) {
      this.graceActive = false;
    }

    this.reconcileState();
  }

  setNetworkState(next: LifecycleNetworkState): void {
    if (this.destroyed) return;
    const normalized = normalizeNetworkState(next, this.network);
    if (networksEqual(this.network, normalized)) return;
    const prev = this.network;
    this.network = normalized;
    this.reconcileState();

    const ctx = this.getContext();
    for (const entry of this.getSortedEntries('asc')) {
      this.invokeHook(entry.subsystem, 'onNetworkChange', () =>
        entry.subsystem.onNetworkChange?.(normalized, prev, ctx)
      );
    }
  }

  notifyLowMemory(): void {
    if (this.destroyed) return;
    const ctx = this.getContext();
    for (const entry of this.getSortedEntries('asc')) {
      this.invokeHook(entry.subsystem, 'onLowMemory', () => entry.subsystem.onLowMemory?.(ctx));
    }
  }

  async beginLogout(): Promise<void> {
    if (this.destroyed || this.loggingOut) {
      if (this.activeTeardownPromise) await this.activeTeardownPromise;
      return;
    }
    this.loggingOut = true;
    this.clearGraceTimer();
    this.rotateEpoch();
    this.wsConnected = false;
    this.inCall = false;
    this.locked = false;
    this.reconcileState();
    await this.teardownAll('logout');
  }

  completeLogout(): void {
    if (this.destroyed) return;
    this.authenticated = false;
    this.sessionKey = null;
    this.loggingOut = false;
    this.bootstrapping = false;
    this.wsConnected = false;
    this.inCall = false;
    this.locked = false;
    this.clearGraceTimer();
    this.reconcileState();
  }

  triggerTick(reason: 'interval' | 'manual' = 'manual'): void {
    if (this.destroyed) return;
    const ctx = this.getContext();
    if (reason === 'interval' && !isTickActiveState(ctx.state)) return;
    for (const entry of this.getSortedEntries('asc')) {
      this.invokeHook(entry.subsystem, 'onTick', () => entry.subsystem.onTick?.(reason, ctx));
    }
  }

  async destroy(): Promise<void> {
    if (this.destroyed) {
      if (this.activeTeardownPromise) await this.activeTeardownPromise;
      return;
    }
    this.destroyed = true;
    this.clearGraceTimer();
    this.stopTickLoop();
    this.detachPlatformListeners();
    this.rotateEpoch();
    await this.teardownAll('destroy');
    this.entries.clear();
    this.subscribers.clear();
    this.snapshot = this.buildSnapshot();
  }

  private bindPlatformListeners(): void {
    if (this.platformAttached || !this.platform) return;
    this.platformAttached = true;
    const p = this.platform;
    const epochAtBind = this.epoch;

    if (p.subscribeAppState) {
      this.platformUnsubscribes.push(
        p.subscribeAppState((next) => this.setAppState(next))
      );
    }
    if (p.subscribeLowMemory) {
      this.platformUnsubscribes.push(
        p.subscribeLowMemory(() => this.notifyLowMemory())
      );
    }
    if (p.subscribeNetworkState) {
      this.platformUnsubscribes.push(
        p.subscribeNetworkState((next) => this.setNetworkState(next))
      );
    }
    if (p.getInitialNetworkState) {
      void p
        .getInitialNetworkState()
        .then((initial) => {
          if (!this.destroyed && this.epoch === epochAtBind) {
            this.setNetworkState(initial);
          }
        })
        .catch(() => {});
    }
  }

  private detachPlatformListeners(): void {
    for (const unsub of this.platformUnsubscribes) {
      try {
        unsub();
      } catch {
        // Ignore teardown errors from platform listeners.
      }
    }
    this.platformUnsubscribes = [];
    this.platformAttached = false;
  }

  private enterBackgroundGraceOrSuspend(): void {
    this.clearGraceTimer();
    if (this.backgroundGraceMs <= 0) {
      this.graceActive = false;
      return;
    }
    this.graceActive = true;
    const scheduledEpoch = this.epoch;
    this.graceTimer = this.setTimeoutFn(() => {
      this.graceTimer = null;
      if (
        this.destroyed ||
        scheduledEpoch !== this.epoch ||
        this.appState === 'active' ||
        this.inCall ||
        !this.authenticated ||
        this.loggingOut
      ) {
        return;
      }
      this.graceActive = false;
      this.reconcileState();
    }, this.backgroundGraceMs);
  }

  private clearGraceTimer(): void {
    this.graceActive = false;
    if (this.graceTimer !== null) {
      this.clearTimeoutFn(this.graceTimer);
      this.graceTimer = null;
    }
  }

  private syncTickLoop(): void {
    if (!this.started || this.destroyed || !isTickActiveState(this.state)) {
      this.stopTickLoop();
      return;
    }
    if (this.tickTimer !== null) return;
    this.tickTimer = this.setIntervalFn(() => {
      this.triggerTick('interval');
    }, this.tickIntervalMs);
  }

  private stopTickLoop(): void {
    if (this.tickTimer !== null) {
      this.clearIntervalFn(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private computeNextState(): AppLifecycleState {
    if (this.loggingOut) return 'logging_out';
    if (this.bootstrapping) return 'bootstrapping';
    if (!this.authenticated) return 'unauthenticated';
    // Active / ringing calls bypass lock overlay and prevent background suspension.
    if (this.inCall) return 'in_call';
    // Background transitions run even if the foreground screen is locked.
    if (this.appState !== 'active') {
      return this.graceActive ? 'background_grace' : 'suspended';
    }
    if (this.locked) return 'locked';
    if (!this.network.isConnected) return 'foreground_offline';
    if (this.wsConnected) return 'foreground_online';
    return 'foreground_connecting';
  }

  private reconcileState(): void {
    const next = this.computeNextState();
    const prev = this.state;
    const stateChanged = next !== prev;

    if (stateChanged) {
      this.prevState = prev;
      this.state = next;
    }

    this.syncTickLoop();
    this.snapshot = this.buildSnapshot();
    this.emitSnapshot();

    if (!stateChanged) return;
    const ctx = this.getContext();
    const ordered = this.getSortedEntries('asc');

    for (const entry of ordered) {
      this.invokeHook(entry.subsystem, 'onStateChange', () =>
        entry.subsystem.onStateChange?.(next, prev, ctx)
      );
    }

    if (next === 'background_grace') {
      for (const entry of ordered) {
        this.invokeHook(entry.subsystem, 'onBackground', () =>
          entry.subsystem.onBackground?.(ctx, 'grace')
        );
      }
    } else if (next === 'suspended') {
      for (const entry of ordered) {
        this.invokeHook(entry.subsystem, 'onBackground', () =>
          entry.subsystem.onBackground?.(ctx, 'suspended')
        );
      }
    } else if (
      isForegroundState(next) &&
      (prev === 'background_grace' || prev === 'suspended' || prev === 'bootstrapping')
    ) {
      for (const entry of ordered) {
        this.invokeHook(entry.subsystem, 'onForeground', () =>
          entry.subsystem.onForeground?.(ctx)
        );
      }
    }
  }

  private rotateEpoch(): void {
    this.epoch += 1;
    const previous = this.sessionAbort;
    this.sessionAbort = new AbortController();
    if (!previous.signal.aborted) {
      previous.abort();
    }
  }

  private getSortedEntries(direction: 'asc' | 'desc'): RegisteredEntry[] {
    const list = [...this.entries.values()];
    list.sort((a, b) => {
      const pa = a.subsystem.priority ?? 100;
      const pb = b.subsystem.priority ?? 100;
      if (pa !== pb) return direction === 'asc' ? pa - pb : pb - pa;
      return direction === 'asc' ? a.order - b.order : b.order - a.order;
    });
    return list;
  }

  private async initEntry(entry: RegisteredEntry, ctx: LifecycleContext): Promise<void> {
    if (entry.initialized || !entry.subsystem.init) {
      entry.initialized = true;
      return;
    }
    entry.initialized = true;
    try {
      await entry.subsystem.init(ctx);
    } catch (err) {
      this.onError(entry.subsystem.name, 'init', err);
    }
  }

  private async teardownEntry(
    entry: RegisteredEntry,
    reason: LifecycleTeardownReason,
    ctx: LifecycleContext
  ): Promise<void> {
    if (!entry.initialized) return;
    entry.initialized = false;
    if (!entry.subsystem.teardown) return;
    try {
      await entry.subsystem.teardown(reason, ctx);
    } catch (err) {
      this.onError(entry.subsystem.name, 'teardown', err);
    }
  }

  private async teardownAll(reason: LifecycleTeardownReason): Promise<void> {
    if (this.activeTeardownPromise) {
      await this.activeTeardownPromise;
      return;
    }
    const ctx = this.getContext();
    const task = (async () => {
      const ordered = this.getSortedEntries('desc');
      for (const entry of ordered) {
        await this.teardownEntry(entry, reason, ctx);
      }
    })();
    this.activeTeardownPromise = task;
    try {
      await task;
    } finally {
      if (this.activeTeardownPromise === task) {
        this.activeTeardownPromise = null;
      }
    }
  }

  private invokeHook(
    subsystem: LifecycleSubsystem,
    hookName: string,
    fn: () => void | Promise<void> | undefined
  ): void {
    try {
      const maybePromise = fn();
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>).catch((err) => {
          this.onError(subsystem.name, hookName, err);
        });
      }
    } catch (err) {
      this.onError(subsystem.name, hookName, err);
    }
  }

  private buildSnapshot(): LifecycleSnapshot {
    return {
      epoch: this.epoch,
      state: this.state,
      prevState: this.prevState,
      appState: this.appState,
      network: this.network,
      authenticated: this.authenticated,
      sessionKey: this.sessionKey,
      locked: this.locked,
      inCall: this.inCall,
      wsConnected: this.wsConnected,
      bootstrapped: !this.bootstrapping,
      destroyed: this.destroyed,
      updatedAt: this.now(),
    };
  }

  private emitSnapshot(): void {
    for (const listener of this.subscribers) {
      try {
        listener();
      } catch (err) {
        this.onError('subscriber', 'listener', err);
      }
    }
  }
}
