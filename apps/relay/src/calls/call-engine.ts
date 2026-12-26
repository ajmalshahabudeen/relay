import {
  buildIceConfiguration,
  getCallTelecomAdapter,
  getWebRtcAdapter,
  type CallTelecomAdapter,
  type RtcIceCandidateInitLike,
  type RtcIceServerLike,
  type RtcMediaStreamLike,
  type RtcPeerConnectionLike,
  type RtcSessionDescriptionInitLike,
  type WebRtcAdapter,
} from './native-bridge';

export type CallEngineState =
  | 'idle'
  | 'created'
  | 'ringing'
  | 'connecting'
  | 'active'
  | 'reconnecting'
  | 'ended'
  | 'declined'
  | 'busy'
  | 'missed'
  | 'failed';

export type CallKind = 'voice' | 'video';
export type CallDirection = 'incoming' | 'outgoing';

export type CallEndReason =
  | 'local_hangup'
  | 'remote_hangup'
  | 'declined'
  | 'busy'
  | 'missed_timeout'
  | 'cancelled'
  | 'answered_elsewhere'
  | 'ice_restart_timeout'
  | 'media_unavailable'
  | 'permission_denied'
  | 'error'
  | 'stale_on_server';

export type CallSignalKind =
  | 'invite'
  | 'accept'
  | 'decline'
  | 'busy'
  | 'cancel'
  | 'answered_elsewhere'
  | 'hangup'
  | 'offer'
  | 'answer'
  | 'ice'
  | 'ice_restart';

export type CallSignalMessage = {
  callId: string;
  kind: CallSignalKind;
  toUserId: string;
  fromUserId?: string;
  fromDeviceId?: string;
  conversationId?: string | null;
  callKind?: CallKind;
  sdp?: RtcSessionDescriptionInitLike;
  candidate?: RtcIceCandidateInitLike;
  reason?: CallEndReason | string;
};

export type IncomingCallInvite = {
  callId: string;
  peerUserId: string;
  peerName: string;
  peerImage?: string | null;
  conversationId?: string | null;
  kind: CallKind;
  startedAtMs?: number;
};

export type CallSnapshot = {
  readonly callId: string | null;
  readonly conversationId: string | null;
  readonly peerUserId: string | null;
  readonly peerName: string | null;
  readonly peerImage: string | null;
  readonly kind: CallKind;
  readonly direction: CallDirection | null;
  readonly state: CallEngineState;
  readonly isPolite: boolean;
  readonly muted: boolean;
  readonly speakerOn: boolean;
  readonly cameraEnabled: boolean;
  readonly facingMode: 'user' | 'environment';
  readonly relayOnly: boolean;
  readonly createdAt: number | null;
  readonly answeredAt: number | null;
  readonly endedAt: number | null;
  readonly durationSec: number;
  readonly endReason: CallEndReason | null;
  readonly iceRestartAttempt: number;
  readonly reconnectingSince: number | null;
  readonly pendingIceCount: number;
  readonly hasRemoteStream: boolean;
  readonly error: string | null;
};

export type ServerCallReconciliation = {
  status: CallEngineState;
  acceptedByDeviceId?: string | null;
  expired?: boolean;
};

export type AtomicAcceptResult = {
  won: boolean;
  acceptedByDeviceId?: string | null;
  reason?: string;
};

export type CallEngineDeps = {
  selfUserId: string;
  selfDeviceId: string;
  sendSignal: (msg: CallSignalMessage) => Promise<void> | void;
  getWebRtc?: () => WebRtcAdapter | null;
  getTelecom?: () => CallTelecomAdapter | null;
  fetchIceServers?: () => Promise<RtcIceServerLike[]>;
  reconcileServerCall?: (callId: string) => Promise<ServerCallReconciliation | null>;
  tryAtomicAccept?: (callId: string, deviceId: string) => Promise<AtomicAcceptResult>;
  ringTimeoutMs?: number;
  iceRestartTimeoutMs?: number;
  maxQueuedIceCandidates?: number;
  defaultRelayOnly?: boolean;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
  onBusyRejected?: (invite: IncomingCallInvite) => void;
  onRemoteStream?: (stream: RtcMediaStreamLike | null) => void;
  onLocalStream?: (stream: RtcMediaStreamLike | null) => void;
  onCallEnded?: (snapshot: CallSnapshot) => void;
};

const DEFAULT_RING_TIMEOUT_MS = 45_000;
const DEFAULT_ICE_RESTART_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_QUEUED_ICE = 200;

const TERMINAL_STATES = new Set<CallEngineState>([
  'ended',
  'declined',
  'busy',
  'missed',
  'failed',
]);

function isTerminal(state: CallEngineState): boolean {
  return TERMINAL_STATES.has(state);
}

function isLiveState(state: CallEngineState): boolean {
  return state !== 'idle' && !isTerminal(state);
}

function candidateKey(candidate: RtcIceCandidateInitLike): string {
  return `${candidate.sdpMid ?? ''}|${candidate.sdpMLineIndex ?? ''}|${candidate.candidate}`;
}

export class CallEngine {
  private selfUserId: string;
  private selfDeviceId: string;
  private sendSignal: (msg: CallSignalMessage) => Promise<void> | void;
  private readonly getWebRtc: () => WebRtcAdapter | null;
  private readonly getTelecom: () => CallTelecomAdapter | null;
  private fetchIceServers?: () => Promise<RtcIceServerLike[]>;
  private reconcileServerCall?: (
    callId: string
  ) => Promise<ServerCallReconciliation | null>;
  private tryAtomicAccept?: (
    callId: string,
    deviceId: string
  ) => Promise<AtomicAcceptResult>;
  private readonly ringTimeoutMs: number;
  private readonly iceRestartTimeoutMs: number;
  private readonly maxQueuedIceCandidates: number;
  private readonly now: () => number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (handle: ReturnType<typeof setTimeout>) => void;
  private onBusyRejected?: (invite: IncomingCallInvite) => void;
  private onRemoteStream?: (stream: RtcMediaStreamLike | null) => void;
  private onLocalStream?: (stream: RtcMediaStreamLike | null) => void;
  private onCallEnded?: (snapshot: CallSnapshot) => void;

  private readonly subscribers = new Set<() => void>();

  private state: CallEngineState = 'idle';
  private callId: string | null = null;
  private conversationId: string | null = null;
  private peerUserId: string | null = null;
  private peerName: string | null = null;
  private peerImage: string | null = null;
  private kind: CallKind = 'voice';
  private direction: CallDirection | null = null;
  private isPolite = false;
  private muted = false;
  private speakerOn = false;
  private cameraEnabled = false;
  private facingMode: 'user' | 'environment' = 'user';
  private relayOnly: boolean;
  private createdAt: number | null = null;
  private answeredAt: number | null = null;
  private endedAt: number | null = null;
  private endReason: CallEndReason | null = null;
  private iceRestartAttempt = 0;
  private reconnectingSince: number | null = null;
  private error: string | null = null;

  private pc: RtcPeerConnectionLike | null = null;
  private localStream: RtcMediaStreamLike | null = null;
  private remoteStream: RtcMediaStreamLike | null = null;
  private hasRemoteDescription = false;
  private makingOffer = false;
  private endSignalSent = false;
  private pendingIceCandidates: RtcIceCandidateInitLike[] = [];
  private pendingIceKeys = new Set<string>();
  private seenInviteIds = new Set<string>();
  private queuedOfferBeforeAccept: RtcSessionDescriptionInitLike | null = null;

  private ringTimer: ReturnType<typeof setTimeout> | null = null;
  private iceRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private snapshot: CallSnapshot;

  constructor(deps: CallEngineDeps) {
    this.selfUserId = deps.selfUserId;
    this.selfDeviceId = deps.selfDeviceId;
    this.sendSignal = deps.sendSignal;
    this.getWebRtc = deps.getWebRtc ?? (() => getWebRtcAdapter());
    this.getTelecom = deps.getTelecom ?? (() => getCallTelecomAdapter());
    this.fetchIceServers = deps.fetchIceServers;
    this.reconcileServerCall = deps.reconcileServerCall;
    this.tryAtomicAccept = deps.tryAtomicAccept;
    this.ringTimeoutMs = Math.max(50, deps.ringTimeoutMs ?? DEFAULT_RING_TIMEOUT_MS);
    this.iceRestartTimeoutMs = Math.max(
      50,
      deps.iceRestartTimeoutMs ?? DEFAULT_ICE_RESTART_TIMEOUT_MS
    );
    this.maxQueuedIceCandidates = Math.max(
      10,
      deps.maxQueuedIceCandidates ?? DEFAULT_MAX_QUEUED_ICE
    );
    this.relayOnly = Boolean(deps.defaultRelayOnly);
    this.now = deps.now ?? (() => Date.now());
    this.setTimeoutFn = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn = deps.clearTimeoutFn ?? ((h) => clearTimeout(h));
    this.onBusyRejected = deps.onBusyRejected;
    this.onRemoteStream = deps.onRemoteStream;
    this.onLocalStream = deps.onLocalStream;
    this.onCallEnded = deps.onCallEnded;

    this.snapshot = this.buildSnapshot();
  }

  getSnapshot = (): CallSnapshot => {
    if (this.answeredAt !== null && this.endedAt === null) {
      const liveDuration = Math.max(0, Math.floor((this.now() - this.answeredAt) / 1_000));
      if (liveDuration !== this.snapshot.durationSec) {
        this.snapshot = this.buildSnapshot();
      }
    }
    return this.snapshot;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  };

  setIdentity(userId: string, deviceId: string): void {
    this.selfUserId = userId;
    this.selfDeviceId = deviceId;
  }

  updateCallbacks(
    callbacks: Partial<
      Pick<
        CallEngineDeps,
        | 'sendSignal'
        | 'fetchIceServers'
        | 'reconcileServerCall'
        | 'tryAtomicAccept'
        | 'onBusyRejected'
        | 'onRemoteStream'
        | 'onLocalStream'
        | 'onCallEnded'
      >
    >
  ): void {
    if (callbacks.sendSignal) this.sendSignal = callbacks.sendSignal;
    if ('fetchIceServers' in callbacks) this.fetchIceServers = callbacks.fetchIceServers;
    if ('reconcileServerCall' in callbacks) {
      this.reconcileServerCall = callbacks.reconcileServerCall;
    }
    if ('tryAtomicAccept' in callbacks) this.tryAtomicAccept = callbacks.tryAtomicAccept;
    if ('onBusyRejected' in callbacks) this.onBusyRejected = callbacks.onBusyRejected;
    if ('onRemoteStream' in callbacks) this.onRemoteStream = callbacks.onRemoteStream;
    if ('onLocalStream' in callbacks) this.onLocalStream = callbacks.onLocalStream;
    if ('onCallEnded' in callbacks) this.onCallEnded = callbacks.onCallEnded;
  }

  isCallActive(): boolean {
    return isLiveState(this.state);
  }

  async startOutgoingCall(input: {
    callId: string;
    peerUserId: string;
    peerName: string;
    peerImage?: string | null;
    conversationId?: string | null;
    kind: CallKind;
    relayOnly?: boolean;
  }): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (isLiveState(this.state)) {
      return { ok: false, reason: 'already_in_call' };
    }

    this.resetCallFields();
    this.callId = input.callId;
    this.peerUserId = input.peerUserId;
    this.peerName = input.peerName;
    this.peerImage = input.peerImage ?? null;
    this.conversationId = input.conversationId ?? null;
    this.kind = input.kind;
    this.direction = 'outgoing';
    // Outgoing caller is impolite on glare collisions (callee is polite).
    this.isPolite = false;
    this.cameraEnabled = input.kind === 'video';
    this.speakerOn = input.kind === 'video';
    if (input.relayOnly !== undefined) this.relayOnly = input.relayOnly;
    this.createdAt = this.now();
    this.endSignalSent = false;
    this.state = 'created';
    this.emit();

    const webrtc = this.getWebRtc();
    if (!webrtc) {
      this.finishCall('failed', 'media_unavailable', 'WebRTC is unavailable in this build.');
      return { ok: false, reason: 'media_unavailable' };
    }

    try {
      await this.getTelecom()?.startOutgoingCall?.({
        callId: input.callId,
        peerName: input.peerName,
        hasVideo: input.kind === 'video',
      });
    } catch {
      // Non-fatal: continue with in-app call UI if telecom rejects.
    }

    try {
      this.localStream = await webrtc.getUserMedia({
        audio: true,
        video: input.kind === 'video' ? { facingMode: this.facingMode } : false,
      });
      this.onLocalStream?.(this.localStream);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone/camera permission denied.';
      this.finishCall('failed', 'permission_denied', msg);
      return { ok: false, reason: 'permission_denied' };
    }

    await this.ensurePeerConnection(webrtc);
    this.state = 'ringing';
    this.armRingTimeout();
    this.emit();

    await this.safeSendSignal({
      callId: input.callId,
      kind: 'invite',
      toUserId: input.peerUserId,
      conversationId: input.conversationId ?? null,
      callKind: input.kind,
    });

    return { ok: true };
  }

  async handleIncomingInvite(
    invite: IncomingCallInvite
  ): Promise<{ acceptedToRing: boolean; reason?: string }> {
    // Dedup repeat WS/push deliveries of the exact same callId.
    if (this.callId === invite.callId || this.seenInviteIds.has(invite.callId)) {
      return { acceptedToRing: false, reason: 'duplicate_invite' };
    }

    // Already in another call -> auto-send busy without disturbing active call.
    if (isLiveState(this.state)) {
      await this.safeSendSignal({
        callId: invite.callId,
        kind: 'busy',
        toUserId: invite.peerUserId,
        conversationId: invite.conversationId ?? null,
        reason: 'busy',
      });
      this.onBusyRejected?.(invite);
      return { acceptedToRing: false, reason: 'busy' };
    }

    // Reconcile server state before ringing to suppress stale/expired push invites.
    if (this.reconcileServerCall) {
      try {
        const remote = await this.reconcileServerCall(invite.callId);
        if (
          remote &&
          (remote.expired ||
            isTerminal(remote.status) ||
            (remote.acceptedByDeviceId && remote.acceptedByDeviceId !== this.selfDeviceId))
        ) {
          this.seenInviteIds.add(invite.callId);
          return { acceptedToRing: false, reason: 'stale_on_server' };
        }
      } catch {
        // Proceed conservatively if reconciliation fails transiently.
      }
    }

    this.seenInviteIds.add(invite.callId);
    this.resetCallFields();
    this.callId = invite.callId;
    this.peerUserId = invite.peerUserId;
    this.peerName = invite.peerName;
    this.peerImage = invite.peerImage ?? null;
    this.conversationId = invite.conversationId ?? null;
    this.kind = invite.kind;
    this.direction = 'incoming';
    this.isPolite = true;
    this.cameraEnabled = invite.kind === 'video';
    this.speakerOn = invite.kind === 'video';
    this.createdAt = invite.startedAtMs ?? this.now();
    this.endSignalSent = false;
    this.state = 'ringing';
    this.armRingTimeout();
    this.emit();

    try {
      await this.getTelecom()?.reportIncomingCall?.({
        callId: invite.callId,
        peerName: invite.peerName,
        peerId: invite.peerUserId,
        hasVideo: invite.kind === 'video',
        avatarUrl: invite.peerImage ?? null,
      });
    } catch {
      // Fallback to in-app overlay silently.
    }

    return { acceptedToRing: true };
  }

  async acceptIncomingCall(
    callId: string
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.callId !== callId || this.direction !== 'incoming' || this.state !== 'ringing') {
      return { ok: false, reason: 'invalid_state' };
    }

    this.clearRingTimeout();

    // Atomic first-accept win across devices before opening microphone/camera.
    if (this.tryAtomicAccept) {
      let win: AtomicAcceptResult;
      try {
        win = await this.tryAtomicAccept(callId, this.selfDeviceId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to accept call.';
        this.finishCall('failed', 'error', msg);
        return { ok: false, reason: 'error' };
      }
      if (!win.won) {
        this.endSignalSent = true;
        this.finishCall('ended', 'answered_elsewhere', 'Call answered on another device.');
        return { ok: false, reason: 'answered_elsewhere' };
      }
    }

    const webrtc = this.getWebRtc();
    if (!webrtc) {
      this.finishCall('failed', 'media_unavailable', 'WebRTC is unavailable in this build.');
      return { ok: false, reason: 'media_unavailable' };
    }

    try {
      this.localStream = await webrtc.getUserMedia({
        audio: true,
        video: this.kind === 'video' ? { facingMode: this.facingMode } : false,
      });
      this.onLocalStream?.(this.localStream);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone/camera permission denied.';
      this.finishCall('failed', 'permission_denied', msg);
      return { ok: false, reason: 'permission_denied' };
    }

    this.state = 'connecting';
    this.emit();

    await this.ensurePeerConnection(webrtc);
    if (this.peerUserId) {
      await this.safeSendSignal({
        callId,
        kind: 'accept',
        toUserId: this.peerUserId,
        conversationId: this.conversationId,
      });
    }

    try {
      await this.getTelecom()?.answerCall?.(callId);
    } catch {
      // Non-fatal.
    }

    if (this.queuedOfferBeforeAccept) {
      const pendingOffer = this.queuedOfferBeforeAccept;
      this.queuedOfferBeforeAccept = null;
      await this.handleRemoteOffer(pendingOffer);
    }

    return { ok: true };
  }

  async handleSignal(msg: CallSignalMessage): Promise<void> {
    if (msg.kind === 'invite') {
      await this.handleIncomingInvite({
        callId: msg.callId,
        peerUserId: msg.fromUserId ?? msg.toUserId,
        peerName: msg.fromUserId ?? 'Relay Caller',
        conversationId: msg.conversationId ?? null,
        kind: msg.callKind ?? 'voice',
      });
      return;
    }

    if (this.callId !== msg.callId || isTerminal(this.state)) {
      return;
    }

    switch (msg.kind) {
      case 'accept': {
        if (this.direction !== 'outgoing' || this.state !== 'ringing') return;
        this.clearRingTimeout();
        this.state = 'connecting';
        this.emit();
        await this.createAndSendOffer(false);
        return;
      }
      case 'decline': {
        this.endSignalSent = true;
        this.finishCall('declined', 'declined');
        return;
      }
      case 'busy': {
        this.endSignalSent = true;
        this.finishCall('busy', 'busy');
        return;
      }
      case 'cancel': {
        this.endSignalSent = true;
        this.finishCall('missed', 'cancelled');
        return;
      }
      case 'answered_elsewhere': {
        this.endSignalSent = true;
        this.finishCall('ended', 'answered_elsewhere');
        return;
      }
      case 'hangup': {
        this.endSignalSent = true;
        this.finishCall('ended', 'remote_hangup');
        return;
      }
      case 'offer': {
        if (!msg.sdp) return;
        if (this.direction === 'incoming' && this.state === 'ringing') {
          this.queuedOfferBeforeAccept = msg.sdp;
          return;
        }
        await this.handleRemoteOffer(msg.sdp);
        return;
      }
      case 'answer': {
        if (!msg.sdp || !this.pc) return;
        try {
          await this.pc.setRemoteDescription(msg.sdp);
          this.hasRemoteDescription = true;
          await this.flushPendingIceCandidates();
          this.markConnectedIfReady();
        } catch (err) {
          this.error = err instanceof Error ? err.message : 'Failed to apply remote answer.';
          this.emit();
        }
        return;
      }
      case 'ice': {
        if (!msg.candidate) return;
        await this.handleRemoteIceCandidate(msg.candidate);
        return;
      }
      case 'ice_restart': {
        // Polite peer asks impolite caller to restart ICE if needed.
        if (!this.isPolite && (this.state === 'active' || this.state === 'reconnecting')) {
          await this.createAndSendOffer(true);
        }
        return;
      }
    }
  }

  /** Triggered by AppLifecycleManager on network switches during a call. */
  async handleNetworkChange(): Promise<void> {
    if (this.state !== 'active' && this.state !== 'connecting' && this.state !== 'reconnecting') {
      return;
    }
    if (!this.pc || !this.callId || !this.peerUserId) return;

    this.iceRestartAttempt += 1;
    if (this.reconnectingSince === null) {
      this.reconnectingSince = this.now();
    }
    this.state = 'reconnecting';
    this.armIceRestartTimeout();
    this.emit();

    if (!this.isPolite) {
      this.pc.restartIce?.();
      await this.createAndSendOffer(true);
    } else {
      await this.safeSendSignal({
        callId: this.callId,
        kind: 'ice_restart',
        toUserId: this.peerUserId,
        conversationId: this.conversationId,
      });
    }
  }

  /** Idempotent call termination. Sends hangup/decline/cancel at most once and cleans all resources. */
  async hangup(reason?: CallEndReason): Promise<void> {
    if (this.state === 'idle' || isTerminal(this.state)) {
      this.cleanupMediaAndTimers();
      return;
    }

    const callId = this.callId;
    const peerUserId = this.peerUserId;
    const resolvedReason: CallEndReason =
      reason ??
      (this.direction === 'incoming' && this.state === 'ringing'
        ? 'declined'
        : this.direction === 'outgoing' && this.state === 'ringing'
          ? 'cancelled'
          : 'local_hangup');

    const nextState: CallEngineState =
      resolvedReason === 'declined'
        ? 'declined'
        : resolvedReason === 'busy'
          ? 'busy'
          : resolvedReason === 'missed_timeout' || resolvedReason === 'cancelled'
            ? this.direction === 'incoming'
              ? 'missed'
              : 'ended'
            : resolvedReason === 'ice_restart_timeout' ||
                resolvedReason === 'media_unavailable' ||
                resolvedReason === 'permission_denied' ||
                resolvedReason === 'error'
              ? 'failed'
              : 'ended';

    if (!this.endSignalSent && callId && peerUserId) {
      this.endSignalSent = true;
      const signalKind: CallSignalKind =
        resolvedReason === 'declined'
          ? 'decline'
          : resolvedReason === 'cancelled'
            ? 'cancel'
            : resolvedReason === 'busy'
              ? 'busy'
              : 'hangup';
      await this.safeSendSignal({
        callId,
        kind: signalKind,
        toUserId: peerUserId,
        conversationId: this.conversationId,
        reason: resolvedReason,
      });
    }

    this.finishCall(nextState, resolvedReason);
  }

  /** Used by PC connectionState callbacks and tests when ICE/DTLS settles. */
  handleConnectionStateChange(next: string): void {
    if (isTerminal(this.state) || this.state === 'idle') return;
    if (next === 'connected' || next === 'completed') {
      this.clearIceRestartTimeout();
      this.reconnectingSince = null;
      if (this.answeredAt === null) {
        this.answeredAt = this.now();
      }
      const prevState = this.state;
      this.state = 'active';
      this.emit();

      if (prevState !== 'active' && this.callId) {
        const telecom = this.getTelecom();
        if (this.direction === 'outgoing') {
          void telecom?.reportOutgoingCallConnected?.(this.callId);
        } else {
          void telecom?.fulfillIncomingCallConnected?.(this.callId);
        }
      }
    } else if (next === 'disconnected' && this.state === 'active') {
      void this.handleNetworkChange();
    } else if (next === 'failed') {
      if (this.state === 'active' || this.state === 'connecting') {
        void this.handleNetworkChange();
      } else {
        this.finishCall('failed', 'error', 'Peer connection failed.');
      }
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.localStream) {
      for (const track of this.getAudioTracks(this.localStream)) {
        track.enabled = !muted;
      }
    }
    if (this.callId) {
      void this.getTelecom()?.setMuted?.(this.callId, muted);
    }
    this.emit();
  }

  setSpeakerOn(speakerOn: boolean): void {
    this.speakerOn = speakerOn;
    if (this.callId) {
      void this.getTelecom()?.setSpeakerOn?.(this.callId, speakerOn);
    }
    this.emit();
  }

  setCameraEnabled(enabled: boolean): void {
    this.cameraEnabled = enabled;
    if (this.localStream) {
      for (const track of this.getVideoTracks(this.localStream)) {
        track.enabled = enabled;
      }
    }
    this.emit();
  }

  flipCamera(): void {
    this.facingMode = this.facingMode === 'user' ? 'environment' : 'user';
    if (this.localStream) {
      for (const track of this.getVideoTracks(this.localStream)) {
        track._switchCamera?.();
      }
    }
    this.emit();
  }

  setRelayOnly(relayOnly: boolean): void {
    if (this.relayOnly === relayOnly) return;
    this.relayOnly = relayOnly;
    this.emit();
    if (this.state === 'active' || this.state === 'reconnecting') {
      void this.handleNetworkChange();
    }
  }

  destroy(): void {
    this.cleanupMediaAndTimers();
    this.subscribers.clear();
  }

  private async ensurePeerConnection(webrtc: WebRtcAdapter): Promise<void> {
    if (this.pc) return;
    let iceServers: RtcIceServerLike[] = [];
    if (this.fetchIceServers) {
      try {
        iceServers = await this.fetchIceServers();
      } catch {
        iceServers = [];
      }
    }

    const config = buildIceConfiguration({
      iceServers,
      relayOnly: this.relayOnly,
    });
    const pc = webrtc.createPeerConnection(config);
    this.pc = pc;
    this.hasRemoteDescription = false;

    if (this.localStream) {
      if (pc.addTrack) {
        for (const track of this.localStream.getTracks()) {
          pc.addTrack(track, this.localStream);
        }
      } else if (pc.addStream) {
        pc.addStream(this.localStream);
      }
    }

    pc.onicecandidate = (event) => {
      if (!event.candidate || !this.callId || !this.peerUserId) return;
      void this.safeSendSignal({
        callId: this.callId,
        kind: 'ice',
        toUserId: this.peerUserId,
        conversationId: this.conversationId,
        candidate: event.candidate,
      });
    };

    pc.ontrack = (event) => {
      const stream = event.streams?.[0] ?? null;
      if (stream) {
        this.remoteStream = stream;
        this.onRemoteStream?.(stream);
        this.emit();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState) {
        this.handleConnectionStateChange(pc.connectionState);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState && !pc.connectionState) {
        this.handleConnectionStateChange(pc.iceConnectionState);
      }
    };
  }

  private async createAndSendOffer(iceRestart: boolean): Promise<void> {
    if (!this.pc || !this.callId || !this.peerUserId) return;
    try {
      this.makingOffer = true;
      const offer = await this.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      await this.pc.setLocalDescription(offer);
      await this.safeSendSignal({
        callId: this.callId,
        kind: 'offer',
        toUserId: this.peerUserId,
        conversationId: this.conversationId,
        sdp: offer,
      });
    } catch (err) {
      this.error = err instanceof Error ? err.message : 'Failed to create SDP offer.';
      this.emit();
    } finally {
      this.makingOffer = false;
    }
  }

  private async handleRemoteOffer(sdp: RtcSessionDescriptionInitLike): Promise<void> {
    const webrtc = this.getWebRtc();
    if (!webrtc || !this.callId || !this.peerUserId) return;
    await this.ensurePeerConnection(webrtc);
    if (!this.pc) return;

    const offerCollision =
      this.makingOffer ||
      (this.pc.signalingState !== undefined && this.pc.signalingState !== 'stable');

    if (offerCollision && !this.isPolite) {
      // Impolite peer ignores colliding offer (Perfect Negotiation).
      return;
    }

    try {
      await this.pc.setRemoteDescription(sdp);
      this.hasRemoteDescription = true;
      await this.flushPendingIceCandidates();

      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      await this.safeSendSignal({
        callId: this.callId,
        kind: 'answer',
        toUserId: this.peerUserId,
        conversationId: this.conversationId,
        sdp: answer,
      });
      this.markConnectedIfReady();
    } catch (err) {
      this.error = err instanceof Error ? err.message : 'Failed to handle remote offer.';
      this.emit();
    }
  }

  private async handleRemoteIceCandidate(candidate: RtcIceCandidateInitLike): Promise<void> {
    const key = candidateKey(candidate);
    if (this.pendingIceKeys.has(key)) return;

    if (!this.pc || !this.hasRemoteDescription) {
      if (this.pendingIceCandidates.length < this.maxQueuedIceCandidates) {
        this.pendingIceCandidates.push(candidate);
        this.pendingIceKeys.add(key);
        this.emit();
      }
      return;
    }

    this.pendingIceKeys.add(key);
    try {
      await this.pc.addIceCandidate(candidate);
    } catch {
      // Non-fatal candidate rejection.
    }
  }

  private async flushPendingIceCandidates(): Promise<void> {
    if (!this.pc || !this.hasRemoteDescription || this.pendingIceCandidates.length === 0) {
      return;
    }
    const queue = this.pendingIceCandidates.splice(0, this.pendingIceCandidates.length);
    for (const candidate of queue) {
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale or incompatible candidate.
      }
    }
    this.emit();
  }

  private markConnectedIfReady(): void {
    const conn = this.pc?.connectionState ?? this.pc?.iceConnectionState;
    if (conn === 'connected' || conn === 'completed') {
      this.handleConnectionStateChange(conn);
    }
  }

  private armRingTimeout(): void {
    this.clearRingTimeout();
    const callIdAtArm = this.callId;
    this.ringTimer = this.setTimeoutFn(() => {
      this.ringTimer = null;
      if (this.callId === callIdAtArm && this.state === 'ringing') {
        void this.hangup('missed_timeout');
      }
    }, this.ringTimeoutMs);
  }

  private clearRingTimeout(): void {
    if (this.ringTimer !== null) {
      this.clearTimeoutFn(this.ringTimer);
      this.ringTimer = null;
    }
  }

  private armIceRestartTimeout(): void {
    this.clearIceRestartTimeout();
    const callIdAtArm = this.callId;
    this.iceRestartTimer = this.setTimeoutFn(() => {
      this.iceRestartTimer = null;
      if (this.callId === callIdAtArm && this.state === 'reconnecting') {
        this.finishCall('failed', 'ice_restart_timeout', 'Connection could not be restored.');
      }
    }, this.iceRestartTimeoutMs);
  }

  private clearIceRestartTimeout(): void {
    if (this.iceRestartTimer !== null) {
      this.clearTimeoutFn(this.iceRestartTimer);
      this.iceRestartTimer = null;
    }
  }

  private finishCall(
    terminalState: CallEngineState,
    reason: CallEndReason,
    errorMessage?: string
  ): void {
    if (isTerminal(this.state)) return;
    const endedCallId = this.callId;
    this.state = terminalState;
    this.endReason = reason;
    this.endedAt = this.now();
    this.reconnectingSince = null;
    if (errorMessage) this.error = errorMessage;

    this.cleanupMediaAndTimers();
    this.emit();

    if (endedCallId) {
      try {
        void this.getTelecom()?.reportCallEnded?.(endedCallId, reason);
      } catch {
        // Ignore telecom cleanup failures.
      }
      try {
        void this.getTelecom()?.endCall?.(endedCallId);
      } catch {
        // Ignore telecom cleanup failures.
      }
    }

    this.onCallEnded?.(this.snapshot);
  }

  private cleanupMediaAndTimers(): void {
    this.clearRingTimeout();
    this.clearIceRestartTimeout();

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors.
        }
      }
      this.localStream = null;
      this.onLocalStream?.(null);
    }

    if (this.remoteStream) {
      this.remoteStream = null;
      this.onRemoteStream?.(null);
    }

    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.ontrack = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      try {
        this.pc.close();
      } catch {
        // Ignore close errors.
      }
      this.pc = null;
    }

    this.hasRemoteDescription = false;
    this.makingOffer = false;
    this.queuedOfferBeforeAccept = null;
    this.pendingIceCandidates = [];
    this.pendingIceKeys.clear();
  }

  private resetCallFields(): void {
    this.cleanupMediaAndTimers();
    this.callId = null;
    this.conversationId = null;
    this.peerUserId = null;
    this.peerName = null;
    this.peerImage = null;
    this.direction = null;
    this.isPolite = false;
    this.muted = false;
    this.speakerOn = false;
    this.cameraEnabled = false;
    this.createdAt = null;
    this.answeredAt = null;
    this.endedAt = null;
    this.endReason = null;
    this.iceRestartAttempt = 0;
    this.reconnectingSince = null;
    this.error = null;
    this.endSignalSent = false;
  }

  private getAudioTracks(stream: RtcMediaStreamLike) {
    return stream.getAudioTracks
      ? stream.getAudioTracks()
      : stream.getTracks().filter((t) => t.kind === 'audio');
  }

  private getVideoTracks(stream: RtcMediaStreamLike) {
    return stream.getVideoTracks
      ? stream.getVideoTracks()
      : stream.getTracks().filter((t) => t.kind === 'video');
  }

  private async safeSendSignal(msg: CallSignalMessage): Promise<void> {
    try {
      await this.sendSignal({
        ...msg,
        fromUserId: msg.fromUserId ?? this.selfUserId,
        fromDeviceId: msg.fromDeviceId ?? this.selfDeviceId,
      });
    } catch {
      // Signaling transport handles retries / WS reconnects.
    }
  }

  private buildSnapshot(): CallSnapshot {
    const durationSec =
      this.answeredAt === null
        ? 0
        : Math.max(0, Math.floor(((this.endedAt ?? this.now()) - this.answeredAt) / 1_000));
    return {
      callId: this.callId,
      conversationId: this.conversationId,
      peerUserId: this.peerUserId,
      peerName: this.peerName,
      peerImage: this.peerImage,
      kind: this.kind,
      direction: this.direction,
      state: this.state,
      isPolite: this.isPolite,
      muted: this.muted,
      speakerOn: this.speakerOn,
      cameraEnabled: this.cameraEnabled,
      facingMode: this.facingMode,
      relayOnly: this.relayOnly,
      createdAt: this.createdAt,
      answeredAt: this.answeredAt,
      endedAt: this.endedAt,
      durationSec,
      endReason: this.endReason,
      iceRestartAttempt: this.iceRestartAttempt,
      reconnectingSince: this.reconnectingSince,
      pendingIceCount: this.pendingIceCandidates.length,
      hasRemoteStream: this.remoteStream !== null,
      error: this.error,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.subscribers) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors.
      }
    }
  }
}
