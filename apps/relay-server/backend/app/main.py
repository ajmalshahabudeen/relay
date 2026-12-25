import hmac
import logging
import time
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, Literal

import psycopg
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.broker import create_redis_client, get_job_state, save_job_state
from app.config import get_settings
from app.recovery import (
    backup_postgres,
    backup_redis,
    check_postgres_health,
    check_redis_health,
    list_backups,
    load_monitor_status,
    recovery_lock,
    repair_postgres_soft,
    repair_redis_soft,
    restore_postgres_from_backup,
    restore_redis_from_backup,
)
from app.tasks import (
    backup_database_task,
    backup_redis_task,
    ping_task,
)

settings = get_settings()
logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("relay.api")

STARTED_AT = time.monotonic()


def require_ops_token(x_ops_token: str | None = Header(default=None, alias="X-Ops-Token")) -> None:
    expected = settings.ops_api_token.strip()
    if not expected:
        raise HTTPException(
            status_code=403,
            detail="OPS_API_TOKEN is not configured on the server.",
        )
    if not x_ops_token or not hmac.compare_digest(x_ops_token, expected):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Ops-Token header.")


def _check_database() -> dict[str, Any]:
    started = time.perf_counter()
    try:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
        return {
            "ok": True,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        }
    except Exception as exc:
        return {
            "ok": False,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "error": str(exc),
        }


def _check_redis() -> dict[str, Any]:
    started = time.perf_counter()
    client = create_redis_client()
    try:
        pong = bool(client.ping())
        return {
            "ok": pong,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        }
    except Exception as exc:
        return {
            "ok": False,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "error": str(exc),
        }
    finally:
        client.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    logger.info(
        "Starting %s v%s (environment=%s, port=%s)",
        settings.app_name,
        settings.app_version,
        settings.environment,
        settings.api_port,
    )
    yield
    logger.info("Shutting down %s", settings.app_name)


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled exception: %s", exc)
    detail = str(exc) if settings.environment.lower() == "development" else "Internal server error"
    return JSONResponse(status_code=500, content={"error": detail})


class PingJobRequest(BaseModel):
    message: str = Field(default="ping", max_length=256)
    metadata: dict[str, Any] = Field(default_factory=dict)


class BackupRunRequest(BaseModel):
    target: Literal["all", "postgres", "redis"] = "all"
    async_mode: bool = False


class RepairRequest(BaseModel):
    target: Literal["all", "postgres", "redis"] = "all"
    action: Literal["repair", "restore"] = "repair"
    backup_file: str | None = Field(default=None, max_length=256)
    confirm: bool = False


@app.get("/")
def root() -> dict[str, Any]:
    return {
        "service": "relay-server-api",
        "version": settings.app_version,
        "status": "ok",
    }


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "relay-server-api",
        "timestamp": datetime.now(UTC).isoformat(),
        "uptime_seconds": int(time.monotonic() - STARTED_AT),
    }


@app.get("/ready")
def ready() -> JSONResponse:
    database = _check_database()
    redis_check = _check_redis()
    ok = bool(database["ok"] and redis_check["ok"])
    return JSONResponse(
        status_code=200 if ok else 503,
        content={
            "status": "ready" if ok else "degraded",
            "service": "relay-server-api",
            "timestamp": datetime.now(UTC).isoformat(),
            "checks": {
                "database": database,
                "redis": redis_check,
            },
        },
    )


@app.post("/jobs/ping", status_code=202)
def enqueue_ping_job(body: PingJobRequest) -> dict[str, Any]:
    job_id = str(uuid.uuid4())
    payload = {"message": body.message, "metadata": body.metadata}
    initial_state = {
        "job_id": job_id,
        "task": "ping_task",
        "status": "queued",
        "updated_at": datetime.now(UTC).isoformat(),
        "payload": payload,
    }
    try:
        save_job_state(job_id, initial_state)
        ping_task.send(job_id, payload)
    except Exception as exc:
        logger.exception("Failed to enqueue ping_task for job_id=%s", job_id)
        raise HTTPException(
            status_code=503,
            detail="Background queue is unavailable.",
        ) from exc
    return initial_state


@app.get("/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, Any]:
    try:
        state = get_job_state(job_id)
    except Exception as exc:
        logger.exception("Failed to fetch job state for job_id=%s", job_id)
        raise HTTPException(
            status_code=503,
            detail="Background queue is unavailable.",
        ) from exc
    if state is None:
        raise HTTPException(status_code=404, detail="Job not found or expired.")
    return state


@app.get("/ops/health-monitor", dependencies=[Depends(require_ops_token)])
def get_health_monitor_status() -> dict[str, Any]:
    return load_monitor_status()


@app.post("/ops/health-check", dependencies=[Depends(require_ops_token)])
def run_live_health_check(deep: bool = Query(default=False)) -> JSONResponse:
    pg = check_postgres_health(deep=deep)
    rd = check_redis_health()
    ok = bool(pg["ok"] and rd["ok"])
    return JSONResponse(
        status_code=200 if ok else 503,
        content={
            "status": "healthy" if ok else "degraded",
            "checked_at": datetime.now(UTC).isoformat(),
            "postgres": pg,
            "redis": rd,
        },
    )


@app.get("/ops/backups", dependencies=[Depends(require_ops_token)])
def get_backups(
    target: Literal["all", "postgres", "redis"] = Query(default="all"),
) -> dict[str, Any]:
    return {"target": target, "backups": list_backups(target)}


@app.post("/ops/backups/run", dependencies=[Depends(require_ops_token)])
def trigger_backup(body: BackupRunRequest) -> JSONResponse:
    if body.async_mode:
        queued: list[dict[str, str]] = []
        try:
            if body.target in ("all", "postgres"):
                job_id = str(uuid.uuid4())
                save_job_state(
                    job_id,
                    {
                        "job_id": job_id,
                        "task": "backup_database_task",
                        "status": "queued",
                        "updated_at": datetime.now(UTC).isoformat(),
                    },
                )
                backup_database_task.send(job_id)
                queued.append({"target": "postgres", "job_id": job_id})
            if body.target in ("all", "redis"):
                job_id = str(uuid.uuid4())
                save_job_state(
                    job_id,
                    {
                        "job_id": job_id,
                        "task": "backup_redis_task",
                        "status": "queued",
                        "updated_at": datetime.now(UTC).isoformat(),
                    },
                )
                backup_redis_task.send(job_id)
                queued.append({"target": "redis", "job_id": job_id})
            return JSONResponse(status_code=202, content={"status": "queued", "jobs": queued})
        except Exception as exc:
            logger.exception("Failed to enqueue backup job: %s", exc)
            raise HTTPException(
                status_code=503,
                detail="Background queue is unavailable; retry with async_mode=false.",
            ) from exc

    results: dict[str, Any] = {}
    with recovery_lock(timeout_seconds=60):
        if body.target in ("all", "postgres"):
            results["postgres"] = backup_postgres(kind="manual")
        if body.target in ("all", "redis"):
            results["redis"] = backup_redis(kind="manual")
    ok = all(item.get("ok", False) for item in results.values())
    return JSONResponse(
        status_code=200 if ok else 500,
        content={"status": "ok" if ok else "failed", "results": results},
    )


@app.post("/ops/repair", dependencies=[Depends(require_ops_token)])
def trigger_repair(body: RepairRequest) -> JSONResponse:
    if body.action == "restore" and not body.confirm:
        raise HTTPException(
            status_code=400,
            detail="Destructive restore requires confirm=true.",
        )
    if body.action == "restore" and body.backup_file and body.target == "all":
        raise HTTPException(
            status_code=400,
            detail="Specify target='postgres' or target='redis' when selecting backup_file.",
        )

    results: dict[str, Any] = {}
    with recovery_lock(timeout_seconds=90):
        if body.action == "repair":
            if body.target in ("all", "postgres"):
                results["postgres"] = repair_postgres_soft()
            if body.target in ("all", "redis"):
                results["redis"] = repair_redis_soft()
        else:
            if body.target in ("all", "postgres"):
                results["postgres"] = restore_postgres_from_backup(body.backup_file)
            if body.target in ("all", "redis"):
                results["redis"] = restore_redis_from_backup(body.backup_file)

    ok = all(item.get("ok", False) for item in results.values())
    return JSONResponse(
        status_code=200 if ok else 500,
        content={
            "status": "ok" if ok else "failed",
            "action": body.action,
            "results": results,
        },
    )
