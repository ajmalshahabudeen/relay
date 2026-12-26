import asyncio
import logging
from datetime import UTC, datetime
from typing import Any

import dramatiq
import psycopg

from app import broker as _broker  # noqa: F401 - ensures RedisBroker is registered
from app.broker import save_job_state
from app.config import get_settings
from app.recovery import (
    backup_postgres,
    backup_redis,
    check_postgres_health,
    check_redis_health,
    recovery_lock,
    repair_postgres_soft,
    repair_redis_soft,
)
from app.push import dispatch_push_notification
from app.storage.files_repository import (
    cleanup_expired_call_signals,
    expire_stuck_ringing_calls,
    purge_expired_disappearing_messages,
)
from app.storage.orchestrator import (
    delete_cloud_file,
    dispatch_staged_file,
    redispatch_stale_staged_files,
    sweep_expired_and_orphans,
)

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


@dramatiq.actor(max_retries=1, min_backoff=2000, max_backoff=5000)
def health_check_task(job_id: str, deep: bool = False) -> None:
    logger.info("Executing health_check_task for job_id=%s (deep=%s)", job_id, deep)
    try:
        pg = check_postgres_health(deep=deep)
        rd = check_redis_health()
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "health_check_task",
                "status": "completed",
                "updated_at": _utc_now(),
                "result": {
                    "ok": bool(pg["ok"] and rd["ok"]),
                    "postgres": pg,
                    "redis": rd,
                },
            },
        )
    except Exception as exc:
        logger.exception("health_check_task failed for job_id=%s", job_id)
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "health_check_task",
                "status": "failed",
                "updated_at": _utc_now(),
                "error": str(exc),
            },
        )
        raise


@dramatiq.actor(max_retries=1, min_backoff=3000, max_backoff=10000)
def backup_database_task(job_id: str) -> None:
    logger.info("Executing backup_database_task for job_id=%s", job_id)
    try:
        with recovery_lock(timeout_seconds=60):
            res = backup_postgres(kind="manual")
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "backup_database_task",
                "status": "completed" if res.get("ok") else "failed",
                "updated_at": _utc_now(),
                "result": res,
            },
        )
    except Exception as exc:
        logger.exception("backup_database_task failed for job_id=%s", job_id)
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "backup_database_task",
                "status": "failed",
                "updated_at": _utc_now(),
                "error": str(exc),
            },
        )
        raise


@dramatiq.actor(max_retries=1, min_backoff=3000, max_backoff=10000)
def backup_redis_task(job_id: str) -> None:
    logger.info("Executing backup_redis_task for job_id=%s", job_id)
    try:
        with recovery_lock(timeout_seconds=60):
            res = backup_redis(kind="manual")
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "backup_redis_task",
                "status": "completed" if res.get("ok") else "failed",
                "updated_at": _utc_now(),
                "result": res,
            },
        )
    except Exception as exc:
        logger.exception("backup_redis_task failed for job_id=%s", job_id)
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "backup_redis_task",
                "status": "failed",
                "updated_at": _utc_now(),
                "error": str(exc),
            },
        )
        raise


@dramatiq.actor(max_retries=1, min_backoff=3000, max_backoff=10000)
def auto_repair_task(job_id: str, target: str = "all") -> None:
    logger.info("Executing auto_repair_task for job_id=%s (target=%s)", job_id, target)
    try:
        results: dict[str, Any] = {}
        with recovery_lock(timeout_seconds=60):
            if target in ("all", "postgres"):
                results["postgres"] = repair_postgres_soft()
            if target in ("all", "redis"):
                results["redis"] = repair_redis_soft()
        all_ok = all(item.get("ok", False) for item in results.values())
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "auto_repair_task",
                "status": "completed" if all_ok else "failed",
                "updated_at": _utc_now(),
                "result": results,
            },
        )
    except Exception as exc:
        logger.exception("auto_repair_task failed for job_id=%s", job_id)
        save_job_state(
            job_id,
            {
                "job_id": job_id,
                "task": "auto_repair_task",
                "status": "failed",
                "updated_at": _utc_now(),
                "error": str(exc),
            },
        )
        raise


@dramatiq.actor(max_retries=3, min_backoff=2000, max_backoff=30000)
def upload_staged_file_task(file_id: str) -> None:
    logger.info("Dispatching staged encrypted file=%s via smart router", file_id)
    result = asyncio.run(dispatch_staged_file(file_id))
    if not result.get("ok"):
        err = str(result.get("error") or "Upload dispatch failed.")
        logger.warning(
            "upload_staged_file_task failed for %s (retryable=%s): %s",
            file_id,
            result.get("retryable", True),
            err,
        )
        if result.get("retryable", True):
            raise RuntimeError(err)


@dramatiq.actor(max_retries=2, min_backoff=5000, max_backoff=30000)
def dispatch_stale_staged_uploads_task(older_than_seconds: int = 120) -> None:
    result = asyncio.run(redispatch_stale_staged_files(older_than_seconds=older_than_seconds))
    logger.info("Stale staged upload sweep result: %s", result)


@dramatiq.actor(max_retries=1, min_backoff=5000, max_backoff=30000)
def purge_expired_disappearing_messages_task() -> None:
    purged = purge_expired_disappearing_messages()
    logger.info("Purged %s expired disappearing messages", purged)


@dramatiq.actor(max_retries=1, min_backoff=5000, max_backoff=30000)
def cleanup_expired_call_signals_task() -> None:
    removed = cleanup_expired_call_signals()
    logger.info("Cleaned up %s expired call signal queue entries", removed)


@dramatiq.actor(max_retries=1, min_backoff=5000, max_backoff=30000)
def cleanup_expired_calls_task() -> None:
    expired = expire_stuck_ringing_calls()
    logger.info("Expired %s stuck ringing calls to missed", len(expired))


@dramatiq.actor(max_retries=5, min_backoff=3000, max_backoff=60000)
def delete_cloud_file_task(file_id: str, reason: str = "receiver_confirmed") -> None:
    logger.info("Deleting cloud file=%s (reason=%s)", file_id, reason)
    result = asyncio.run(delete_cloud_file(file_id, reason=reason))
    if not result.get("ok"):
        raise RuntimeError(result.get("error") or "Cloud deletion failed.")


@dramatiq.actor(max_retries=1, min_backoff=5000, max_backoff=30000)
def sweep_retention_and_spool_task() -> None:
    logger.info("Running 60-day inactivity and orphan spool cleanup sweep")
    result = asyncio.run(sweep_expired_and_orphans())
    logger.info("Cleanup sweep result: %s", result)


@dramatiq.actor(max_retries=3, min_backoff=2000, max_backoff=20000)
def send_push_notification_task(payload: dict[str, Any]) -> None:
    logger.info(
        "Dispatching push notification kind=%s targets=%s",
        payload.get("kind"),
        len(payload.get("targetUserIds") or []),
    )
    result = asyncio.run(dispatch_push_notification(payload))
    logger.info(
        "Push dispatch finished: ws=%s remote=%s/%s",
        result.get("deliveredWs", 0),
        result.get("remoteSucceeded", 0),
        result.get("remoteAttempted", 0),
    )
