import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { relayDb } from '@/db/database';
import type { ChatWallpaperConfig, WallpaperPresetId } from '@/types/relay';

const GLOBAL_KEY = 'relay.wallpaper.global';
const CHAT_KEY_PREFIX = 'relay.wallpaper.chat.';

export const DEFAULT_WALLPAPER: ChatWallpaperConfig = {
  preset: 'none',
  imageUri: null,
  overlayOpacity: 0.45,
  overlayTone: 'auto',
  blurAmount: 0,
};

export type WallpaperPreset = {
  id: Exclude<WallpaperPresetId, 'custom'>;
  label: string;
  darkColors: [string, string, string];
  lightColors: [string, string, string];
};

export const WALLPAPER_PRESETS: WallpaperPreset[] = [
  {
    id: 'none',
    label: 'Default',
    darkColors: ['#000000', '#000000', '#000000'],
    lightColors: ['#F4F5F2', '#F4F5F2', '#F4F5F2'],
  },
  {
    id: 'midnight',
    label: 'Midnight',
    darkColors: ['#05070E', '#0A1024', '#04060B'],
    lightColors: ['#E2E8F8', '#EDF1FC', '#D6DFF2'],
  },
  {
    id: 'lime-dusk',
    label: 'Lime dusk',
    darkColors: ['#070D04', '#16280B', '#050804'],
    lightColors: ['#EEF8E1', '#DFF2C4', '#F3F8EB'],
  },
  {
    id: 'ocean',
    label: 'Ocean',
    darkColors: ['#041319', '#0B2B36', '#040D12'],
    lightColors: ['#DFF1F6', '#CEE7EE', '#EAF5F8'],
  },
  {
    id: 'aurora',
    label: 'Aurora',
    darkColors: ['#081119', '#142923', '#090D16'],
    lightColors: ['#E2F3EC', '#DDEAF5', '#ECF5F1'],
  },
  {
    id: 'plum',
    label: 'Plum',
    darkColors: ['#130816', '#281230', '#0B060E'],
    lightColors: ['#F4E8F8', '#E9DAF0', '#F8F1FA'],
  },
  {
    id: 'graphite',
    label: 'Graphite',
    darkColors: ['#0F1013', '#1E2026', '#0B0C0E'],
    lightColors: ['#E6E7EA', '#D8DAE0', '#EFEFF2'],
  },
  {
    id: 'sand',
    label: 'Sand',
    darkColors: ['#18120B', '#2C2115', '#100C08'],
    lightColors: ['#F7EFE3', '#EEE1CE', '#FAF5EC'],
  },
];

export function getPresetColors(
  presetId: WallpaperPresetId,
  isDark: boolean
): [string, string, string] {
  const found = WALLPAPER_PRESETS.find((p) => p.id === presetId);
  if (!found) {
    return isDark ? ['#000000', '#000000', '#000000'] : ['#F4F5F2', '#F4F5F2', '#F4F5F2'];
  }
  return isDark ? found.darkColors : found.lightColors;
}

export function resolveOverlayColor(config: ChatWallpaperConfig, isDark: boolean): string {
  const alpha = Math.max(0, Math.min(0.92, config.overlayOpacity ?? 0.45));
  if (config.overlayTone === 'dark') {
    return `rgba(0, 0, 0, ${alpha.toFixed(2)})`;
  }
  if (config.overlayTone === 'light') {
    return `rgba(255, 255, 255, ${alpha.toFixed(2)})`;
  }
  return isDark
    ? `rgba(0, 0, 0, ${alpha.toFixed(2)})`
    : `rgba(248, 249, 246, ${alpha.toFixed(2)})`;
}

function normalizeConfig(raw: Partial<ChatWallpaperConfig> | null | undefined): ChatWallpaperConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_WALLPAPER;
  const preset =
    raw.preset &&
    (raw.preset === 'custom' || WALLPAPER_PRESETS.some((p) => p.id === raw.preset))
      ? raw.preset
      : 'none';
  const opacity =
    typeof raw.overlayOpacity === 'number' && Number.isFinite(raw.overlayOpacity)
      ? Math.max(0, Math.min(0.92, raw.overlayOpacity))
      : DEFAULT_WALLPAPER.overlayOpacity;
  const tone =
    raw.overlayTone === 'dark' || raw.overlayTone === 'light' || raw.overlayTone === 'auto'
      ? raw.overlayTone
      : 'auto';
  const blurAmount =
    typeof raw.blurAmount === 'number' && Number.isFinite(raw.blurAmount)
      ? Math.max(0, Math.min(24, Math.round(raw.blurAmount)))
      : 0;
  return {
    preset,
    imageUri: typeof raw.imageUri === 'string' && raw.imageUri.trim() ? raw.imageUri : null,
    overlayOpacity: opacity,
    overlayTone: tone,
    blurAmount,
  };
}

export async function getGlobalWallpaper(): Promise<ChatWallpaperConfig> {
  const raw = await relayDb.getSetting(GLOBAL_KEY);
  if (!raw) return DEFAULT_WALLPAPER;
  try {
    return normalizeConfig(JSON.parse(raw) as Partial<ChatWallpaperConfig>);
  } catch {
    return DEFAULT_WALLPAPER;
  }
}

export async function setGlobalWallpaper(config: ChatWallpaperConfig): Promise<void> {
  const normalized = normalizeConfig(config);
  await relayDb.setSetting(GLOBAL_KEY, JSON.stringify(normalized));
}

export async function getChatWallpaperOverride(
  conversationId: string
): Promise<ChatWallpaperConfig | null> {
  if (!conversationId) return null;
  const raw = await relayDb.getSetting(`${CHAT_KEY_PREFIX}${conversationId}`);
  if (!raw) return null;
  try {
    return normalizeConfig(JSON.parse(raw) as Partial<ChatWallpaperConfig>);
  } catch {
    return null;
  }
}

export async function getEffectiveChatWallpaper(
  conversationId: string
): Promise<{ config: ChatWallpaperConfig; isCustomForChat: boolean }> {
  const override = await getChatWallpaperOverride(conversationId);
  if (override) {
    return { config: override, isCustomForChat: true };
  }
  const global = await getGlobalWallpaper();
  return { config: global, isCustomForChat: false };
}

export async function setChatWallpaperOverride(
  conversationId: string,
  config: ChatWallpaperConfig | null
): Promise<void> {
  if (!conversationId) return;
  if (!config) {
    await relayDb.setSetting(`${CHAT_KEY_PREFIX}${conversationId}`, '');
    return;
  }
  await relayDb.setSetting(
    `${CHAT_KEY_PREFIX}${conversationId}`,
    JSON.stringify(normalizeConfig(config))
  );
}

/**
 * Copies a gallery image into persistent app document storage (never uploaded).
 * On web, returns the selected URI/data URI directly so it works offline in-browser.
 */
export async function persistWallpaperImage(
  sourceUri: string,
  scopeKey: string,
  mimeType?: string | null
): Promise<string> {
  if (!sourceUri || Platform.OS === 'web') {
    return sourceUri;
  }

  try {
    const dir = new Directory(Paths.document, 'wallpapers');
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    const ext =
      mimeType?.includes('png')
        ? '.png'
        : mimeType?.includes('webp')
          ? '.webp'
          : sourceUri.toLowerCase().endsWith('.png')
            ? '.png'
            : sourceUri.toLowerCase().endsWith('.webp')
              ? '.webp'
              : '.jpg';
    const safeScope = scopeKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'global';
    const dest = new File(dir, `wp-${safeScope}-${Date.now()}${ext}`);
    const src = new File(sourceUri);
    await src.copy(dest);
    return dest.uri;
  } catch {
    return sourceUri;
  }
}

export function deletePersistedWallpaperImage(uri: string | null | undefined): void {
  if (!uri || Platform.OS === 'web') return;
  if (!uri.includes('/wallpapers/')) return;
  try {
    const file = new File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Ignore cleanup errors.
  }
}

export function describeWallpaper(config: ChatWallpaperConfig, isCustomForChat = false): string {
  const base =
    config.preset === 'custom' && config.imageUri
      ? 'Custom photo'
      : WALLPAPER_PRESETS.find((p) => p.id === config.preset)?.label ?? 'Default';
  const pct = Math.round((config.overlayOpacity ?? 0) * 100);
  const scope = isCustomForChat ? ' · This chat' : '';
  return config.preset === 'none'
    ? `Default${scope}`
    : `${base} · ${pct}% overlay${scope}`;
}
