# `apps/relay-server/components` Documentation

Client UI components for Relay Server providers, authentication flows, and the protected administrator dashboard shell.

## Files & Subfolders

- `app-providers.tsx`: Client wrapper providing locked dark `ThemeProvider` (`next-themes`), `MotionConfig` (`reducedMotion="user"`), and `@workspace/ui` `<Toaster />` (`sonner`). Created manually on 2026-12-25.
- `auth/`: Authentication shell, skeleton, OAuth button, password checklist, and login/register/forgot/reset form components (documented in `auth/docs.md`).
- `dashboard/`: Admin console detached-island sidebar, mobile drawer, header, and account menu shell (documented in `dashboard/docs.md`).
