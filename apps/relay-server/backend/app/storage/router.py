import logging
import math
from datetime import UTC, datetime
from typing import Any

from app.broker import create_redis_client
from app.storage.repository import list_storage_providers

logger = logging.getLogger("relay.storage.router")

INFLIGHT_COUNT_PREFIX = "relay:storage:inflight:"
INFLIGHT_BYTES_PREFIX = "relay:storage:inflight_bytes:"
INFLIGHT_TTL_SECONDS = 3600

TELEGRAM_STANDARD_MAX_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB
TELEGRAM_PREMIUM_MAX_BYTES = 4 * 1024 * 1024 * 1024  # 4 GiB
SAFETY_MIN_MARGIN_BYTES = 64 * 1024 * 1024  # 64 MiB safety headroom on bounded quotas


def get_inflight_map(provider_ids: list[str]) -> dict[str, dict[str, int]]:
    result: dict[str, dict[str, int]] = {
        pid: {"count": 0, "bytes": 0} for pid in provider_ids
    }
    if not provider_ids:
        return result
    client = None
    try:
        client = create_redis_client()
        pipe = client.pipeline(transaction=False)
        for pid in provider_ids:
            pipe.get(f"{INFLIGHT_COUNT_PREFIX}{pid}")
            pipe.get(f"{INFLIGHT_BYTES_PREFIX}{pid}")
        values = pipe.execute()
        for idx, pid in enumerate(provider_ids):
            raw_count = values[idx * 2]
            raw_bytes = values[idx * 2 + 1]
            result[pid] = {
                "count": max(0, int(raw_count)) if raw_count else 0,
                "bytes": max(0, int(raw_bytes)) if raw_bytes else 0,
            }
    except Exception as exc:
        logger.debug("In-flight Redis read skipped: %s", exc)
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass
    return result


def acquire_inflight(provider_id: str, size_bytes: int) -> None:
    client = None
    try:
        client = create_redis_client()
        pipe = client.pipeline(transaction=False)
        ckey = f"{INFLIGHT_COUNT_PREFIX}{provider_id}"
        bkey = f"{INFLIGHT_BYTES_PREFIX}{provider_id}"
        pipe.incr(ckey, 1)
        pipe.expire(ckey, INFLIGHT_TTL_SECONDS)
        pipe.incrby(bkey, max(0, int(size_bytes)))
        pipe.expire(bkey, INFLIGHT_TTL_SECONDS)
        pipe.execute()
    except Exception as exc:
        logger.debug("In-flight acquire skipped: %s", exc)
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass


_RELEASE_INFLIGHT_LUA = """
local v = redis.call('DECRBY', KEYS[1], ARGV[1])
if v <= 0 then
  redis.call('DEL', KEYS[1])
  return 0
end
return v
"""


def release_inflight(provider_id: str, size_bytes: int) -> None:
    client = None
    try:
        client = create_redis_client()
        ckey = f"{INFLIGHT_COUNT_PREFIX}{provider_id}"
        bkey = f"{INFLIGHT_BYTES_PREFIX}{provider_id}"
        client.eval(_RELEASE_INFLIGHT_LUA, 1, ckey, 1)
        client.eval(_RELEASE_INFLIGHT_LUA, 1, bkey, max(0, int(size_bytes)))
    except Exception as exc:
        logger.debug("In-flight release skipped: %s", exc)
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass


def _parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return dt.replace(tzinfo=UTC)
        return dt
    except Exception:
        return None


def _compute_reliability_ratio(success: int, failure: int) -> float:
    # Smoothed Bayesian rate so newly connected storages start strong (1.0) yet fair.
    return (success + 2.0) / (success + failure + 2.0)


def score_candidates(
    providers: list[dict[str, Any]],
    file_size_bytes: int = 1024 * 1024,
    inflight_map: dict[str, dict[str, int]] | None = None,
    exclude_ids: set[str] | None = None,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """
    Dynamically score and rank ALL enabled storage providers for a file.
    There is intentionally NO fixed or default storage — every upload picks
    whichever healthy storage is fastest, most reliable, least loaded, and
    has enough available capacity right now.
    """
    current_time = now or datetime.now(UTC)
    inflight = inflight_map or {}
    excluded = exclude_ids or set()
    target_size = max(1, int(file_size_bytes))

    # Determine max observed throughput for normalized speed scoring (min baseline 5 MB/s).
    max_bps = 5.0 * 1024 * 1024
    for p in providers:
        raw_bps = p.get("avgThroughputBps")
        if raw_bps is not None:
            bps = float(raw_bps)
            if bps > max_bps:
                max_bps = bps

    scored: list[dict[str, Any]] = []
    for p in providers:
        pid = p["id"]
        kind = p["provider"]
        enabled = bool(p.get("isEnabled", True))
        status = str(p.get("status", "pending"))
        used = int(p["usedBytes"]) if p.get("usedBytes") is not None else 0
        total = int(p["totalBytes"]) if p.get("totalBytes") is not None else None
        latency_ms = int(p["lastLatencyMs"]) if p.get("lastLatencyMs") is not None else None
        avg_bps = int(p["avgThroughputBps"]) if p.get("avgThroughputBps") is not None else None
        success_count = int(p.get("successCount") or 0)
        failure_count = int(p.get("failureCount") or 0)
        consec_failures = int(p.get("consecutiveFailures") or 0)
        circuit_until = _parse_iso(p.get("circuitOpenUntil"))
        circuit_open = bool(circuit_until and circuit_until > current_time)
        is_tg_premium = bool(p.get("isTelegramPremium", False))

        in_info = inflight.get(pid) or {"count": 0, "bytes": 0}
        in_count = int(in_info["count"])
        in_bytes = int(in_info["bytes"])

        free_bytes: int | None = None
        if total is not None:
            free_bytes = max(0, total - used - in_bytes)

        eligible = True
        reason: str | None = None

        if pid in excluded:
            eligible = False
            reason = "Already attempted"
        elif not enabled:
            eligible = False
            reason = "Paused"
        elif status != "connected":
            eligible = False
            reason = f"Status is {status}"
        elif kind == "telegram":
            max_tg = TELEGRAM_PREMIUM_MAX_BYTES if is_tg_premium else TELEGRAM_STANDARD_MAX_BYTES
            if target_size > max_tg:
                eligible = False
                reason = "Exceeds Telegram per-file limit"
        elif total is not None and free_bytes is not None:
            # Keep modest safety buffer when quota is large enough, always strictly enforce free >= target_size.
            margin = min(SAFETY_MIN_MARGIN_BYTES, int(total * 0.02))
            if free_bytes < target_size:
                eligible = False
                reason = "Insufficient free space"
            elif total > margin * 4 and free_bytes < target_size + margin:
                eligible = False
                reason = "Near capacity limit"

        # 1. Speed & Latency Score (0..35)
        if avg_bps is not None and avg_bps > 0:
            throughput_norm = min(1.0, math.log1p(avg_bps) / math.log1p(max_bps))
        else:
            throughput_norm = 0.65  # Neutral warm start for untested providers so new nodes get tried.

        if latency_ms is not None:
            if latency_ms <= 60:
                lat_norm = 1.0
            elif latency_ms <= 250:
                lat_norm = 0.85
            elif latency_ms <= 600:
                lat_norm = 0.60
            elif latency_ms <= 1200:
                lat_norm = 0.35
            else:
                lat_norm = 0.15
        else:
            lat_norm = 0.60

        speed_score = round((0.6 * throughput_norm + 0.4 * lat_norm) * 35.0, 2)

        # 2. Reliability Score (0..30)
        rel_ratio = _compute_reliability_ratio(success_count, failure_count)
        rel_score = rel_ratio * 30.0
        rel_score -= min(18.0, consec_failures * 6.0)
        if circuit_open:
            rel_score = max(0.0, rel_score - 15.0)
            if eligible:
                reason = "Circuit cooldown (fallback only)"
        rel_score = round(max(0.0, rel_score), 2)

        # 3. Capacity Headroom Score (0..25)
        if total is None:
            cap_score = 20.0 if kind == "telegram" else 22.0
        else:
            remaining_after = max(0, (free_bytes or 0) - target_size)
            free_ratio = remaining_after / max(1, total)
            cap_score = round(max(0.0, min(1.0, free_ratio)) * 25.0, 2)
            if free_ratio < 0.15:
                cap_score = round(cap_score * 0.6, 2)

        # 4. Concurrency / Load Score (0..10) — spreads parallel uploads evenly across storages.
        load_penalty = in_count * 2.5 + (in_bytes / (256 * 1024 * 1024)) * 1.5
        load_score = round(max(0.0, 10.0 - load_penalty), 2)

        total_score = round(speed_score + rel_score + cap_score + load_score, 1)

        scored.append(
            {
                "id": pid,
                "name": p["name"],
                "provider": kind,
                "eligible": eligible,
                "circuitOpen": circuit_open,
                "reason": reason,
                "score": total_score,
                "freeBytes": str(free_bytes) if free_bytes is not None else None,
                "inFlightCount": in_count,
                "inFlightBytes": str(in_bytes),
                "reliabilityPct": round(
                    (success_count / (success_count + failure_count) * 100.0)
                    if (success_count + failure_count) > 0
                    else 100.0,
                    1,
                ),
                "breakdown": {
                    "speed": speed_score,
                    "reliability": rel_score,
                    "capacity": cap_score,
                    "load": load_score,
                },
            }
        )

    # Sort: eligible + non-circuit-open first, then eligible circuit-open fallbacks, then ineligible.
    scored.sort(
        key=lambda item: (
            0 if (item["eligible"] and not item["circuitOpen"]) else (1 if item["eligible"] else 2),
            -item["score"],
            item["inFlightCount"],
        )
    )

    rank = 1
    for item in scored:
        if item["eligible"]:
            item["rank"] = rank
            rank += 1
        else:
            item["rank"] = None

    return scored


def get_routing_snapshot(file_size_bytes: int = 10 * 1024 * 1024) -> list[dict[str, Any]]:
    providers = list_storage_providers()
    inflight = get_inflight_map([p["id"] for p in providers])
    return score_candidates(providers, file_size_bytes=file_size_bytes, inflight_map=inflight)


def select_best_storages_for_file(
    file_size_bytes: int,
    exclude_ids: set[str] | None = None,
) -> list[dict[str, Any]]:
    providers = list_storage_providers()
    inflight = get_inflight_map([p["id"] for p in providers])
    ranked = score_candidates(
        providers,
        file_size_bytes=file_size_bytes,
        inflight_map=inflight,
        exclude_ids=exclude_ids,
    )
    return [cand for cand in ranked if cand["eligible"]]
