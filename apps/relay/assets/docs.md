# `apps/relay/assets`

Static visual assets (app icons, splash screen icon, favicon, and starter template images) for the Relay Expo app.

## Active Relay Logo Assets (`images/`)

Generated from `apps/relay/logo.png` (`2000×2000` RGBA, `#A5FB2A` lime background and `#0E0F13` dark R-envelope mark) by unmixing the dark mark cleanly against the lime background:

- `images/icon.png` — `1024×1024` opaque RGB full-bleed `#A5FB2A` square with the `#0E0F13` R-envelope mark centered (678px wide, matching the original squircle proportions). Used by top-level `expo.icon` in `app.json` (iOS, Expo Go, store/fallback icon).
- `images/android-icon-foreground.png` — `1024×1024` transparent RGBA `#0E0F13` R-envelope mark sized safely inside the 66dp/108dp Android adaptive-icon safe circle (432px wide, ~32px margin inside the safe circle).
- `images/android-icon-monochrome.png` — `1024×1024` transparent RGBA single-color `#0E0F13` R-envelope mark matching `android-icon-foreground.png` alignment for Android 13+ themed icons.
- `images/splash-icon.png` — `1024×1024` transparent RGBA `#0E0F13` R-envelope mark (920px wide, centered). Referenced by `expo-splash-screen` (`imageWidth: 96`, `backgroundColor: "#A5FB2A"`) in `app.json` and by `AnimatedSplashOverlay` / `AnimatedIcon` in `src/components/animated-icon*.tsx`.
- `images/favicon.png` — `48×48` transparent RGBA cropped Relay lime rounded-square badge for web browser tabs (`web.favicon` in `app.json`).
- `images/logo-glow.png` — `604×604` transparent RGBA radial glow behind `AnimatedIcon`, preserving the starter asset's alpha profile and recolored to `#A5FB2A` to match the Relay brand icon.

## Untouched Template Assets

- `expo.icon/` — Original Expo Icon Composer directory from the starter template (no longer referenced in `app.json`).
- `images/android-icon-background.png` — Original Expo blueprint background PNG from the starter template (no longer referenced in `app.json`; replaced by solid `backgroundColor: "#A5FB2A"`).
- `images/expo-logo.png`, `images/expo-badge.png`, `images/expo-badge-white.png`, `images/react-logo*.png`, `images/tutorial-web.png`, `images/tabIcons/*` — Original Expo starter template images.
