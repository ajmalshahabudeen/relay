import asyncio
import logging
import signal
import threading
import time
from typing import Any

from app.broker import create_redis_client, publish_realtime_event
from app.config import get_settings
from app.recovery import (
    append_event,
    auto_fix_postgres,
    auto_fix_redis,
    backup_postgres,
    backup_redis,
    can_attempt_repair,
    check_postgres_health,
    check_redis_health,
    list_backups,
    recovery_lock,
    save_monitor_status,
    write_heartbeat,
)
from app.storage.files_repository import (
    cleanup_expired_call_signals,
    expire_stuck_ringing_calls,
    purge_expired_disappearing_messages,
)
from app.storage.orchestrator import (
    redispatch_stale_staged_files,
    sweep_expired_and_orphans,
)

settings = get_settings()
logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("relay.health_monitor")

_stop_event = threading.Event()


def _publish_targeted_event(
    event_type: str,
    payload: dict[str, Any],
    target_user_ids: list[str],
) -> None:
    """Publish a user-scoped realtime envelope over Redis Pub/Sub."""
    import json
    from datetime import UTC, datetime

    envelope = {
        "type": event_type,
        "timestamp": datetime.now(UTC).isoformat(),
        "data": payload,
        "targetUserIds": [uid for uid in target_user_ids if uid],
    }
    client = None
    try:
        client = create_redis_client()
        client.publish(settings.realtime_channel, json.dumps(envelope, default=str))
    except Exception as exc:
        logger.debug("Skipped targeted publish (%s): %s", event_type, exc)
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass


def _handle_shutdown(signum: int, _frame: Any) -> None:
    logger.info("Received signal %s; stopping health monitor gracefully...", signum)
    _stop_event.set()


def run_monitor_forever() -> None:
    signal.signal(signal.SIGTERM, _handle_shutdown)
    signal.signal(signal.SIGINT, _handle_shutdown)

    logger.info(
        "Health monitor started (check=%ss, deep=%ss, backup=%ss, retention=%s, auto_repair=%s, auto_restore=%s)",
        settings.health_check_interval_seconds,
        settings.deep_check_interval_seconds,
        settings.backup_interval_seconds,
        settings.backup_retention_count,
        settings.auto_repair_enabled,
        settings.auto_restore_enabled,
    )

    pg_failures = 0
    redis_failures = 0
    pg_repair_history: list[float] = []
    redis_repair_history: list[float] = []
    last_deep_check = 0.0
    last_pg_backup = 0.0
    last_redis_backup = 0.0
    last_retention_sweep = 0.0
    last_call_sweep = 0.0

    # Wait briefly on cold start so dependent services settle before first backup.
    write_heartbeat("starting")

    while not _stop_event.is_set():
        now = time.time()
        deep = (now - last_deep_check) >= settings.deep_check_interval_seconds
        if deep:
            last_deep_check = now

        pg_health = check_postgres_health(deep=deep)
        redis_health = check_redis_health()

        # --- PostgreSQL tracking & auto-fix ---
        if pg_health["ok"]:
            if pg_failures > 0:
                logger.info("PostgreSQL recovered after %s consecutive failures.", pg_failures)
                append_event("postgres_recovered", "postgres", True, {"previous_failures": pg_failures})
            pg_failures = 0
            if (now - last_pg_backup) >= settings.backup_interval_seconds:
                try:
                    with recovery_lock(timeout_seconds=15):
                        bkp = backup_postgres(kind="scheduled")
                    if bkp.get("ok"):
                        last_pg_backup = now
                        logger.info("Scheduled PostgreSQL backup created: %s", bkp.get("filename"))
                    else:
                        logger.warning("Scheduled PostgreSQL backup failed: %s", bkp.get("error"))
                except Exception as exc:
                    logger.warning("PostgreSQL backup skipped: %s", exc)
        else:
            pg_failures += 1
            logger.warning(
                "PostgreSQL health check FAILED (%s/%s): status=%s error=%s",
                pg_failures,
                settings.db_failure_threshold,
                pg_health["status"],
                pg_health.get("error"),
            )
            if settings.auto_repair_enabled and pg_failures >= settings.db_failure_threshold:
                allowed, reason = can_attempt_repair(pg_repair_history, now)
                if allowed:
                    pg_repair_history = [ts for ts in pg_repair_history if (now - ts) < 3600]
                    pg_repair_history.append(now)
                    fix_result = auto_fix_postgres(pg_health)
                    logger.warning("PostgreSQL auto-fix result: %s", fix_result)
                    pg_health = check_postgres_health(deep=True)
                    if pg_health["ok"]:
                        pg_failures = 0
                else:
                    logger.warning("PostgreSQL auto-fix skipped: %s", reason)

        # --- Redis tracking & auto-fix ---
        if redis_health["ok"]:
            if redis_failures > 0:
                logger.info("Redis recovered after %s consecutive failures.", redis_failures)
                append_event("redis_recovered", "redis", True, {"previous_failures": redis_failures})
            redis_failures = 0
            if (now - last_redis_backup) >= settings.backup_interval_seconds:
                try:
                    with recovery_lock(timeout_seconds=15):
                        bkp = backup_redis(kind="scheduled")
                    if bkp.get("ok"):
                        last_redis_backup = now
                        if bkp.get("skipped"):
                            logger.info("Scheduled Redis backup skipped: %s", bkp.get("reason"))
                        else:
                            logger.info("Scheduled Redis backup created: %s", bkp.get("filename"))
                    else:
                        logger.warning("Scheduled Redis backup failed: %s", bkp.get("error"))
                except Exception as exc:
                    logger.warning("Redis backup skipped: %s", exc)
        else:
            redis_failures += 1
            logger.warning(
                "Redis health check FAILED (%s/%s): status=%s error=%s",
                redis_failures,
                settings.redis_failure_threshold,
                redis_health["status"],
                redis_health.get("error"),
            )
            if settings.auto_repair_enabled and redis_failures >= settings.redis_failure_threshold:
                allowed, reason = can_attempt_repair(redis_repair_history, now)
                if allowed:
                    redis_repair_history = [ts for ts in redis_repair_history if (now - ts) < 3600]
                    redis_repair_history.append(now)
                    fix_result = auto_fix_redis(redis_health)
                    logger.warning("Redis auto-fix result: %s", fix_result)
                    redis_health = check_redis_health()
                    if redis_health["ok"]:
                        redis_failures = 0
                else:
                    logger.warning("Redis auto-fix skipped: %s", reason)

        # --- Stuck ringing calls & expired call signaling queue cleanup ---
        if pg_health["ok"] and (now - last_call_sweep) >= max(30, settings.health_check_interval_seconds):
            last_call_sweep = now
            try:
                expired_calls = expire_stuck_ringing_calls()
                for call_row in expired_calls:
                    _publish_targeted_event(
                        "call.state",
                        {
                            "callId": call_row["id"],
                            "status": "missed",
                            "endReason": "timeout",
                            "stateVersion": int(call_row.get("stateVersion") or 1),
                        },
                        target_user_ids=[call_row["callerId"], call_row["calleeId"]],
                    )
                if expired_calls:
                    logger.info("Transitioned %s stuck ringing call(s) to missed", len(expired_calls))
            except Exception as exc:
                logger.debug("Stuck call sweep skipped (schema pending?): %s", exc)
            try:
                removed_signals = cleanup_expired_call_signals()
                if removed_signals > 0:
                    logger.info("Cleaned up %s expired call signal row(s)", removed_signals)
            except Exception as exc:
                logger.debug("Call signal cleanup skipped (schema pending?): %s", exc)

        # --- 60-day inactivity cloud deletion, stale staged re-dispatch, disappearing msg purge & spool cleanup ---
        if pg_health["ok"] and (now - last_retention_sweep) >= max(60, settings.cleanup_interval_seconds):
            last_retention_sweep = now
            try:
                sweep_res = asyncio.run(sweep_expired_and_orphans())
                if (
                    sweep_res.get("expiredDeleted", 0) > 0
                    or sweep_res.get("abortedChunkedUploads", 0) > 0
                    or sweep_res.get("orphans", {}).get("removedFiles", 0) > 0
                ):
                    logger.info("Retention & spool cleanup sweep: %s", sweep_res)
            except Exception as exc:
                logger.warning("Retention & spool cleanup skipped: %s", exc)
            try:
                redispatch_res = asyncio.run(redispatch_stale_staged_files())
                if redispatch_res.get("checked", 0) > 0:
                    logger.info("Stale staged re-dispatch sweep: %s", redispatch_res)
            except Exception as exc:
                logger.warning("Stale staged re-dispatch skipped: %s", exc)
            try:
                purged_msgs = purge_expired_disappearing_messages()
                if purged_msgs > 0:
                    logger.info("Purged %s expired disappearing message(s)", purged_msgs)
            except Exception as exc:
                logger.warning("Disappearing message purge skipped: %s", exc)

        overall = "healthy" if (pg_health["ok"] and redis_health["ok"]) else "degraded"
        status_payload = {
            "status": overall,
            "config": {
                "health_check_interval_seconds": settings.health_check_interval_seconds,
                "deep_check_interval_seconds": settings.deep_check_interval_seconds,
                "backup_interval_seconds": settings.backup_interval_seconds,
                "backup_retention_count": settings.backup_retention_count,
                "db_failure_threshold": settings.db_failure_threshold,
                "redis_failure_threshold": settings.redis_failure_threshold,
                "auto_repair_enabled": settings.auto_repair_enabled,
                "auto_restore_enabled": settings.auto_restore_enabled,
                "auto_repair_cooldown_seconds": settings.auto_repair_cooldown_seconds,
                "max_repairs_per_hour": settings.max_repairs_per_hour,
            },
            "postgres": {
                **pg_health,
                "consecutive_failures": pg_failures,
                "repairs_last_hour": len([ts for ts in pg_repair_history if (now - ts) < 3600]),
            },
            "redis": {
                **redis_health,
                "consecutive_failures": redis_failures,
                "repairs_last_hour": len([ts for ts in redis_repair_history if (now - ts) < 3600]),
            },
            "backups": list_backups("all"),
        }
        save_monitor_status(status_payload)
        publish_realtime_event(
            "health.update",
            {
                "status": overall,
                "postgres": {
                    "ok": pg_health["ok"],
                    "latency_ms": pg_health.get("latency_ms"),
                    "consecutive_failures": pg_failures,
                },
                "redis": {
                    "ok": redis_health["ok"],
                    "latency_ms": redis_health.get("latency_ms"),
                    "consecutive_failures": redis_failures,
                },
            },
        )
        write_heartbeat(overall)

        _stop_event.wait(timeout=max(5, settings.health_check_interval_seconds))

    write_heartbeat("stopped")
    logger.info("Health monitor stopped.")


if __name__ == "__main__":
    run_monitor_forever()
