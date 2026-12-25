# `apps/relay-server/app/api/client`

Authenticated REST endpoints consumed by the `apps/relay` private messenger client. Every route applies private-LAN / Expo CORS headers (`lib/cors.ts`), verifies an active non-banned user session via cookie or `Authorization: Bearer <token>` (`lib/client-session.ts`), and emits scoped WebSocket events via `publishToUsers()` (`lib/client-realtime.ts`).

## Routes

- `check-availability/route.ts` — `GET` registration availability check (`?username=...` / `?email=...`) returning boolean `{ usernameAvailable, emailAvailable }` flags only (no account details exposed). Created on 2026-12-25.
- `ws-ticket/route.ts` — `GET` single-use FastAPI WebSocket ticket + dynamic `wsPort` for any active client user.
- `me/route.ts` — `GET` / `PATCH` own profile (`name`, `age`, `bio`, `image`) and privacy preferences (`privacyLastSeen`, `privacyReadReceipts`, `privacyTyping`).
- `users/route.ts` — `GET` approved directory users with `isSelf` and `isBlocked` flags (no emails/secrets leaked).
- `blocks/route.ts` & `blocks/[userId]/route.ts` — `GET` / `POST` / `DELETE` user blocks.
- `devices/route.ts` & `devices/[sessionId]/route.ts` — `GET` / `DELETE` active device sessions.
- `conversations/route.ts` — `GET` user conversations with unread counts, members, last message; `POST` create 1:1 / self / group chat or join group via invite code.
- `conversations/[id]/route.ts` — `PATCH` per-member preferences (`pinned`, `archived`, `mutedUntil`) or shared metadata (`title`, `description`, `disappearingSeconds`, `permissionsJson`).
- `conversations/[id]/members/route.ts` — `POST` add/promote/demote group member; `DELETE` remove member or leave group.
- `conversations/[id]/messages/route.ts` — `GET` paginated messages; `POST` idempotent message send (deduplicated by client ID) writing to `MessageEvent`.
- `messages/[id]/route.ts` — `PATCH` edit/pin; `DELETE` delete for everyone (tombstone).
- `messages/[id]/react/route.ts` — `POST` toggle emoji reaction.
- `messages/[id]/poll-vote/route.ts` — `POST` vote in poll message.
- `receipts/route.ts` — `POST` batch delivered/read receipts honoring `privacyReadReceipts`.
- `sync/route.ts` — `GET` ordered cursor-based event sync (`?afterSeq=<n>&limit=<k>`).
- `status/route.ts` — `GET` / `POST` 24h status updates.
- `calls/route.ts` — `GET` / `POST` voice/video call history records.
