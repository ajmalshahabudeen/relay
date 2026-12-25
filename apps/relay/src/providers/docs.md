# `apps/relay/src/providers`

React context providers powering theming, Android blur targeting, auth, local SQLite sync, WebSockets, presence, typing, and call signaling.

## Files

- `theme-provider.tsx` — `RelayThemeProvider` & `useRelayTheme()` supporting `'system' | 'light' | 'dark'` (defaulting to device theme), persisted locally via `relayDb`, driving navigation theme, `StatusBar`, and `expo-system-ui` background color. Created on 2026-12-25.
- `blur-target-provider.tsx` — Tab-scoped `BlurTargetView` ref registry (`useRegisterTabBlurTarget`, `useTabBlurTarget`, `useBlurTargetRef`) so the floating bottom tab dock genuinely blurs live content across every tab (`Chats`, `Status`, `Calls`, `Settings`) on Android 12+. Updated on 2026-12-25.
- `app-lock-provider.tsx` — `AppLockProvider` & `useAppLock()` protecting Relay with the device's own lockscreen stored in `expo-secure-store`, honoring `isAppLockSuppressed()` so picking files/photos/camera or opening share sheets never re-locks the app. Updated on 2026-12-25.
- `relay-provider.tsx` — Unified `RelayProvider` & `useRelay()` adding `uploadAvatar()`, `removeAvatar()`, `markStatusViewed()`, and `peerImage` propagation on `ActiveCallSignal` alongside auth, SQLite sync, WebSockets, push notifications, and call signaling. Updated on 2026-12-25.
