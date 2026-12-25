# `apps/relay/src/app`

Expo Router routes for the Relay private messenger.

## Files

- `+native-intent.ts` — Native Expo Router deep-link interceptor redirecting `relay://expo-sharing` → `/share`, `relay://invite/...`, `relay://join/...`, `relay://user/...`, `relay://u/...`, `relay://id/...` → `/invite?...`, and `relay://chat/...` → `/chat/[id]`. Created on 2026-12-25.
- `_layout.tsx` — Root stack layout wrapping `GestureHandlerRootView`, `SafeAreaProvider`, `RelayThemeProvider`, `BlurTargetProvider`, `RelayProvider`, `AppUpdateProvider`, global blurred `InAppBannerOverlay`, `IncomingCallOverlay`, and `AnimatedSplashOverlay`; registers invite/share routes and saves/consumes pending deep links across `/welcome` auth redirects. Updated on 2026-12-25.
- `index.tsx` — Hydrating auth/server gate redirecting to `/welcome` (when server or session missing) or `/(tabs)`. Updated on 2026-12-25.
- `welcome.tsx` — First-time animated welcome experience featuring pulsing radar auto-scanner on port `38490`, manual server IP fallback, welcome choice (`UserPlus` icon, static logo badge without glow pulse), `BlurTargetView`-backed real blurred surfaces, full-screen single-field registration and login flows, and pending deep-link resumption after sign-in/register. Updated on 2026-12-25.
- `(tabs)/_layout.tsx` — Floating blurred glass pill bottom tab bar with Reanimated sliding active indicator pill, spring bounce/lift icons, animated unread badge, and per-tab live `BlurTargetView` tracking. Updated on 2026-12-25.
- `(tabs)/chats.tsx` — Chats list with plain background-free header and clean spacing, live typing indicators, unread/pinned/archived/groups filters, search, drafts, ticks, long-press in-window blurred action menu, pull-to-refresh, and compose FAB. Updated on 2026-12-25.
- `(tabs)/status.tsx` — 24h Status Updates composer (colors, audience selector) and fullscreen viewer. Created on 2026-12-25.
- `(tabs)/calls.tsx` — Call history (All/Missed) and quick voice/video call starters. Created on 2026-12-25.
- `(tabs)/settings.tsx` — Profile editor, Theme toggle (`Device` default / `Light` / `Dark`), Haptic feedback toggle (default `ON`), server scanner launcher, privacy controls, blocked users, linked devices/revocation, notifications/accessibility preferences, on-device storage stats/reset, **App Updates** card (current version, manual Check/Update button, automatic check toggle), scannable QR invite overlay with Copy + OS Share link buttons, and plain-language privacy notice. Updated on 2026-12-25.
- `chat/[id].tsx` — Full WhatsApp-style chat screen with plain background-free header, pinned banner, rich formatting (including tappable in-app `relay://` invite links), link previews, replies, reactions, edits, delete for me/everyone, stars, view-once, interactive polls, voice note waveform/speed controls, image/video/audio/document/contact cards (with captions), stickers, drafts, typing indicators, outbox retry, and scroll-to-latest pill. Updated on 2026-12-25.
- `chat/info/[id].tsx` — Chat/group info screen with disappearing messages timer, group invite QR encoding `relay://invite/CODE` plus Copy code and OS Share link buttons, member promotion/demotion/removal, leave group, and block/unblock user. Updated on 2026-12-25.
- `invite.tsx` — Blurred glass deep-link invite resolver supporting group invite codes (already-joined detection + Join group), user `@username` and ID invites (self/blocked/not-found handling + Start chat), and optional server hint mismatch confirmation (never silently switches servers). Created on 2026-12-25.
- `invite/[code].tsx` / `join/[code].tsx` / `user/[username].tsx` / `u/[username].tsx` / `id/[id].tsx` — Direct/web route aliases redirecting cleanly to `/invite` with normalized query parameters. Created on 2026-12-25.
- `share.tsx` — Incoming share target flow (`Share to Relay`) powered by safe `useIncomingShare()`: previews shared images, videos, audio, files, URLs, and text, offers a quick-open banner when a Relay invite link is shared, lets users edit text/captions and multi-select Saved Notes, recent chats, or contacts, copies shared files to persistent `shared-media/` storage before clearing the OS share cache, and opens the single destination chat or shows a confirmation toast for multi-chat sends. Created on 2026-12-25.
- `new-chat.tsx` — Modal to start 1:1 chat, Saved Notes self-chat, create a group, or join a group by invite code. Created on 2026-12-25.
- `search.tsx` — On-device message search with Starred-only filter. Updated on 2026-12-25.
- `call/[id].tsx` — Full-screen blurred glass voice/video call UI with plain-language connection notice. Updated on 2026-12-25.
- `explore.tsx` — Legacy starter route retained unused.
