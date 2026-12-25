# `apps/relay/src/providers`

React context providers powering theming, Android blur targeting, auth, local SQLite sync, WebSockets, presence, typing, and call signaling.

## Files

- `theme-provider.tsx` — `RelayThemeProvider` & `useRelayTheme()` supporting `'system' | 'light' | 'dark'` (defaulting to device theme), persisted locally via `relayDb`, driving navigation theme, `StatusBar`, and `expo-system-ui` background color. Created on 2026-12-25.
- `blur-target-provider.tsx` — Tab-scoped `BlurTargetView` ref registry (`useRegisterTabBlurTarget`, `useTabBlurTarget`, `useBlurTargetRef`) so the floating bottom tab dock genuinely blurs live content across every tab (`Chats`, `Status`, `Calls`, `Settings`) on Android 12+. Updated on 2026-12-25.
- `relay-provider.tsx` — Unified `RelayProvider` & `useRelay()` managing saved server URL, Better Auth mobile session token (`expo-secure-store`), SQLite cache hydration, outbox flushing, cursor-based event sync (`/api/client/sync`), real-time FastAPI WebSocket (`ws://<host>:38491/ws?ticket=...`) with exponential backoff + jitter, RTT/jitter diagnostics, online presence, auto-expiring typing indicators, in-app banners (exposing `pushBanner`), and `call.signal` orchestration. Updated on 2026-12-25.
