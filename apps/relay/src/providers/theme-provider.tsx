import { DarkTheme, DefaultTheme, ThemeProvider as NavThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useColorScheme } from 'react-native';

import { Palette, type RelayPalette } from '@/constants/theme';
import { relayDb } from '@/db/database';
import type { ThemeMode } from '@/types/relay';

const THEME_STORAGE_KEY = 'ui.theme_mode';

type RelayThemeContextValue = {
  mode: ThemeMode;
  resolved: 'light' | 'dark';
  isDark: boolean;
  palette: RelayPalette;
  setMode: (mode: ThemeMode) => void;
};

const RelayThemeContext = createContext<RelayThemeContextValue | null>(null);

export function RelayThemeProvider({ children }: { children: ReactNode }) {
  const deviceScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('system');

  useEffect(() => {
    let active = true;
    relayDb
      .getSetting(THEME_STORAGE_KEY)
      .then((saved) => {
        if (!active) return;
        if (saved === 'light' || saved === 'dark' || saved === 'system') {
          setModeState(saved);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const resolved: 'light' | 'dark' =
    mode === 'system' ? (deviceScheme === 'dark' ? 'dark' : 'light') : mode;
  const isDark = resolved === 'dark';
  const palette = isDark ? Palette.dark : Palette.light;

  useEffect(() => {
    SystemUI.setBackgroundColorAsync(palette.background).catch(() => {});
  }, [palette.background]);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    void relayDb.setSetting(THEME_STORAGE_KEY, next);
  }, []);

  const navTheme = useMemo(
    () => ({
      ...(isDark ? DarkTheme : DefaultTheme),
      colors: {
        ...(isDark ? DarkTheme.colors : DefaultTheme.colors),
        primary: palette.primary,
        background: palette.background,
        card: palette.island,
        text: palette.text,
        border: palette.border,
        notification: palette.primary,
      },
    }),
    [isDark, palette]
  );

  const value = useMemo<RelayThemeContextValue>(
    () => ({ mode, resolved, isDark, palette, setMode }),
    [isDark, mode, palette, resolved, setMode]
  );

  return (
    <RelayThemeContext.Provider value={value}>
      <NavThemeProvider value={navTheme}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        {children}
      </NavThemeProvider>
    </RelayThemeContext.Provider>
  );
}

export function useRelayTheme(): RelayThemeContextValue {
  const ctx = useContext(RelayThemeContext);
  if (!ctx) {
    throw new Error('useRelayTheme must be used inside <RelayThemeProvider>.');
  }
  return ctx;
}
