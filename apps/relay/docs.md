# `apps/relay`

Expo SDK 58 (React Native 0.88 / Expo Router) WhatsApp-like private messenger client for Relay, built to pair with `apps/relay-server` (`38490` Next.js / `38491` FastAPI WebSockets) and designed from `apps/web`, `packages/ui`, and `logo.png` (`#A5FB2A` lime / `#0E0F13` obsidian ink).

## Files

- `app.json` — Expo config with Relay icons, splash screen, `scheme: "relay"`, `ios.bundleIdentifier` / `android.package` (`app.relay.messenger`), `android.permissions` (API 27–37 calling/FGS/Bluetooth/wake/boot/install/notification permissions: `REQUEST_INSTALL_PACKAGES`, `POST_NOTIFICATIONS`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `CAMERA`, `BLUETOOTH_CONNECT`, `MANAGE_OWN_CALLS`, `USE_FULL_SCREEN_INTENT`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `FOREGROUND_SERVICE_PHONE_CALL`, `FOREGROUND_SERVICE_MICROPHONE`, `FOREGROUND_SERVICE_CAMERA`, `WAKE_LOCK`, `VIBRATE`, `RECEIVE_BOOT_COMPLETED`), plugins for `expo-router`, `expo-splash-screen`, `expo-secure-store`, `expo-sqlite`, `expo-audio`, `expo-background-task`, `expo-media-library` (write-only `granularPermissions: []` so broad `READ_MEDIA_*` permissions are omitted), `expo-callkit-telecom` (CallKit/Core-Telecom config — activates in EAS Dev/Prod APK, no `google-services.json` required at config time), `expo-local-authentication`, `expo-notifications` (`color: "#A5FB2A"`, `defaultChannel: "relay-messages"`), `expo-build-properties` (`android.minSdkVersion: 27`, `android.compileSdkVersion: 37`, `android.targetSdkVersion: 37`, `usesCleartextTraffic: true`), and `expo-sharing`, plus iOS `UIBackgroundModes` (`voip`, `audio`, `fetch`, `remote-notification`, auto `processing` + `BGTaskSchedulerPermittedIdentifiers`), `NSBluetoothAlwaysUsageDescription`, `NSPhotoLibraryAddUsageDescription`, local network, camera, mic, and photos permissions. Updated on 2026-12-26.
- `eslint.config.mjs` — ESLint 9 flat config importing `eslint-config-expo/flat.js`, ignoring `dist/*`/`.expo/*`/`node_modules/*`/`web-build/*`, and adding Bun test globals for `*.test.*` / `*.spec.*` / `__tests__/**`. Created on 2026-12-26.
- `eas.json` — Expo Build profiles (`development`, `preview`, `production` with `android.buildType: "apk"`) and `cli.appVersionSource: "local"` for tag-driven GitHub Actions APK releases. Created on 2026-12-25.
- `logo.png` — Source 2000×2000 RGBA Relay brand logo.
- `specs.txt` — Product requirements specification for the private messenger.
- `PLAN.md` — Master architecture & phased implementation plan covering all 11 core goals, `relay-system-design.txt` §1–§12, audit root causes, Expo Go vs EAS Dev/Prod APK vs Web boundaries, additive Prisma 7 schema, `Relay/` folder tree, and rollout phases. Created on 2026-12-26.
- `todo-file.md` — Actionable phased TODO checklist aligned with `PLAN.md` and `relay-system-design.txt` §1–§12, tracking Wave 1–4 progress and prior completed milestones. Updated on 2026-12-26.
- `package.json` — App dependencies (Bun-only; SDK 58 / RN 0.88.2 / Expo Go compatible core plus `@livekit/react-native-webrtc@150.2.0` & `expo-callkit-telecom@1.0.1` for EAS Dev/Prod APK builds behind dynamic runtime guards; `expo-task-manager@~58.0.17`, `expo-background-task@~58.0.16`, `expo-media-library@~58.0.15`; devDependencies `eslint@~9.39.5`, `eslint-config-expo@~58.0.4`; scripts include `lint`, `typecheck`, and `test`). Updated on 2026-12-26.
- `tsconfig.json` — TypeScript configuration extending `expo/tsconfig.base`.
- `AGENTS.md` / `README.md` / `LICENSE` / `.gitignore` / `scripts/reset-project.js` — Starter and Expo CLI files.

## Subfolders

- `assets/` — Icons, splash assets, and starter images. See [assets/docs.md](./assets/docs.md).
- `src/app/` — Expo Router screens and layouts (`_layout.tsx`, `index.tsx`, `welcome.tsx`, `(tabs)/`, `chat/`, `new-chat.tsx`, `search.tsx`, `call/`). See [src/app/docs.md](./src/app/docs.md).
- `src/components/` — Reusable glass, logo, avatar, ticks, QR matrix, signal pill, and overlay components. See [src/components/docs.md](./src/components/docs.md).
- `src/providers/` — Theme (Device/Light/Dark), Android blur target ref, and unified Relay auth/sync/WebSocket provider. See [src/providers/docs.md](./src/providers/docs.md).
- `src/db/` — Local SQLite database (`database.ts` native + `database.web.ts` fallback) and schema migrations. See [src/db/docs.md](./src/db/docs.md).
- `src/lib/` — Deep-link parsing/pending-intent store, shared-media persistence, private network scanner (port `38490`), API client, SecureStore wrapper, haptics, and formatters. See [src/lib/docs.md](./src/lib/docs.md).
- `src/hooks/` — Cross-platform safe incoming share hook and starter theme/color-scheme hooks. See [src/hooks/docs.md](./src/hooks/docs.md).
- `src/constants/` — Relay design tokens (`theme.ts`) matching `packages/ui`, `apps/web`, and `logo.png`.
- `src/types/` — Shared TypeScript interfaces (`relay.ts`) and CSS module declarations (`css.d.ts`).
