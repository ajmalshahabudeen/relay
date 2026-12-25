# `apps/relay-server/app` Documentation

Next.js App Router pages, layout, global styles, and API route handlers for Relay Server.

## Files & Purposes

- `layout.tsx`: Root layout loading Geist fonts and setting Relay Server metadata (`title: "Relay Server"`). Created with `create-next-app` and updated for Relay Server branding.
- `page.tsx`: Default starter root page. Created with `create-next-app`.
- `globals.css`: Base Tailwind CSS v4 styles and theme variables. Created with `create-next-app`.
- `favicon.ico`: Default site icon.
- `api/auth/[...all]/route.ts`: Better Auth catch-all route handler exporting `{ GET, POST }` via `toNextJsHandler(auth)` from `@workspace/auth/next-js`. Created manually.
- `api/health/route.ts`: Dynamic liveness endpoint (`GET /api/health`) using `await connection()` (Cache Components compatible) returning `200 OK` JSON with timestamp and uptime. Created manually.
- `api/ready/route.ts`: Dynamic readiness endpoint (`GET /api/ready`) checking PostgreSQL (`SELECT 1` via `@workspace/db`) and FastAPI (`${INTERNAL_API_URL}/health`, default `http://api:38491/health`), returning `200` when healthy or `503` when degraded. Created manually.
