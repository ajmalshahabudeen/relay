import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { ChevronLeft, ChevronRight, Share2, X } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { withAppLockSuppressed } from '@/lib/app-lock';
import { formatConversationTime } from '@/lib/format';

export type MediaPreviewItem = {
  id: string;
  kind: 'image' | 'video';
  uri: string;
  fileName?: string;
  caption?: string;
  senderName?: string;
  createdAt?: string;
};

function VideoSlide({
  uri,
  active,
  width,
  height,
}: {
  uri: string;
  active: boolean;
  width: number;
  height: number;
}) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
  });

  useEffect(() => {
    if (!active) {
      try {
        player.pause();
      } catch {
        // Ignore teardown race.
      }
    }
  }, [active, player]);

  return (
    <View style={[styles.slide, { width, height }]}>
      <VideoView
        player={player}
        style={{ width, height: Math.min(height * 0.78, height - 140) }}
        contentFit="contain"
        nativeControls
        surfaceType="textureView"
        fullscreenOptions={{ enable: true }}
      />
    </View>
  );
}

function ImageSlide({
  uri,
  width,
  height,
  onToggleChrome,
}: {
  uri: string;
  width: number;
  height: number;
  onToggleChrome: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const lastTapRef = useRef(0);

  const handleTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 260) {
      setZoomed((z) => !z);
      lastTapRef.current = 0;
      return;
    }
    lastTapRef.current = now;
    setTimeout(() => {
      if (lastTapRef.current === now) {
        onToggleChrome();
      }
    }, 260);
  };

  return (
    <Pressable onPress={handleTap} style={[styles.slide, { width, height }]}>
      <Image
        source={{ uri }}
        style={{
          width: zoomed ? width * 1.65 : width,
          height: zoomed ? height * 1.25 : height,
        }}
        contentFit="contain"
        transition={120}
      />
    </Pressable>
  );
}

export function MediaViewerModal({
  visible,
  items,
  initialId,
  onClose,
}: {
  visible: boolean;
  items: MediaPreviewItem[];
  initialId: string | null;
  onClose: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<MediaPreviewItem> | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [showChrome, setShowChrome] = useState(true);

  const initialIndex = (() => {
    if (!initialId) return 0;
    const found = items.findIndex((item) => item.id === initialId);
    return found >= 0 ? found : 0;
  })();

  useEffect(() => {
    if (visible) {
      setCurrentIndex(initialIndex);
      setShowChrome(true);
      requestAnimationFrame(() => {
        if (items.length > 0 && initialIndex < items.length) {
          listRef.current?.scrollToIndex({ index: initialIndex, animated: false });
        }
      });
    }
  }, [initialIndex, items.length, visible]);

  const handleMomentumEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const x = e.nativeEvent.contentOffset.x;
      const idx = width > 0 ? Math.round(x / width) : 0;
      const clamped = Math.max(0, Math.min(Math.max(0, items.length - 1), idx));
      setCurrentIndex(clamped);
    },
    [items.length, width]
  );

  const goTo = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(Math.max(0, items.length - 1), nextIdx));
    setCurrentIndex(clamped);
    listRef.current?.scrollToIndex({ index: clamped, animated: true });
  };

  if (!visible || items.length === 0) return null;

  const current = items[currentIndex] ?? items[0];

  return (
    <Modal visible={visible} animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.root}>
        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={(item) => item.id}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={initialIndex}
          getItemLayout={(_data, index) => ({
            length: width,
            offset: width * index,
            index,
          })}
          onScrollToIndexFailed={(info) => {
            setTimeout(() => {
              listRef.current?.scrollToOffset({
                offset: info.index * width,
                animated: false,
              });
            }, 60);
          }}
          onMomentumScrollEnd={handleMomentumEnd}
          windowSize={3}
          renderItem={({ item, index }) =>
            item.kind === 'video' ? (
              <VideoSlide
                uri={item.uri}
                active={visible && index === currentIndex}
                width={width}
                height={height}
              />
            ) : (
              <ImageSlide
                uri={item.uri}
                width={width}
                height={height}
                onToggleChrome={() => setShowChrome((v) => !v)}
              />
            )
          }
        />

        {showChrome && current ? (
          <>
            <View
              style={[
                styles.topBar,
                { paddingTop: Math.max(insets.top + 10, 20) },
              ]}>
              <Pressable accessibilityLabel="Close viewer" onPress={onClose} style={styles.circleBtn}>
                <X size={20} color="#FFFFFF" />
              </Pressable>

              <View style={styles.titleCol}>
                <Text numberOfLines={1} style={styles.senderText}>
                  {current.senderName || (current.kind === 'video' ? 'Video' : 'Photo')}
                </Text>
                <Text style={styles.metaText}>
                  {items.length > 1 ? `${currentIndex + 1} / ${items.length}` : ''}
                  {items.length > 1 && current.createdAt ? ' · ' : ''}
                  {current.createdAt ? formatConversationTime(current.createdAt) : ''}
                </Text>
              </View>

              <Pressable
                accessibilityLabel="Share media"
                onPress={() => {
                  void withAppLockSuppressed(() =>
                    Share.share({
                      message: current.caption || current.fileName || '',
                      url: current.uri,
                    }).catch(() => {})
                  );
                }}
                style={styles.circleBtn}>
                <Share2 size={18} color="#FFFFFF" />
              </Pressable>
            </View>

            {/* Quick prev/next buttons (especially nice on web & large screens) */}
            {items.length > 1 && Platform.OS === 'web' ? (
              <>
                {currentIndex > 0 ? (
                  <Pressable
                    onPress={() => goTo(currentIndex - 1)}
                    style={[styles.navArrow, { left: 16 }]}>
                    <ChevronLeft size={24} color="#FFFFFF" />
                  </Pressable>
                ) : null}
                {currentIndex < items.length - 1 ? (
                  <Pressable
                    onPress={() => goTo(currentIndex + 1)}
                    style={[styles.navArrow, { right: 16 }]}>
                    <ChevronRight size={24} color="#FFFFFF" />
                  </Pressable>
                ) : null}
              </>
            ) : null}

            {current.caption ? (
              <View
                style={[
                  styles.bottomBar,
                  { paddingBottom: Math.max(insets.bottom + 14, 22) },
                ]}>
                <Text style={styles.captionText}>{current.caption}</Text>
              </View>
            ) : null}
          </>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  slide: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#000000',
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingBottom: 14,
    backgroundColor: 'rgba(0,0,0,0.52)',
  },
  circleBtn: {
    width: 40,
    height: 40,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleCol: {
    flex: 1,
    gap: 1,
  },
  senderText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  metaText: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 12,
  },
  navArrow: {
    position: 'absolute',
    top: '48%',
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 20,
    paddingTop: 14,
    backgroundColor: 'rgba(0,0,0,0.58)',
  },
  captionText: {
    color: '#FFFFFF',
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
});
