import { router } from 'expo-router';
import { Phone, PhoneOff, Video } from 'lucide-react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Radii } from '@/constants/theme';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

export function IncomingCallOverlay() {
  const { activeCall, users, sendCallSignal, clearActiveCall } = useRelay();
  const { palette } = useRelayTheme();
  const insets = useSafeAreaInsets();

  if (!activeCall || activeCall.direction !== 'incoming' || activeCall.state !== 'ringing') {
    return null;
  }

  const peerImage =
    activeCall.peerImage ||
    users.find((u) => u.id === activeCall.peerUserId)?.image ||
    null;

  return (
    <Animated.View
      entering={FadeInUp.springify().damping(18)}
      exiting={FadeOutUp.duration(180)}
      style={[styles.wrap, { top: Math.max(insets.top + 10, 18) }]}>
      <GlassSurface variant="deep" borderRadius={Radii.xxl} contentStyle={styles.card}>
        <RelayAvatar
          name={activeCall.peerName}
          image={peerImage}
          seed={activeCall.peerUserId}
          size={46}
          online
        />
        <View style={styles.meta}>
          <Text numberOfLines={1} style={[styles.name, { color: palette.text }]}>
            {activeCall.peerName}
          </Text>
          <View style={styles.kindRow}>
            {activeCall.kind === 'video' ? (
              <Video size={13} color={palette.accentText} />
            ) : (
              <Phone size={13} color={palette.accentText} />
            )}
            <Text style={[styles.sub, { color: palette.textSecondary }]}>
              Incoming {activeCall.kind} call
            </Text>
          </View>
        </View>
        <View style={styles.buttons}>
          <Pressable
            onPress={() => {
              sendCallSignal(activeCall.peerUserId, activeCall.callId, 'decline');
              clearActiveCall();
            }}
            style={[styles.circleBtn, { backgroundColor: palette.danger }]}>
            <PhoneOff size={18} color="#FFFFFF" />
          </Pressable>
          <Pressable
            onPress={() => {
              sendCallSignal(activeCall.peerUserId, activeCall.callId, 'accept');
              router.push({ pathname: '/call/[id]', params: { id: activeCall.callId } });
            }}
            style={[styles.circleBtn, { backgroundColor: Brand.lime }]}>
            <Phone size={18} color={Brand.limeInk} />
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
    lineHeight: 20,
    fontWeight: '800',
  },
  kindRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  sub: {
    fontSize: 12,
    lineHeight: 16,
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
