# `apps/relay-server/components/dashboard/storage` Documentation

Unlimited multi-provider persistent storage management UI connecting Cloudflare R2, S3-compatible buckets, Google Drive, and Telegram MTProto channels with real-time WebSocket updates.

## Files & Purposes

- `storage-view.tsx`: Storage overview, capacity/usage hairline metrics, provider filter pills, connection cards with progress bars/latency/status/default/toggle/sync/delete actions, credential setup reference, and `storage.changed` live sync. Created manually on 2026-12-25.
- `connect-storage-dialog.tsx`: Tabbed wizard connecting unlimited R2, S3, Google Drive (OAuth2 or Service Account JSON), or Telegram MTProto accounts (multi-step phone → OTP code → optional 2FA password → pick/create private channel) with resume support. Created manually on 2026-12-25.
- `telegram-channel-dialog.tsx`: Dialog listing existing Telegram chats/channels and creating new private broadcast storage channels (`[relay-storage:v1]` marker). Created manually on 2026-12-25.
- `bucket-objects-dialog.tsx`: Lightweight S3/R2 object preview dialog listing latest stored keys and byte sizes. Created manually on 2026-12-25.
