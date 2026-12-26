# `apps/relay-server/app/api/client`

Authenticated REST endpoints consumed by the `apps/relay` private messenger client. Every route applies private-LAN / Tailscale / Expo CORS headers (`lib/cors.ts`), verifies an active non-banned user session via cookie or `Authorization: Bearer <token>` (`lib/client-session.ts`), and emits scoped WebSocket events via `publishToUsers()` (`lib/client-realtime.ts`).

## Routes

- `check-availability/route.ts` — `GET` registration availability check (`?username=...` / `?email=...`) returning boolean `{ usernameAvailable, emailAvailable }` flags only.
- `ws-ticket/route.ts` — `GET` single-use FastAPI WebSocket ticket + dynamic `wsPort`.
- `me/route.ts` — `GET` / `PATCH` own profile (`name`, `age`, `bio`, `image`) and privacy preferences (`privacyLastSeen`, `privacyReadReceipts`, `privacyTyping`).
- `me/avatar/route.ts` — `POST` / `DELETE` user profile photo stored in the Docker `relay_avatars` volume via FastAPI `/internal/avatars/{user_id}` and persisted on `user.image` as `/api/avatars/{filename}`.
- `../avatars/[filename]/route.ts` — `GET` public/CORS-enabled immutable image proxy streaming validated avatar files from FastAPI `/internal/avatars/{filename}`.
- `users/route.ts` — `GET` approved directory users with `isSelf` and `isBlocked` flags.
- `blocks/route.ts` & `blocks/[userId]/route.ts` — `GET` / `POST` / `DELETE` user blocks.
- `devices/route.ts` & `devices/[sessionId]/route.ts` — `GET` / `DELETE` active device sessions (revoking a session also deactivates its `pushDevice` rows).
- `push/register/route.ts` — `POST` / `DELETE` idempotent device push registration supporting `voipToken`, `quietHoursStart`, `quietHoursEnd`, `timezone`, and defaulting `hidePreview` to `true` on new devices. Updated on 2026-12-26.
- `push/devices/route.ts` — `GET` current user's active push devices (endpoints masked) plus server push capabilities.
- `push/test/route.ts` — `POST` synchronous test push notification dispatch.
- `notifications/pending/route.ts` — `GET` cursor-based offline catch-up enforcing server-side `PushDevice.hidePreview`, filtering out messages already read per conversation (`lastReadSeq`), and including pending/missed call notifications. Updated on 2026-12-26.
- `media/upload-ticket/route.ts` — `POST` short-lived scoped FastAPI upload ticket (checking membership, `onlyAdminsSend`, and per-user upload quota) returning direct FastAPI `/api/media/*` URLs plus Next.js streaming fallback URL. Created on 2026-12-26.
- `media/[fileId]/download-ticket/route.ts` — `POST` short-lived scoped FastAPI download ticket after verifying sender/recipient/conversation membership authorization and file expiry status. Created on 2026-12-26.
- `media/[fileId]/ack/route.ts` — `POST` SHA-256-verified receiver/device persistence ACK updating `RelayFileRecipient` and triggering `/internal/media/{fileId}/ack` deletion once all intended recipients confirm. Created on 2026-12-26.
- `media/upload/route.ts` — `POST` streaming fallback upload proxy to `/internal/media/upload` for reverse-proxy setups exposing only port `38490` (never exposes `OPS_API_TOKEN`). Created on 2026-12-26.
- `media/[fileId]/download/route.ts` — `GET` authorized streaming fallback download proxy exposing `X-Relay-Ciphertext-Sha256` and `Range` headers. Created on 2026-12-26.
- `media/heartbeat/route.ts` — `POST` receiver activity heartbeat resetting the 60-day inactivity expiry clock. Created on 2026-12-26.
- `conversations/route.ts` — `GET` conversations using a single aggregated SQL unread count (excluding expired disappearing messages); `POST` create 1:1 / self / group or join by invite code (enforcing `onlyAdminsInvite`, `historyVisibleFromSeq`, block checks, and emitting `MessageEvent`s). Updated on 2026-12-26.
- `conversations/[id]/route.ts` — `PATCH` per-member preferences or validated `permissionsJson` / shared metadata, emitting `conversation.updated` `MessageEvent`. Updated on 2026-12-26.
- `conversations/[id]/members/route.ts` — `POST` add/promote/demote group member (checking target exists/not banned, setting `historyVisibleFromSeq`); `DELETE` remove/leave (preventing removal of last admin), emitting `MessageEvent`s. Updated on 2026-12-26.
- `conversations/[id]/messages/route.ts` — `GET` cursor-validated paginated messages respecting `historyVisibleFromSeq`; `POST` idempotent send (`senderDeviceId` + `clientMessageId` with ownership conflict check), `replyToId`/`forwardedFromId` validation, strict `attachmentJson` + `RelayFile` verification, and atomic `Message` + `MessageEvent` (`eventId`) + `OutboxJob` transaction. Updated on 2026-12-26.
- `messages/[id]/route.ts` — `PATCH` edit/pin (enforcing admin-only pin when `onlyAdminsEditInfo`); `DELETE` delete for everyone (tombstone + `OutboxJob` and best-effort cloud/spool deletion of referenced `RelayFile`). Updated on 2026-12-26.
- `messages/[id]/react/route.ts` — `POST` toggle emoji reaction emitting `eventId` in `MessageEvent`. Updated on 2026-12-26.
- `messages/[id]/poll-vote/route.ts` — `POST` race-free atomic poll vote backed by `PollVote` rows inside transaction (rejecting deleted polls). Updated on 2026-12-26.
- `receipts/route.ts` — `POST` batch `delivered` / `read` / `played` receipts emitting `receipt.updated` `MessageEvent` (`eventId`) for offline sync. Updated on 2026-12-26.
- `sync/route.ts` — `GET` cursor-validated event sync returning `eventId`, `highWaterSeq`, `cursorExpired`, and updating durable per-device `Device.lastSyncSeq`. Updated on 2026-12-26.
- `status/route.ts` — `GET` block- and audience-filtered 24h statuses including `mediaRef` and per-viewer `viewed` status; `POST` create status (with `mediaRef`) or record `StatusView`. Updated on 2026-12-26.
- `calls/route.ts` — `GET` call history; `POST` participant-authorized call lifecycle updates (`created|ringing|connecting|active|answered|ended|declined|busy|missed|timeout|failed`) with `stateVersion`, atomic first-accept across devices, and idempotent terminal states. Updated on 2026-12-26.
- `calls/turn-credentials/route.ts` — `GET` short-lived RFC 8489 / coturn TURN REST HMAC-SHA1 credentials via FastAPI `/internal/calls/turn-credentials`. Created on 2026-12-26.
