# `apps/relay-server/backend/app` Documentation

Python source package for the Relay FastAPI server, Dramatiq worker, and DB/Redis health-monitor & auto-recovery engine.

## Files & Purposes

- `__init__.py`: Package marker.
- `config.py`: `pydantic-settings` configuration, `normalize_postgres_url()`, `pushDevice` in `required_db_tables`, `avatars_dir` / `avatar_max_bytes` for Docker profile photo storage, and optional push notification env vars (`PUSH_ENABLED`, `PUSH_DEFAULT_NTFY_URL`, `FCM_*`, `APNS_*`, `EXPO_PUSH_ACCESS_TOKEN`). Updated on 2026-12-25.
- `push.py`: Self-hosted-first, Firebase-optional push notification service supporting always-on `relay_ws` scoped WebSocket pushes, SSRF-validated `unifiedpush`/ntfy HTTP delivery, opt-in `expo`, direct `fcm` HTTP v1 (using `google-auth`, no Firebase SDK), and direct `apns` HTTP/2 (ES256 `.p8` JWT via `cryptography` when `h2` is installed), honoring block lists, conversation mutes, `hidePreview`, and auto-deactivating stale tokens. Created on 2026-12-25.
- `broker.py`: Dramatiq `RedisBroker`, Redis client, `publish_realtime_event()`, and job-state helpers.
- `crypto.py`: Fernet credential encryption and masking helpers.
- `realtime.py`: Async `RealtimeHub` bridging PostgreSQL `LISTEN/NOTIFY`, Redis Pub/Sub (`relay:realtime`), single-use WS tickets, latency probing, and periodic `telemetry.tick` broadcasts. Extended on 2026-12-25 with `targetUserIds` envelope filtering so private chat/typing/receipt/call events are delivered only to authorized members, plus `get_conversation_member_ids()` and `online_user_ids()`.
- `storage/`: Multi-provider storage, temp Docker spool, smart dynamic router, opaque-blob orchestrator, and 60-day retention package.
- `recovery.py`: Backup, verification, quarantine, repair, and restore engine for PostgreSQL 17 and Redis 7.
- `health_monitor.py`: Standalone background monitor daemon.
- `tasks.py`: Dramatiq background actors including `send_push_notification_task`. Updated on 2026-12-25.
- `main.py`: FastAPI app with private-LAN regex CORS, `/ws` endpoint extended with `onlineUserIds`, `typing`, `call.signal` (triggering high-priority call invite pushes), and `presence.query` frames, optional `targetUserIds` on `/internal/events/publish`, `/ops/*`, `/internal/storage/**`, `/internal/media/**`, `/internal/push/{status,validate-endpoint,dispatch}`, and `/internal/avatars/{user_id|filename}` (Docker volume profile photo upload/fetch/delete with magic-byte validation). Updated on 2026-12-25.
