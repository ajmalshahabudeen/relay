# `apps/relay/src/components`

Shared UI components for the Relay Expo app.

## Files

- `glass-surface.tsx` — Reusable transparent + backdrop-blur overlay component (`expo-blur` `BlurView` with Android `BlurTargetView` / `dimezisBlurViewSdk31Plus`, iOS vibrancy, and explicit CSS `backdropFilter` + `WebkitBackdropFilter` on web). Created on 2026-12-25.
- `relay-logo.tsx` — `RelayLogoBadge` (animated glowing `#A5FB2A` squircle mark) and `RelayWatermark` (monumental ambient `RELAY` backdrop matching `apps/web`). Created on 2026-12-25.
- `avatar.tsx` — `RelayAvatar` with image/initials, self-chat bookmark badge, group icon badge, and lime online dot. Created on 2026-12-25.
- `message-ticks.tsx` — WhatsApp-style delivery status indicators (`pending`, `sent`, `delivered`, `read`, `failed`). Created on 2026-12-25.
- `qr-matrix.tsx` — Deterministic invite matrix SVG built with `react-native-svg` (standards-compliant QR encoder queued in `todo-file.md`). Created on 2026-12-25.
- `signal-pill.tsx` — Live 4-bar WebSocket signal/latency pill + blurred glass diagnostic modal matching `apps/relay-server/components/dashboard/signal-indicator.tsx`. Created on 2026-12-25.
- `in-app-banner.tsx` — Floating blurred top toast banner for incoming messages while connected. Created on 2026-12-25.
- `incoming-call-overlay.tsx` — Floating blurred incoming voice/video call accept/decline bar. Created on 2026-12-25.
- `animated-icon.tsx` / `animated-icon.web.tsx` / `animated-icon.module.css` — Native/web splash handoff animation using `@/assets/images/splash-icon.png` on `#A5FB2A`.
- `app-tabs.tsx` / `app-tabs.web.tsx` / `external-link.tsx` / `hint-row.tsx` / `themed-text.tsx` / `themed-view.tsx` / `web-badge.tsx` / `ui/collapsible.tsx` — Starter components retained untouched for compatibility.
