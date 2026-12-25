import json
from typing import Any

import dramatiq
import redis
from dramatiq.brokers.redis import RedisBroker

from app.config import get_settings

JOB_KEY_PREFIX = "relay:job:"


def create_redis_client() -> redis.Redis:
    settings = get_settings()
    return redis.Redis.from_url(
        settings.redis_url,
        decode_responses=True,
        socket_connect_timeout=5,
        socket_timeout=5,
    )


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
