# `apps/relay-server/backend` Documentation

Containerized Python backend providing the Relay FastAPI HTTP service (`38491`) and Dramatiq background worker (shared image, internal-only).

## Files & Purposes

- `pyproject.toml`: Python 3.12+ project metadata and dependency ranges (`fastapi`, `uvicorn[standard]`, `dramatiq[redis]`, `redis`, `psycopg[binary]`, `pydantic-settings`, `httpx`). Created manually.
- `requirements.txt`: Flat dependency list installed into the Docker image via `pip install --prefix=/install`. Created manually.
- `Dockerfile`: Multi-stage `python:3.12-slim` image running as non-root user `relay` (UID `10001`), exposing `38491`, with built-in HTTP `/health` healthcheck and reused by both `api` and `worker` Compose services. Created manually.
- `.dockerignore`: Excludes Python caches, virtualenvs, and local `.env*` files from the backend build context. Created manually.
- `app/`: Python application package (config, Redis broker, Dramatiq tasks, FastAPI entrypoint).
