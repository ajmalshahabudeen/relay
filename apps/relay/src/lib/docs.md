# `apps/relay/src/lib`

Utility libraries for networking, secure persistence, and formatting.

## Files

- `haptics.ts` — Centralized haptic feedback helpers (`setHapticsEnabled`, `hapticSelection`, `hapticImpact`, `hapticSuccess`, `hapticError`) honoring the user's Settings toggle (default `ON`). Created on 2026-12-25.
- `server-scanner.ts` — Private network auto-scanner targeting port `38490` (`DEFAULT_SERVER_PORT`), checking saved URL, localhost, `127.0.0.1`, `10.0.2.2`, web hostname, and batched `/24` LAN sweeps using `expo-network`, verifying `{ status: "ok", service: "relay-server-web" }` against `/api/health`. Created on 2026-12-25.
- `api-client.ts` — Typed HTTP client (`relayFetch`) attaching `x-relay-client: mobile`, `expo-origin: relay://`, and `Authorization: Bearer <token>`, plus `extractAuthToken` and `deriveWsBaseUrl`. Created on 2026-12-25.
- `secure-storage.ts` — `expo-secure-store` wrapper for session token and server URL with web `localStorage` fallback. Created on 2026-12-25.
- `format.ts` — Time/date formatters, rich inline message parser (`*bold*`, `_italic_`, `~strike~`, `` `code` ``, URLs), URL extraction, initials/avatar tones, username validator, and client ID generator. Created on 2026-12-25.
