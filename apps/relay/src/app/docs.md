# `apps/relay/src/app`

Expo Router routes for the Relay private messenger.

## Files

- `_layout.tsx` — Root stack layout wrapping `GestureHandlerRootView`, `SafeAreaProvider`, `RelayThemeProvider`, `BlurTargetProvider`, `RelayProvider`, global blurred `InAppBannerOverlay`, `IncomingCallOverlay`, and `AnimatedSplashOverlay`. Updated on 2026-12-25.
- `index.tsx` — Hydrating auth/server gate redirecting to `/welcome` (when server or session missing) or `/(tabs)`. Updated on 2026-12-25.
- `welcome.tsx` — First-time animated welcome experience featuring pulsing radar auto-scanner on port `38490`, manual server IP entry fallback, welcome choice, full-screen one-input-field-per-step registration (`username`, `full name`, `age`, `password`, `confirm password`) and login (`username`, `password`) flows with Reanimated transitions, haptics, and `?mode=server` rescan support. Created on 2026-12-25.
- `(tabs)/_layout.tsx` — Floating blurred glass pill bottom tab bar (`Chats`, `Status`, `Calls`, `Settings`) with unread counter badge. Created on 2026-12-25.
- `(tabs)/chats.tsx` — Chats list with live WS typing indicators, unread/pinned/archived/groups filters, search, drafts, ticks, long-press blurred action menu, pull-to-refresh, and compose FAB. Created on 2026-12-25.
- `(tabs)/status.tsx` — 24h Status Updates composer (colors, audience selector) and fullscreen viewer. Created on 2026-12-25.
- `(tabs)/calls.tsx` — Call history (All/Missed) and quick voice/video call starters. Created on 2026-12-25.
- `(tabs)/settings.tsx` — Profile editor, Theme toggle (`Device` default / `Light` / `Dark`), server scanner launcher, privacy controls, blocked users, linked devices/revocation, notifications/accessibility preferences, local SQLite cache stats/reset, invite matrix QR modal, and honest encryption preview notice. Created on 2026-12-25.
- `chat/[id].tsx` — Full WhatsApp-style chat screen with blurred floating header, pinned banner, rich formatting, link previews, replies, reactions, edits, delete for me/everyone, stars, view-once, interactive polls, voice note waveform/speed controls, image/video/document/contact pickers, stickers, drafts, typing indicators, outbox retry, and scroll-to-latest pill. Created on 2026-12-25.
- `chat/info/[id].tsx` — Chat/group info screen with disappearing messages timer, group invite code & matrix, member promotion/demotion/removal, leave group, and block/unblock user. Created on 2026-12-25.
- `new-chat.tsx` — Modal to start 1:1 chat, Saved Notes self-chat, create a group, or join a group by invite code. Created on 2026-12-25.
- `search.tsx` — Local SQLite message search with Starred-only filter. Created on 2026-12-25.
- `call/[id].tsx` — Full-screen blurred glass voice/video call UI driven by WebSocket `call.signal` events and call log persistence. Created on 2026-12-25.
- `explore.tsx` — Legacy starter route retained unused.
