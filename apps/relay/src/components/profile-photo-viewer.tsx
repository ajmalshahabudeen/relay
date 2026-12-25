import { Image } from 'expo-image';
import { X } from 'lucide-react-native';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { resolveAvatarUrl } from '@/lib/api-client';
import { useRelay } from '@/providers/relay-provider';

export function ProfilePhotoViewer({
  visible,
  name,
  subtitle,
  image,
  seed,
  kind = 'direct',
  onClose,
}: {
  visible: boolean;
  name?: string | null;
  subtitle?: string | null;
  image?: string | null;
  seed?: string;
  kind?: 'direct' | 'group' | 'self';
  onClose: () => void;
}) {
  const { serverUrl } = useRelay();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [zoomed, setZoomed] = useState(false);

  if (!visible) return null;

  const resolvedUri = resolveAvatarUrl(serverUrl, image);
  const frameSize = Math.min(width - 28, 420);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        setZoomed(false);
        onClose();
      }}>
      <View style={styles.root}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => {
            setZoomed(false);
            onClose();
          }}
        />

        <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 12, 22) }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={styles.name}>
              {name || 'Relay user'}
            </Text>
            {subtitle ? (
              <Text numberOfLines={1} style={styles.sub}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityLabel="Close profile photo"
            onPress={() => {
              setZoomed(false);
              onClose();
            }}
            style={styles.closeBtn}>
            <X size={20} color="#FFFFFF" />
          </Pressable>
        </View>

        <View style={styles.center}>
          {resolvedUri ? (
            <Pressable onPress={() => setZoomed((z) => !z)}>
              <Image
                source={{ uri: resolvedUri }}
                style={{
                  width: zoomed ? Math.min(width * 1.15, 520) : frameSize,
                  height: zoomed ? Math.min(width * 1.15, 520) : frameSize,
                  borderRadius: zoomed ? 12 : 28,
                }}
                contentFit={zoomed ? 'contain' : 'cover'}
                transition={180}
              />
            </Pressable>
          ) : (
            <View style={styles.fallbackWrap}>
              <RelayAvatar name={name} seed={seed} kind={kind} size={220} />
              <Text style={styles.noPhotoText}>No profile photo added yet</Text>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.94)',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingBottom: 12,
    zIndex: 10,
  },
  name: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
  },
  sub: {
    color: 'rgba(255,255,255,0.68)',
    fontSize: 13,
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  fallbackWrap: {
    alignItems: 'center',
    gap: 16,
  },
  noPhotoText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: 13,
    fontWeight: '600',
  },
});
