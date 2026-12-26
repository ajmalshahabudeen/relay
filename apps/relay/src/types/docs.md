# `apps/relay/src/types`

TypeScript type definitions for the Relay Expo app.

## Files

- `relay.ts` — Shared interfaces for users, conversations, messages (`clientMessageId`, `senderDeviceId`, `version`, `'played'` delivery status), reactions, receipts, attachments (`localUri`, `thumbnailUri`, `fileId`, `remoteFileId`, `uploadId`, `uploadState`, `downloadState`, `sha256`, `ciphertextSha256`, `expiresAt`, `encryptionMode`), polls, status updates, calls (`CallStatus`, expanded `ActiveCallSignal['state']`, `answeredAt`, `endReason`), normalized local DB v2 records (`MemberRecord`, `MessageReceiptRecord`, `ReactionRecord`, `AttachmentRecord`, `MessageEventRecord`), job scheduler types (`JobType`, `JobState`, `PersistedJobRecord`), `RelayStorageUsage`, `CallIceCandidate`, `DeviceRecord`, devices, discovered servers, WebSocket probes, preferences, push capabilities/devices, banners, and local chat wallpaper config. Updated on 2026-12-26.
- `css.d.ts` — Ambient declarations for `*.css` and `*.module.css` imports so `tsc --noEmit` succeeds. Created on 2026-12-25.
