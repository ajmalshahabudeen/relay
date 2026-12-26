# Relay — Master Architecture & Implementation Plan (`PLAN.md`)

> Scope: Self-hosted private messenger (`apps/relay` Expo SDK 58 / RN 0.88.2 / Android API 27–37 / iOS + `apps/relay-server` Next.js 16 / FastAPI / PostgreSQL 17 / Redis 7 / Dramatiq + `packages/db` Prisma 7). Aligned with `relay-system-design.txt` §1–§12, audit findings, and current live Kiri Docker deployment.

---

## 1. Current Baseline & Verified Audit Summary

- **Runtime baseline**: Expo SDK `~58.1.5`, React Native `0.88.2`, React `19.3.0`, Android `minSdkVersion: 27`, `compileSdkVersion: 37`, `targetSdkVersion: 37`, `usesCleartextTraffic: true` (for LAN `http://` dev/self-hosted servers), `typedRoutes: true`, `reactCompiler: true`.
- **Live server baseline**: Kiri Docker Compose (`relay-server-web:38490`, `relay-server-api:38491`, `postgres`, `redis`, `worker`, `health-monitor`, `db-push`) healthy with Tailscale Serve routing `/relay` and `/relay/ws`.
- **Security & E2EE honesty boundary (`relay-system-design.txt` §4)**:
  - Transport encryption (HTTPS/WSS/DTLS-SRTP/TURN) is **NOT** end-to-end encryption.
  - Zero homegrown cryptography is permitted. `MessageCipher` / `AttachmentCipher` ships with an honest `TransportOnlyCipher` (`encryptionMode: 'transport_only'`) until an independently reviewed Signal Double Ratchet / MLS / SFrame protocol workstream lands.
  - Server logs never contain message bodies; `PushDevice.hidePreview` defaults to `true`.

### Critical Root Causes Found & Targeted
| Area | Root Cause | Fix Target |
|---|---|---|
| **File Sharing (Critical)** | Zero public client media API (`404`); `compose.yaml` omits `STORAGE_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, and `OPS_API_TOKEN` from `worker` & `health-monitor`; `upload_staged_file_task` swallows errors disabling retries; raw device-local URIs sent in `attachmentJson`; chat retry drops `attachmentJson`/`replyToId`/`pollJson`/`viewOnce`; single `recipientId` breaks groups/multi-device; non-atomic `release_inflight`; sync `open()/write()/fsync()` blocks FastAPI event loop; `Share.share({ url })` fails on Android | Short-lived media tickets, FastAPI direct resumable chunked endpoints, `worker`/`health-monitor` secrets, Lua `release_inflight`, `asyncio.to_thread` spool, `RelayFileChunk`/`RelayFileRecipient`, `media-transfer.ts`, `relay-folders.ts`, `expo-sharing`, retry preserves full payload |
| **Calls & Signaling** | Signaling only (no WebRTC media transport, no TURN/coturn, no CallKit/Core-Telecom, missing API 34–37 FGS/call permissions, no ICE candidate buffering, no atomic multi-device first-accept, no busy/ring timeout/idempotent hangup) | `@livekit/react-native-webrtc@150.2.0` + `expo-callkit-telecom@1.0.1` behind zero-crash `native-bridge.ts`, `call-engine.ts`, optional `coturn` profile + HMAC-SHA1 TURN REST API, `CallSignalQueue`, DB conditional first-accept |
| **Closed-App Push & Background** | `hidePreview` ignored on WS `push.notify` and trusted from query param on `/pending`; SSRF DNS rebinding risk on `validate_push_endpoint`; sequential push loop; missing `voipToken`/quiet-hours schema; missing `expo-background-task`/`expo-task-manager` | Strict `hidePreview` default `true`, DNS-resolved SSRF checks, parallel bounded push fan-out, FCM HTTP v1 data/opaque alerts, APNs HTTP/2 (`h2`) alert/background/VoIP PushKit, WorkManager/BGTaskScheduler best-effort bridge |
| **Sync, Queue & Schema** | `outbox` lacks leases/DAG/backoff/`Retry-After`/per-conv FIFO; WS advances cursor before gap fetch; `syncMissedEvents()` capped at 1,000 events & only handles `message.created`; `upsertMessages` can downgrade `read`/`delivered` to `sent`; poll votes race on JSON; no `Device`, `OutboxJob`, `PollVote`, `StatusView`, `UserReport` tables | Additive Prisma 7 schema (`Device`, `OutboxJob`, `PollVote`, `RelayFileChunk`, `RelayFileRecipient`, `CallSignalQueue`, `StatusView`, `UserReport` + safe nullable/defaulted cols); `job-scheduler.ts` + high-water mark subscribe-then-catchup + snapshot resync |
| **Performance & Lifecycle** | 3.5s `PING_INTERVAL_MS` recreates `RelayContext` and re-renders every `RelayAvatar` globally; every WS message triggers full HTTP refetch; un-memoized `FlatList`s & sequential SQLite loops; 1,884-line monolithic `relay-provider.tsx`; duplicated listeners | `ServerUrlProvider`, `AppLifecycleManager` (single `AppState` + network + tick + epoch/`AbortController`), `React.memo` rows, `getItemLayout`, debounced search, `expo-image` caching, prepared/batched SQLite writes |
| **Chats UI & Tooling** | Bordered card rows (`borderRadius: 22`, `gap: 8`), uneven avatar heights (`50` vs `60` with ring), large paddings; missing ESLint (`expo lint` crashed), missing `typecheck`/`test` scripts, zero unit tests | Plain background + hairline dividers + compact fixed `52×52` avatar slot, ESLint 9 + `eslint-config-expo@~58.0.4` (`eslint.config.mjs`), `typecheck` & `test` scripts, `bun test` unit suites |

---

## 2. Coverage Matrix: All 11 Core Goals & `relay-system-design.txt` §1–§12

| # | Goal Area | `relay-system-design.txt` | Primary Modules / Files |
|---|---|---|---|
| 1 | Plain background, compact Chats UI | §10, §12 | `src/app/(tabs)/chats.tsx`, `src/components/avatar.tsx`, `src/providers/server-url-context.tsx` |
| 2 | End-to-end file & media sharing | §7, §11 | `packages/db/prisma/schema.prisma`, `backend/app/storage/*`, `backend/app/main.py`, `app/api/client/media/*`, `src/lib/{media-transfer,share-media,cipher}.ts` |
| 3 | Full 1:1 audio & video calling + TURN | §8, §9, §12 | `coturn/turnserver.conf`, `backend/app/main.py` (`/internal/calls/*`), `src/calls/{native-bridge,call-engine}.ts`, `src/app/call/[id].tsx`, `app.json` |
| 4 | Background services & closed-app push | §5, §1 | `backend/app/push.py`, `src/lib/{background-tasks,push-notifications}.ts`, `app.json` |
| 5 | WhatsApp-style Relay folder hierarchy | §4, §7 | `src/lib/relay-folders{,.web}.ts`, `expo-media-library` (write-only `granularPermissions: []`) |
| 6 | Persistent job scheduler & task manager | §3, §11 | `src/lib/job-scheduler.ts`, `OutboxJob` model, SQLite `jobs` table adapter |
| 7 | Performance & rendering smoothness | §12 | `src/providers/server-url-context.tsx`, `chats.tsx`, `status.tsx`, `calls.tsx`, `search.tsx`, `chat/[id].tsx`, `database.ts` |
| 8 | Unified reusable App Lifecycle Manager | §3, §5, §6, §8 | `src/lib/lifecycle.ts` (`AppLifecycleManager` + `LifecycleSubsystem` plugins) |
| 9 | WhatsApp behind-the-scenes parity & durability | §2, §3, §4, §6, §9, §10 | `schema.prisma` (`Device`, `MessageEvent.eventId`, `MessageReceipt.playedAt`, `PollVote`, `StatusView`, `UserReport`, `historyVisibleFromSeq`), `sync`, receipts |
| 10 | Real voice notes & chat media UX | §7, §10 | `src/lib/voice-notes.ts` (`expo-audio`), retry preservation, `expo-sharing`, disappearing purge |
| 11 | Tooling, ESLint, tests, Expo SDK 58 / API 27–37 | §12 | `eslint.config.mjs`, `package.json` (`lint`/`typecheck`/`test`), `src/lib/__tests__/core.test.ts`, `PLAN.md`, `todo-file.md`, `docs.md` |

---

## 3. Target Runtime Boundaries (Expo Go vs EAS Dev/Prod APK vs Web)

| Feature | Expo Go | EAS Dev / Prod APK (Android 8.1–17 / iOS) | Web |
|---|---|---|---|
| Messaging, Sync, Outbox/Jobs, Lifecycle | Full | Full | Full (`localStorage` fallback) |
| Resumable Media Upload/Download (`Relay/`) | Full (sandboxed `Paths.document/Relay/`) | Full + write-only Gallery export (`expo-media-library`) | Virtual blob/download links |
| Voice Notes (`expo-audio`) | Full | Full | Browser fallback |
| WebRTC Audio/Video Media | **Safe fallback notice** (`webrtc: false`) | Full (`@livekit/react-native-webrtc@150.2.0`) | Browser `RTCPeerConnection` |
| Native Call UI (CallKit / Core-Telecom) | **Safe fallback banner** (`nativeCallUi: false`) | Full (`expo-callkit-telecom@1.0.1`) | In-app overlay |
| Background Periodic Sync (`expo-background-task`) | Limited / no-op guard | Full (WorkManager ≥15m / BGTaskScheduler) | No-op |
| Killed-App Push & VoIP | Local/foreground only on Android Expo Go | Direct FCM HTTP v1 / APNs + PushKit VoIP / UnifiedPush (`ntfy`) | WS + Web Notification API |

> **Note on `google-services.json`:** `expo-callkit-telecom@1.0.1` does NOT require `google-services.json` at `expo config` time. Firebase Sender ID / `google-services.json` is only required when enabling FCM HTTP v1 in a native EAS Dev/Prod APK build. UnifiedPush (`ntfy`) remains available for Google-free Android deployments.

---

## 4. Database Schema Additions (`packages/db/prisma/schema.prisma`)

All changes are **strictly additive** (preserving all existing PostgreSQL rows):
- **New models**:
  - `Device` — per-user/device durable identity, `lastSyncSeq`, revocation (`@@unique([userId, deviceKey])`)
  - `OutboxJob` — server-side transactional outbox with leases & retry scheduling (`@@index([state, nextAttemptAt])`)
  - `PollVote` — normalized race-free poll votes (`@@unique([messageId, optionId, userId])`)
  - `RelayFileChunk` — resumable chunk tracking (`@@unique([fileId, chunkIndex])`)
  - `RelayFileRecipient` — group & multi-device delivery/ACK tracking (`@@unique([fileId, recipientId, deviceId])`, `deviceId @default("")`)
  - `CallSignalQueue` — TTL-swept offer/answer/ICE candidate buffer (`@@index([callId, toUserId, deliveredAt])`, `@@index([expiresAt])`)
  - `StatusView` — server-synced status view receipts (`@@unique([statusId, viewerId])`)
  - `UserReport` — moderation reporting (`reporterId`, `targetUserId?`, `messageId?`, `conversationId?`, `reason`, `status`)
- **Additive column/default updates**:
  - `Message`: `senderDeviceId?`, `clientMessageId?`, `version @default(1)`, `@@unique([senderId, senderDeviceId, clientMessageId])`
  - `MessageEvent`: `eventId? @unique`, `schemaVersion @default(1)`
  - `MessageReceipt`: `playedAt?`
  - `RelayFile`: `conversationId?`, `messageId?`, `uploadId? @unique`, `chunkSizeBytes?`, `totalChunks?`, `receivedChunks?` (existing `recipientId` preserved)
  - `CallRecord`: `stateVersion @default(1)`, `acceptedByUserId?`, `acceptedByDeviceId?`, `ringExpiresAt?`, `answeredAt?`, `endReason?`
  - `PushDevice`: `hidePreview @default(true)`, `voipToken?`, `quietHoursStart?`, `quietHoursEnd?`, `timezone?`
  - `ConversationMember`: `historyVisibleFromSeq BigInt @default(0)`

---

## 5. On-Device Relay Folder Hierarchy (`Relay/`)

```text
Paths.document/Relay/   (optional accountId namespace for multi-account isolation)
├── Media/
│   ├── Relay Images/{Sent,Private}/           (IMG-YYYYMMDD-RL####.<ext>)
│   ├── Relay Video/{Sent,Private}/            (VID-YYYYMMDD-RL####.<ext>)
│   ├── Relay Audio/{Sent,Private}/            (AUD-YYYYMMDD-RL####.<ext>)
│   ├── Relay Voice Notes/{YYYYWW,Sent}/       (PTT-YYYYMMDD-RL####.m4a, .nomedia)
│   ├── Relay Documents/{Sent,Private}/        (DOC-YYYYMMDD-RL####.<ext>)
│   ├── Relay Stickers/Private/                (STK-*.webp, .nomedia)
│   ├── Relay Animated Gifs/{Sent,Private}/    (GIF-*.mp4)
│   ├── Relay Profile Photos/                  (.nomedia)
│   └── .Statuses/                             (.nomedia)
├── Databases/                                 (.nomedia — backup snapshots ONLY, never live SQLite WAL)
├── Backups/                                   (.nomedia — user-exported backup archives)
└── .Shared/                                   (.nomedia — .part temp downloads, chunk staging, thumbs)
```
- Zero `MANAGE_EXTERNAL_STORAGE` or broad `READ_MEDIA_IMAGES`/`READ_MEDIA_VIDEO`/`READ_MEDIA_AUDIO` permissions (`granularPermissions: []`).
- Atomic `.Shared/<id>.part` → byte-size + SHA-256 verify → `.move()` to final path.
- Never silently deletes user-exported gallery (`MediaStore` / Photos) or SAF files.

---

## 6. Phased Delivery Plan

### Phase 1 — Foundations & Parallel Wave 1 (Current)
- **Schema & Config (`db-and-plan`)**: Additive Prisma 7 schema (`prisma validate && prisma generate`), SDK 58 packages (`expo-task-manager`, `expo-background-task`, `expo-media-library`, `@livekit/react-native-webrtc@150.2.0`, `expo-callkit-telecom@1.0.1`), ESLint 9 + `eslint-config-expo@~58.0.4`, Android API 27–37 & iOS permissions/plugins in `app.json`, `PLAN.md`, `todo-file.md`.
- **Server Media/Infra (`server-media-py`)**: Forward secrets to `worker`/`health-monitor`, `coturn` profile + `turnserver.conf`, `h2` dep, async spool + Lua `release_inflight`, chunked & multi-recipient `files_repository.py`, Dramatiq retry fix, maintenance tasks in `health_monitor.py`.
- **Server Realtime/Push/Calls (`server-rt-push`)**: DNS-resolved SSRF fix, strict `hidePreview`, parallel FCM/APNs/VoIP push, PG triggers for `messageEvent`/`conversation`/`callRecord`, WS session revocation, media tickets + direct resumable FastAPI routes, TURN HMAC-SHA1 credentials, atomic first-accept + `CallSignalQueue`.
- **Client Core Modules (`client-core-kit`)**: `lifecycle.ts`, `job-scheduler.ts`, `background-tasks.ts`, `calls/native-bridge.ts`, `calls/call-engine.ts`, `src/lib/__tests__/core.test.ts`.
- **Client Media Modules (`client-media-kit`)**: `cipher.ts`, `relay-folders{,.web}.ts`, upgraded `share-media.ts`, `media-transfer.ts`, `voice-notes.ts`.
- **Client Chats UI & Perf (`relay-ui-chats`)**: `server-url-context.tsx`, memoized `avatar.tsx`, plain compact `chats.tsx`, virtualized `status.tsx` & `calls.tsx`, debounced `search.tsx`.

### Phase 2 — Server Next.js Routes & Client Integration (Wave 2)
- Next.js `/api/client/media/*` ticket/proxy/ACK/heartbeat routes + message route `attachmentJson` validation + `DELETE` cloud cleanup + `status.mediaRef`.
- Next.js `/api/client/calls/*` (TURN creds, state, signal, active calls) + `/api/client/sync` (`cursorExpired`, `eventId`, versioned mutations, snapshot recovery) + `/api/client/devices` + `/api/client/reports` + `/api/client/messages/[id]/poll-vote` (normalized `PollVote`).
- Wire `AppLifecycleManager`, `ServerUrlProvider`, SQLite `jobs` + `attachments` + `reactions` + `receipts` (`playedAt`) + monotonic cursor transactions, `media-transfer.ts`, `voice-notes.ts`, and `call-engine.ts` into `relay-provider.tsx`, `database.ts`, `chat/[id].tsx`, `chat/info/[id].tsx`, `share.tsx`, and `call/[id].tsx`.
- Fix retry attachment/reply/poll preservation, `expo-sharing` export, disappearing sweeper, and `expo-image` caching.

### Phase 3 — Verification, Live Deployment & Real-Device Testing (Wave 3)
- Backup PostgreSQL & Redis; run `prisma db push` in Kiri Docker stack; rebuild/restart `api`, `worker`, `health-monitor`, `web`.
- Run full automated checks: `bun test` (auth + core + scheduler + call engine), `tsc --noEmit`, `expo lint`, `expo export --platform web`, `py_compile` / backend smoke tests.
- Live E2E tests against Kiri server: chunked upload → FastAPI → R2 → download → SHA-256 verify → multi-device/group ACK → 60d sweep; call invite → atomic first-accept → sibling cancel → ICE queue → hangup; expired cursor snapshot resync; `hidePreview` push redaction.
- Physical device Dev/Prod APK QA (`eas build --profile development`): killed-app FCM/APNs/VoIP push, `USE_FULL_SCREEN_INTENT` fallback when denied, Wi-Fi ↔ cellular ICE restart, TURN-only relay mode, Android API 27–37 permissions, server restart recovery.

### Phase 4 — Hardening & Optional Scale Features
- Independently reviewed E2EE protocol integration (Signal Double Ratchet / MLS / SFrame) replacing `TransportOnlyCipher`.
- SQLCipher local DB encryption + Keychain/Keystore passphrase + backup exclusion.
- Group SFU calls (e.g., LiveKit) beyond 3–4 peers.
- Local SQLite FTS5 full-text search index + Kotlin UnifiedPush renderer module (for Google-free Android killed-app notifications).
- Production TLS-only build profile (`usesCleartextTraffic: false` in release builds), rate limiting, per-user storage quotas, and invite-only signup toggle.
