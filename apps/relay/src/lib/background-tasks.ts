export const RELAY_BACKGROUND_SYNC_TASK = 'RELAY_BACKGROUND_SYNC_TASK';
/** Android WorkManager hard floor for periodic tasks. */
export const MIN_BACKGROUND_INTERVAL_MINUTES = 15;

export type BackgroundTaskStatus =
  | 'available'
  | 'restricted'
  | 'unsupported'
  | 'expo_go'
  | 'web'
  | 'not_installed';

export type BackgroundSyncOutcome = 'success' | 'failed' | 'skipped';

export type TaskManagerModuleLike = {
  isTaskDefined?: (taskName: string) => boolean;
  isTaskRegisteredAsync?: (taskName: string) => Promise<boolean>;
  defineTask: (
    taskName: string,
    executor: (body: { data?: unknown; error?: unknown; executionInfo?: unknown }) => Promise<unknown> | unknown
  ) => void;
};

export type BackgroundTaskModuleLike = {
  BackgroundTaskResult?: {
    Success: number;
    Failed: number;
  };
  BackgroundTaskStatus?: {
    Available: number;
    Restricted: number;
  };
  getStatusAsync?: () => Promise<number>;
  registerTaskAsync: (
    taskName: string,
    options?: { minimumInterval?: number }
  ) => Promise<void>;
  unregisterTaskAsync: (taskName: string) => Promise<void>;
  triggerTaskWorkerForTestingAsync?: () => Promise<boolean>;
};

export type BackgroundEnvironment = {
  platformOS?: string;
  isExpoGo?: boolean;
};

export type BackgroundSyncRunner = (reason: 'os_worker' | 'manual_test') => Promise<BackgroundSyncOutcome>;

let registeredTaskManager: TaskManagerModuleLike | null = null;
let registeredBackgroundTask: BackgroundTaskModuleLike | null = null;
let activeRunner: BackgroundSyncRunner | null = null;
let inFlightSync: Promise<BackgroundSyncOutcome> | null = null;
let definedLocally = false;

/**
 * Registers `expo-task-manager` and `expo-background-task` implementations lazily
 * so Expo Go, Web, and Bun tests never crash on missing or unlinked native modules.
 */
export function registerBackgroundTaskModules(modules: {
  taskManager: TaskManagerModuleLike | null;
  backgroundTask: BackgroundTaskModuleLike | null;
}): void {
  registeredTaskManager = modules.taskManager;
  registeredBackgroundTask = modules.backgroundTask;
}

export function resolveBackgroundEnvironment(override?: BackgroundEnvironment): {
  platformOS: string;
  isExpoGo: boolean;
} {
  if (override?.platformOS !== undefined && override?.isExpoGo !== undefined) {
    return { platformOS: override.platformOS, isExpoGo: override.isExpoGo };
  }
  const g = globalThis as {
    expo?: { modules?: { ExponentConstants?: { executionEnvironment?: string } } };
    navigator?: { product?: string };
    window?: unknown;
  };
  const execEnv = g.expo?.modules?.ExponentConstants?.executionEnvironment;
  const isExpoGo = override?.isExpoGo ?? execEnv === 'storeClient';
  const inferredPlatform =
    override?.platformOS ??
    (g.navigator?.product === 'ReactNative'
      ? 'native'
      : typeof g.window !== 'undefined'
        ? 'web'
        : 'unknown');
  return { platformOS: inferredPlatform, isExpoGo };
}

export function clampBackgroundIntervalMinutes(minutes?: number): number {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes)) {
    return MIN_BACKGROUND_INTERVAL_MINUTES;
  }
  return Math.max(MIN_BACKGROUND_INTERVAL_MINUTES, Math.floor(minutes));
}

export async function getBackgroundTaskStatus(
  env?: BackgroundEnvironment
): Promise<BackgroundTaskStatus> {
  const { platformOS, isExpoGo } = resolveBackgroundEnvironment(env);
  if (platformOS === 'web') return 'web';
  if (isExpoGo) return 'expo_go';
  if (!registeredTaskManager || !registeredBackgroundTask) return 'not_installed';

  try {
    if (!registeredBackgroundTask.getStatusAsync) return 'available';
    const raw = await registeredBackgroundTask.getStatusAsync();
    const statuses = registeredBackgroundTask.BackgroundTaskStatus;
    if (statuses && raw === statuses.Restricted) return 'restricted';
    if (statuses && raw === statuses.Available) return 'available';
    return raw === 1 ? 'restricted' : raw === 2 ? 'available' : 'unsupported';
  } catch {
    return 'unsupported';
  }
}

async function runHeadlessSync(
  reason: 'os_worker' | 'manual_test',
  timeoutMs: number
): Promise<BackgroundSyncOutcome> {
  if (!activeRunner) return 'skipped';
  if (inFlightSync) return inFlightSync;

  let timer: ReturnType<typeof setTimeout> | null = null;
  const task = Promise.race<BackgroundSyncOutcome>([
    activeRunner(reason).catch(() => 'failed'),
    new Promise<BackgroundSyncOutcome>((resolve) => {
      timer = setTimeout(() => resolve('failed'), Math.max(1_000, timeoutMs));
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
    if (inFlightSync === task) {
      inFlightSync = null;
    }
  });

  inFlightSync = task;
  return task;
}

/**
 * Defines the headless background sync task idempotently.
 * Safe no-op on Web, Expo Go, Bun tests, or when native modules are not linked.
 */
export function defineBackgroundSyncTask(
  runner: BackgroundSyncRunner,
  options: { timeoutMs?: number; env?: BackgroundEnvironment } = {}
): { defined: boolean; status: BackgroundTaskStatus } {
  activeRunner = runner;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const { platformOS, isExpoGo } = resolveBackgroundEnvironment(options.env);

  if (platformOS === 'web') return { defined: false, status: 'web' };
  if (isExpoGo) return { defined: false, status: 'expo_go' };
  if (!registeredTaskManager || !registeredBackgroundTask) {
    return { defined: false, status: 'not_installed' };
  }

  const alreadyDefined =
    definedLocally ||
    Boolean(registeredTaskManager.isTaskDefined?.(RELAY_BACKGROUND_SYNC_TASK));

  if (!alreadyDefined) {
    try {
      registeredTaskManager.defineTask(RELAY_BACKGROUND_SYNC_TASK, async ({ error }) => {
        const resultCodes = registeredBackgroundTask?.BackgroundTaskResult ?? {
          Success: 1,
          Failed: 2,
        };
        if (error) return resultCodes.Failed;
        const outcome = await runHeadlessSync('os_worker', timeoutMs);
        return outcome === 'failed' ? resultCodes.Failed : resultCodes.Success;
      });
      definedLocally = true;
    } catch {
      return { defined: false, status: 'unsupported' };
    }
  }

  return { defined: true, status: 'available' };
}

export async function registerBackgroundSyncTask(options: {
  minimumIntervalMinutes?: number;
  env?: BackgroundEnvironment;
} = {}): Promise<{
  registered: boolean;
  minimumIntervalMinutes: number;
  status: BackgroundTaskStatus;
}> {
  const minimumIntervalMinutes = clampBackgroundIntervalMinutes(options.minimumIntervalMinutes);
  const status = await getBackgroundTaskStatus(options.env);
  if (status !== 'available' || !registeredTaskManager || !registeredBackgroundTask) {
    return { registered: false, minimumIntervalMinutes, status };
  }

  try {
    const alreadyRegistered = await registeredTaskManager.isTaskRegisteredAsync?.(
      RELAY_BACKGROUND_SYNC_TASK
    );
    if (!alreadyRegistered) {
      await registeredBackgroundTask.registerTaskAsync(RELAY_BACKGROUND_SYNC_TASK, {
        minimumInterval: minimumIntervalMinutes,
      });
    }
    return { registered: true, minimumIntervalMinutes, status: 'available' };
  } catch {
    return { registered: false, minimumIntervalMinutes, status: 'unsupported' };
  }
}

export async function unregisterBackgroundSyncTask(
  env?: BackgroundEnvironment
): Promise<boolean> {
  const status = await getBackgroundTaskStatus(env);
  if (status === 'web' || status === 'expo_go' || status === 'not_installed') {
    return false;
  }
  if (!registeredTaskManager || !registeredBackgroundTask) return false;
  try {
    const isRegistered = await registeredTaskManager.isTaskRegisteredAsync?.(
      RELAY_BACKGROUND_SYNC_TASK
    );
    if (isRegistered === false) return true;
    await registeredBackgroundTask.unregisterTaskAsync(RELAY_BACKGROUND_SYNC_TASK);
    return true;
  } catch {
    return false;
  }
}

export async function triggerBackgroundSyncForTesting(
  options: { timeoutMs?: number; env?: BackgroundEnvironment } = {}
): Promise<BackgroundSyncOutcome> {
  const { platformOS, isExpoGo } = resolveBackgroundEnvironment(options.env);
  if (platformOS === 'web' || isExpoGo) return 'skipped';

  if (registeredBackgroundTask?.triggerTaskWorkerForTestingAsync) {
    try {
      const ok = await registeredBackgroundTask.triggerTaskWorkerForTestingAsync();
      if (ok) return 'success';
    } catch {
      // Fall through to direct runner invocation below.
    }
  }
  return runHeadlessSync('manual_test', options.timeoutMs ?? 25_000);
}

/** Test-only reset helper for deterministic unit tests. */
export function resetBackgroundTaskBridgeForTests(): void {
  registeredTaskManager = null;
  registeredBackgroundTask = null;
  activeRunner = null;
  inFlightSync = null;
  definedLocally = false;
}
