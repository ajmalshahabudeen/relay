# `apps/relay`

Expo SDK 58 (React Native 0.88 / Expo Router) WhatsApp-like private messenger client for Relay, built to pair with `apps/relay-server` (`38490` Next.js / `38491` FastAPI WebSockets) and designed from `apps/web`, `packages/ui`, and `logo.png` (`#A5FB2A` lime / `#0E0F13` obsidian ink).

## Files

- `app.json` — Expo config with Relay icons, splash screen, `scheme: "relay"`, `ios.bundleIdentifier` / `android.package` (`app.relay.messenger`), `android.permissions` (including `REQUEST_INSTALL_PACKAGES` and `POST_NOTIFICATIONS`), `expo-secure-store`, `expo-sqlite`, `expo-audio`, `expo-local-authentication` (with `faceIDPermission`), `expo-notifications` (`color: "#A5FB2A"`, `defaultChannel: "relay-messages"`), `expo-build-properties` (`android.minSdkVersion: 27`, `android.compileSdkVersion: 37`, `android.targetSdkVersion: 37`, `usesCleartextTraffic: true` so production APKs can reach plain `http://` LAN servers), and `expo-sharing` plugins, plus iOS local network / camera / mic / photos permissions. Updated on 2026-12-25.
- `eas.json` — Expo Build profiles (`development`, `preview`, `production` with `android.buildType: "apk"`) and `cli.appVersionSource: "local"` for tag-driven GitHub Actions APK releases. Created on 2026-12-25.
- `logo.png` — Source 2000×2000 RGBA Relay brand logo.
- `specs.txt` — Product requirements specification for the private messenger.
- `todo-file.md` — Recommended next steps, encryption/E2EE hardening roadmap, WebRTC/dev-build items, and acceptance test checklist for after testing. Created on 2026-12-25.
- `package.json` — App dependencies (installed via `bunx @expo/agent-cli install` / `bun add` for SDK 58 / Expo Go compatibility; includes `expo-build-properties@~58.0.12`, `expo-sharing@~58.0.25`, `expo-application@~58.1.2`, `expo-intent-launcher@~58.0.3`, `expo-local-authentication@~58.0.3`, `expo-notifications@~58.1.12`, `expo-video@~58.0.14`, and `unicode-emoji-json@0.9.0`). Updated on 2026-12-25.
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
