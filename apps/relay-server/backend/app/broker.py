import json
import logging
from datetime import UTC, datetime
from typing import Any

import dramatiq
import redis
from dramatiq.brokers.redis import RedisBroker

from app.config import get_settings

JOB_KEY_PREFIX = "relay:job:"
logger = logging.getLogger("relay.broker")


def create_redis_client() -> redis.Redis:
    settings = get_settings()
    return redis.Redis.from_url(
        settings.redis_url,
        decode_responses=True,
        socket_connect_timeout=5,
        socket_timeout=5,
    )


def publish_realtime_event(event_type: str, payload: dict[str, Any] | None = None) -> None:
    """Best-effort publish of a realtime event to Redis Pub/Sub."""
    settings = get_settings()
    envelope = {
        "type": event_type,
        "timestamp": datetime.now(UTC).isoformat(),
        "data": payload or {},
    }
    client = None
    try:
        client = create_redis_client()
        client.publish(settings.realtime_channel, json.dumps(envelope, default=str))
    except Exception as exc:
        logger.debug("Skipped realtime publish (%s): %s", event_type, exc)
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass


def save_job_state(job_id: str, state: dict[str, Any]) -> None:
    settings = get_settings()
    client = create_redis_client()
    try:
        client.set(
            f"{JOB_KEY_PREFIX}{job_id}",
            json.dumps(state),
            ex=settings.dramatiq_job_ttl_seconds,
        )
    finally:
        client.close()
    publish_realtime_event("job.update", state)


def get_job_state(job_id: str) -> dict[str, Any] | None:
    client = create_redis_client()
    try:
        raw = client.get(f"{JOB_KEY_PREFIX}{job_id}")
        if raw is None:
            return None
        return json.loads(raw)
    finally:
        client.close()


def configure_broker() -> RedisBroker:
    settings = get_settings()
    redis_broker = RedisBroker(url=settings.redis_url)
    dramatiq.set_broker(redis_broker)
    return redis_broker


broker = configure_broker()
