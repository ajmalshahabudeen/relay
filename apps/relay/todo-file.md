# Relay Mobile & Server — Phased TODO Checklist (`todo-file.md`)

> Master architecture reference: [PLAN.md](./PLAN.md) · Requirements: `../../relay-system-design.txt` (§1–§12).
> Updated: 2026-12-26 (Waves 1–3 complete & verified live on Kiri Docker stack).

---

## Completed & Verified (2026-12-26 Overhaul)

### Database Schema & Prisma 7 (`packages/db`)
- [x] Additive Prisma 7 schema (`prisma/schema.prisma`): added `Device`, `OutboxJob`, `PollVote`, `RelayFileChunk`, `RelayFileRecipient`, `CallSignalQueue`, `StatusView`, and `UserReport` models plus safe nullable/defaulted columns on `Message`, `MessageEvent`, `MessageReceipt` (`playedAt`), `RelayFile`, `CallRecord`, `PushDevice` (`hidePreview @default(true)`, `voipToken`, quiet hours), `ConversationMember` (`historyVisibleFromSeq`), and `StatusUpdate`.
- [x] Validated & generated Prisma Client `7.10.1`.
- [x] Verified pre-deploy Postgres & Redis backups (`relay-pg-20261226T115536Z.dump`, `relay-redis-20261226T115503Z.json.gz`), pushed schema live to Kiri PostgreSQL, confirmed all 8 new tables created & all existing user/chat/message/storage rows preserved (`user=3, conversation=4, message=44, messageEvent=52, storageProvider=1`).

### Server Backend, Media Pipeline, Calls & Push (`apps/relay-server`)
- [x] **Critical secrets fix**: forwarded `STORAGE_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, and `OPS_API_TOKEN` into `worker` and `health-monitor` (`compose.yaml`, verified live in both containers).
- [x] Added `h2>=4.1.0` to backend image (verified `H2=True` in all 3 Python containers) for APNs HTTP/2 + VoIP PushKit.
- [x] Hardened `backend/app/push.py`: DNS-resolved SSRF blocking, strict `hidePreview` enforcement across WS/FCM/APNs, parallel bounded fan-out (`Semaphore(8)`), FCM data-only `45s` high-priority calls vs opaque `PRIVATE` `86400s` alerts, APNs `voip`/`background`/`alert`.
- [x] Upgraded `backend/app/realtime.py`: 7/7 PG `LISTEN/NOTIFY` triggers (`callRecord`, `conversation`, `messageEvent`, `relayFile`, `session`, `storageProvider`, `user`), WS session revocation & ban enforcement, privacy-scoped presence, Redis media tickets (chunk-retry safe), Redis call accept locks & buffered signals.
- [x] Upgraded `backend/app/storage/*` & `tasks.py` & `health_monitor.py`: thread-offloaded `/spool` & `/spool/chunks`, atomic Lua `release_inflight`, guarded `remoteMeta` parsing, chunked & multi-recipient `files_repository.py`, `upload_staged_file_task` raising on `retryable=True` so Dramatiq retries fire, stale staged re-dispatch, disappearing-message purge, expired call-signal & stuck-ringing call cleanup.
- [x] Added FastAPI ticket-auth streaming media routes (`POST /api/media/upload`, `uploads/init`, `PUT chunks/{i}`, `complete`, `DELETE`, `GET download` w/ `Range`, `GET status`), `POST /internal/media/ticket`, `POST /internal/calls/turn-credentials` (RFC 8489 HMAC-SHA1), `call.signal` state machine w/ atomic first-accept & `CallSignalQueue`, and fixed missing `record_upload_chunk` import in `main.py` caught during live E2E.
- [x] Added opt-in `coturn` service (`profiles: ["turn"]`) + `coturn/turnserver.conf` (`use-auth-secret`, SSRF `denied-peer-ip`) and auto-generated `TURN_SECRET` in launcher scripts.
- [x] Upgraded `lib/cors.ts` (`Access-Control-Expose-Headers`) and added 7 public client media/TURN Next.js routes (`upload-ticket`, `[fileId]/download-ticket`, `[fileId]/ack`, `upload`, `[fileId]/download`, `heartbeat`, `calls/turn-credentials`).
- [x] Hardened 12 existing Next.js client routes (`calls`, `messages`, `messages/[id]`, `react`, `poll-vote`, `receipts`, `sync`, `conversations`, `conversations/[id]`, `members`, `status`, `notifications/pending`, `push/register`).
- [x] Verified live: `bun run build --filter=relay-server` (exit 0), `bun --cwd apps/relay-server run typecheck` (exit 0), `bun run lint --filter=relay-server` (2/2 exit 0), Python unit tests (**24/24 OK**), `packages/auth/auth.test.ts` (**2/2 OK, 35 assertions**), all 6 Docker containers healthy with ONLY `38490` & `38491` exposed, and **13/13 live E2E API checks passed** (incl. real chunked upload → Cloudflare R2 `stored` → `/spool` empty → `ack` delete, idempotency, `409` collision, `played` receipt, concurrent `poll-vote`, atomic call first-accept `409`, `hidePreview` enforcement, baseline DB match).

### Expo Client Core, Media, Calls, UI & Tooling (`apps/relay`)
- [x] Installed SDK 58 packages via `bun`: `expo-task-manager@58.0.17`, `expo-background-task@58.0.16`, `expo-media-library@58.0.15`, `@livekit/react-native-webrtc@150.2.0`, `expo-callkit-telecom@1.0.1`, devDeps `eslint@9.39.5` & `eslint-config-expo@58.0.4`.
- [x] Added `eslint.config.mjs`, `PLAN.md`, `package.json` `typecheck` & `test` scripts, Android API 27–37 calling/FGS/Bluetooth/wake/boot permissions, iOS `UIBackgroundModes`, `expo-background-task`, write-only `expo-media-library` (`granularPermissions: []`), and `expo-callkit-telecom` plugin in `app.json` (preserving `minSdkVersion: 27`, `compileSdkVersion: 37`, `targetSdkVersion: 37`, `usesCleartextTraffic: true`).
- [x] Built client media kit: `cipher.ts` (honest `TransportOnlyCipher`), `relay-folders{,.web}.ts` (WhatsApp-style `Relay/` tree + `.nomedia` + atomic `.part` moves + `expo-sharing` + write-only gallery export + cache sweep), upgraded `share-media.ts`, `media-transfer.ts` (chunked resumable ticket upload/download + ACK + heartbeat), and `voice-notes.ts` (real `expo-audio` recorder/metering/waveform/playback).
- [x] Built client core & call kit: `lifecycle.ts` (`AppLifecycleManager` w/ single `AppState`/network/tick + epoch/`AbortController`), `job-scheduler.ts` (DAG `dependsOn`, 30s leases, per-conv FIFO, `Retry-After`, full-jitter backoff, `401` single-flight refresh, `403` pause, queue bound 500), `background-tasks.ts`, `calls/{native-bridge,call-engine,runtime-adapters,call-media-view}.*`, `providers/{lifecycle-provider,call-provider,server-url-context}.tsx`.
- [x] Upgraded local DB v2 (`src/types/relay.ts`, `src/db/{schema,database,database.web}.ts`): incremental `v1 -> v2` migration, monotonic `setSyncCursor`, non-downgrading message status (`pending < sent < delivered < read < played`), atomic `enqueueMessageWithJob`/`applyEventInTx`, `seq_num DESC` pagination, `prepareAsync` batch writes, optional FTS5 search w/ `LIKE` fallback, `jobs` CRUD, disappearing purge, `QuotaExceededError` recovery, account-isolated `resetAllForLogout`.
- [x] Wired `relay-provider.tsx`, `signal-pill.tsx` (`RelayDiagnosticsContext`, 15s heartbeat), `_layout.tsx` (`CallRuntimeBridge` + cold-start/action notification routing + `AppLock` bypass during calls), `call/[id].tsx`, `incoming-call-overlay.tsx`, `calls.tsx`, `chat/[id].tsx` (real media persistence, real voice notes, retry attachment preservation, upload/download states, debounced drafts, local-only WS refresh), `share.tsx`, `chat/info/[id].tsx` (`shareLocalFile`, gallery save, paginated media history, honest transport security card), `settings.tsx` (Storage & Folders + Background & Tasks cards), `app-lock-provider.tsx`, `blur-target-provider.tsx`, `media-viewer-modal.tsx`, `message-ticks.tsx` (`played`), `in-app-banner.tsx`, `emoji-picker.tsx`, and `push-notifications.ts` (5 channels, interactive `message_actions`/`call_actions`, token rotation, FSI check).
- [x] Compact plain Chats UI (`chats.tsx`, `avatar.tsx` memoized + `ServerUrlProvider`, virtualized `status.tsx`/`calls.tsx`, debounced `search.tsx`).
- [x] Full `apps/relay` verification passed: `bun --cwd apps/relay run lint` (**0 errors, 0 warnings**), `bun --cwd apps/relay run typecheck` (**exit 0**), `bun --cwd apps/relay test` (**23/23 pass**, 185 assertions), `bun run build --filter=relay` (exit 0), `expo config --type introspect --json` (exit 0), `expo export --platform web --clear` (**exit 0**, 3,957 client / 4,222 SSR modules).
- [x] Documentation updated across `PLAN.md`, `packages/db/docs.md`, `apps/relay/docs.md`, `apps/relay/src/**/docs.md`, and `apps/relay-server/**/docs.md` (incl. `coturn/docs.md`).

### Prior Completed Milestones
- [x] Real camera-scannable rounded-dot QR codes (`qrcode` + `react-native-svg`).
- [x] Inverted chat loading with latest-first `getMessagesPage()` + scroll-first RNGH v3 swipe-to-reply.
- [x] Full `unicode-emoji-json` picker (1,914 emojis), device-only chat wallpapers, Docker avatar storage, `expo-video` media viewer, app lock (`expo-local-authentication` + picker suppression).
- [x] Deep linking (`relay://`), OS share sheet receiver (`expo-sharing`), tag-driven EAS APK release workflow + in-app updater, Tailscale Serve subpath (`/relay` + `/relay/ws`).

---

## Requires External Setup / Physical Device Build

- [ ] **EAS Dev / Production APK build** (`eas build --profile development` / `--profile production`): required to activate native **`@livekit/react-native-webrtc@150.2.0`**, **`expo-callkit-telecom@1.0.1`** (CallKit / Jetpack Core-Telecom), and **`expo-background-task`** (WorkManager / BGTaskScheduler) — Expo Go safely falls back to in-app notices without crashing.
- [ ] **TURN / coturn deployment**: configure `TURN_URLS` and public IP/TLS certs in `apps/relay-server/.env.docker`, open UDP/TCP `3478`, TCP `5349`, UDP `49160-49200`, and start with `docker compose --profile turn up -d` (currently `turn-credentials` reports `configured: false` until `TURN_URLS` is set).
- [ ] **Killed-app remote push transport**:
  - Android GMS: supply `google-services.json` (client) + `FCM_PROJECT_ID` / `FCM_SERVICE_ACCOUNT_JSON` (server direct HTTP v1).
  - iOS: configure APNs `.p8` key (`APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_BUNDLE_ID`) for alert, background, and PushKit VoIP pushes.
  - Google-free Android: install a UnifiedPush distributor (`ntfy`) and optionally add a local Kotlin `PushPayloadRenderer` module (`./modules/relay-push/android`) for killed-state rendering.
- [ ] **Physical device QA (`relay-system-design.txt §12`)**: test Android API 27–37 & iOS real devices for killed-app push delivery, `USE_FULL_SCREEN_INTENT` denied fallback, Wi-Fi ↔ cellular ICE restart, TURN-only relay mode, simultaneous multi-device call accept, permission-denied recovery, offline send/upload restart, and server restart reconnection.
- [ ] **Tailscale Serve local TLS check**: verify Tailscale Serve endpoint externally on the tailnet (local `https://localhost/relay/api/health` is unreachable by design on tailnet hostnames).

---

## Phase 4 — Future Security Hardening & Optional Scale Features
- [ ] Integrate an independently reviewed E2EE protocol (**Signal Double Ratchet / libsignal** for 1:1, **MLS / OpenMLS** for groups, **SFrame** for SFU media) behind `MessageCipher` / `AttachmentCipher` (currently honest `TransportOnlyCipher`).
- [ ] Enable **SQLCipher** (`useSQLCipher: true`) with passphrase in `expo-secure-store`, and exclude local DB/caches from OS cloud backups.
- [ ] Release-only TLS enforcement (`usesCleartextTraffic: false` in prod builds), invite-only signup toggle (`ALLOW_MOBILE_SELF_SIGNUP=false`), and public API rate limits.
- [ ] Optional **LiveKit / mediasoup SFU** for group video calls (>3–4 peers) and screen sharing.
- [ ] Clean up optional `apps/relay-server/backend/app/**/__pycache__/*.pyc` tracking in `.gitignore` if desired.
