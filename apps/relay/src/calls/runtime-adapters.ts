import {
  getBackgroundTaskStatus,
  registerBackgroundTaskModules,
  type BackgroundTaskModuleLike,
  type BackgroundTaskStatus,
  type TaskManagerModuleLike,
} from '@/lib/background-tasks';
import {
  createReactNativeLifecyclePlatform,
  createWebLifecyclePlatform,
  type AppStateLike,
  type LifecyclePlatformAdapter,
  type NetworkModuleLike,
} from '@/lib/lifecycle';

import {
  detectCallCapabilities,
  registerCallTelecomAdapter,
  registerWebRtcAdapter,
  type AudioRouteKind,
  type CallRuntimeCapabilities,
  type CallTelecomAdapter,
  type RtcMediaStreamLike,
  type RtcPeerConnectionLike,
} from './native-bridge';

export type TelecomEventHandlers = {
  onAnswer?: (serverCallId: string, requestId: string) => void;
  onEnd?: (serverCallId: string) => void;
  onMute?: (serverCallId: string, muted: boolean) => void;
  onAudioRouteChange?: (routes: AudioRouteKind[]) => void;
  onVoIPToken?: (token: string, type: 'APNS_VOIP' | 'FCM') => void;
};

export type BootstrapAdaptersResult = {
  capabilities: CallRuntimeCapabilities;
  backgroundStatus: BackgroundTaskStatus;
  platformAdapter: LifecyclePlatformAdapter;
  rtcView: unknown;
};

type CallKitTelecomModuleLike = {
  startOutgoingCall: (
    recipient: { id: string; displayName?: string; avatarUrl?: string },
    options?: { hasVideo?: boolean }
  ) => Promise<string>;
  reportIncomingCall: (event: {
    eventId: string;
    serverCallId: string;
    hasVideo?: boolean;
    caller: { id: string; displayName?: string; avatarUrl?: string };
  }) => Promise<void>;
  answerCall: (id: string) => Promise<void>;
  endCall: (id: string) => Promise<void>;
  reportOutgoingCallConnected: (id: string) => Promise<void>;
  fulfillIncomingCallConnected: (requestId: string) => Promise<void>;
  reportCallEnded: (
    id: string,
    reason:
      | 'failed'
      | 'remoteEnded'
      | 'unanswered'
      | 'answeredElsewhere'
      | 'declinedElsewhere'
      | 'unknown'
  ) => Promise<void>;
  setMuted: (id: string, muted: boolean) => Promise<void>;
  setAudioSessionPortOverride: (enabled: boolean) => void;
  getAudioSession: () => {
    currentRoute?: { outputs?: { portType?: string }[] };
    availableRoutes?: { portType?: string }[];
  };
  registerVoIPPush: () => void;
  addCallAnsweredListener: (
    cb: (ev: { id: string; requestId: string }) => void
  ) => { remove: () => void };
  addCallEndedListener: (
    cb: (ev: { id: string; session?: { incomingCallEvent?: { serverCallId?: string } } }) => void
  ) => { remove: () => void };
  addSetMutedActionListener: (
    cb: (ev: { id: string; isMuted: boolean }) => void
  ) => { remove: () => void };
  addAudioRouteChangedListener: (
    cb: (ev: { currentRoute?: { outputs?: { portType?: string }[] } }) => void
  ) => { remove: () => void };
  addVoIPPushTokenUpdatedListener: (
    cb: (ev: { token?: string; type: 'APNS_VOIP' | 'FCM' }) => void
  ) => { remove: () => void };
};

let bootstrapPromise: Promise<BootstrapAdaptersResult> | null = null;
let resolvedRtcView: unknown = null;
let resolvedTelecomModule: CallKitTelecomModuleLike | null = null;

// Maps Relay's serverCallId <-> OS-assigned CallKit/Core-Telecom session UUID.
const serverToSession = new Map<string, string>();
const sessionToServer = new Map<string, string>();
const pendingFulfillRequestIds = new Map<string, string>();

let eventIdSeq = 0;
function nextEventId(serverCallId: string): string {
  eventIdSeq += 1;
  return `evt-${serverCallId}-${Date.now().toString(36)}-${eventIdSeq.toString(36)}`;
}

function isWebEnvironment(): boolean {
  const g = globalThis as { navigator?: { product?: string }; window?: unknown };
  if (g.navigator?.product === 'ReactNative') return false;
  return typeof g.window !== 'undefined';
}

function isReactNativeEnvironment(): boolean {
  const g = globalThis as { navigator?: { product?: string } };
  return g.navigator?.product === 'ReactNative';
}

function mapEndReason(
  reason?: string
): 'failed' | 'remoteEnded' | 'unanswered' | 'answeredElsewhere' | 'declinedElsewhere' | 'unknown' {
  switch (reason) {
    case 'remote_hangup':
    case 'local_hangup':
      return 'remoteEnded';
    case 'missed_timeout':
    case 'cancelled':
      return 'unanswered';
    case 'answered_elsewhere':
      return 'answeredElsewhere';
    case 'declined':
      return 'declinedElsewhere';
    case 'busy':
    case 'ice_restart_timeout':
    case 'media_unavailable':
    case 'permission_denied':
    case 'error':
    case 'stale_on_server':
      return 'failed';
    default:
      return 'unknown';
  }
}

function normalizeAudioRoute(portType?: string): AudioRouteKind {
  switch (portType) {
    case 'builtInReceiver':
    case 'builtInSpeaker':
    case 'headphones':
    case 'bluetoothA2DP':
    case 'bluetoothHFP':
    case 'bluetoothLE':
    case 'airPlay':
    case 'carAudio':
    case 'usbAudio':
      return portType;
    default:
      return 'unknown';
  }
}

function buildTelecomAdapter(mod: CallKitTelecomModuleLike): CallTelecomAdapter {
  const resolveSessionId = (serverCallId: string): string =>
    serverToSession.get(serverCallId) ?? serverCallId;

  return {
    startOutgoingCall: async ({ callId, peerName, hasVideo }) => {
      const sessionId = await mod.startOutgoingCall(
        { id: callId, displayName: peerName },
        { hasVideo }
      );
      serverToSession.set(callId, sessionId);
      sessionToServer.set(sessionId, callId);
    },
    reportIncomingCall: async ({ callId, peerName, peerId, hasVideo, avatarUrl }) => {
      await mod.reportIncomingCall({
        eventId: nextEventId(callId),
        serverCallId: callId,
        hasVideo,
        caller: {
          id: peerId,
          displayName: peerName,
          ...(avatarUrl ? { avatarUrl } : {}),
        },
      });
    },
    answerCall: async (callId) => {
      await mod.answerCall(resolveSessionId(callId));
    },
    endCall: async (callId) => {
      const sid = serverToSession.get(callId);
      if (!sid) return;
      serverToSession.delete(callId);
      sessionToServer.delete(sid);
      pendingFulfillRequestIds.delete(callId);
      await mod.endCall(sid);
    },
    reportOutgoingCallConnected: async (callId) => {
      await mod.reportOutgoingCallConnected(resolveSessionId(callId));
    },
    fulfillIncomingCallConnected: async (callId) => {
      const requestId = pendingFulfillRequestIds.get(callId);
      if (!requestId) return;
      pendingFulfillRequestIds.delete(callId);
      await mod.fulfillIncomingCallConnected(requestId);
    },
    reportCallEnded: async (callId, reason) => {
      const sid = serverToSession.get(callId);
      if (!sid) return;
      serverToSession.delete(callId);
      sessionToServer.delete(sid);
      pendingFulfillRequestIds.delete(callId);
      await mod.reportCallEnded(sid, mapEndReason(reason));
    },
    setMuted: async (callId, muted) => {
      await mod.setMuted(resolveSessionId(callId), muted);
    },
    setSpeakerOn: (_callId, speakerOn) => {
      mod.setAudioSessionPortOverride(speakerOn);
    },
    getAudioRoutes: async () => {
      const session = mod.getAudioSession();
      const ports = session.availableRoutes ?? session.currentRoute?.outputs ?? [];
      return ports.map((p) => normalizeAudioRoute(p.portType));
    },
    registerVoIPPush: () => {
      mod.registerVoIPPush();
    },
  };
}

export function getResolvedRtcView(): unknown {
  return resolvedRtcView;
}

export function subscribeTelecomEvents(handlers: TelecomEventHandlers): () => void {
  const mod = resolvedTelecomModule;
  if (!mod) return () => {};

  const subs: { remove: () => void }[] = [];

  if (handlers.onAnswer) {
    subs.push(
      mod.addCallAnsweredListener((ev) => {
        const serverCallId = sessionToServer.get(ev.id) ?? ev.id;
        pendingFulfillRequestIds.set(serverCallId, ev.requestId);
        handlers.onAnswer?.(serverCallId, ev.requestId);
      })
    );
  }
  if (handlers.onEnd) {
    subs.push(
      mod.addCallEndedListener((ev) => {
        const serverCallId =
          sessionToServer.get(ev.id) ?? ev.session?.incomingCallEvent?.serverCallId ?? ev.id;
        serverToSession.delete(serverCallId);
        sessionToServer.delete(ev.id);
        pendingFulfillRequestIds.delete(serverCallId);
        handlers.onEnd?.(serverCallId);
      })
    );
  }
  if (handlers.onMute) {
    subs.push(
      mod.addSetMutedActionListener((ev) => {
        const serverCallId = sessionToServer.get(ev.id) ?? ev.id;
        handlers.onMute?.(serverCallId, ev.isMuted);
      })
    );
  }
  if (handlers.onAudioRouteChange) {
    subs.push(
      mod.addAudioRouteChangedListener((ev) => {
        const routes = (ev.currentRoute?.outputs ?? []).map((p) => normalizeAudioRoute(p.portType));
        handlers.onAudioRouteChange?.(routes);
      })
    );
  }
  if (handlers.onVoIPToken) {
    subs.push(
      mod.addVoIPPushTokenUpdatedListener((ev) => {
        if (ev.token) {
          handlers.onVoIPToken?.(ev.token, ev.type);
        }
      })
    );
  }

  return () => {
    for (const sub of subs) {
      try {
        sub.remove();
      } catch {
        // Ignore teardown errors.
      }
    }
  };
}

export async function createRuntimeLifecyclePlatform(): Promise<LifecyclePlatformAdapter> {
  if (isWebEnvironment()) {
    return createWebLifecyclePlatform();
  }
  if (!isReactNativeEnvironment()) {
    return {};
  }

  let appState: AppStateLike | null = null;
  let network: NetworkModuleLike | null = null;

  try {
    const rn = await import('react-native');
    appState = rn.AppState as unknown as AppStateLike;
  } catch {
    appState = null;
  }

  try {
    const expoNetwork = await import('expo-network');
    network = expoNetwork as unknown as NetworkModuleLike;
  } catch {
    network = null;
  }

  return createReactNativeLifecyclePlatform({ appState, network });
}

/**
 * Safely registers background-task, WebRTC, and CallKit/Core-Telecom adapters at runtime.
 * Never statically imports native-only modules, and never crashes Expo Go, Web, or Bun tests.
 */
export async function bootstrapCallAndBackgroundAdapters(): Promise<BootstrapAdaptersResult> {
  if (bootstrapPromise) return bootstrapPromise;

  bootstrapPromise = (async () => {
    const platformAdapter = await createRuntimeLifecyclePlatform();

    if (isWebEnvironment()) {
      const capabilities = detectCallCapabilities({ platform: 'web', isExpoGo: false });
      const backgroundStatus = await getBackgroundTaskStatus({ platformOS: 'web', isExpoGo: false });
      return { capabilities, backgroundStatus, platformAdapter, rtcView: null };
    }

    if (!isReactNativeEnvironment()) {
      const capabilities = detectCallCapabilities({ platform: 'unknown', isExpoGo: false });
      const backgroundStatus = await getBackgroundTaskStatus({ platformOS: 'unknown', isExpoGo: false });
      return { capabilities, backgroundStatus, platformAdapter, rtcView: null };
    }

    let isExpoGo = false;
    let platformOS: 'ios' | 'android' | 'unknown' = 'unknown';

    try {
      const rn = await import('react-native');
      platformOS =
        rn.Platform.OS === 'ios'
          ? 'ios'
          : rn.Platform.OS === 'android'
            ? 'android'
            : 'unknown';
    } catch {
      platformOS = 'unknown';
    }

    try {
      const constantsMod = await import('expo-constants');
      const constants = constantsMod.default;
      isExpoGo = constants.executionEnvironment === constantsMod.ExecutionEnvironment.StoreClient;
    } catch {
      isExpoGo = false;
    }

    if (isExpoGo) {
      const capabilities = detectCallCapabilities({ platform: platformOS, isExpoGo: true });
      const backgroundStatus = await getBackgroundTaskStatus({ platformOS, isExpoGo: true });
      return { capabilities, backgroundStatus, platformAdapter, rtcView: null };
    }

    // 1. Background tasks (expo-task-manager + expo-background-task)
    try {
      const [taskManager, backgroundTask] = await Promise.all([
        import('expo-task-manager'),
        import('expo-background-task'),
      ]);
      registerBackgroundTaskModules({
        taskManager: taskManager as unknown as TaskManagerModuleLike,
        backgroundTask: backgroundTask as unknown as BackgroundTaskModuleLike,
      });
    } catch {
      registerBackgroundTaskModules({ taskManager: null, backgroundTask: null });
    }

    // 2. Native WebRTC (@livekit/react-native-webrtc)
    try {
      const webrtcMod = (await import('@livekit/react-native-webrtc')) as unknown as {
        RTCPeerConnection?: new (config: unknown) => RtcPeerConnectionLike;
        mediaDevices?: {
          getUserMedia: (constraints: {
            audio: boolean | Record<string, unknown>;
            video: boolean | Record<string, unknown>;
          }) => Promise<RtcMediaStreamLike>;
        };
        RTCView?: unknown;
      };
      if (
        typeof webrtcMod.RTCPeerConnection === 'function' &&
        typeof webrtcMod.mediaDevices?.getUserMedia === 'function'
      ) {
        const PeerConnectionCtor = webrtcMod.RTCPeerConnection;
        const mediaDevices = webrtcMod.mediaDevices;
        resolvedRtcView = webrtcMod.RTCView ?? null;
        registerWebRtcAdapter({
          source: 'livekit',
          createPeerConnection: (config) => new PeerConnectionCtor(config),
          getUserMedia: (constraints) => mediaDevices.getUserMedia(constraints),
          RTCView: webrtcMod.RTCView,
        });
      }
    } catch {
      registerWebRtcAdapter(null);
      resolvedRtcView = null;
    }

    // 3. Native CallKit / Jetpack Core-Telecom (expo-callkit-telecom)
    try {
      const telecomMod = (await import(
        'expo-callkit-telecom'
      )) as unknown as CallKitTelecomModuleLike;
      if (typeof telecomMod.startOutgoingCall === 'function') {
        resolvedTelecomModule = telecomMod;
        registerCallTelecomAdapter(buildTelecomAdapter(telecomMod));
      }
    } catch {
      resolvedTelecomModule = null;
      registerCallTelecomAdapter(null);
    }

    const capabilities = detectCallCapabilities({ platform: platformOS, isExpoGo: false });
    const backgroundStatus = await getBackgroundTaskStatus({ platformOS, isExpoGo: false });

    return {
      capabilities,
      backgroundStatus,
      platformAdapter,
      rtcView: resolvedRtcView,
    };
  })();

  return bootstrapPromise;
}

/** Test-only reset helper. */
export function resetRuntimeAdaptersForTests(): void {
  bootstrapPromise = null;
  resolvedRtcView = null;
  resolvedTelecomModule = null;
  serverToSession.clear();
  sessionToServer.clear();
  pendingFulfillRequestIds.clear();
}
