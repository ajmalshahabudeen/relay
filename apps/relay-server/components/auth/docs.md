# `apps/relay-server/components/auth` Documentation

Pure-black glassmorphic authentication UI components using `@workspace/ui`, `react-hook-form`, `zodResolver`, `motion`, `@phosphor-icons/react`, and `@workspace/auth/client`.

## Files & Purposes

- `auth-shell.tsx`: Detached large-radius `#070709` auth container matching `apps/web`, with monumental ambient `RELAY` and contextual backdrop wordmarks, floating pill top bar, frosted `.relay-glass` card, and `motion` entrance animations. Created manually on 2026-12-25.
- `auth-page-skeleton.tsx`: Suspense fallback skeleton matching `AuthShell` geometry for Cache Components dynamic streaming. Created manually on 2026-12-25.
- `password-checklist.tsx`: Live password requirement indicator driven by `passwordRules` from `@/lib/auth-schemas`. Created manually on 2026-12-25.
- `google-oauth-button.tsx`: Conditional Google OAuth sign-in trigger calling `authClient.signIn.social` with `errorCallbackURL: "/login?error=oauth_error"` and admin-only error handling. Created manually on 2026-12-25.
- `login-form.tsx`: Email/password sign-in form with `react-hook-form` + `zod`, password visibility toggle, remember-me checkbox, animated 6-digit 2FA step (`InputOTP` supporting TOTP and email OTP fallback), conditional Google OAuth button, and banner handling for `?registered=admin`, `?reset=success`, and `?error=...`. Created manually on 2026-12-25.
- `register-form.tsx`: Dual-mode registration form showing **Initial Admin Setup** (with optional `ADMIN_SETUP_TOKEN` field) when `isFirstRun` is true, and **Restricted Registration** (pending-approval request confirmation) once an account exists. Created manually on 2026-12-25.
- `forgot-password-form.tsx`: Anti-enumeration forgot-password form calling `authClient.requestPasswordReset({ email, redirectTo: "/reset-password" })` (email rendered via `@workspace/mail`). Created manually on 2026-12-25.
- `reset-password-form.tsx`: Token-validated password reset form with live strength checklist and confirmation field calling `authClient.resetPassword`, handling missing/expired tokens cleanly. Created manually on 2026-12-25.
