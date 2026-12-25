import { Image } from 'expo-image';
import QRCode from 'qrcode';
import { Fragment, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Rect } from 'react-native-svg';

import { Brand } from '@/constants/theme';

const QUIET_ZONE = 2;

function isInsideFinderEye(row: number, col: number, size: number): boolean {
  const inTopLeft = row < 7 && col < 7;
  const inTopRight = row < 7 && col >= size - 7;
  const inBottomLeft = row >= size - 7 && col < 7;
  return inTopLeft || inTopRight || inBottomLeft;
}

/**
 * Standards-compliant, camera-scannable QR code using rounded finder eyes,
 * circular data dots, high error correction (H), and the rounded Relay logo mark.
 */
export function InviteMatrix({
  value,
  size = 188,
}: {
  value: string;
  size?: number;
}) {
  const safeValue = value?.trim() || 'relay://invite';

  const { moduleCount, dots, logoBoxModules } = useMemo(() => {
    const qr = QRCode.create(safeValue, { errorCorrectionLevel: 'H' });
    const count = qr.modules.size;
    const data = qr.modules.data;

    // Reserve a small centered square (~20% width, ~4–6% area — well inside 30% ECC H budget).
    const boxSize = Math.max(5, Math.min(7, Math.floor(count * 0.22) | 1));
    const boxStart = Math.floor((count - boxSize) / 2);
    const boxEnd = boxStart + boxSize;

    const activeDots: { row: number; col: number }[] = [];
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (isInsideFinderEye(row, col, count)) continue;
        if (row >= boxStart && row < boxEnd && col >= boxStart && col < boxEnd) continue;
        if (data[row * count + col]) {
          activeDots.push({ row, col });
        }
      }
    }

    return {
      moduleCount: count,
      dots: activeDots,
      logoBoxModules: { start: boxStart, size: boxSize },
    };
  }, [safeValue]);

  const viewBoxSize = moduleCount + QUIET_ZONE * 2;
  const finderOrigins = [
    { x: 0, y: 0 },
    { x: moduleCount - 7, y: 0 },
    { x: 0, y: moduleCount - 7 },
  ];

  const pxPerModule = size / viewBoxSize;
  const logoBadgePx = Math.round((logoBoxModules.size - 0.6) * pxPerModule);
  const logoRadiusPx = Math.round(logoBadgePx * 0.30);

  return (
    <View style={styles.frame}>
      <View style={{ width: size, height: size, position: 'relative', alignItems: 'center', justifyContent: 'center' }}>
        <Svg
          width={size}
          height={size}
          viewBox={`-${QUIET_ZONE} -${QUIET_ZONE} ${viewBoxSize} ${viewBoxSize}`}>
          <Rect
            x={-QUIET_ZONE}
            y={-QUIET_ZONE}
            width={viewBoxSize}
            height={viewBoxSize}
            rx={2.2}
            ry={2.2}
            fill="#FFFFFF"
          />

          {/* Rounded finder eyes (squircle outer ring + rounded inner dot) */}
          {finderOrigins.map((origin) => (
            <Fragment key={`${origin.x}-${origin.y}`}>
              <Rect
                x={origin.x + 0.5}
                y={origin.y + 0.5}
                width={6}
                height={6}
                rx={1.9}
                ry={1.9}
                fill="none"
                stroke={Brand.limeInk}
                strokeWidth={1}
              />
              <Rect
                x={origin.x + 2}
                y={origin.y + 2}
                width={3}
                height={3}
                rx={1.05}
                ry={1.05}
                fill={Brand.limeInk}
              />
            </Fragment>
          ))}

          {/* Circular dot data modules */}
          {dots.map((d) => (
            <Circle
              key={`${d.row}-${d.col}`}
              cx={d.col + 0.5}
              cy={d.row + 0.5}
              r={0.41}
              fill={Brand.limeInk}
            />
          ))}
        </Svg>

        {/* Centered rounded Relay lime logo badge */}
        <View
          pointerEvents="none"
          style={[
            styles.logoHalo,
            {
              width: logoBadgePx + 6,
              height: logoBadgePx + 6,
              borderRadius: logoRadiusPx + 3,
            },
          ]}>
          <View
            style={[
              styles.logoBadge,
              {
                width: logoBadgePx,
                height: logoBadgePx,
                borderRadius: logoRadiusPx,
              },
            ]}>
            <Image
              source={require('@/assets/images/splash-icon.png')}
              style={{
                width: Math.round(logoBadgePx * 0.72),
                height: Math.round(logoBadgePx * 0.72),
              }}
              contentFit="contain"
            />
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    padding: 12,
    borderRadius: 28,
    backgroundColor: '#FFFFFF',
    alignSelf: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 20,
    elevation: 6,
  },
  logoHalo: {
    position: 'absolute',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoBadge: {
    backgroundColor: Brand.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
