# `apps/relay-server/backend/app/storage` Documentation

Native multi-provider persistent storage engine for Relay Server supporting unlimited encrypted S3-compatible, Cloudflare R2, Google Drive, and Telegram MTProto connections.

## Files & Purposes

- `__init__.py`: Package marker. Created manually on 2026-12-25.
- `models.py`: Pydantic request schemas for S3, Cloudflare R2, Google Drive (OAuth2 & Service Account), and Telegram MTProto (start login, verify code, verify 2FA password, create channel, select target), plus `serialize_storage_row()` stripping `encryptedConfig` and stringifying `BigInt` byte counters safely. Created manually on 2026-12-25.
- `repository.py`: PostgreSQL CRUD helpers (`list_storage_providers`, `get_storage_row`, `get_storage_config`, `create_storage_provider`, `update_storage_provider`, `delete_storage_provider`, `compute_storage_summary`) using `psycopg` and Fernet encryption via `app.crypto`. Created manually on 2026-12-25.
- `providers.py`: Native async/threaded storage drivers: `boto3` S3 & Cloudflare R2 (plus optional Cloudflare R2 usage REST API and sample object listing), `google-auth` + `httpx` Google Drive API v3 (quota inspection, folder validation/auto-creation), and `telethon` MTProto (encrypted Redis pending auth state, OTP/2FA login, `StringSession` persistence, dialog listing, private storage channel creation with `[relay-storage:v1]` marker, media scan, and optional session logout). Created manually on 2026-12-25.
