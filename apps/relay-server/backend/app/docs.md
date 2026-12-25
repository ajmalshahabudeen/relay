# `apps/relay-server/backend/app` Documentation

Python source package for the Relay FastAPI server, Dramatiq worker, and DB/Redis health-monitor & auto-recovery engine.

## Files & Purposes

- `__init__.py`: Package marker. Created manually.
- `config.py`: `pydantic-settings` configuration (`Settings`, `get_settings()`) covering API/DB/Redis URLs, `OPS_API_TOKEN`, backup retention/intervals, failure thresholds, cooldown/circuit-breaker limits, and `normalize_postgres_url()` stripping Prisma-only `?schema=...` query params for `psycopg`. Created manually.
- `broker.py`: Configures Dramatiq `RedisBroker` (`dramatiq.set_broker`) plus Redis client and job-state storage helpers (`save_job_state`, `get_job_state`). Created manually.
- `recovery.py`: Shared backup, integrity verification, quarantine, soft repair, and verified delete-and-restore engine for PostgreSQL 17 (`pg_dump -Fc`, `pg_restore --list`, `REINDEX DATABASE`, `VACUUM ANALYZE`, `DROP/CREATE DATABASE` via maintenance `postgres` DB) and Redis 7 (lossless binary `SCAN`+`PTTL`+`DUMP` gzip JSON backups, `RESTORE ... REPLACE`, `MEMORY PURGE`, `BGREWRITEAOF`/`BGSAVE`, `FLUSHALL SYNC`), protected by `fcntl.flock`, SHA-256 checksums, atomic file commits, empty-scheduled-backup guard, cooldown/circuit breaker, and bounded JSONL audit logging. Created manually.
- `health_monitor.py`: Standalone background daemon (`python -m app.health_monitor`) running independently of Redis; performs scheduled health checks, deep Postgres table readability probes, automated verified backups, failure-threshold-gated auto-repair/restore, atomic status snapshots (`/backups/state/monitor_status.json`), and heartbeat updates (`/backups/state/monitor_heartbeat.json`). Created manually.
- `tasks.py`: Dramatiq background actors (`ping_task`, `verify_database_task`, `health_check_task`, `backup_database_task`, `backup_redis_task`, `auto_repair_task`) with retries and Redis job status tracking. Created manually.
- `main.py`: FastAPI application with CORS middleware, global exception handler, public endpoints (`/`, `/health`, `/ready`, `POST /jobs/ping`, `GET /jobs/{job_id}`), and `X-Ops-Token`-protected `/ops/*` endpoints (`GET /ops/health-monitor`, `POST /ops/health-check`, `GET /ops/backups`, `POST /ops/backups/run`, `POST /ops/repair`). Created manually.
