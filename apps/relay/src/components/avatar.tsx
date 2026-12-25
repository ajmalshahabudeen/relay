import { Image } from 'expo-image';
import { Bookmark, Users } from 'lucide-react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Brand } from '@/constants/theme';
import { resolveAvatarUrl } from '@/lib/api-client';
import { getAvatarColor, getInitials } from '@/lib/format';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

export function RelayAvatar({
  name,
  image,
  seed,
  size = 46,
  kind = 'direct',
  online = false,
  statusRing = 'none',
  onPress,
}: {
  name?: string | null;
  image?: string | null;
  seed?: string;
  size?: number;
  kind?: 'direct' | 'group' | 'self';
  online?: boolean;
  statusRing?: 'none' | 'unviewed' | 'viewed';
  onPress?: () => void;
}) {
  const { palette, isDark } = useRelayTheme();
  const { serverUrl } = useRelay();
  const radius = Math.round(size * 0.36);
  const bg =
    kind === 'self'
      ? Brand.lime
      : getAvatarColor(seed || name || 'relay');

  const resolvedUri = resolveAvatarUrl(serverUrl, image);
  const hasRing = statusRing !== 'none';
  const ringPadding = hasRing ? 3 : 0;
  const outerSize = size + ringPadding * 2 + (hasRing ? 4 : 0);
  const outerRadius = radius + (hasRing ? 4 : 0);
  const ringColor =
    statusRing === 'unviewed'
      ? Brand.lime
      : isDark
        ? 'rgba(255,255,255,0.28)'
        : 'rgba(14,15,19,0.24)';

  const body = (
    <View
      style={[
        {
          width: outerSize,
          height: outerSize,
          alignItems: 'center',
          justifyContent: 'center',
        },
        hasRing
          ? {
              borderRadius: outerRadius,
              borderWidth: statusRing === 'unviewed' ? 2.5 : 1.75,
              borderColor: ringColor,
              padding: ringPadding,
            }
          : null,
      ]}>
      <View
        style={[
          styles.frame,
          {
            width: size,
            height: size,
            borderRadius: radius,
            backgroundColor: bg,
            borderColor: palette.border,
          },
        ]}>
        {resolvedUri ? (
          <Image
            source={{ uri: resolvedUri }}
            style={{ width: size, height: size, borderRadius: radius }}
            contentFit="cover"
            transition={140}
          />
        ) : kind === 'self' ? (
          <Bookmark size={Math.round(size * 0.44)} color={Brand.limeInk} strokeWidth={2.4} />
        ) : kind === 'group' ? (
          <Users size={Math.round(size * 0.44)} color="#F7F7F5" strokeWidth={2.2} />
        ) : (
          <Text
            style={[
              styles.initials,
              { fontSize: Math.round(size * 0.36) },
            ]}>
            {getInitials(name)}
          </Text>
        )}
      </View>

      {online ? (
        <View
          style={[
            styles.onlineDot,
            {
              backgroundColor: Brand.lime,
              borderColor: palette.island,
              width: Math.max(10, Math.round(size * 0.25)),
              height: Math.max(10, Math.round(size * 0.25)),
              borderRadius: 999,
              right: hasRing ? 1 : -1,
              bottom: hasRing ? 1 : -1,
            },
          ]}
        />
      ) : null}
    </View>
  );

  if (onPress) {
    return (
      <Pressable
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`View ${name || 'user'} ${statusRing === 'unviewed' ? 'status' : 'profile'}`}
        onPress={(e) => {
          e.stopPropagation();
          onPress();
        }}
        style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
        {body}
      </Pressable>
    );
  }

  return body;
}

const styles = StyleSheet.create({
  frame: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  initials: {
    color: '#F7F7F5',
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  onlineDot: {
    position: 'absolute',
    borderWidth: 2,
  },
});
