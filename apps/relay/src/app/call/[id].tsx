import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import {
  Camera,
  ChevronDown,
  Lock,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RefreshCw,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Radii } from '@/constants/theme';
import { formatDuration } from '@/lib/format';
import { useRelay } from '@/providers/relay-provider';

export default function CallScreen() {
  const { activeCall, users, prefs, sendCallSignal, clearActiveCall, logCall } = useRelay();
  const insets = useSafeAreaInsets();

  const [muted, setMuted] = useState(false);
  const [speaker, setSpeaker] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [seconds, setSeconds] = useState(0);

  const pulse = useSharedValue(0);

  const isRinging = activeCall?.state === 'ringing' || activeCall?.state === 'connecting';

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

  useEffect(() => {
    if (!activeCall || activeCall.state !== 'connected') {
      setSeconds(0);
      return;
    }
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [activeCall]);

  useEffect(() => {
    if (
      activeCall &&
      (activeCall.state === 'declined' || activeCall.state === 'ended' || activeCall.state === 'busy')
    ) {
      const timer = setTimeout(() => {
        clearActiveCall();
        if (router.canGoBack()) router.back();
      }, 900);
      return () => clearTimeout(timer);
    }
  }, [activeCall, clearActiveCall]);

  const peerRecord = useMemo(
    () => (activeCall ? users.find((u) => u.id === activeCall.peerUserId) ?? null : null),
    [activeCall, users]
  );

  const peerImage = activeCall?.peerImage || peerRecord?.image || null;

  const statusText = useMemo(() => {
    if (!activeCall) return 'Call ended';
    switch (activeCall.state) {
      case 'connected':
        return formatDuration(seconds);
      case 'connecting':
        return 'Connecting…';
      case 'ringing':
        return activeCall.direction === 'incoming'
          ? `Incoming ${activeCall.kind} call`
          : 'Ringing…';
      case 'declined':
        return 'Call declined';
      case 'busy':
        return 'Line busy';
      case 'ended':
        return 'Call ended';
      default:
        return 'Connecting…';
    }
  }, [activeCall, seconds]);

  const handleHangup = async () => {
    if (activeCall) {
      sendCallSignal(activeCall.peerUserId, activeCall.callId, 'hangup');
      await logCall({
        id: activeCall.callId,
        conversationId: activeCall.conversationId,
        calleeId: activeCall.peerUserId,
        kind: activeCall.kind,
        status: activeCall.state === 'connected' ? 'answered' : 'missed',
        durationSec: seconds,
      });
    }
    clearActiveCall();
    if (router.canGoBack()) router.back();
  };

  if (!activeCall) {
    return (
      <View style={[styles.root, styles.endedWrap]}>
        <LinearGradient
          colors={['#0A1105', '#050507', '#000000']}
          style={StyleSheet.absoluteFill}
        />
        <Text style={styles.endedText}>Call ended</Text>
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

  const isIncomingRinging =
    activeCall.direction === 'incoming' && activeCall.state === 'ringing';

  return (
    <View style={styles.root}>
      <LinearGradient
        colors={
          activeCall.state === 'connected'
            ? ['#102107', '#060906', '#000000']
            : ['#0B0F08', '#050507', '#000000']
        }
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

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
          {activeCall.kind === 'video' ? (
            <Video size={13} color={Brand.lime} />
          ) : (
            <Phone size={13} color={Brand.lime} />
          )}
          <Text style={styles.kindPillText}>
            {activeCall.kind === 'video' ? 'Video call' : 'Voice call'}
          </Text>
        </View>

        <View style={styles.lockSpacer}>
          <Lock size={15} color="rgba(247,247,245,0.55)" />
        </View>
      </View>

      {/* Center caller identity */}
      <View style={styles.heroArea}>
        <View style={styles.avatarStage}>
          <Animated.View style={[styles.ringOuter, outerRingStyle]} />
          <Animated.View style={[styles.ringMid, midRingStyle]} />
          <View style={styles.avatarBorder}>
            <RelayAvatar
              name={activeCall.peerName}
              image={peerImage}
              seed={activeCall.peerUserId}
              size={124}
              online={activeCall.state === 'connected'}
            />
          </View>
        </View>

        <View style={styles.identityBlock}>
          <Text
            numberOfLines={2}
            style={styles.callerName}>
            {activeCall.peerName}
          </Text>
          {peerRecord?.username ? (
            <Text numberOfLines={1} style={styles.callerHandle}>
              @{peerRecord.username}
            </Text>
          ) : null}
          <Text
            numberOfLines={1}
            style={[
              styles.callStatus,
              activeCall.state === 'declined' || activeCall.state === 'busy'
                ? { color: '#FB7185' }
                : null,
            ]}>
            {statusText}
          </Text>
        </View>

        <View style={styles.noticePill}>
          <Text style={styles.noticeText}>
            Signal connected through your private server. Live audio and video streams will be enabled in the full build.
          </Text>
        </View>
      </View>

      {/* Bottom controls dock */}
      <View style={[styles.dockWrap, { paddingBottom: Math.max(insets.bottom + 20, 28) }]}>
        <GlassSurface
          variant="deep"
          borderRadius={34}
          contentStyle={[
            styles.dock,
            isIncomingRinging ? styles.dockIncoming : null,
          ]}>
          {isIncomingRinging ? (
            <>
              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel="Decline call"
                  onPress={() => {
                    sendCallSignal(activeCall.peerUserId, activeCall.callId, 'decline');
                    clearActiveCall();
                    if (router.canGoBack()) router.back();
                  }}
                  style={[styles.bigActionBtn, { backgroundColor: '#E11D48' }]}>
                  <PhoneOff size={26} color="#FFFFFF" />
                </Pressable>
                <Text style={styles.actionLabel}>Decline</Text>
              </View>

              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel="Accept call"
                  onPress={() => sendCallSignal(activeCall.peerUserId, activeCall.callId, 'accept')}
                  style={[styles.bigActionBtn, { backgroundColor: Brand.lime }]}>
                  {activeCall.kind === 'video' ? (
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
                  accessibilityLabel={muted ? 'Unmute microphone' : 'Mute microphone'}
                  onPress={() => setMuted((v) => !v)}
                  style={[styles.ctrlBtn, muted ? styles.ctrlBtnActive : null]}>
                  {muted ? (
                    <MicOff size={20} color="#0E0F13" />
                  ) : (
                    <Mic size={20} color="#FFFFFF" />
                  )}
                </Pressable>
                <Text style={styles.actionLabel}>{muted ? 'Muted' : 'Mute'}</Text>
              </View>

              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel="Toggle speaker"
                  onPress={() => setSpeaker((v) => !v)}
                  style={[styles.ctrlBtn, speaker ? styles.ctrlBtnActive : null]}>
                  <Volume2 size={20} color={speaker ? '#0E0F13' : '#FFFFFF'} />
                </Pressable>
                <Text style={styles.actionLabel}>Speaker</Text>
              </View>

              {activeCall.kind === 'video' ? (
                <>
                  <View style={styles.actionCol}>
                    <Pressable
                      accessibilityLabel="Toggle camera"
                      onPress={() => setCameraOff((v) => !v)}
                      style={[styles.ctrlBtn, cameraOff ? styles.ctrlBtnActive : null]}>
                      {cameraOff ? (
                        <VideoOff size={20} color="#0E0F13" />
                      ) : (
                        <Camera size={20} color="#FFFFFF" />
                      )}
                    </Pressable>
                    <Text style={styles.actionLabel}>{cameraOff ? 'Cam off' : 'Camera'}</Text>
                  </View>

                  <View style={styles.actionCol}>
                    <Pressable accessibilityLabel="Switch camera" style={styles.ctrlBtn}>
                      <RefreshCw size={18} color="#FFFFFF" />
                    </Pressable>
                    <Text style={styles.actionLabel}>Flip</Text>
                  </View>
                </>
              ) : null}

              <View style={styles.actionCol}>
                <Pressable
                  accessibilityLabel="End call"
                  onPress={() => void handleHangup()}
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
  },
  minBtn: {
    width: 40,
    height: 40,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  kindPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    backgroundColor: 'rgba(165, 251, 42, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(165, 251, 42, 0.28)',
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  kindPillText: {
    color: Brand.lime,
    fontSize: 12,
    fontWeight: '700',
  },
  lockSpacer: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 22,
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
    color: 'rgba(247,247,245,0.58)',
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
  noticePill: {
    maxWidth: 320,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.10)',
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  noticeText: {
    color: 'rgba(247,247,245,0.68)',
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
  dockWrap: {
    paddingHorizontal: 18,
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
    color: 'rgba(247,247,245,0.78)',
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
});
