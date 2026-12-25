# `apps/relay-server/backend/app` Documentation

Python source package for the Relay FastAPI server and Dramatiq worker.

## Files & Purposes

- `__init__.py`: Package marker. Created manually.
- `config.py`: `pydantic-settings` configuration (`Settings`, `get_settings()`) and `normalize_postgres_url()` helper stripping Prisma-only `?schema=...` query params for `psycopg`. Created manually.
- `broker.py`: Configures Dramatiq `RedisBroker` (`dramatiq.set_broker`) plus Redis client and job-state storage helpers (`save_job_state`, `get_job_state`). Created manually.
- `tasks.py`: Dramatiq background actors (`ping_task`, `verify_database_task`) with retries and Redis status updates; imported by both FastAPI and `dramatiq app.tasks`. Created manually.
- `main.py`: FastAPI application with CORS middleware, global exception handler, `/`, `/health`, `/ready` (checks Postgres + Redis), `POST /jobs/ping`, and `GET /jobs/{job_id}`. Created manually.
