# `apps/relay/src/components`

Shared UI components for the Relay Expo app.

## Files

- `animated-icon.tsx` — Native `AnimatedSplashOverlay` and `AnimatedIcon` components using `react-native-reanimated` and `expo-splash-screen`. Updated from the Expo starter template to render `@/assets/images/splash-icon.png` (96×96) on a solid `#A5FB2A` lime background and splash overlay (matching `app.json` for a seamless splash handoff).
- `animated-icon.web.tsx` — Web variant of `AnimatedSplashOverlay` (returns `null`) and `AnimatedIcon`. Updated from the Expo starter template to render `@/assets/images/splash-icon.png` (96×96) over the `#A5FB2A` badge background.
- `animated-icon.module.css` — CSS module for the web `AnimatedIcon` rounded-square background. Updated from the Expo blue gradient to solid `#a5fb2a`.
- `app-tabs.tsx` — Native bottom tab navigator using Expo Router `NativeTabs` (from the starter template).
- `app-tabs.web.tsx` — Web floating tab bar using `expo-router/ui` (from the starter template).
- `external-link.tsx` — Cross-platform external link wrapper using `expo-web-browser` (from the starter template).
- `hint-row.tsx` — Starter row component displaying a label and hint value (from the starter template).
- `themed-text.tsx` — Theme-aware `Text` wrapper (from the starter template).
- `themed-view.tsx` — Theme-aware `View` wrapper (from the starter template).
- `web-badge.tsx` — Expo SDK version badge rendered on web (from the starter template).
- `ui/collapsible.tsx` — Expandable section component used on the Explore screen (from the starter template).
