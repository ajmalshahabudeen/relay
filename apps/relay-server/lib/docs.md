# `apps/relay-server/lib` Documentation

Shared validation schemas, safe redirect/error helpers, and server-side authentication/authorization utilities for Relay Server.

## Files & Purposes

- `auth-schemas.ts`: Zod v4 schemas (`strongPasswordSchema`, `loginSchema`, `registerSchema`, `forgotPasswordSchema`, `resetPasswordSchema`, `twoFactorOtpSchema`) and `passwordRules` metadata consumed by `react-hook-form` forms and `PasswordChecklist`. Created manually on 2026-12-25.
- `auth-errors.ts`: `sanitizeCallbackUrl()` (open-redirect prevention restricting redirects to single-slash relative paths) and `mapAuthQueryError()` translating query error codes into user-friendly copy. Created manually on 2026-12-25.
- `auth-session.ts`: Dynamic server DAL (`await connection()` for Cache Components compatibility) exposing `getServerSession()`, `getAdminSession()`, `requireAdminSession()` (DB-authoritative `!banned && role === "admin"` gate), `getRegistrationStatus()`, `isGoogleOAuthEnabled()`, and `isSetupTokenRequired()`. Created manually on 2026-12-25.
