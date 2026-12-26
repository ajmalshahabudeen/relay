import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import {
  Camera,
  ChevronDown,
  Lock,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RefreshCw,
  Shield,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CallVideoView } from '@/calls/call-media-view';
import { RelayAvatar } from '@/components/avatar';
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Radii } from '@/constants/theme';
import { formatDuration } from '@/lib/format';
import { setRelayOnlyCalls } from '@/lib/secure-storage';
import { useCall } from '@/providers/call-provider';
import { useRelay } from '@/providers/relay-provider';

const TERMINAL_CALL_STATES = new Set(['ended', 'declined', 'busy', 'missed', 'failed']);

export default function CallScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const routeCallId = typeof params.id === 'string' && params.id.trim() ? params.id.trim() : null;

  const {
    capabilities,
    call,
    localStream,
    remoteStream,
    unavailableMessage,
    acceptCall,
    declineCall,
    hangupCall,
    toggleMute,
    toggleSpeaker,
    toggleCamera,
    flipCamera,
    setRelayOnly,
    reconcileCallById,
  } = useCall();
  const { users, conversations, calls, serverUrl, prefs, activeCall } = useRelay();
  const insets = useSafeAreaInsets();

  const [reconcilingState, setReconcilingState] = useState<{
    callId: string;
    expired: boolean;
    status: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState<number>(0);
  const [busyAction, setBusyAction] = useState(false);

  const actionGuardRef = useRef(false);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pulse = useSharedValue(0);

  // Reconcile server state for deep-linked /call/[id] routes before showing ringing UI.
  useEffect(() => {
    if (!routeCallId || call.callId === routeCallId) return;
    let cancelled = false;
    void reconcileCallById(routeCallId).then((res) => {
      if (cancelled) return;
      if (!res) {
        setReconcilingState({ callId: routeCallId, expired: true, status: 'ended' });
        return;
      }
      setReconcilingState({
        callId: routeCallId,
        expired: Boolean(res.expired) || TERMINAL_CALL_STATES.has(res.status),
        status: res.status,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [call.callId, reconcileCallById, routeCallId]);

  const effectiveCall = call.callId ? call : null;
  const routeReconcile =
    routeCallId && reconcilingState?.callId === routeCallId ? reconcilingState : null;

  const fallbackCallRecord = useMemo(
    () => (routeCallId ? calls.find((c) => c.id === routeCallId) ?? null : null),
    [calls, routeCallId]
  );

  const fallbackActive =
    activeCall && (!routeCallId || activeCall.callId === routeCallId) ? activeCall : null;

  const peerUserId =
    effectiveCall?.peerUserId ??
    fallbackActive?.peerUserId ??
    (fallbackCallRecord
      ? fallbackCallRecord.direction === 'incoming'
        ? fallbackCallRecord.callerId
        : fallbackCallRecord.calleeId
      : null);

  const peerRecord = useMemo(() => {
    if (!peerUserId) return null;
    const direct = users.find((u) => u.id === peerUserId);
    if (direct) return direct;
    for (const conv of conversations) {
      const member = conv.members.find((m) => m.userId === peerUserId);
      if (member) return member.user;
    }
    return fallbackCallRecord?.peer ?? null;
  }, [conversations, fallbackCallRecord, peerUserId, users]);

  const peerName =
    effectiveCall?.peerName ??
    fallbackActive?.peerName ??
    peerRecord?.name ??
    'Relay Caller';
  const peerImage =
    effectiveCall?.peerImage ?? fallbackActive?.peerImage ?? peerRecord?.image ?? null;
  const effectiveKind =
    effectiveCall?.kind ?? fallbackActive?.kind ?? fallbackCallRecord?.kind ?? 'voice';
  const effectiveState = effectiveCall?.state ?? routeReconcile?.status ?? 'ended';
  const effectiveDirection =
    effectiveCall?.direction ??
    fallbackActive?.direction ??
    fallbackCallRecord?.direction ??
    'outgoing';

  const isRinging =
    effectiveState === 'created' ||
    effectiveState === 'ringing' ||
    effectiveState === 'connecting' ||
    effectiveState === 'reconnecting';

  useEffect(() => {
    if (isRinging && !prefs.reducedMotion) {
      pulse.value = withRepeat(
        withTiming(1, { duration: 1900, easing: Easing.out(Easing.cubic) }),
        -1,
        false
      );
    } else {
      pulse.value = 0;
    }
  }, [isRinging, prefs.reducedMotion, pulse]);

  const outerRingStyle = useAnimatedStyle(() => ({
    opacity: isRinging ? 0.34 * (1 - pulse.value) : 0.14,
    transform: [{ scale: 1 + pulse.value * 0.42 }],
  }));

  const midRingStyle = useAnimatedStyle(() => ({
    opacity: isRinging ? 0.24 * (1 - pulse.value * 0.7) : 0.1,
    transform: [{ scale: 1 + pulse.value * 0.22 }],
  }));

  // Sample wall clock inside interval; elapsed duration stays anchored to answeredAt.
  useEffect(() => {
    if (effectiveState !== 'active' && effectiveState !== 'reconnecting') return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [effectiveState]);

  // Auto-dismiss shortly after call reaches a terminal state.
  useEffect(() => {
    if (!effectiveCall || !TERMINAL_CALL_STATES.has(effectiveCall.state)) return;
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)/chats');
    }, 900);
    return () => {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };
  }, [effectiveCall]);

  const displaySeconds = useMemo(() => {
    if (!effectiveCall?.answeredAt) return effectiveCall?.durationSec ?? 0;
    const endMs = effectiveCall.endedAt ?? Math.max(effectiveCall.answeredAt, nowMs);
    return Math.max(
      effectiveCall.durationSec,
      Math.floor((endMs - effectiveCall.answeredAt) / 1000)
    );
  }, [effectiveCall, nowMs]);

  const statusText = useMemo(() => {
    if (routeCallId && !effectiveCall && !routeReconcile) {
      return 'Checking call…';
    }
    switch (effectiveState) {
      case 'active':
        return formatDuration(displaySeconds);
      case 'reconnecting':
        return 'Reconnecting…';
      case 'connecting':
        return 'Connecting…';
      case 'created':
        return 'Calling…';
      case 'ringing':
        return effectiveDirection === 'incoming'
          ? `Incoming ${effectiveKind} call`
          : 'Ringing…';
      case 'declined':
        return 'Call declined';
      case 'busy':
        return 'Line busy';
      case 'missed':
        return 'Missed call';
      case 'failed':
        return effectiveCall?.error || 'Call failed';
      case 'ended':
        return effectiveCall?.endReason === 'answered_elsewhere'
          ? 'Answered on another device'
          : 'Call ended';
      default:
        return 'Connecting…';
    }
  }, [
    displaySeconds,
    effectiveCall,
    effectiveDirection,
    effectiveKind,
    effectiveState,
    routeCallId,
    routeReconcile,
  ]);

  const runGuarded = useCallback(async (fn: () => Promise<void>) => {
    if (actionGuardRef.current) return;
    actionGuardRef.current = true;
    setBusyAction(true);
    try {
      await fn();
    } finally {
      actionGuardRef.current = false;
      setBusyAction(false);
    }
  }, []);

  const handleHangup = useCallback(() => {
    void runGuarded(async () => {
      await hangupCall();
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)/chats');
    });
  }, [hangupCall, runGuarded]);

  const handleDecline = useCallback(() => {
    void runGuarded(async () => {
      await declineCall(effectiveCall?.callId ?? routeCallId ?? undefined);
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)/chats');
    });
  }, [declineCall, effectiveCall?.callId, routeCallId, runGuarded]);

  const handleAccept = useCallback(() => {
    void runGuarded(async () => {
      await acceptCall(effectiveCall?.callId ?? routeCallId ?? undefined);
    });
  }, [acceptCall, effectiveCall?.callId, routeCallId, runGuarded]);

  const handleToggleRelayOnly = useCallback(() => {
    const next = !call.relayOnly;
    setRelayOnly(next);
    void setRelayOnlyCalls(next);
  }, [call.relayOnly, setRelayOnly]);

  const showEndedFallback =
    !effectiveCall && (!routeCallId || Boolean(routeReconcile?.expired));

  if (showEndedFallback) {
    return (
      <View style={[styles.root, styles.endedWrap]}>
        <LinearGradient
          colors={['#0A1105', '#050507', '#000000']}
          style={StyleSheet.absoluteFill}
        />
        <Text style={styles.endedText}>{statusText}</Text>
        <Pressable
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace('/(tabs)/chats');
          }}
          style={styles.endedBtn}>
          <Text style={styles.endedBtnText}>Return to chats</Text>
        </Pressable>
      </View>
    );
  }

  const isIncomingRinging = effectiveDirection === 'incoming' && effectiveState === 'ringing';
  const showRemoteVideo =
    effectiveKind === 'video' && Boolean(remoteStream) && capabilities.webrtc;
  const showLocalPip =
    effectiveKind === 'video' &&
    Boolean(localStream) &&
    call.cameraEnabled &&
    capabilities.webrtc;

  const isErrorTone =
    effectiveState === 'declined' ||
    effectiveState === 'busy' ||
    effectiveState === 'missed' ||
    effectiveState === 'failed';

  return (
    <View style={styles.root}>
      <LinearGradient
        colors={
          effectiveState === 'active'
            ? ['#102107', '#060906', '#000000']
            : ['#0B0F08', '#050507', '#000000']
        }
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      {showRemoteVideo ? (
        <CallVideoView
          stream={remoteStream}
          objectFit="cover"
          style={StyleSheet.absoluteFill}
        />
      ) : null}

      {showLocalPip ? (
        <Pressable
          accessibilityLabel="Flip camera preview"
          onPress={flipCamera}
          style={[styles.pipWrap, { top: Math.max(insets.top + 68, 78) }]}>
          <CallVideoView
            stream={localStream}
            mirror={call.facingMode === 'user'}
            muted
            objectFit="cover"
            zOrder={1}
            style={styles.pipVideo}
          />
        </Pressable>
      ) : null}

      {/* Top header */}
      <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 14, 24) }]}>
        <Pressable
          accessibilityLabel="Minimize call"
          onPress={() => {
            if (router.canGoBack()) router.back();
          }}
          style={styles.minBtn}>
          <ChevronDown size={22} color="#F7F7F5" />
        </Pressable>

        <View style={styles.kindPill}>
          {effectiveKind === 'video' ? (
            <Video size={13} color={Brand.lime} />
          ) : (
            <Phone size={13} color={Brand.lime} />
          )}
          <Text style={styles.kindPillText}>
            {effectiveKind === 'video' ? 'Video call' : 'Voice call'}
          </Text>
        </View>

        <Pressable
          accessibilityLabel={
            call.relayOnly ? 'Disable relay-only IP privacy' : 'Enable relay-only IP privacy'
          }
          onPress={handleToggleRelayOnly}
          style={[styles.minBtn, call.relayOnly ? styles.relayActiveBtn : null]}>
          {call.relayOnly ? (
            <Shield size={16} color={Brand.limeInk} />
          ) : (
            <Lock size={15} color="rgba(247,247,245,0.72)" />
          )}
        </Pressable>
      </View>

      {/* Center caller identity (hidden behind remote video once streaming) */}
      <View style={styles.heroArea}>
        {!showRemoteVideo ? (
          <View style={styles.avatarStage}>
            <Animated.View style={[styles.ringOuter, outerRingStyle]} />
            <Animated.View style={[styles.ringMid, midRingStyle]} />
            <View style={styles.avatarBorder}>
              <RelayAvatar
                name={peerName}
                image={peerImage}
                seed={peerUserId ?? routeCallId ?? 'caller'}
                size={124}
                serverUrl={serverUrl ?? undefined}
                online={effectiveState === 'active'}
              />
            </View>
          </View>
        ) : (
          <View style={styles.videoSpacer} />
        )}

        <View style={styles.identityBlock}>
          <Text numberOfLines={2} style={styles.callerName}>
            {peerName}
          </Text>
          {peerRecord?.username ? (
            <Text numberOfLines={1} style={styles.callerHandle}>
              @{peerRecord.username}
            </Text>
          ) : null}
          <Text
            numberOfLines={2}
            style={[styles.callStatus, isErrorTone ? { color: '#FB7185' } : null]}>
            {statusText}
          </Text>
        </View>

        {call.relayOnly ? (
          <View style={styles.relayBadge}>
            <Shield size={12} color={Brand.lime} />
            <Text style={styles.relayBadgeText}>TURN relay-only active (IP hidden)</Text>
          </View>
        ) : null}

        {!capabilities.webrtc && unavailableMessage ? (
          <View style={styles.noticePill}>
            <Text style={styles.noticeText}>{unavailableMessage}</Text>
          </View>
        ) : null}
      </View>

      {/* Bottom controls dock */}
      <View style={[styles.dockWrap, { paddingBottom: Math.max(insets.bottom + 20, 28) }]}>
        <GlassSurface
          variant="deep"
          borderRadius={34}
          contentStyle={[styles.dock, isIncomingRinging ? styles.dockIncoming : null]}>
          {isIncomingRinging ? (
            <>
              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel="Decline call"
                  disabled={busyAction}
                  onPress={handleDecline}
                  style={[styles.bigActionBtn, { backgroundColor: '#E11D48' }]}>
                  <PhoneOff size={26} color="#FFFFFF" />
                </Pressable>
                <Text style={styles.actionLabel}>Decline</Text>
              </View>

              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel="Accept call"
                  disabled={busyAction}
                  onPress={handleAccept}
                  style={[styles.bigActionBtn, { backgroundColor: Brand.lime }]}>
                  {effectiveKind === 'video' ? (
                    <Video size={26} color={Brand.limeInk} />
                  ) : (
                    <Phone size={26} color={Brand.limeInk} />
                  )}
                </Pressable>
                <Text style={styles.actionLabel}>Accept</Text>
              </View>
            </>
          ) : (
            <>
              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel={call.muted ? 'Unmute microphone' : 'Mute microphone'}
                  onPress={toggleMute}
                  style={[styles.ctrlBtn, call.muted ? styles.ctrlBtnActive : null]}>
                  {call.muted ? (
                    <MicOff size={20} color="#0E0F13" />
                  ) : (
                    <Mic size={20} color="#FFFFFF" />
                  )}
                </Pressable>
                <Text style={styles.actionLabel}>{call.muted ? 'Muted' : 'Mute'}</Text>
              </View>

              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel="Toggle speaker"
                  onPress={toggleSpeaker}
                  style={[styles.ctrlBtn, call.speakerOn ? styles.ctrlBtnActive : null]}>
                  <Volume2 size={20} color={call.speakerOn ? '#0E0F13' : '#FFFFFF'} />
                </Pressable>
                <Text style={styles.actionLabel}>Speaker</Text>
              </View>

              {effectiveKind === 'video' ? (
                <>
                  <View style={styles.actionCol}>
                    <Pressable
                      accessibilityLabel="Toggle camera"
                      onPress={toggleCamera}
                      style={[styles.ctrlBtn, !call.cameraEnabled ? styles.ctrlBtnActive : null]}>
                      {call.cameraEnabled ? (
                        <Camera size={20} color="#FFFFFF" />
                      ) : (
                        <VideoOff size={20} color="#0E0F13" />
                      )}
                    </Pressable>
                    <Text style={styles.actionLabel}>
                      {call.cameraEnabled ? 'Camera' : 'Cam off'}
                    </Text>
                  </View>

                  <View style={styles.actionCol}>
                    <Pressable
                      accessibilityLabel="Switch camera"
                      onPress={flipCamera}
                      style={styles.ctrlBtn}>
                      <RefreshCw size={18} color="#FFFFFF" />
                    </Pressable>
                    <Text style={styles.actionLabel}>Flip</Text>
                  </View>
                </>
              ) : null}

              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel="End call"
                  disabled={busyAction}
                  onPress={handleHangup}
                  style={[styles.endBtn, { backgroundColor: '#E11D48' }]}>
                  <PhoneOff size={22} color="#FFFFFF" />
                </Pressable>
                <Text style={[styles.actionLabel, { color: '#FB7185' }]}>End</Text>
              </View>
            </>
          )}
        </GlassSurface>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
    justifyContent: 'space-between',
  },
  endedWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    paddingHorizontal: 24,
  },
  endedText: {
    color: '#F7F7F5',
    fontSize: 20,
    fontWeight: '800',
  },
  endedBtn: {
    backgroundColor: Brand.lime,
    borderRadius: Radii.pill,
    paddingHorizontal: 22,
    paddingVertical: 12,
  },
  endedBtnText: {
    color: Brand.limeInk,
    fontSize: 14,
    fontWeight: '800',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    zIndex: 10,
  },
  minBtn: {
    width: 40,
    height: 40,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  relayActiveBtn: {
    backgroundColor: Brand.lime,
  },
  kindPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    backgroundColor: 'rgba(165, 251, 42, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(165, 251, 42, 0.30)',
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  kindPillText: {
    color: Brand.lime,
    fontSize: 12,
    fontWeight: '700',
  },
  pipWrap: {
    position: 'absolute',
    right: 16,
    width: 104,
    height: 148,
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: 'rgba(165, 251, 42, 0.55)',
    backgroundColor: '#0A0B0D',
    zIndex: 15,
  },
  pipVideo: {
    width: '100%',
    height: '100%',
  },
  heroArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 20,
    zIndex: 5,
  },
  videoSpacer: {
    flex: 1,
  },
  avatarStage: {
    width: 210,
    height: 210,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringOuter: {
    position: 'absolute',
    width: 196,
    height: 196,
    borderRadius: 999,
    backgroundColor: Brand.lime,
  },
  ringMid: {
    position: 'absolute',
    width: 162,
    height: 162,
    borderRadius: 999,
    backgroundColor: Brand.lime,
  },
  avatarBorder: {
    padding: 4,
    borderRadius: 48,
    borderWidth: 2,
    borderColor: 'rgba(165, 251, 42, 0.45)',
    backgroundColor: '#050507',
  },
  identityBlock: {
    width: '100%',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  callerName: {
    color: '#F7F7F5',
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '800',
    textAlign: 'center',
  },
  callerHandle: {
    color: 'rgba(247,247,245,0.62)',
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '600',
    textAlign: 'center',
  },
  callStatus: {
    color: Brand.lime,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
    marginTop: 4,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  relayBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    backgroundColor: 'rgba(165, 251, 42, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(165, 251, 42, 0.32)',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  relayBadgeText: {
    color: Brand.lime,
    fontSize: 11.5,
    fontWeight: '700',
  },
  noticePill: {
    maxWidth: 320,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  noticeText: {
    color: 'rgba(247,247,245,0.74)',
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
  dockWrap: {
    paddingHorizontal: 18,
    zIndex: 10,
  },
  dock: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 18,
    paddingHorizontal: 12,
  },
  dockIncoming: {
    justifyContent: 'space-evenly',
    paddingVertical: 20,
  },
  actionCol: {
    alignItems: 'center',
    gap: 7,
    minWidth: 56,
  },
  ctrlBtn: {
    width: 50,
    height: 50,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlBtnActive: {
    backgroundColor: '#F7F7F5',
  },
  endBtn: {
    width: 52,
    height: 52,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bigActionBtn: {
    width: 64,
    height: 64,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionLabel: {
    color: 'rgba(247,247,245,0.80)',
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
});
