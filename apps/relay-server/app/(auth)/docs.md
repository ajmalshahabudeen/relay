# `apps/relay-server/app/(auth)` Documentation

App Router route group hosting the public-facing administrator authentication pages styled with the pure-black detached-island design from `apps/web`.

## Files & Purposes

- `layout.tsx`: Pass-through layout grouping auth pages cleanly without affecting URL paths. Created manually on 2026-12-25.
- `login/page.tsx`: Server Component (`/login`) wrapped in `<Suspense>`, redirecting active admins to the sanitized `next` path, fetching live registration status (`isFirstRun`, `googleOAuthEnabled`, `dbUnavailable`), and rendering `<LoginForm />`. Created manually on 2026-12-25.
- `register/page.tsx`: Server Component (`/register`) wrapped in `<Suspense>`, redirecting active admins to `/dashboard`, fetching live registration status (`isFirstRun`, `googleOAuthEnabled`, `setupTokenRequired`, `dbUnavailable`), and rendering `<RegisterForm />`. Created manually on 2026-12-25.
- `forgot-password/page.tsx`: Server Component (`/forgot-password`) wrapped in `<Suspense>` rendering `<ForgotPasswordForm />`. Created manually on 2026-12-25.
- `reset-password/page.tsx`: Server Component (`/reset-password`) wrapped in `<Suspense>`, forwarding `?token` and `?error` search params to `<ResetPasswordForm />`. Created manually on 2026-12-25.
