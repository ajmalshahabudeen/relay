import { Image } from 'expo-image';
import { Bookmark, Users } from 'lucide-react-native';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Brand } from '@/constants/theme';
import { resolveAvatarUrl } from '@/lib/api-client';
import { getAvatarColor, getInitials } from '@/lib/format';
import { useServerUrl } from '@/providers/server-url-context';
import { useRelayTheme } from '@/providers/theme-provider';

export type RelayAvatarProps = {
  name?: string | null;
  image?: string | null;
  seed?: string;
  size?: number;
  kind?: 'direct' | 'group' | 'self';
  online?: boolean;
  statusRing?: 'none' | 'unviewed' | 'viewed';
  compact?: boolean;
  slotSize?: number;
  serverUrl?: string | null;
  onPress?: () => void;
};

export const RelayAvatar = memo(function RelayAvatar({
  name,
  image,
  seed,
  size = 46,
  kind = 'direct',
  online = false,
  statusRing = 'none',
  compact = false,
  slotSize,
  serverUrl,
  onPress,
}: RelayAvatarProps) {
  const { palette, isDark } = useRelayTheme();
  const ctxServerUrl = useServerUrl();
  const effectiveServerUrl = serverUrl !== undefined ? serverUrl : ctxServerUrl;

  const radius = Math.round(size * (compact ? 0.34 : 0.36));
  const bg =
    kind === 'self'
      ? Brand.lime
      : getAvatarColor(seed || name || 'relay');

  const resolvedUri = resolveAvatarUrl(effectiveServerUrl, image);
  const hasRing = statusRing !== 'none';
  const ringPadding = hasRing ? (compact ? 2 : 3) : 0;
  const ringStroke = hasRing
    ? statusRing === 'unviewed'
      ? compact
        ? 2
        : 2.25
      : 1.5
    : 0;
  const naturalOuterSize = size + (ringPadding + ringStroke) * 2;
  const outerSize = slotSize !== undefined ? Math.max(slotSize, naturalOuterSize) : naturalOuterSize;
  const ringBoxSize = naturalOuterSize;
  const outerRadius = radius + ringPadding + ringStroke;
  const ringColor =
    statusRing === 'unviewed'
      ? Brand.lime
      : isDark
        ? 'rgba(255,255,255,0.28)'
        : 'rgba(14,15,19,0.24)';
  const dotSize = Math.max(compact ? 9 : 10, Math.round(size * 0.24));

  const innerFrame = (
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
          recyclingKey={resolvedUri}
          cachePolicy="memory-disk"
          style={{ width: size, height: size, borderRadius: radius }}
          contentFit="cover"
          transition={120}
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
  );

  const body = (
    <View
      style={{
        width: outerSize,
        height: outerSize,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <View
        style={[
          {
            width: ringBoxSize,
            height: ringBoxSize,
            alignItems: 'center',
            justifyContent: 'center',
          },
          hasRing
            ? {
                borderRadius: outerRadius,
                borderWidth: ringStroke,
                borderColor: ringColor,
                padding: ringPadding,
              }
            : null,
        ]}>
        {innerFrame}

        {online ? (
          <View
            style={[
              styles.onlineDot,
              {
                backgroundColor: Brand.lime,
                borderColor: palette.background,
                width: dotSize,
                height: dotSize,
                borderRadius: 999,
                right: hasRing ? 0 : -1,
                bottom: hasRing ? 0 : -1,
              },
            ]}
          />
        ) : null}
      </View>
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
});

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
    borderWidth: 1.75,
  },
});
