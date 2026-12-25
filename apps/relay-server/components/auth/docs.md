# `apps/relay-server/components/auth` Documentation

Pure-black glassmorphic authentication UI components using `@workspace/ui`, `react-hook-form`, `zodResolver`, `motion`, `@phosphor-icons/react`, and `@workspace/auth/client`.

## Files & Purposes

- `auth-shell.tsx`: Detached large-radius `#070709` auth container matching `apps/web`, with a single subtle `RELAY` backdrop wordmark, minimal Relay top bar, frosted `.relay-glass` card supporting `layout="default"` and desktop landscape `layout="split"` (`aside` + form pane, stacked on mobile), and `motion` entrance animation. No eyebrow badges or boilerplate footers. Updated on 2026-12-25.
- `auth-page-skeleton.tsx`: Suspense fallback skeleton matching `AuthShell` geometry (`wide` prop for the split register layout). Updated on 2026-12-25.
- `password-checklist.tsx`: Borderless live password requirement indicator driven by `passwordRules` from `@/lib/auth-schemas`. Updated on 2026-12-25.
- `google-oauth-button.tsx`: Conditional Google OAuth sign-in trigger calling `authClient.signIn.social` with `errorCallbackURL: "/login?error=oauth_error"` and admin-only error handling. Created manually on 2026-12-25.
- `login-form.tsx`: Clean email/password sign-in form with `react-hook-form` + `zod`, `autoComplete="off"`, `#0a0a0c` autofill-matched inputs, visibility toggle, remember-me checkbox, animated 6-digit 2FA `InputOTP` step, conditional Google button, and concise status notices. Updated on 2026-12-25.
- `register-form.tsx`: Desktop landscape split (`layout="split"`, heading + note + password checklist on left, form with side-by-side password fields on right; stacked mobile layout preserved) handling initial admin setup (optional setup token field without exposing env var names) and post-setup pending access requests with `autoComplete="off"`. Updated on 2026-12-25.
- `forgot-password-form.tsx`: Minimal anti-enumeration forgot-password form (`autoComplete="off"`) calling `authClient.requestPasswordReset({ email, redirectTo: "/reset-password" })`. Updated on 2026-12-25.
- `reset-password-form.tsx`: Minimal token-validated password reset form (`autoComplete="off"`) with live checklist and confirmation field calling `authClient.resetPassword`. Updated on 2026-12-25.
