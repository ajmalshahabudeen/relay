# `apps/relay/src/components`

Shared UI components for the Relay Expo app.

## Files

- `app-update-overlay.tsx` — `AppUpdateProvider`, `useAppUpdate()`, and blurred user-confirmation update prompt showing current → latest version tag, release notes, APK size, `Download & install` / `View release`, `Later`, `Skip version`, and browser fallback link; auto-scans public GitHub Releases at most every 6 hours when enabled. Created on 2026-12-25.
- `glass-surface.tsx` — Reusable transparent + backdrop-blur overlay component (`expo-blur` `BlurView` tuned with `blurReductionFactor={2}`, higher intensity/balanced tint across iOS, Web, and Android 12+ when `blurTarget` is supplied, plus rich frosted fallback when no Android target is active). Updated on 2026-12-25.
- `blurred-overlay.tsx` — In-window blurred overlay backdrop component (`BlurView` + calm fade and `0.96 → 1` cubic ease-out `Keyframe` animation with no bounce) so Android 12+ genuinely blurs the underlying `BlurTargetView` behind popup menus and sheets. Updated on 2026-12-25.
- `relay-logo.tsx` — `RelayLogoBadge` (animated glowing `#A5FB2A` squircle mark) and `RelayWatermark` (monumental ambient `RELAY` backdrop matching `apps/web`). Created on 2026-12-25.
- `avatar.tsx` — `RelayAvatar` with automatic `resolveAvatarUrl()` for Docker-stored profile photos, initials/self/group fallbacks, lime online dot, lime/muted `statusRing` indicator, and clickable `onPress` support. Updated on 2026-12-25.
- `chat-wallpaper-sheet.tsx` — In-window blurred wallpaper customization sheet with live chat-bubble preview, 8 gradient presets, custom device gallery picker (app-lock suppressed), draggable overlay opacity slider (`0–92%`), tint selector (`Auto`/`Dark`/`Light`), photo blur stepper, and per-chat reset vs global save. Created on 2026-12-25.
- `status-viewer-modal.tsx` — Fullscreen story-style status viewer with segmented progress bars, tap left/right navigation, 6s auto-advance timer, and immediate `onViewStatus()` persistence. Created on 2026-12-25.
- `profile-photo-viewer.tsx` — Fullscreen dark profile photo viewer with tap-to-zoom toggle and fallback avatar when no photo is uploaded. Created on 2026-12-25.
- `media-viewer-modal.tsx` — Swipeable horizontal-paging fullscreen viewer for chat images and videos (`expo-video` `VideoView` with `surfaceType="textureView"` auto-pausing inactive slides, double-tap image zoom, tap-to-toggle chrome, share button, index indicator, and caption bar). Created on 2026-12-25.
- `emoji-picker.tsx` — Full Unicode emoji picker powered by `unicode-emoji-json/data-by-group.json` (9 official groups + persisted `Recent`, instant search, fixed non-shrinking horizontal category bar so filter tabs never clip, virtualized 8-column `FlatList`, `Emoji`/`Big` tabs and backspace for composer mode, and full reaction picker mode). Updated on 2026-12-25.
- `swipe-reply-row.tsx` — RNGH v3 `usePanGesture` + `GestureDetector` + `scheduleOnRN` swipe-right-to-reply wrapper using valid dead-zone offsets (`activeOffsetX: 22`, `failOffsetX: -10`, `failOffsetY: [-8, 8]`, `touchAction: 'pan-y'`), `isListScrolling` momentum guard, deliberate threshold/flick trigger, haptic pulse, and complete bypass when disabled. Updated on 2026-12-25.
- `message-ticks.tsx` — WhatsApp-style delivery status indicators (`pending`, `sent`, `delivered`, `read`, `failed`). Created on 2026-12-25.
- `qr-matrix.tsx` — Standards-compliant, camera-scannable QR code built with `qrcode` (error correction level `H`) + `react-native-svg` featuring rounded squircle finder eyes, circular data dots, quiet zone, and centered rounded Relay logo badge. Updated on 2026-12-25.
- `signal-pill.tsx` — Live 4-bar connection/speed pill + `SignalDiagnosticsOverlay` (in-window blurred connection sheet) using plain user-facing labels. Updated on 2026-12-25.
- `in-app-banner.tsx` — Floating blurred top toast banner for incoming messages while connected. Created on 2026-12-25.
- `incoming-call-overlay.tsx` — Floating blurred incoming voice/video call accept/decline bar displaying caller avatar photo with clean line heights. Updated on 2026-12-25.
- `animated-icon.tsx` / `animated-icon.web.tsx` / `animated-icon.module.css` — Native/web splash handoff animation using `@/assets/images/splash-icon.png` on `#A5FB2A`.
- `app-tabs.tsx` / `app-tabs.web.tsx` / `external-link.tsx` / `hint-row.tsx` / `themed-text.tsx` / `themed-view.tsx` / `web-badge.tsx` / `ui/collapsible.tsx` — Starter components retained untouched for compatibility.
