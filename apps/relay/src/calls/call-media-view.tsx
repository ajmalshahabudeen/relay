import React, { memo, useEffect, useRef } from 'react';
import { Platform, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { getResolvedRtcView } from './runtime-adapters';

export type CallVideoViewProps = {
  stream: unknown;
  mirror?: boolean;
  objectFit?: 'cover' | 'contain';
  muted?: boolean;
  zOrder?: number;
  style?: StyleProp<ViewStyle>;
};

type StreamWithToUrl = {
  toURL?: () => string;
};

type NativeRtcViewComponent = React.ComponentType<{
  streamURL: string;
  mirror?: boolean;
  objectFit?: 'cover' | 'contain';
  zOrder?: number;
  style?: StyleProp<ViewStyle>;
}>;

const WebVideoView = memo(function WebVideoView({
  stream,
  mirror = false,
  objectFit = 'cover',
  muted = false,
  style,
}: CallVideoViewProps) {
  const videoRef = useRef<{ srcObject: unknown } | null>(null);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = stream ?? null;
    }
  }, [stream]);

  if (!stream) return null;

  const flatStyle = style ? StyleSheet.flatten(style) : undefined;

  return React.createElement('video', {
    ref: videoRef,
    autoPlay: true,
    playsInline: true,
    muted,
    style: {
      width: '100%',
      height: '100%',
      objectFit,
      transform: mirror ? 'scaleX(-1)' : undefined,
      backgroundColor: '#050608',
      ...(flatStyle as Record<string, unknown> | undefined),
    },
  });
});

/**
 * Platform-safe video surface for WebRTC calls:
 * - Native Dev/Prod APK: dynamically resolved `RTCView` from `@livekit/react-native-webrtc`.
 * - Web: HTML `<video autoPlay playsInline>` bound via `srcObject`.
 * - Expo Go / missing module: renders `null` safely without crashing.
 */
export const CallVideoView = memo(function CallVideoView(props: CallVideoViewProps) {
  const { stream, mirror = false, objectFit = 'cover', zOrder, style } = props;

  if (!stream) return null;

  if (Platform.OS === 'web') {
    return <WebVideoView {...props} />;
  }

  const RtcView = getResolvedRtcView() as NativeRtcViewComponent | null;
  if (!RtcView) return null;

  const streamUrl =
    typeof (stream as StreamWithToUrl).toURL === 'function'
      ? (stream as StreamWithToUrl).toURL!()
      : null;

  if (!streamUrl) return null;

  return (
    <RtcView
      streamURL={streamUrl}
      mirror={mirror}
      objectFit={objectFit}
      zOrder={zOrder}
      style={style}
    />
  );
});
