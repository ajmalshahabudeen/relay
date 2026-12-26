import { Image } from 'expo-image';
import { X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RelayAvatar } from '@/components/avatar';
import { Brand } from '@/constants/theme';
import { formatConversationTime } from '@/lib/format';
import type { StatusItem } from '@/types/relay';

const STORY_DURATION_MS = 6000;

export function StatusViewerModal({
  visible,
  items,
  initialIndex = 0,
  currentUserId,
  onClose,
  onViewStatus,
}: {
  visible: boolean;
  items: StatusItem[];
  initialIndex?: number;
  currentUserId?: string;
  onClose: () => void;
  onViewStatus: (statusId: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(initialIndex);
  const [prevVisible, setPrevVisible] = useState(visible);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      const clamped = Math.max(0, Math.min(Math.max(0, items.length - 1), initialIndex));
      setIndex(clamped);
    }
  }

  const current = items[index] ?? null;

  useEffect(() => {
    if (!visible || !current) return;
    onViewStatus(current.id);
    const timer = setTimeout(() => {
      if (index < items.length - 1) {
        setIndex((i) => i + 1);
      } else {
        onClose();
      }
    }, STORY_DURATION_MS);
    return () => clearTimeout(timer);
  }, [current, index, items.length, onClose, onViewStatus, visible]);

  if (!visible || !current) return null;

  const isMe = current.authorId === currentUserId;
  const authorName = isMe ? 'You' : current.author?.name || 'Relay user';

  return (
    <Modal visible={visible} animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View
        style={[
          styles.root,
          {
            backgroundColor: current.bgColor || '#0E0F13',
            paddingTop: Math.max(insets.top + 14, 24),
            paddingBottom: Math.max(insets.bottom + 18, 24),
          },
        ]}>
        {/* Story body */}
        <View style={styles.content}>
          {current.kind === 'image' && current.mediaUri ? (
            <Image
              source={{ uri: current.mediaUri }}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
            />
          ) : null}
          {current.text ? (
            <Text style={styles.storyText}>{current.text}</Text>
          ) : null}
        </View>

        {/* Left / right tap zones */}
        <View style={styles.tapZones}>
          <Pressable
            accessibilityLabel="Previous status"
            onPress={() => {
              if (index > 0) setIndex((i) => i - 1);
              else onClose();
            }}
            style={styles.tapLeft}
          />
          <Pressable
            accessibilityLabel="Next status"
            onPress={() => {
              if (index < items.length - 1) setIndex((i) => i + 1);
              else onClose();
            }}
            style={styles.tapRight}
          />
        </View>

        {/* Header overlay */}
        <View style={styles.topOverlay}>
          <View style={styles.segmentsRow}>
            {items.map((item, i) => (
              <View key={item.id} style={styles.segmentTrack}>
                <View
                  style={[
                    styles.segmentFill,
                    {
                      width: i <= index ? '100%' : '0%',
                      backgroundColor: i === index ? Brand.lime : '#FFFFFF',
                    },
                  ]}
                />
              </View>
            ))}
          </View>

          <View style={styles.headerRow}>
            <RelayAvatar
              name={current.author?.name || 'User'}
              image={current.author?.image}
              seed={current.authorId}
              size={38}
            />
            <View style={{ flex: 1, gap: 1 }}>
              <Text numberOfLines={1} style={styles.authorName}>
                {authorName}
              </Text>
              <Text style={styles.metaText}>
                {formatConversationTime(current.createdAt)} · {current.audience}
              </Text>
            </View>
            <Pressable
              accessibilityLabel="Close status viewer"
              onPress={onClose}
              style={styles.closeBtn}>
              <X size={20} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'space-between',
  },
  content: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  storyText: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '900',
    lineHeight: 40,
    textAlign: 'center',
  },
  tapZones: {
    ...StyleSheet.absoluteFill,
    flexDirection: 'row',
    zIndex: 5,
  },
  tapLeft: {
    flex: 0.35,
  },
  tapRight: {
    flex: 0.65,
  },
  topOverlay: {
    paddingHorizontal: 18,
    gap: 12,
    zIndex: 10,
  },
  segmentsRow: {
    flexDirection: 'row',
    gap: 5,
  },
  segmentTrack: {
    flex: 1,
    height: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.28)',
    overflow: 'hidden',
  },
  segmentFill: {
    height: '100%',
    borderRadius: 999,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  authorName: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  metaText: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 12,
    textTransform: 'capitalize',
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
