/**
 * Relay design tokens — unified with packages/ui, apps/web, apps/relay-server,
 * and the brand mark in apps/relay/logo.png (#A5FB2A lime / #0E0F13 obsidian ink).
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Brand = {
  lime: '#A5FB2A',
  limePressed: '#92E81A',
  limeSoft: 'rgba(165, 251, 42, 0.14)',
  limeBorder: 'rgba(165, 251, 42, 0.32)',
  limeInk: '#0E0F13',
  limeTextLight: '#2F6A00', // WCAG-safe lime ink on white/light surfaces
} as const;

export const Palette = {
  dark: {
    mode: 'dark' as const,
    background: '#000000',
    island: '#070709',
    card: '#0C0C0E',
    popover: '#111114',
    backgroundElement: '#141417',
    backgroundSelected: '#1C1C21',
    secondary: '#17171B',
    input: '#0A0A0C',
    text: '#F7F7F5',
    textSecondary: '#9D9DA5',
    textMuted: '#6D6D76',
    border: 'rgba(255, 255, 255, 0.10)',
    borderStrong: 'rgba(255, 255, 255, 0.16)',
    glassBg: 'rgba(8, 8, 10, 0.70)',
    glassSubtleBg: 'rgba(12, 12, 15, 0.56)',
    glassDeepBg: 'rgba(6, 6, 8, 0.80)',
    glassTint: 'dark' as const,
    primary: Brand.lime,
    primaryPressed: Brand.limePressed,
    primaryForeground: Brand.limeInk,
    accentText: Brand.lime,
    accentSoft: 'rgba(165, 251, 42, 0.13)',
    accentBorder: 'rgba(165, 251, 42, 0.28)',
    bubbleOut: '#19260B',
    bubbleOutBorder: 'rgba(165, 251, 42, 0.24)',
    bubbleOutText: '#F4FBE9',
    bubbleIn: '#141418',
    bubbleInBorder: 'rgba(255, 255, 255, 0.08)',
    bubbleInText: '#F7F7F5',
    danger: '#FB7185',
    dangerSoft: 'rgba(244, 63, 94, 0.14)',
    dangerBorder: 'rgba(244, 63, 94, 0.30)',
    warning: '#FBBF24',
    warningSoft: 'rgba(251, 191, 36, 0.14)',
    watermark: 'rgba(255, 255, 255, 0.045)',
    overlayScrim: 'rgba(0, 0, 0, 0.58)',
  },
  light: {
    mode: 'light' as const,
    background: '#F4F5F2',
    island: '#FFFFFF',
    card: '#FFFFFF',
    popover: '#FFFFFF',
    backgroundElement: '#ECEEE9',
    backgroundSelected: '#E2E5DD',
    secondary: '#F0F2ED',
    input: '#F2F3EF',
    text: '#141413',
    textSecondary: '#5E5F59',
    textMuted: '#888A82',
    border: 'rgba(14, 15, 19, 0.09)',
    borderStrong: 'rgba(14, 15, 19, 0.15)',
    glassBg: 'rgba(255, 255, 255, 0.72)',
    glassSubtleBg: 'rgba(255, 255, 255, 0.58)',
    glassDeepBg: 'rgba(248, 249, 246, 0.84)',
    glassTint: 'light' as const,
    primary: Brand.lime,
    primaryPressed: Brand.limePressed,
    primaryForeground: Brand.limeInk,
    accentText: Brand.limeTextLight,
    accentSoft: 'rgba(165, 251, 42, 0.24)',
    accentBorder: 'rgba(79, 148, 0, 0.28)',
    bubbleOut: '#E3FBC1',
    bubbleOutBorder: 'rgba(79, 148, 0, 0.20)',
    bubbleOutText: '#141B0B',
    bubbleIn: '#FFFFFF',
    bubbleInBorder: 'rgba(14, 15, 19, 0.08)',
    bubbleInText: '#141413',
    danger: '#E11D48',
    dangerSoft: 'rgba(225, 29, 72, 0.10)',
    dangerBorder: 'rgba(225, 29, 72, 0.25)',
    warning: '#B45309',
    warningSoft: 'rgba(217, 119, 6, 0.12)',
    watermark: 'rgba(14, 15, 19, 0.04)',
    overlayScrim: 'rgba(14, 15, 19, 0.36)',
  },
} as const;

export type RelayPalette = {
  mode: 'dark' | 'light';
  background: string;
  island: string;
  card: string;
  popover: string;
  backgroundElement: string;
  backgroundSelected: string;
  secondary: string;
  input: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  border: string;
  borderStrong: string;
  glassBg: string;
  glassSubtleBg: string;
  glassDeepBg: string;
  glassTint: 'dark' | 'light';
  primary: string;
  primaryPressed: string;
  primaryForeground: string;
  accentText: string;
  accentSoft: string;
  accentBorder: string;
  bubbleOut: string;
  bubbleOutBorder: string;
  bubbleOutText: string;
  bubbleIn: string;
  bubbleInBorder: string;
  bubbleInText: string;
  danger: string;
  dangerSoft: string;
  dangerBorder: string;
  warning: string;
  warningSoft: string;
  watermark: string;
  overlayScrim: string;
};

// Backwards-compatible Colors export for any remaining starter imports
export const Colors = {
  light: {
    text: Palette.light.text,
    background: Palette.light.background,
    backgroundElement: Palette.light.backgroundElement,
    backgroundSelected: Palette.light.backgroundSelected,
    textSecondary: Palette.light.textSecondary,
  },
  dark: {
    text: Palette.dark.text,
    background: Palette.dark.background,
    backgroundElement: Palette.dark.backgroundElement,
    backgroundSelected: Palette.dark.backgroundSelected,
    textSecondary: Palette.dark.textSecondary,
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    sans: 'system-ui',
    serif: 'ui-serif',
    rounded: 'ui-rounded',
    mono: 'ui-monospace',
  },
  default: {
    sans: 'sans-serif',
    serif: 'serif',
    rounded: 'sans-serif',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Radii = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 22,
  xxl: 28,
  island: 32,
  pill: 999,
} as const;

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 86, android: 86, web: 92 }) ?? 86;
export const MaxContentWidth = 840;
