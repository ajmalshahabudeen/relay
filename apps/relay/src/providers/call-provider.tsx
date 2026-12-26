import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  CallEngine,
  type AtomicAcceptResult,
  type CallEndReason,
  type CallKind,
  type CallSignalKind,
  type CallSignalMessage,
  type CallSnapshot,
  type IncomingCallInvite,
  type ServerCallReconciliation,
} from '@/calls/call-engine';
import {
  detectCallCapabilities,
  requireCallFeatureMessage,
  type CallRuntimeCapabilities,
  type RtcIceServerLike,
  type RtcMediaStreamLike,
} from '@/calls/native-bridge';
import {
  bootstrapCallAndBackgroundAdapters,
  subscribeTelecomEvents,
} from '@/calls/runtime-adapters';

import { useAppLifecycle } from './lifecycle-provider';

export type ServerCallEnvelope =
  | CallSignalMessage
  | {
      callId: string;
      kind?: CallSignalKind | CallKind;
      signalType?: CallSignalKind;
      type?: CallSignalKind;
      state?: string;
      fromUserId?: string;
      fromDeviceId?: string;
      toUserId?: string;
      peerName?: string;
      peerImage?: string | null;
      conversationId?: string | null;
      callKind?: CallKind;
      sdp?: CallSignalMessage['sdp'];
      candidate?: CallSignalMessage['candidate'];
      reason?: CallEndReason | string;
    };

export type CallContextValue = {
  capabilities: CallRuntimeCapabilities;
  call: CallSnapshot;
  localStream: RtcMediaStreamLike | null;
  remoteStream: RtcMediaStreamLike | null;
  isCallActive: boolean;
  isRinging: boolean;
  unavailableMessage: string | null;
  startCall: (input: {
    callId: string;
    peerUserId: string;
    peerName: string;
    peerImage?: string | null;
    conversationId?: string | null;
    kind: CallKind;
    relayOnly?: boolean;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  acceptCall: (callId?: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  declineCall: (callId?: string) => Promise<void>;
  hangupCall: (reason?: CallEndReason) => Promise<void>;
  toggleMute: () => void;
  toggleSpeaker: () => void;
  toggleCamera: () => void;
  flipCamera: () => void;
  setRelayOnly: (relayOnly: boolean) => void;
  reconcileCallById: (callId: string) => Promise<ServerCallReconciliation | null>;
  handleServerSignal: (envelope: ServerCallEnvelope) => Promise<void>;
};

export type CallProviderProps = {
  children: React.ReactNode;
  selfUserId?: string | null;
  selfDeviceId?: string | null;
  sendSignal?: (msg: CallSignalMessage) => Promise<void> | void;
  fetchTurnCredentials?: () => Promise<RtcIceServerLike[]>;
  persistCallRecord?: (snapshot: CallSnapshot) => Promise<void> | void;
  reconcileServerCall?: (callId: string) => Promise<ServerCallReconciliation | null>;
  tryAtomicAccept?: (callId: string, deviceId: string) => Promise<AtomicAcceptResult>;
  onCallActiveChange?: (active: boolean) => void;
  onVoIPToken?: (token: string, type: 'APNS_VOIP' | 'FCM') => void;
  defaultRelayOnly?: boolean;
};

const CallContext = createContext<CallContextValue | null>(null);

const KNOWN_SIGNAL_KINDS = new Set<CallSignalKind>([
  'invite',
  'accept',
  'decline',
  'busy',
  'cancel',
  'answered_elsewhere',
  'hangup',
  'offer',
  'answer',
  'ice',
  'ice_restart',
]);

function normalizeSignalEnvelope(
  envelope: ServerCallEnvelope,
  selfUserId: string
): CallSignalMessage | null {
  const raw = envelope as Record<string, unknown>;
  const payload =
    raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
      ? (raw.payload as Record<string, unknown>)
      : {};
  const callId = typeof raw.callId === 'string' ? raw.callId : null;
  if (!callId) return null;

  const candidateSignalKind =
    (typeof raw.signal === 'string' ? raw.signal : null) ??
    (typeof raw.signalType === 'string' ? raw.signalType : null) ??
    (typeof raw.type === 'string' && KNOWN_SIGNAL_KINDS.has(raw.type as CallSignalKind)
      ? raw.type
      : null) ??
    (typeof raw.kind === 'string' && KNOWN_SIGNAL_KINDS.has(raw.kind as CallSignalKind)
      ? raw.kind
      : null);

  let signalKind: CallSignalKind | null =
    candidateSignalKind && KNOWN_SIGNAL_KINDS.has(candidateSignalKind as CallSignalKind)
      ? (candidateSignalKind as CallSignalKind)
      : null;

  if (!signalKind) {
    const state =
      typeof raw.state === 'string'
        ? raw.state
        : typeof raw.status === 'string'
          ? raw.status
          : null;
    if (state === 'ringing') signalKind = 'invite';
    else if (state === 'answered' || state === 'accepted' || state === 'connecting')
      signalKind = 'accept';
    else if (state === 'declined') signalKind = 'decline';
    else if (state === 'busy') signalKind = 'busy';
    else if (state === 'ended' || state === 'failed') signalKind = 'hangup';
    else if (state === 'missed' || state === 'timeout' || state === 'cancelled')
      signalKind = 'cancel';
    else if (state === 'answered_elsewhere') signalKind = 'answered_elsewhere';
  }

  if (!signalKind) return null;

  const rawCallKind =
    raw.callKind ??
    payload.callKind ??
    (payload.kind === 'video' || payload.kind === 'voice' ? payload.kind : undefined) ??
    (raw.kind === 'video' || raw.kind === 'voice' ? raw.kind : undefined);
  const callKind: CallKind | undefined =
    rawCallKind === 'video' ? 'video' : rawCallKind === 'voice' ? 'voice' : undefined;

  const rawConversationId =
    raw.conversationId !== undefined ? raw.conversationId : payload.conversationId;
  const rawFromDeviceId =
    typeof raw.fromDeviceId === 'string'
      ? raw.fromDeviceId
      : typeof payload.fromDeviceId === 'string'
        ? payload.fromDeviceId
        : undefined;
  const rawSdp = raw.sdp ?? payload.sdp;
  const rawCandidate = raw.candidate ?? payload.candidate;
  const rawReason =
    typeof raw.reason === 'string'
      ? raw.reason
      : typeof payload.reason === 'string'
        ? payload.reason
        : undefined;

  return {
    callId,
    kind: signalKind,
    toUserId: typeof raw.toUserId === 'string' ? raw.toUserId : selfUserId,
    fromUserId: typeof raw.fromUserId === 'string' ? raw.fromUserId : undefined,
    fromDeviceId: rawFromDeviceId,
    conversationId:
      typeof rawConversationId === 'string' || rawConversationId === null
        ? rawConversationId
        : undefined,
    callKind,
    sdp: rawSdp as CallSignalMessage['sdp'],
    candidate: rawCandidate as CallSignalMessage['candidate'],
    reason: rawReason,
  };
}

export function CallProvider({
  children,
  selfUserId,
  selfDeviceId,
  sendSignal,
  fetchTurnCredentials,
  persistCallRecord,
  reconcileServerCall,
  tryAtomicAccept,
  onCallActiveChange,
  onVoIPToken,
  defaultRelayOnly = false,
}: CallProviderProps) {
  const lifecycle = useAppLifecycle();
  const { setInCall, registerSubsystem } = lifecycle;
  const [capabilities, setCapabilities] = useState<CallRuntimeCapabilities>(() =>
    detectCallCapabilities()
  );
  const [localStream, setLocalStream] = useState<RtcMediaStreamLike | null>(null);
  const [remoteStream, setRemoteStream] = useState<RtcMediaStreamLike | null>(null);

  const onCallActiveRef = useRef(onCallActiveChange);
  const onVoIPTokenRef = useRef(onVoIPToken);
  const selfUserIdRef = useRef(selfUserId ?? '');
  const reconcileRef = useRef(reconcileServerCall);

  useEffect(() => {
    onCallActiveRef.current = onCallActiveChange;
    onVoIPTokenRef.current = onVoIPToken;
    selfUserIdRef.current = selfUserId ?? '';
    reconcileRef.current = reconcileServerCall;
  });

  const [engine] = useState<CallEngine>(
    () =>
      new CallEngine({
        selfUserId: selfUserId ?? '',
        selfDeviceId: selfDeviceId ?? '',
        defaultRelayOnly,
        sendSignal: () => {},
        onLocalStream: (stream) => setLocalStream(stream),
        onRemoteStream: (stream) => setRemoteStream(stream),
      })
  );

  // Sync latest callbacks into CallEngine cleanly outside render (React Compiler safe).
  useEffect(() => {
    engine.updateCallbacks({
      sendSignal: sendSignal ?? (() => {}),
      fetchIceServers: fetchTurnCredentials,
      reconcileServerCall,
      tryAtomicAccept,
      onLocalStream: (stream) => setLocalStream(stream),
      onRemoteStream: (stream) => setRemoteStream(stream),
      onCallEnded: (snap) => {
        void persistCallRecord?.(snap);
      },
    });
  }, [
    engine,
    sendSignal,
    fetchTurnCredentials,
    reconcileServerCall,
    tryAtomicAccept,
    persistCallRecord,
  ]);

  const call = useSyncExternalStore(
    engine.subscribe,
    engine.getSnapshot,
    engine.getSnapshot
  );

  const isCallActive =
    call.state !== 'idle' &&
    call.state !== 'ended' &&
    call.state !== 'declined' &&
    call.state !== 'busy' &&
    call.state !== 'missed' &&
    call.state !== 'failed';
  const isRinging = call.state === 'ringing';

  // Keep CallEngine identity synced once auth session resolves/switches.
  useEffect(() => {
    engine.setIdentity(selfUserId ?? '', selfDeviceId ?? '');
  }, [engine, selfUserId, selfDeviceId]);

  // Sync active-call flag to unified Lifecycle Manager and AppLock bypass hook.
  useEffect(() => {
    setInCall(isCallActive);
    onCallActiveRef.current?.(isCallActive);
  }, [isCallActive, setInCall]);

  // Trigger bounded ICE restart on network transitions during live calls.
  useEffect(() => {
    return registerSubsystem({
      name: 'call-network-watchdog',
      priority: 50,
      onNetworkChange: () => {
        if (engine.isCallActive()) {
          void engine.handleNetworkChange();
        }
      },
    });
  }, [engine, registerSubsystem]);

  // Bootstrap native WebRTC / CallKit / Core-Telecom / background adapters once (Expo Go safe).
  useEffect(() => {
    let mounted = true;
    let unsubTelecom: () => void = () => {};

    void bootstrapCallAndBackgroundAdapters().then((res) => {
      if (!mounted) return;
      setCapabilities(res.capabilities);
      if (res.capabilities.nativeCallUi) {
        unsubTelecom = subscribeTelecomEvents({
          onAnswer: (serverCallId) => {
            void engine.acceptIncomingCall(serverCallId);
          },
          onEnd: () => {
            void engine.hangup('local_hangup');
          },
          onMute: (_serverCallId, muted) => {
            engine.setMuted(muted);
          },
          onVoIPToken: (token, type) => {
            onVoIPTokenRef.current?.(token, type);
          },
        });
      }
    });

    return () => {
      mounted = false;
      unsubTelecom();
    };
  }, [engine]);

  // Clean up active call & timers cleanly on provider unmount.
  useEffect(() => {
    return () => {
      setInCall(false);
      onCallActiveRef.current?.(false);
      engine.destroy();
    };
  }, [engine, setInCall]);

  const startCall = useCallback(
    async (input: {
      callId: string;
      peerUserId: string;
      peerName: string;
      peerImage?: string | null;
      conversationId?: string | null;
      kind: CallKind;
      relayOnly?: boolean;
    }) => {
      return engine.startOutgoingCall(input);
    },
    [engine]
  );

  const acceptCall = useCallback(
    async (callId?: string) => {
      const target = callId ?? engine.getSnapshot().callId;
      if (!target) return { ok: false as const, reason: 'no_active_call' };
      return engine.acceptIncomingCall(target);
    },
    [engine]
  );

  const declineCall = useCallback(
    async (callId?: string) => {
      const snap = engine.getSnapshot();
      if (callId && snap.callId !== callId) return;
      await engine.hangup('declined');
    },
    [engine]
  );

  const hangupCall = useCallback(
    async (reason?: CallEndReason) => {
      await engine.hangup(reason);
    },
    [engine]
  );

  const toggleMute = useCallback(() => {
    engine.setMuted(!engine.getSnapshot().muted);
  }, [engine]);

  const toggleSpeaker = useCallback(() => {
    engine.setSpeakerOn(!engine.getSnapshot().speakerOn);
  }, [engine]);

  const toggleCamera = useCallback(() => {
    engine.setCameraEnabled(!engine.getSnapshot().cameraEnabled);
  }, [engine]);

  const flipCamera = useCallback(() => {
    engine.flipCamera();
  }, [engine]);

  const setRelayOnly = useCallback(
    (relayOnly: boolean) => {
      engine.setRelayOnly(relayOnly);
    },
    [engine]
  );

  const reconcileCallById = useCallback(async (callId: string) => {
    if (!reconcileRef.current) return null;
    try {
      return await reconcileRef.current(callId);
    } catch {
      return null;
    }
  }, []);

  const handleServerSignal = useCallback(
    async (envelope: ServerCallEnvelope) => {
      const normalized = normalizeSignalEnvelope(envelope, selfUserIdRef.current);
      if (!normalized) return;

      const raw = envelope as Record<string, unknown>;
      const payload =
        raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
          ? (raw.payload as Record<string, unknown>)
          : {};

      if (normalized.kind === 'invite') {
        // Ignore self-originated invite echoes on multi-device/broadcast sockets.
        if (
          normalized.fromUserId &&
          selfUserIdRef.current &&
          normalized.fromUserId === selfUserIdRef.current
        ) {
          return;
        }
        const peerName =
          (typeof raw.peerName === 'string' && raw.peerName.trim()) ||
          (typeof raw.fromName === 'string' && raw.fromName.trim()) ||
          normalized.fromUserId ||
          'Relay Caller';
        const peerImage =
          typeof raw.peerImage === 'string'
            ? raw.peerImage
            : typeof payload.peerImage === 'string'
              ? payload.peerImage
              : null;
        const invite: IncomingCallInvite = {
          callId: normalized.callId,
          peerUserId: normalized.fromUserId ?? normalized.toUserId,
          peerName,
          peerImage,
          conversationId: normalized.conversationId ?? null,
          kind: normalized.callKind ?? 'voice',
        };
        await engine.handleIncomingInvite(invite);
        return;
      }

      await engine.handleSignal(normalized);
    },
    [engine]
  );

  const unavailableMessage = useMemo(
    () => requireCallFeatureMessage(capabilities),
    [capabilities]
  );

  const value = useMemo<CallContextValue>(
    () => ({
      capabilities,
      call,
      localStream,
      remoteStream,
      isCallActive,
      isRinging,
      unavailableMessage,
      startCall,
      acceptCall,
      declineCall,
      hangupCall,
      toggleMute,
      toggleSpeaker,
      toggleCamera,
      flipCamera,
      setRelayOnly,
      reconcileCallById,
      handleServerSignal,
    }),
    [
      capabilities,
      call,
      localStream,
      remoteStream,
      isCallActive,
      isRinging,
      unavailableMessage,
      startCall,
      acceptCall,
      declineCall,
      hangupCall,
      toggleMute,
      toggleSpeaker,
      toggleCamera,
      flipCamera,
      setRelayOnly,
      reconcileCallById,
      handleServerSignal,
    ]
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

export function useCall(): CallContextValue {
  const ctx = useContext(CallContext);
  if (!ctx) {
    throw new Error('useCall must be used within CallProvider');
  }
  return ctx;
}
