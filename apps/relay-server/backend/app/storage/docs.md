# `apps/relay-server/backend/app/storage` Documentation

Native multi-provider persistent storage engine for Relay Server supporting unlimited encrypted S3-compatible, Cloudflare R2, Google Drive, and Telegram MTProto connections.

## Files & Purposes

- `__init__.py`: Package marker. Created manually on 2026-12-25.
- `models.py`: Pydantic request schemas for S3, Cloudflare R2, Google Drive, Telegram MTProto, and media ACK, plus `serialize_storage_row()` stripping `encryptedConfig` and exposing throughput/reliability/circuit-breaker telemetry. Updated on 2026-12-25.
- `repository.py`: PostgreSQL CRUD helpers (`list_storage_providers`, `get_storage_row`, `get_storage_config`, `create_storage_provider`, `update_storage_provider`, `delete_storage_provider`, `compute_storage_summary`) using `psycopg` and Fernet encryption via `app.crypto`. Updated on 2026-12-25.
- `providers.py`: Native async/threaded storage drivers: `boto3` S3 & Cloudflare R2, `google-auth[requests]` + `httpx` Google Drive API v3 (including resumable uploads), and `telethon` MTProto (`StringSession`, OTP/2FA, dialog listing up to 500, channel creation, `[relay-storage:v1]` media upload/download/delete). Updated on 2026-12-25.
- `spool.py`: Temporary Docker staging volume manager (`/spool/incoming`, `/spool/tmp`) handling chunked streaming writes with live ciphertext SHA-256 hashing, atomic `.part`→`.enc` rename, safe deletion, disk stats, and orphan sweeping. Created manually on 2026-12-25.
- `router.py`: Intelligent dynamic storage assignment engine (no fixed default) scoring every healthy candidate on speed/latency (35), Bayesian reliability (30), capacity headroom (25), and Redis in-flight load balance (10), with circuit-breaker cooldowns and Telegram per-file limits. Created manually on 2026-12-25.
- `files_repository.py`: PostgreSQL CRUD for opaque encrypted `relayFile` records, 60-day inactivity clock updates (`touch_recipient_activity`), expired-file lookup, active spool path listing, summary metrics, and atomic storage throughput/reliability/circuit-breaker updates. Created manually on 2026-12-25.
- `orchestrator.py`: End-to-end transfer coordinator (`dispatch_staged_file` with automatic failover across ranked candidates + immediate temp spool deletion, `delete_cloud_file` for receipt ACK & 60-day expiry, and `sweep_expired_and_orphans`). Created manually on 2026-12-25.
