# `packages/auth` (`@workspace/auth`) Documentation

Shared Better Auth configuration and React client used by Relay apps (including `apps/relay-server`).

## Files & Purposes

- `package.json`: Workspace package `@workspace/auth` depending on `better-auth`, `@better-auth/expo`, `@better-auth/passkey`, `@workspace/db`, and `@workspace/mail`, exporting `.`, `./client`, `./auth`, `./cookies`, and `./next-js`.
- `index.ts`: Re-exports `auth` (`./auth.ts`) and `authClient` (`./auth-client.ts`).
- `cookies.ts`: Re-exports `getSessionCookie` from `better-auth/cookies` so apps do not depend on `better-auth` directly.
- `next-js.ts`: Re-exports `toNextJsHandler` from `better-auth/next-js` for Next.js API route handlers.
- `auth.ts`: Server Better Auth instance backed by PostgreSQL via Prisma (`@workspace/db`) and SMTP email delivery via `@workspace/mail` / `@workspace/mail/render`. Defaults port to `38490` (`process.env.PORT || process.env.ADMIN_PORT || "38490"`). Trusts `localhost`, `127.0.0.1`, `*.kiri.local`, private LAN hosts on the server port, and Expo schemes (`relay://`, `exp://`). Enables email/password (`autoSignIn: false`, `minPasswordLength: 8`, `resetPasswordTokenExpiresIn: 900`, `revokeSessionsOnPasswordReset: true`, `sendResetPassword` using `renderForgetPasswordEmail` gated to non-banned users and admins on web), explicit rate limits, conditional Google OAuth (fail-closed on web), `expo()`, `admin`, `passkey`, `username`, `organization`, `twoFactor` (OTP rendered via `renderOtpEmail`), `lastLoginMethod`, `haveIBeenPwned`, `emailOTP` (`disableSignUp: true`, OTP rendered via `renderOtpEmail`), and `nextCookies`. First-time admin bootstrap requires `ctx.path === "/sign-up/email"`, non-mobile origin, `user.count() === 0`, optional timing-safe `ADMIN_SETUP_TOKEN` (`x-relay-setup-token`), and a PostgreSQL `pg_advisory_xact_lock` after-hook that demotes any racing duplicate admin.
- `auth-client.ts`: Client-side Better Auth React client with matching client plugins and dynamic browser origin resolution (fallback `http://localhost:38490`).
- `auth.test.ts`: Bun unit tests verifying trusted proxy/LAN/Expo origins, host validation, normal mobile user creation, web first-time admin bootstrap, OAuth/OTP fail-closed behavior on an empty DB, optional `ADMIN_SETUP_TOKEN` enforcement, atomic after-hook demotion of racing duplicate admins, subsequent pending-approval web sign-ups, admin panel role gating, and mobile access for both normal users and admins.
- `.env` / `.env.example`: Environment config (local `.env` untouched) and placeholder template targeting `http://localhost:38490`.
