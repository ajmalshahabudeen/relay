# `apps/relay-server/components/dashboard/storage` Documentation

Unlimited multi-provider persistent storage management UI connecting Cloudflare R2, S3-compatible buckets, Google Drive, and Telegram MTProto channels with real-time WebSocket updates.

## Files & Purposes

- `storage-view.tsx`: Storage pool overview (no fixed default), smart router rank/score badges, upload speed/reliability/in-flight counters, temp Docker spool & 60-day retention strip with `Run cleanup`, recent encrypted transfers feed synced live via `files.changed`, provider filter pills, search/status filters, batched `Sync all`, and setup reference. Updated on 2026-12-25.
- `connect-storage-dialog.tsx`: Tabbed wizard connecting unlimited R2, S3, Google Drive (OAuth2 or Service Account JSON), or Telegram MTProto accounts (multi-step phone → OTP code → optional 2FA password → filterable chat picker or create private channel) with no fixed default toggle. Updated on 2026-12-25.
- `telegram-channel-dialog.tsx`: Dialog listing existing Telegram chats/channels (up to 500, with search filter) and creating new private broadcast storage channels (`[relay-storage:v1]` marker). Updated on 2026-12-25.
- `bucket-objects-dialog.tsx`: Lightweight S3/R2 object preview dialog listing latest stored keys and byte sizes. Created manually on 2026-12-25.
