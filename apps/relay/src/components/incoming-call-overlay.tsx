import { router } from 'expo-router';
import { Phone, PhoneOff, Video } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Radii } from '@/constants/theme';
import { useCall } from '@/providers/call-provider';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

export function IncomingCallOverlay() {
  const { call, acceptCall, declineCall, reconcileCallById } = useCall();
  const { users, serverUrl } = useRelay();
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();

  const [pendingAction, setPendingAction] = useState<{
    callId: string;
    action: 'accept' | 'decline';
  } | null>(null);
  const [suppressedCallId, setSuppressedCallId] = useState<string | null>(null);
  const handlingRef = useRef(false);

  const isIncomingRinging =
    call.direction === 'incoming' &&
    call.state === 'ringing' &&
    Boolean(call.callId) &&
    call.callId !== suppressedCallId;

  // Double-check server call state before ringing UI lingers for stale/expired pushes.
  useEffect(() => {
    if (!isIncomingRinging || !call.callId) return;
    const callId = call.callId;
    let cancelled = false;
    void reconcileCallById(callId).then((res) => {
      if (cancelled || !res) return;
      if (res.expired) {
        setSuppressedCallId(callId);
        void declineCall(callId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [call.callId, declineCall, isIncomingRinging, reconcileCallById]);

  const activeCallId = call.callId;
  const activePendingAction =
    pendingAction && pendingAction.callId === activeCallId ? pendingAction.action : null;

  const handleDecline = useCallback(() => {
    if (!activeCallId || handlingRef.current) return;
    handlingRef.current = true;
    setPendingAction({ callId: activeCallId, action: 'decline' });
    void declineCall(activeCallId).finally(() => {
      handlingRef.current = false;
      setPendingAction(null);
    });
  }, [activeCallId, declineCall]);

  const handleAccept = useCallback(() => {
    if (!activeCallId || handlingRef.current) return;
    handlingRef.current = true;
    setPendingAction({ callId: activeCallId, action: 'accept' });
    void (async () => {
      try {
        const res = await acceptCall(activeCallId);
        if (res.ok || res.reason !== 'answered_elsewhere') {
          router.push({ pathname: '/call/[id]', params: { id: activeCallId } });
        }
      } finally {
        handlingRef.current = false;
        setPendingAction(null);
      }
    })();
  }, [acceptCall, activeCallId]);

  if (!isIncomingRinging || !activeCallId) {
    return null;
  }

  const peerName = call.peerName ?? 'Relay Caller';
  const peerImage =
    call.peerImage ||
    (call.peerUserId ? users.find((u) => u.id === call.peerUserId)?.image : null) ||
    null;

  return (
    <Animated.View
      entering={FadeInUp.springify().damping(18)}
      exiting={FadeOutUp.duration(180)}
      style={[styles.wrap, { top: Math.max(insets.top + 10, 18) }]}>
      <GlassSurface variant="deep" borderRadius={Radii.xxl} contentStyle={styles.card}>
        <RelayAvatar
          name={peerName}
          image={peerImage}
          seed={call.peerUserId ?? activeCallId}
          size={46}
          serverUrl={serverUrl ?? undefined}
          online
        />
        <View style={styles.meta}>
          <Text numberOfLines={1} style={[styles.name, { color: palette.text }]}>
            {peerName}
          </Text>
          <View style={styles.kindRow}>
            {call.kind === 'video' ? (
              <Video size={13} color={palette.accentText} />
            ) : (
              <Phone size={13} color={palette.accentText} />
            )}
            <Text style={[styles.sub, { color: palette.textSecondary }]}>
              {activePendingAction === 'accept'
                ? 'Connecting…'
                : activePendingAction === 'decline'
                  ? 'Declining…'
                  : `Incoming ${call.kind} call`}
            </Text>
          </View>
        </View>
        <View style={styles.buttons}>
          <Pressable
            accessibilityLabel="Decline incoming call"
            disabled={activePendingAction !== null}
            onPress={handleDecline}
            style={[styles.circleBtn, { backgroundColor: palette.danger }]}>
            <PhoneOff size={18} color="#FFFFFF" />
          </Pressable>
          <Pressable
            accessibilityLabel="Accept incoming call"
            disabled={activePendingAction !== null}
            onPress={handleAccept}
            style={[styles.circleBtn, { backgroundColor: Brand.lime }]}>
            {activePendingAction === 'accept' ? (
              <ActivityIndicator size="small" color={Brand.limeInk} />
            ) : (
              <Phone size={18} color={Brand.limeInk} />
            )}
          </Pressable>
        </View>
      </GlassSurface>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 950,
    maxWidth: 460,
    alignSelf: 'center',
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
  },
  meta: {
    flex: 1,
    gap: 3,
  },
  name: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '800',
  },
  kindRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  sub: {
    fontSize: 12,
    lineHeight: 17,
  },
  buttons: {
    flexDirection: 'row',
    gap: 8,
  },
  circleBtn: {
    width: 42,
    height: 42,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
