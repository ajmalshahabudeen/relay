# `apps/relay-server/lib` Documentation

Shared validation schemas, safe redirect/error helpers, CORS helpers, and server-side authentication/authorization utilities for Relay Server.

## Files & Purposes

- `auth-schemas.ts`: Zod v4 schemas (`strongPasswordSchema`, `loginSchema`, `registerSchema`, `forgotPasswordSchema`, `resetPasswordSchema`, `twoFactorOtpSchema`) and `passwordRules` metadata.
- `auth-errors.ts`: `sanitizeCallbackUrl()` and `mapAuthQueryError()`.
- `auth-session.ts`: Admin DAL (`getServerSession`, `getAdminSession`, `requireAdminSession`, `getRegistrationStatus`, `isGoogleOAuthEnabled`, `isSetupTokenRequired`).
- `client-session.ts`: Dynamic DAL (`getClientSession`) accepting Better Auth session cookies or native `Authorization: Bearer <token>` headers, enforcing `!banned`, updating `lastSeenAt`, and exposing client profile/privacy fields. Created on 2026-12-25.
- `client-realtime.ts`: Helpers (`safeJsonBigInt`, `publishToUsers`, `getConversationMemberIds`, `assertConversationMember`, `serializeUserSummary`) used by `/api/client/*` routes to emit scoped WebSocket events via FastAPI `/internal/events/publish`. Created on 2026-12-25.
- `cors.ts`: Private-LAN / Tailscale / Expo / same-origin reverse-proxy CORS helper (`resolveAllowedCorsOrigin`, `applyCorsHeaders`, `corsJson`, `corsPreflight`) exposing media checksum/range headers (`X-Relay-Ciphertext-Sha256`, `X-Relay-File-Id`, `X-Relay-Upload-Offset`, `Content-Length`, `Content-Disposition`, `Accept-Ranges`, `Content-Range`). Updated on 2026-12-26.
- `internal-api.ts`: Server-only helper forwarding authenticated Next.js API calls to FastAPI (`INTERNAL_API_URL`) with `X-Ops-Token` plus `noStoreJson()`.
- `user-types.ts`: Shared user DTO types, `isSyntheticUsernameEmail()`, and Zod schemas.
- `storage-types.ts`: Shared storage provider types, `PROVIDER_META`, `formatBytes()`, and `getUsagePercent()`.
