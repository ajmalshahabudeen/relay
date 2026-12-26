import * as Haptics from 'expo-haptics';
import { Reply } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { Brand } from '@/constants/theme';
import { hapticImpact } from '@/lib/haptics';
import { useRelayTheme } from '@/providers/theme-provider';

// RNGH offset rules:
// - Single positive number `activeOffsetX: 22` sets activeOffsetXEnd=22 (range: (-inf, 22)),
//   so 0px taps and left drags NEVER activate — only deliberate right drags past +22pt do.
// - Single negative number `failOffsetX: -10` fails immediately on left drags past -10pt.
// - Symmetric array `failOffsetY: [-8, 8]` fails immediately on vertical/diagonal scrolls.
const ACTIVATION_RIGHT_X = 22;
const FAIL_LEFT_X = -10;
const FAIL_VERTICAL_Y = 8;
const TRIGGER_DISTANCE = 56;
const FLICK_MIN_DISTANCE = 36;
const FLICK_MIN_VELOCITY_X = 360;
const MAX_TRANSLATE = 76;

export function SwipeReplyRow({
  enabled,
  isListScrolling,
  onReply,
  children,
}: {
  enabled: boolean;
  isListScrolling?: SharedValue<boolean>;
  onReply: () => void;
  children: ReactNode;
}) {
  const { palette } = useRelayTheme();
  const translateX = useSharedValue(0);
  const thresholdCrossed = useSharedValue(false);
  const blockedForGesture = useSharedValue(false);

  const onReplyRef = useRef(onReply);
  useEffect(() => {
    onReplyRef.current = onReply;
  }, [onReply]);

  const fireHaptic = useCallback(() => {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  const triggerReply = useCallback(() => {
    onReplyRef.current();
  }, []);

  const panConfig = useMemo(
    () => ({
      enabled,
      maxPointers: 1,
      activeOffsetX: ACTIVATION_RIGHT_X,
      failOffsetX: FAIL_LEFT_X,
      failOffsetY: [-FAIL_VERTICAL_Y, FAIL_VERTICAL_Y] as [number, number],
      shouldCancelWhenOutside: false,
      cancelsTouchesInView: true,
      touchAction: 'pan-y' as const,
      onActivate: (event: { translationX: number; translationY: number }) => {
        'worklet';
        // Refuse to hijack an in-progress list scroll/momentum or a diagonally-biased drag.
        if (
          isListScrolling?.value ||
          event.translationX <= 0 ||
          Math.abs(event.translationY) > Math.abs(event.translationX) * 0.65
        ) {
          blockedForGesture.set(true);
          return;
        }
        blockedForGesture.set(false);
      },
      onUpdate: (event: { translationX: number; translationY: number }) => {
        'worklet';
        if (blockedForGesture.value || event.translationX <= 0) {
          translateX.set(0);
          thresholdCrossed.set(false);
          return;
        }
        // Gracefully pull back if the drag drifts strongly vertical before threshold.
        if (
          !thresholdCrossed.value &&
          event.translationX < TRIGGER_DISTANCE &&
          Math.abs(event.translationY) > Math.abs(event.translationX) * 0.9
        ) {
          translateX.set(withSpring(0, { damping: 24, stiffness: 280 }));
          return;
        }

        const damped =
          event.translationX <= TRIGGER_DISTANCE
            ? event.translationX
            : TRIGGER_DISTANCE + (event.translationX - TRIGGER_DISTANCE) * 0.3;
        const clamped = Math.min(MAX_TRANSLATE, damped);
        translateX.set(clamped);

        if (clamped >= TRIGGER_DISTANCE && !thresholdCrossed.value) {
          thresholdCrossed.set(true);
          scheduleOnRN(fireHaptic);
        } else if (clamped < TRIGGER_DISTANCE - 6 && thresholdCrossed.value) {
          thresholdCrossed.set(false);
        }
      },
      onDeactivate: (event: {
        translationX: number;
        translationY: number;
        velocityX: number;
      }) => {
        'worklet';
        const isFlick =
          !blockedForGesture.value &&
          event.translationX >= FLICK_MIN_DISTANCE &&
          event.velocityX >= FLICK_MIN_VELOCITY_X &&
          Math.abs(event.translationY) <= Math.abs(event.translationX) * 0.7;
        const shouldReply = (!blockedForGesture.value && thresholdCrossed.value) || isFlick;

        thresholdCrossed.set(false);
        blockedForGesture.set(false);
        translateX.set(withSpring(0, { damping: 22, stiffness: 280, mass: 0.65 }));

        if (shouldReply) {
          scheduleOnRN(triggerReply);
        }
      },
      onFinalize: () => {
        'worklet';
        thresholdCrossed.set(false);
        blockedForGesture.set(false);
        translateX.set(withSpring(0, { damping: 22, stiffness: 280, mass: 0.65 }));
      },
    }),
    [
      blockedForGesture,
      enabled,
      fireHaptic,
      isListScrolling,
      thresholdCrossed,
      translateX,
      triggerReply,
    ]
  );

  const pan = usePanGesture(panConfig);

  const contentStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const iconStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateX.value, [12, TRIGGER_DISTANCE], [0, 1], Extrapolation.CLAMP),
    transform: [
      {
        scale: interpolate(
          translateX.value,
          [12, TRIGGER_DISTANCE],
          [0.62, 1],
          Extrapolation.CLAMP
        ),
      },
    ],
  }));

  if (!enabled) {
    return <View style={styles.wrap}>{children}</View>;
  }

  return (
    <GestureDetector gesture={pan}>
      <View style={styles.wrap}>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.replyBadge,
            { backgroundColor: palette.accentSoft, borderColor: palette.accentBorder },
            iconStyle,
          ]}>
          <Reply size={16} color={Brand.lime} strokeWidth={2.4} />
        </Animated.View>
        <Animated.View style={contentStyle}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'relative',
    justifyContent: 'center',
  },
  replyBadge: {
    position: 'absolute',
    left: 6,
    width: 32,
    height: 32,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
