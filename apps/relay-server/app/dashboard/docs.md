# `apps/relay-server/app/dashboard` Documentation

Administrator-only Relay Server console routes protected by both `proxy.ts` (optimistic cookie gate) and `layout.tsx` (authoritative PostgreSQL session, ban, and `admin` role verification via `requireAdminSession()`).

## Files & Subfolders

- `layout.tsx`: Server Component layout wrapping all `/dashboard/*` segments in a `<Suspense>` boundary (`cacheComponents: true` compatible) that verifies the administrator session via `requireAdminSession()` and renders `<DashboardShell />`. Created manually on 2026-12-25.
- `page.tsx`: Clean admin overview (`/dashboard`) performing a defense-in-depth `requireAdminSession()` check and rendering flat hairline-separated account details plus Health and Readiness links. Updated on 2026-12-25.
- `users/page.tsx`: Server Component (`/dashboard/users`) loading initial user records (including username-only client accounts, roles, bans, active session counts, passkeys, and auth providers) from PostgreSQL via `@workspace/db` and rendering `<UsersView />`. Created manually on 2026-12-25.
- `storage/page.tsx`: Server Component (`/dashboard/storage`) loading initial connected storage providers and capacity summary from FastAPI `/internal/storage` and rendering `<StorageView />`. Created manually on 2026-12-25.
