import { Image } from 'expo-image';
import { Bookmark, Users } from 'lucide-react-native';
import { StyleSheet, Text, View } from 'react-native';

import { Brand } from '@/constants/theme';
import { getAvatarColor, getInitials } from '@/lib/format';
import { useRelayTheme } from '@/providers/theme-provider';

export function RelayAvatar({
  name,
  image,
  seed,
  size = 46,
  kind = 'direct',
  online = false,
}: {
  name?: string | null;
  image?: string | null;
  seed?: string;
  size?: number;
  kind?: 'direct' | 'group' | 'self';
  online?: boolean;
}) {
  const { palette } = useRelayTheme();
  const radius = Math.round(size * 0.36);
  const bg =
    kind === 'self'
      ? Brand.lime
      : getAvatarColor(seed || name || 'relay');

  return (
    <View style={{ width: size, height: size }}>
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
        {image ? (
          <Image
            source={{ uri: image }}
            style={{ width: size, height: size, borderRadius: radius }}
            contentFit="cover"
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
            },
          ]}
        />
      ) : null}
    </View>
  );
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
    right: -1,
    bottom: -1,
    borderWidth: 2,
  },
});
