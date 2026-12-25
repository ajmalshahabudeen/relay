# `apps/relay-server/app` Documentation

Next.js App Router pages, layout, pure-black theme styles, auth route group, protected dashboard, and API route handlers for Relay Server.

## Files & Purposes

- `layout.tsx`: Root App Router layout matching `apps/web/app/layout.tsx`, locked to pure-black dark mode (`<html className="dark">`), loading `Manrope` (400–800) and `Geist_Mono`, importing `@workspace/ui/globals.css` and `./relay.css`, exporting `viewport` and concise `metadata`, and wrapping children in `AppProviders`.
- `relay.css`: Pure-black theme overrides (`#000000`, `#0c0c0e`, `#a5fb2a`, `#0e0f13`), autofill dark-input overrides, and `.relay-glass*` blur utilities.
- `page.tsx`: Minimal pure-black entry linking dynamically to `/register`, `/login`, or `/dashboard`.
- `globals.css`: Legacy starter stylesheet retained unused.
- `favicon.ico`: Relay site icon.
- `(auth)/`: Route group for `/login`, `/register`, `/forgot-password`, and `/reset-password`.
- `dashboard/`: Protected admin console routes (`page.tsx`, `users/page.tsx`, `storage/page.tsx`) and layout.
- `api/auth/[...all]/route.ts`: Better Auth catch-all handler.
- `api/ws-ticket/route.ts`: Admin-authenticated endpoint minting single-use Redis WebSocket tickets.
- `api/client/`: Authenticated private-messenger client REST API (`ws-ticket`, `me`, `users`, `blocks`, `blocks/[userId]`, `devices`, `devices/[sessionId]`, `conversations`, `conversations/[id]`, `conversations/[id]/members`, `conversations/[id]/messages`, `messages/[id]`, `messages/[id]/react`, `messages/[id]/poll-vote`, `receipts`, `sync`, `status`, `calls`) supporting cookie + `Authorization: Bearer` tokens, private-LAN CORS preflight, `!banned` + membership + block checks, idempotent client message IDs, and `MessageEvent.seq` cursor sync. Created on 2026-12-25.
- `api/admin/users/` & `api/admin/storage/`: Admin-gated REST & FastAPI proxy routes.
- `api/health/route.ts` & `api/ready/route.ts`: Dynamic liveness/readiness endpoints now emitting private-LAN CORS headers + `OPTIONS` handlers so Expo Web auto-scanner on port `38490` can probe cleanly. Updated on 2026-12-25.
