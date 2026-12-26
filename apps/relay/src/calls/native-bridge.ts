export type CallRuntimeEnvironment = 'web' | 'expo_go' | 'native_dev_or_prod' | 'test';
export type CallPlatform = 'ios' | 'android' | 'web' | 'unknown';
export type WebRtcSource = 'livekit' | 'webrtc' | 'browser' | 'none';

export type RtcIceServerLike = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

export type RtcConfigurationLike = {
  iceServers: RtcIceServerLike[];
  iceTransportPolicy?: 'all' | 'relay';
};

export type RtcSessionDescriptionInitLike = {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
};

export type RtcIceCandidateInitLike = {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
};

export type RtcMediaStreamTrackLike = {
  id: string;
  kind: 'audio' | 'video' | string;
  enabled: boolean;
  stop: () => void;
  _switchCamera?: () => void;
};

export type RtcMediaStreamLike = {
  id?: string;
  getTracks: () => RtcMediaStreamTrackLike[];
  getAudioTracks?: () => RtcMediaStreamTrackLike[];
  getVideoTracks?: () => RtcMediaStreamTrackLike[];
  toURL?: () => string;
};

export type RtcPeerConnectionLike = {
  signalingState?: string;
  connectionState?: string;
  iceConnectionState?: string;
  remoteDescription?: RtcSessionDescriptionInitLike | null;
  onicecandidate: ((event: { candidate: RtcIceCandidateInitLike | null }) => void) | null;
  ontrack?: ((event: { streams?: RtcMediaStreamLike[]; track?: RtcMediaStreamTrackLike }) => void) | null;
  onconnectionstatechange?: (() => void) | null;
  oniceconnectionstatechange?: (() => void) | null;
  addTrack?: (track: RtcMediaStreamTrackLike, stream: RtcMediaStreamLike) => unknown;
  addStream?: (stream: RtcMediaStreamLike) => void;
  createOffer: (options?: Record<string, unknown>) => Promise<RtcSessionDescriptionInitLike>;
  createAnswer: (options?: Record<string, unknown>) => Promise<RtcSessionDescriptionInitLike>;
  setLocalDescription: (desc?: RtcSessionDescriptionInitLike) => Promise<void>;
  setRemoteDescription: (desc: RtcSessionDescriptionInitLike) => Promise<void>;
  addIceCandidate: (candidate: RtcIceCandidateInitLike) => Promise<void>;
  restartIce?: () => void;
  close: () => void;
};

export type WebRtcAdapter = {
  source: Exclude<WebRtcSource, 'none'>;
  createPeerConnection: (config: RtcConfigurationLike) => RtcPeerConnectionLike;
  getUserMedia: (constraints: {
    audio: boolean | Record<string, unknown>;
    video: boolean | Record<string, unknown>;
  }) => Promise<RtcMediaStreamLike>;
  RTCView?: unknown;
};

export type AudioRouteKind =
  | 'builtInReceiver'
  | 'builtInSpeaker'
  | 'headphones'
  | 'bluetoothA2DP'
  | 'bluetoothHFP'
  | 'bluetoothLE'
  | 'airPlay'
  | 'carAudio'
  | 'usbAudio'
  | 'unknown';

export type CallTelecomAdapter = {
  startOutgoingCall?: (input: {
    callId: string;
    peerName: string;
    hasVideo: boolean;
  }) => Promise<void> | void;
  reportIncomingCall?: (input: {
    callId: string;
    peerName: string;
    peerId: string;
    hasVideo: boolean;
    avatarUrl?: string | null;
  }) => Promise<void> | void;
  answerCall?: (callId: string) => Promise<void> | void;
  endCall?: (callId: string) => Promise<void> | void;
  reportOutgoingCallConnected?: (callId: string) => Promise<void> | void;
  fulfillIncomingCallConnected?: (callId: string) => Promise<void> | void;
  reportCallEnded?: (callId: string, reason?: string) => Promise<void> | void;
  setMuted?: (callId: string, muted: boolean) => Promise<void> | void;
  setSpeakerOn?: (callId: string, speakerOn: boolean) => Promise<void> | void;
  getAudioRoutes?: () => Promise<AudioRouteKind[]>;
  registerVoIPPush?: () => Promise<void> | void;
};

export type CallRuntimeCapabilities = {
  environment: CallRuntimeEnvironment;
  platform: CallPlatform;
  webrtc: boolean;
  webrtcSource: WebRtcSource;
  nativeCallUi: boolean;
  voipPush: boolean;
  audioRouting: boolean;
  fallbackReason: string | null;
};

export type CallEnvironmentProbe = {
  platform?: CallPlatform;
  isExpoGo?: boolean;
  hasBrowserWebRtc?: boolean;
};

let registeredWebRtcAdapter: WebRtcAdapter | null = null;
let registeredTelecomAdapter: CallTelecomAdapter | null = null;

/**
 * Registers a native WebRTC adapter (`@livekit/react-native-webrtc` or `react-native-webrtc`)
 * exclusively from a Dev/Prod APK bootstrap entrypoint. Never top-level import native-only
 * packages inside shared Expo Go/Web modules.
 */
export function registerWebRtcAdapter(adapter: WebRtcAdapter | null): void {
  registeredWebRtcAdapter = adapter;
}

/** Registers `expo-callkit-telecom` (CallKit + PushKit / Jetpack Core-Telecom) in Dev/Prod APK. */
export function registerCallTelecomAdapter(adapter: CallTelecomAdapter | null): void {
  registeredTelecomAdapter = adapter;
}

function getBrowserWebRtcAdapter(): WebRtcAdapter | null {
  const g = globalThis as unknown as {
    RTCPeerConnection?: new (config: RtcConfigurationLike) => RtcPeerConnectionLike;
    navigator?: {
      mediaDevices?: {
        getUserMedia?: (constraints: {
          audio: boolean | Record<string, unknown>;
          video: boolean | Record<string, unknown>;
        }) => Promise<RtcMediaStreamLike>;
      };
    };
  };

  if (
    typeof g.RTCPeerConnection !== 'function' ||
    typeof g.navigator?.mediaDevices?.getUserMedia !== 'function'
  ) {
    return null;
  }

  const PeerConnectionCtor = g.RTCPeerConnection;
  const mediaDevices = g.navigator.mediaDevices;

  return {
    source: 'browser',
    createPeerConnection: (config) => new PeerConnectionCtor(config),
    getUserMedia: (constraints) => mediaDevices.getUserMedia!(constraints),
  };
}

function probeEnvironment(override?: CallEnvironmentProbe): {
  platform: CallPlatform;
  isExpoGo: boolean;
  environment: CallRuntimeEnvironment;
} {
  const g = globalThis as {
    expo?: { modules?: { ExponentConstants?: { executionEnvironment?: string } } };
    navigator?: { product?: string };
    window?: unknown;
    process?: { env?: Record<string, string | undefined> };
  };

  const execEnv = g.expo?.modules?.ExponentConstants?.executionEnvironment;
  const isExpoGo = override?.isExpoGo ?? execEnv === 'storeClient';

  let platform: CallPlatform = override?.platform ?? 'unknown';
  if (platform === 'unknown') {
    if (g.navigator?.product === 'ReactNative') {
      platform = 'android';
    } else if (typeof g.window !== 'undefined') {
      platform = 'web';
    }
  }

  let environment: CallRuntimeEnvironment;
  if (isExpoGo) {
    environment = 'expo_go';
  } else if (platform === 'web') {
    environment = 'web';
  } else if (platform === 'ios' || platform === 'android') {
    environment = 'native_dev_or_prod';
  } else {
    environment = 'test';
  }

  return { platform, isExpoGo, environment };
}

export function getWebRtcAdapter(override?: CallEnvironmentProbe): WebRtcAdapter | null {
  const { environment } = probeEnvironment(override);
  if (environment === 'expo_go') return null;
  if (registeredWebRtcAdapter) return registeredWebRtcAdapter;
  if (environment === 'web') return getBrowserWebRtcAdapter();
  return null;
}

export function getCallTelecomAdapter(override?: CallEnvironmentProbe): CallTelecomAdapter | null {
  const { environment } = probeEnvironment(override);
  if (environment === 'expo_go' || environment === 'web') return null;
  return registeredTelecomAdapter;
}

export function detectCallCapabilities(override?: CallEnvironmentProbe): CallRuntimeCapabilities {
  const { platform, environment } = probeEnvironment(override);

  if (environment === 'expo_go') {
    return {
      environment,
      platform,
      webrtc: false,
      webrtcSource: 'none',
      nativeCallUi: false,
      voipPush: false,
      audioRouting: false,
      fallbackReason:
        'Voice and video calls require the Relay Development or Production APK (Expo Go cannot load native WebRTC/CallKit modules).',
    };
  }

  const webrtcAdapter =
    registeredWebRtcAdapter ??
    (environment === 'web'
      ? override?.hasBrowserWebRtc === false
        ? null
        : getBrowserWebRtcAdapter()
      : null);

  const telecom = getCallTelecomAdapter(override);
  const webrtcAvailable = webrtcAdapter !== null;
  const nativeCallUi = telecom !== null;

  let fallbackReason: string | null = null;
  if (!webrtcAvailable) {
    fallbackReason =
      environment === 'web'
        ? 'This browser does not expose WebRTC (RTCPeerConnection / getUserMedia).'
        : 'Native WebRTC module is not registered in this build. Rebuild with @livekit/react-native-webrtc or react-native-webrtc.';
  } else if (!nativeCallUi && environment === 'native_dev_or_prod') {
    fallbackReason =
      'Native CallKit/Core-Telecom module is not registered; using in-app call overlay fallback.';
  }

  return {
    environment,
    platform,
    webrtc: webrtcAvailable,
    webrtcSource: webrtcAdapter?.source ?? 'none',
    nativeCallUi,
    voipPush: nativeCallUi && typeof telecom?.registerVoIPPush === 'function',
    audioRouting: nativeCallUi && typeof telecom?.setSpeakerOn === 'function',
    fallbackReason,
  };
}

export function buildIceConfiguration(input: {
  iceServers: RtcIceServerLike[];
  relayOnly?: boolean;
}): RtcConfigurationLike {
  return {
    iceServers: input.iceServers,
    iceTransportPolicy: input.relayOnly ? 'relay' : 'all',
  };
}

export function requireCallFeatureMessage(capabilities: CallRuntimeCapabilities): string | null {
  if (capabilities.webrtc) return null;
  return (
    capabilities.fallbackReason ??
    'Voice and video calls are unavailable in this runtime environment.'
  );
}

/** Test-only reset helper for deterministic unit tests. */
export function resetCallNativeBridgeForTests(): void {
  registeredWebRtcAdapter = null;
  registeredTelecomAdapter = null;
}
