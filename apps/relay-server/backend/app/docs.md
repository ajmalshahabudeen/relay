# `apps/relay-server/backend/app` Documentation

Python source package for the Relay FastAPI server, Dramatiq worker, and DB/Redis health-monitor & auto-recovery engine.

## Files & Purposes

- `__init__.py`: Package marker.
- `config.py`: `pydantic-settings` configuration and `normalize_postgres_url()`.
- `broker.py`: Dramatiq `RedisBroker`, Redis client, `publish_realtime_event()`, and job-state helpers.
- `crypto.py`: Fernet credential encryption and masking helpers.
- `realtime.py`: Async `RealtimeHub` bridging PostgreSQL `LISTEN/NOTIFY`, Redis Pub/Sub (`relay:realtime`), single-use WS tickets, latency probing, and periodic `telemetry.tick` broadcasts. Extended on 2026-12-25 with `targetUserIds` envelope filtering so private chat/typing/receipt/call events are delivered only to authorized members, plus `get_conversation_member_ids()` and `online_user_ids()`.
- `storage/`: Multi-provider storage, temp Docker spool, smart dynamic router, opaque-blob orchestrator, and 60-day retention package.
- `recovery.py`: Backup, verification, quarantine, repair, and restore engine for PostgreSQL 17 and Redis 7.
- `health_monitor.py`: Standalone background monitor daemon.
- `tasks.py`: Dramatiq background actors.
- `main.py`: FastAPI app with private-LAN regex CORS, `/ws` endpoint extended with `onlineUserIds`, `typing`, `call.signal`, and `presence.query` frames, optional `targetUserIds` on `/internal/events/publish`, `/ops/*`, `/internal/storage/**`, and `/internal/media/**`. Updated on 2026-12-25.
