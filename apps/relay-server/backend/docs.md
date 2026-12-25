# `apps/relay-server/backend` Documentation

Containerized Python backend providing the Relay FastAPI HTTP service (`38491`), the Dramatiq background worker, and the independent DB & Redis health-monitor/auto-recovery daemon (shared image, internal-only except `api`).

## Files & Purposes

- `pyproject.toml`: Python 3.12+ project metadata and dependency ranges (`fastapi`, `uvicorn[standard]`, `dramatiq[redis]`, `redis`, `psycopg[binary]`, `pydantic-settings`, `httpx`). Created manually.
- `requirements.txt`: Flat dependency list installed into the Docker image via `pip install --prefix=/install`. Created manually.
- `Dockerfile`: Multi-stage `python:3.12-slim` image installing `postgresql-client-17` (from PGDG) and `redis-tools`, pre-creating `/backups/{postgres,redis,state}`, `/spool/{incoming,tmp}`, and `/avatars` owned by non-root user `relay` (UID `10001`), exposing `38491`, and reused by `api`, `worker`, and `health-monitor` Compose services. Updated on 2026-12-25.
- `.dockerignore`: Excludes Python caches, virtualenvs, and local `.env*` files from the backend build context. Created manually.
- `app/`: Python application package (config, broker, recovery engine, health monitor daemon, Dramatiq tasks, FastAPI entrypoint).
