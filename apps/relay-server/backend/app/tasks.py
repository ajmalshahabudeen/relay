import logging
from datetime import UTC, datetime
from typing import Any

import dramatiq
import psycopg

from app import broker as _broker  # noqa: F401 - ensures RedisBroker is registered
from app.broker import save_job_state
from app.config import get_settings

logger = logging.getLogger("relay.worker")


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


@dramatiq.actor(max_retries=3, min_backoff=1000, max_backoff=15000)
def ping_task(job_id: str, payload: dict[str, Any] | None = None) -> None:
    logger.info("Executing ping_task for job_id=%s", job_id)
    save_job_state(
        job_id,
        {
            "job_id": job_id,
            "task": "ping_task",
            "status": "running",
            "updated_at": _utc_now(),
            "payload": payload or {},
        },
    )
    try:
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "ping_task",
                "status": "completed",
                "updated_at": _utc_now(),
                "result": {
                    "ok": True,
                    "echo": payload or {},
                },
            },
        )
    except Exception as exc:
        logger.exception("ping_task failed for job_id=%s", job_id)
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "ping_task",
                "status": "failed",
                "updated_at": _utc_now(),
                "error": str(exc),
            },
        )
        raise


@dramatiq.actor(max_retries=2, min_backoff=2000, max_backoff=10000)
def verify_database_task(job_id: str) -> None:
    settings = get_settings()
    logger.info("Executing verify_database_task for job_id=%s", job_id)
    try:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=5) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                row = cur.fetchone()
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "verify_database_task",
                "status": "completed",
                "updated_at": _utc_now(),
                "result": {"database_ok": row == (1,)},
            },
        )
    except Exception as exc:
        logger.exception("verify_database_task failed for job_id=%s", job_id)
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "verify_database_task",
                "status": "failed",
                "updated_at": _utc_now(),
                "error": str(exc),
            },
        )
        raise
