# `packages/auth` (`@workspace/auth`) Documentation

Shared Better Auth configuration and React client used by Relay apps (including `apps/relay-server`).

## Files & Purposes

- `package.json`: Workspace package `@workspace/auth` depending on `better-auth`, `@better-auth/expo`, `@better-auth/passkey`, `@workspace/db`, and `@workspace/mail`, exporting `.`, `./client`, `./auth`, `./cookies`, and `./next-js`.
- `index.ts`: Re-exports `auth` (`./auth.ts`) and `authClient` (`./auth-client.ts`).
- `cookies.ts`: Re-exports `getSessionCookie` from `better-auth/cookies` so apps do not depend on `better-auth` directly.
- `next-js.ts`: Re-exports `toNextJsHandler` from `better-auth/next-js` for Next.js API route handlers.
- `auth.ts`: Server Better Auth instance backed by PostgreSQL via Prisma (`@workspace/db`) and SMTP email delivery via `@workspace/mail`. Defaults port to `38490` (`process.env.PORT || process.env.ADMIN_PORT || "38490"`). Trusts `localhost`, `127.0.0.1`, `*.kiri.local`, private LAN hosts on the server port, and Expo schemes (`relay://`, `exp://`). Enables email/password (`autoSignIn: false`), conditional Google OAuth, `expo()`, `admin`, `passkey`, `username`, `organization`, `twoFactor`, `lastLoginMethod`, `haveIBeenPwned`, `emailOTP`, and `nextCookies`.
- `auth-client.ts`: Client-side Better Auth React client with matching client plugins and dynamic browser origin resolution (fallback `http://localhost:38490`).
- `auth.test.ts`: Bun unit tests verifying trusted proxy/LAN/Expo origins, host validation, normal mobile user creation, admin panel role gating, and mobile access for both normal users and admins (updated to default port `38490`).
- `.env` / `.env.example`: Environment config (local `.env` untouched) and placeholder template targeting `http://localhost:38490`.
