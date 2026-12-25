# `apps/relay-server/app/dashboard` Documentation

Administrator-only Relay Server console routes protected by both `proxy.ts` (optimistic cookie gate) and `layout.tsx` (authoritative PostgreSQL session, ban, and `admin` role verification via `requireAdminSession()`).

## Files & Purposes

- `layout.tsx`: Server Component layout wrapping all `/dashboard/*` segments in a `<Suspense>` boundary (`cacheComponents: true` compatible) that verifies the administrator session via `requireAdminSession()` and renders `<DashboardShell />`. Created manually on 2026-12-25.
- `page.tsx`: Admin overview page (`/dashboard`) performing a defense-in-depth `requireAdminSession()` check and rendering verified operator identity, account security badges, access policy summary, and live probe links (`/api/health`, `/api/ready`). Replaced placeholder on 2026-12-25.
