# `apps/relay-server/app` Documentation

Next.js App Router pages, layout, pure-black theme styles, auth route group, protected dashboard, and API route handlers for Relay Server.

## Files & Purposes

- `layout.tsx`: Root App Router layout matching `apps/web/app/layout.tsx`, locked to pure-black dark mode (`<html className="dark">`), loading `Manrope` (400–800) and `Geist_Mono`, importing `@workspace/ui/globals.css` and `./relay.css`, exporting `viewport` and concise `metadata` (`robots: { index: false, follow: false }` and Relay icons), and wrapping children in `AppProviders`. Updated on 2026-12-25.
- `relay.css`: Pure-black theme overrides (`#000000` canvas, `#0c0c0e` card, `#a5fb2a` primary, `#0e0f13` primary-foreground, sidebar tokens, `:-webkit-autofill` / `:autofill` dark-input overrides keeping `#0a0a0c` fill and light text, and `.relay-glass` / `.relay-glass-subtle` / `.relay-glass-deep` with `-webkit-backdrop-filter` before `backdrop-filter`). Updated on 2026-12-25.
- `page.tsx`: Minimal pure-black detached-island entry linking dynamically (behind `<Suspense>`) to first-time admin setup (`/register`), `/login`, or `/dashboard`, with quiet Health and Readiness footer links and no extra badges or tech-stack copy. Updated on 2026-12-25.
- `globals.css`: Legacy starter stylesheet retained unused after migrating `layout.tsx` to `@workspace/ui/globals.css` + `./relay.css`.
- `favicon.ico`: Relay site icon.
- `(auth)/`: Route group for `/login`, `/register`, `/forgot-password`, and `/reset-password` (documented in `(auth)/docs.md`).
- `dashboard/`: Protected admin console routes (`page.tsx`, `users/page.tsx`, `storage/page.tsx`) and layout (documented in `dashboard/docs.md`).
- `api/auth/[...all]/route.ts`: Better Auth catch-all route handler exporting `{ GET, POST }` via `toNextJsHandler(auth)` from `@workspace/auth/next-js`. Created manually.
- `api/ws-ticket/route.ts`: Admin-authenticated endpoint minting single-use Redis WebSocket tickets via FastAPI `/internal/ws/ticket` and returning dynamic `wsPort` / optional `wsUrlOverride`. Created manually on 2026-12-25.
- `api/admin/users/`: Admin-gated REST API (`route.ts`, `[id]/route.ts`) listing/creating (email or username-only via Better Auth `auth.api.createUser`), viewing details, promoting/demoting, approving/suspending, and deleting users with self/last-admin safeguards and realtime event broadcast. Created manually on 2026-12-25.
- `api/admin/storage/`: Admin-gated proxy API routes (`route.ts`, `[id]/route.ts`, `[id]/sync/route.ts`, `[id]/objects/route.ts`, `files/route.ts`, `files/[id]/retry/route.ts`, `routing/route.ts`, `sweep/route.ts`, `telegram/**`) forwarding to FastAPI `/internal/storage/**` and `/internal/media/**` with `X-Ops-Token`. Updated on 2026-12-25.
- `api/health/route.ts`: Dynamic liveness endpoint (`GET /api/health`) using `await connection()` (Cache Components compatible) returning `200 OK` JSON with timestamp and uptime. Created manually.
- `api/ready/route.ts`: Dynamic readiness endpoint (`GET /api/ready`) checking PostgreSQL (`SELECT 1` via `@workspace/db`) and FastAPI (`${INTERNAL_API_URL}/health`, default `http://api:38491/health`), returning `200` when healthy or `503` when degraded. Created manually.
