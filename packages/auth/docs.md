# `packages/auth` (`@workspace/auth`) Documentation

Shared Better Auth configuration and React client used by Relay apps (including `apps/relay-server`).

## Files & Purposes

- `package.json`: Workspace package `@workspace/auth` depending on `better-auth`, `@better-auth/expo`, `@better-auth/passkey`, `@workspace/db`, and `@workspace/mail`, exporting `.`, `./client`, `./auth`, `./cookies`, and `./next-js`.
- `index.ts`: Re-exports `auth` (`./auth.ts`) and `authClient` (`./auth-client.ts`).
- `cookies.ts`: Re-exports `getSessionCookie` from `better-auth/cookies` so apps do not depend on `better-auth` directly.
- `next-js.ts`: Re-exports `toNextJsHandler` from `better-auth/next-js` for Next.js API route handlers.
- `auth.ts`: Server Better Auth instance backed by PostgreSQL via Prisma (`@workspace/db`) and SMTP email delivery via `@workspace/mail` / `@workspace/mail/render`. Defaults port to `38490`. Trusts `localhost`, `127.0.0.1`, `*.kiri.local`, configured `BETTER_AUTH_URL` & `ALLOWED_ORIGINS` (including Tailscale/public reverse-proxy domains without trusting wildcard tailnets), private/Tailscale LAN hosts on the server port, and Expo schemes/origins (`relay://`, `exp://`, `http://localhost:8081`, `http://192.168.*.*:8081`, `http://10.*.*.*:8081`). Defines `user.additionalFields` (`age`, `bio`, `lastSeenAt`, `privacyLastSeen`, `privacyReadReceipts`, `privacyTyping`). Keeps admin web bootstrap & role gating strictly intact while allowing active mobile user sign-up/sign-in with `x-relay-client: mobile`. Updated on 2026-12-25.
- `auth-client.ts`: Client-side Better Auth React client with matching client plugins and dynamic browser origin resolution (fallback `http://localhost:38490`).
- `auth.test.ts`: Bun unit tests verifying trusted proxy/LAN/Expo origins, host validation, normal mobile user creation, web first-time admin bootstrap, OAuth/OTP fail-closed behavior on an empty DB, optional `ADMIN_SETUP_TOKEN` enforcement, atomic after-hook demotion of racing duplicate admins, subsequent pending-approval web sign-ups, admin panel role gating, and mobile access for both normal users and admins.
- `.env` / `.env.example`: Environment config (local `.env` untouched) and placeholder template targeting `http://localhost:38490`.
