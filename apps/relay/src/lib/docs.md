# `apps/relay/src/lib`

Utility libraries for networking, secure persistence, and formatting.

## Files

- `app-updater.ts` — Open-source GitHub Releases updater (`checkForAppUpdate`, `compareVersions`, `getCurrentAppVersion`, `shouldRunAutoUpdateCheck`, `skipUpdateTag`, `downloadAndInstallUpdate`): checks `ajmalshahabudeen/relay`'s latest release tag, compares SemVer, validates trusted GitHub HTTPS URLs, downloads the APK via `expo-file-system` v58 with byte-size check, and launches Android's package installer via `expo-intent-launcher` (with browser fallback on iOS/Web/permission denial). Created on 2026-12-25.
- `deep-link.ts` — Pure Relay deep-link parser (`parseRelayDeepLink`), canonical outgoing link builders (`buildGroupInviteLink`, `buildUserInviteLink`), internal path/Href mappers, strict server-hint validation (`normalizeServerHint`), and module-level pending deep-link store so invites and incoming shares survive unauthenticated `/welcome` redirects. Created on 2026-12-25.
- `share-media.ts` — Helpers for incoming share payloads (`payloadToMessageKind`, `isMediaSharePayload`, `extractShareText`, `findSharedInviteLink`, `persistSharedFile` copying OS share-cache files into persistent `Paths.document/shared-media` via `expo-file-system` v58). Created on 2026-12-25.
- `haptics.ts` — Centralized haptic feedback helpers (`setHapticsEnabled`, `hapticSelection`, `hapticImpact`, `hapticSuccess`, `hapticError`) honoring the user's Settings toggle (default `ON`). Created on 2026-12-25.
- `server-scanner.ts` — Private network auto-scanner targeting port `38490` (`DEFAULT_SERVER_PORT`), checking saved URL, localhost, `127.0.0.1`, `10.0.2.2`, web hostname, and batched `/24` LAN sweeps using `expo-network`, verifying `{ status: "ok", service: "relay-server-web" }` against `/api/health`. Created on 2026-12-25.
- `api-client.ts` — Typed HTTP client (`relayFetch`) attaching `x-relay-client: mobile`, `expo-origin: relay://`, and `Authorization: Bearer <token>`, plus `extractAuthToken` and `deriveWsBaseUrl`. Created on 2026-12-25.
- `secure-storage.ts` — `expo-secure-store` wrapper for session token and server URL with web `localStorage` fallback. Created on 2026-12-25.
- `format.ts` — Time/date formatters, rich inline message parser (`*bold*`, `_italic_`, `~strike~`, `` `code` ``, `http(s)://`, and `relay://` URLs), URL extraction, initials/avatar tones, username validator, and client ID generator. Updated on 2026-12-25.
