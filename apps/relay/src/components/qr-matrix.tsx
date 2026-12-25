import { View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

import { Brand } from '@/constants/theme';

function hashBit(seed: string, x: number, y: number): boolean {
  let h = 2166136261;
  const s = `${seed}:${x}:${y}`;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h & 1) === 1;
}

function isFinderCell(x: number, y: number, n: number): boolean {
  const inCorner = (cx: number, cy: number) =>
    x >= cx && x < cx + 7 && y >= cy && y < cy + 7;
  return inCorner(0, 0) || inCorner(n - 7, 0) || inCorner(0, n - 7);
}

function isFinderFilled(lx: number, ly: number): boolean {
  if (lx === 0 || lx === 6 || ly === 0 || ly === 6) return true;
  if (lx >= 2 && lx <= 4 && ly >= 2 && ly <= 4) return true;
  return false;
}

/**
 * Deterministic visual invite matrix SVG for Relay invite codes.
 * Note: for standards-compliant camera scanning, swap with a QR encoder library (see todo-file.md).
 */
export function InviteMatrix({
  value,
  size = 168,
}: {
  value: string;
  size?: number;
}) {
  const n = 21;
  const cell = size / n;
  const cells: { x: number; y: number }[] = [];

  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      let filled = false;
      if (isFinderCell(x, y, n)) {
        const lx = x >= n - 7 ? x - (n - 7) : x;
        const ly = y >= n - 7 ? y - (n - 7) : y;
        filled = isFinderFilled(lx, ly);
      } else {
        const mx = x > n / 2 ? n - 1 - x : x;
        filled = hashBit(value, mx, y);
      }
      if (filled) cells.push({ x, y });
    }
  }

  return (
    <View
      style={{
        padding: 14,
        borderRadius: 24,
        backgroundColor: '#FFFFFF',
        alignSelf: 'center',
      }}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Rect x={0} y={0} width={size} height={size} fill="#FFFFFF" />
        {cells.map((c) => (
          <Rect
            key={`${c.x}-${c.y}`}
            x={c.x * cell}
            y={c.y * cell}
            width={cell + 0.3}
            height={cell + 0.3}
            rx={cell * 0.22}
            fill={Brand.limeInk}
          />
        ))}
      </Svg>
    </View>
  );
}
