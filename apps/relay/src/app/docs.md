# `apps/relay/src/app`

Expo Router routes for the Relay private messenger.

## Files

- `_layout.tsx` — Root stack layout wrapping `GestureHandlerRootView`, `SafeAreaProvider`, `RelayThemeProvider`, `BlurTargetProvider`, `RelayProvider`, global blurred `InAppBannerOverlay`, `IncomingCallOverlay`, and `AnimatedSplashOverlay`. Updated on 2026-12-25.
- `index.tsx` — Hydrating auth/server gate redirecting to `/welcome` (when server or session missing) or `/(tabs)`. Updated on 2026-12-25.
- `welcome.tsx` — First-time animated welcome experience featuring pulsing radar auto-scanner on port `38490`, manual server IP fallback, welcome choice (`UserPlus` icon, static logo badge without glow pulse), `BlurTargetView`-backed real blurred surfaces, and full-screen single-field registration (`username` with live & submit-time availability check, `full name`, `age`, optional recovery `email` with live check & Skip, `password`, `confirm password`) and login (`username`, `password`) flows. Updated on 2026-12-25.
- `(tabs)/_layout.tsx` — Floating blurred glass pill bottom tab bar with Reanimated sliding active indicator pill, spring bounce/lift icons, animated unread badge, and per-tab live `BlurTargetView` tracking. Updated on 2026-12-25.
- `(tabs)/chats.tsx` — Chats list with plain background-free header and clean spacing, live typing indicators, unread/pinned/archived/groups filters, search, drafts, ticks, long-press in-window blurred action menu, pull-to-refresh, and compose FAB. Updated on 2026-12-25.
- `(tabs)/status.tsx` — 24h Status Updates composer (colors, audience selector) and fullscreen viewer. Created on 2026-12-25.
- `(tabs)/calls.tsx` — Call history (All/Missed) and quick voice/video call starters. Created on 2026-12-25.
- `(tabs)/settings.tsx` — Profile editor, Theme toggle (`Device` default / `Light` / `Dark`), Haptic feedback toggle (default `ON`), server scanner launcher, privacy controls, blocked users, linked devices/revocation, notifications/accessibility preferences, on-device storage stats/reset, scannable QR invite overlay, and plain-language privacy notice. Updated on 2026-12-25.
- `chat/[id].tsx` — Full WhatsApp-style chat screen with plain background-free header, pinned banner, rich formatting, link previews, replies, reactions, edits, delete for me/everyone, stars, view-once, interactive polls, voice note waveform/speed controls, image/video/document/contact pickers, stickers, drafts, typing indicators, outbox retry, and scroll-to-latest pill. Updated on 2026-12-25.
- `chat/info/[id].tsx` — Chat/group info screen with disappearing messages timer, group invite code & matrix, member promotion/demotion/removal, leave group, and block/unblock user. Created on 2026-12-25.
- `new-chat.tsx` — Modal to start 1:1 chat, Saved Notes self-chat, create a group, or join a group by invite code. Created on 2026-12-25.
- `search.tsx` — On-device message search with Starred-only filter. Updated on 2026-12-25.
- `call/[id].tsx` — Full-screen blurred glass voice/video call UI with plain-language connection notice. Updated on 2026-12-25.
- `explore.tsx` — Legacy starter route retained unused.
