# Relay Client-Side Media, E2EE & Auto-Deletion TODO

Server-side infrastructure is already built for **unlimited smart-routed cloud storage**, **temporary Docker spool staging**, **opaque encrypted blob relay**, and **automatic cloud deletion** (on receipt confirmation or 60 days of receiver inactivity).

When we start building the client apps (`apps/relay` Expo mobile & desktop clients), implement the items below.

---

## 1. Client-Side End-to-End Encryption (Zero-Knowledge Server)
> **Status:** Intentionally deferred until client app development. The server never inspects plaintext files, filenames, MIME types, or keys — it only handles opaque encrypted byte streams (`application/octet-stream`) and their `ciphertextSha256`.

- [ ] Generate a random per-file symmetric Data Encryption Key (**DEK**, 256-bit) on the sender's device.
- [ ] Encrypt file contents on-device in streaming chunks using **XChaCha20-Poly1305** (recommended for mobile/streaming) or **AES-256-GCM** with associated data (`fileId`, `chunkIndex`, `totalChunks`, `recipientId`).
- [ ] Encrypt file metadata (**original filename, MIME type, size, dimensions, duration, optional blurhash/thumbnail**) inside the E2EE chat message payload — **never send plaintext metadata in upload headers or URLs**.
- [ ] Wrap the per-file DEK using the recipient's public key / existing chat session key (X25519 / Double Ratchet / MLS) and send the wrapped DEK + `fileId` + `ciphertextSha256` inside the E2EE chat message.
- [ ] Compute `ciphertextSha256` on the **encrypted** bytes before upload and pass it as `expected_sha256` so the server rejects corrupted/truncated uploads immediately.
- [ ] Optional: Pad encrypted blob lengths to fixed buckets (e.g., 64 KiB / 1 MiB) if hiding exact media sizes matters.

---

## 2. Client Upload Protocol (Staging → Smart Cloud Routing)
- [ ] Add public mobile/desktop authenticated API endpoints (using Better Auth session token, **never** exposing `OPS_API_TOKEN` to clients) proxying to FastAPI:
  - `POST /api/media/upload` → streams ciphertext to `/internal/media/upload?recipient_id=...&sender_id=...&expected_sha256=...`.
  - Backend streams encrypted bytes to temporary Docker spool (`/spool/incoming/<file_id>.enc`), picks the fastest/most reliable/least-loaded storage dynamically (**no fixed default**), uploads via Dramatiq workers in parallel, and **immediately deletes the temp spool file** once cloud storage confirms.
- [ ] Support **chunked/resumable uploads** for large videos over flaky mobile connections (and split > 2 GiB files client-side if routing across non-Premium Telegram accounts).
- [ ] Listen for WebSocket `files.changed` events (or poll fallback) to show upload state (`staged` → `uploading` → `stored`) in the chat composer.
- [ ] Notify receiver via E2EE chat message with `{ fileId, ciphertextSha256, wrappedKey, encryptedMeta, expiresAt }` only after the server reports `status="stored"`.

---

## 3. Client Download, Local Persistence & Receipt ACK (Condition 2 Auto-Delete)
> **Rule:** Files live on client devices permanently; cloud storage is only a temporary relay.

- [ ] Expose authenticated client endpoint `GET /api/media/{fileId}/download` verifying the authenticated user matches `relayFile.recipientId` (and hasn't been banned).
- [ ] Download the opaque encrypted blob from `/internal/media/{fileId}/download` (server fetches from whichever cloud provider holds it, touches the receiver's 60-day inactivity clock, streams bytes, and immediately deletes its temp download file).
- [ ] Verify downloaded ciphertext **SHA-256** matches the sender's signed `ciphertextSha256` inside the E2EE chat message **before** decrypting.
- [ ] Decrypt strictly on-device into secure app-local storage (with atomic write + `fsync` + verify readable size/hash).
- [ ] Only **after** the decrypted file is safely saved on the receiver's device, call:
  - `POST /api/media/{fileId}/ack` with `{ recipientId, ciphertextSha256 }`.
  - Server marks `receiptStatus="confirmed"`, resets the receiver's 60-day inactivity clock for remaining pending files, and immediately enqueues `delete_cloud_file_task(fileId, "receiver_confirmed")` to delete the cloud copy from R2/S3/Google Drive/Telegram.
- [ ] Cache retryable pending ACKs locally on device in case the network drops right after saving the decrypted file.

---

## 4. 60-Day Receiver Inactivity Policy (Condition 1 Auto-Delete)
> **Already running on server:** `health-monitor` calls `sweep_expired_and_orphans()` every 15 minutes (`CLEANUP_INTERVAL_SECONDS=900`), deleting any cloud file whose `expiresAt <= now` (`FILE_INACTIVITY_DAYS=60`) and sweeping orphaned temp files in `/spool`.

- [ ] Call `POST /api/media/recipient/heartbeat` (proxied to `/internal/media/recipient/{userId}/heartbeat`) whenever the receiver actively opens the app and accepts/syncs pending items, resetting `expiresAt = now + 60 days` on remaining unreceived files.
- [ ] Display expiry countdown / `"Expired after 60 days of inactivity"` placeholder cleanly in the chat UI when `status === "deleted"` and `deleteReason === "inactivity_60d"`.
- [ ] Allow sender/receiver to re-send media directly from the sender's local device cache if a file expired before receipt.

---

## 5. Multi-Device Decision (Resolve Before Client Launch)
- [ ] **Open product question:** If a receiver user has multiple devices (e.g., phone + laptop), should the cloud copy delete immediately after the **first** device ACKs (with peer-to-peer / encrypted device-to-device sync afterwards), or only after **all** active devices ACK (still bounded by the 60-day inactivity expiry)?
  - If all-devices ACK is chosen, add a `RelayFileDeviceAck` table (`fileId`, `deviceId`, `ackedAt`) and trigger `delete_cloud_file_task` once all registered devices confirm.

---

## 6. Server-Side Hardening Remaining for Public Client Launch
- [ ] Wire rate limiting, per-user storage/upload quotas (anti-abuse), and max file size enforcement on public `/api/media/*` endpoints.
- [ ] Add signed short-lived upload/download tickets (similar to `/api/ws-ticket`) so mobile clients can stream large encrypted blobs directly through FastAPI (`38491`) without buffering through Next.js (`38490`).
- [ ] Optional: Add background checksum re-verification job for older unreceived cloud blobs and Telegram `isTelegramPremium` toggle in the Storage UI for 4 GiB per-file accounts.
- [ ] Optional: Add `rclone rcd` secondary adapter only if support for niche consumer clouds (Dropbox, OneDrive, MEGA, SFTP, WebDAV) is requested later.
