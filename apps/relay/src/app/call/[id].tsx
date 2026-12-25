import { BlurTargetView } from 'expo-blur';
import { router } from 'expo-router';
import {
  Camera,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RefreshCw,
  VideoOff,
  Volume2,
} from 'lucide-react-native';
import type { ComponentRef } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Fonts } from '@/constants/theme';
import { formatDuration } from '@/lib/format';
import { useRelay } from '@/providers/relay-provider';

export default function CallScreen() {
  const { activeCall, sendCallSignal, clearActiveCall, logCall } = useRelay();
  const insets = useSafeAreaInsets();
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);

  const [muted, setMuted] = useState(false);
  const [speaker, setSpeaker] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!activeCall || activeCall.state !== 'connected') return;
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
      <View style={[styles.root, { justifyContent: 'center', alignItems: 'center' }]}>
        <Text style={{ color: '#A1A1AA', fontSize: 15 }}>Call ended</Text>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.root,
        {
          paddingTop: Math.max(insets.top + 36, 56),
          paddingBottom: Math.max(insets.bottom + 28, 40),
        },
      ]}>
      <BlurTargetView ref={blurTargetRef} style={styles.center}>
        <View style={styles.glowOrb} />
        <RelayAvatar name={activeCall.peerName} seed={activeCall.peerUserId} size={112} online />
        <Text style={styles.name}>{activeCall.peerName}</Text>
        <Text style={styles.status}>
          {activeCall.state === 'connected'
            ? formatDuration(seconds)
            : activeCall.state === 'ringing'
              ? activeCall.direction === 'incoming'
                ? `Incoming ${activeCall.kind} call…`
                : `Ringing (${activeCall.kind})…`
              : activeCall.state}
        </Text>
        <Text style={styles.note}>
          Connected to your server. Live voice and video audio will be enabled in the full app build.
        </Text>
      </BlurTargetView>

      <GlassSurface
        variant="deep"
        borderRadius={32}
        blurTarget={blurTargetRef}
        contentStyle={styles.dock}>
        {activeCall.direction === 'incoming' && activeCall.state === 'ringing' ? (
          <>
            <Pressable
              onPress={() => {
                sendCallSignal(activeCall.peerUserId, activeCall.callId, 'decline');
                clearActiveCall();
                if (router.canGoBack()) router.back();
              }}
              style={[styles.endBtn, { backgroundColor: '#F43F5E' }]}>
              <PhoneOff size={24} color="#FFFFFF" />
            </Pressable>
            <Pressable
              onPress={() => sendCallSignal(activeCall.peerUserId, activeCall.callId, 'accept')}
              style={[styles.endBtn, { backgroundColor: Brand.lime }]}>
              <Phone size={24} color={Brand.limeInk} />
            </Pressable>
          </>
        ) : (
          <>
            <Pressable
              onPress={() => setMuted((v) => !v)}
              style={[styles.ctrlBtn, muted ? { backgroundColor: '#FFFFFF' } : null]}>
              {muted ? <MicOff size={20} color="#0E0F13" /> : <Mic size={20} color="#FFFFFF" />}
            </Pressable>
            <Pressable
              onPress={() => setSpeaker((v) => !v)}
              style={[styles.ctrlBtn, speaker ? { backgroundColor: '#FFFFFF' } : null]}>
              <Volume2 size={20} color={speaker ? '#0E0F13' : '#FFFFFF'} />
            </Pressable>
            {activeCall.kind === 'video' ? (
              <>
                <Pressable
                  onPress={() => setCameraOff((v) => !v)}
                  style={[styles.ctrlBtn, cameraOff ? { backgroundColor: '#FFFFFF' } : null]}>
                  {cameraOff ? (
                    <VideoOff size={20} color="#0E0F13" />
                  ) : (
                    <Camera size={20} color="#FFFFFF" />
                  )}
                </Pressable>
                <Pressable style={styles.ctrlBtn}>
                  <RefreshCw size={18} color="#FFFFFF" />
                </Pressable>
              </>
            ) : null}
            <Pressable
              onPress={() => void handleHangup()}
              style={[styles.endBtn, { backgroundColor: '#F43F5E' }]}>
              <PhoneOff size={22} color="#FFFFFF" />
            </Pressable>
          </>
        )}
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#050507',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  glowOrb: {
    position: 'absolute',
    width: 260,
    height: 260,
    borderRadius: 999,
    backgroundColor: 'rgba(165, 251, 42, 0.14)',
  },
  name: {
    color: '#F7F7F5',
    fontSize: 30,
    fontWeight: '900',
    letterSpacing: -0.8,
  },
  status: {
    color: Brand.lime,
    fontSize: 15,
    fontWeight: '700',
    fontFamily: Fonts.mono,
    textTransform: 'capitalize',
  },
  note: {
    color: '#888A92',
    fontSize: 12,
    textAlign: 'center',
    maxWidth: 280,
    marginTop: 14,
    lineHeight: 18,
  },
  dock: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
    paddingVertical: 16,
    paddingHorizontal: 14,
  },
  ctrlBtn: {
    width: 50,
    height: 50,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  endBtn: {
    width: 58,
    height: 58,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
