import logging
import time
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.broker import create_redis_client, get_job_state, save_job_state
from app.config import get_settings
from app.tasks import ping_task

settings = get_settings()
logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("relay.api")

STARTED_AT = time.monotonic()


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
