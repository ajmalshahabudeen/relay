import json
import uuid
from datetime import UTC, datetime
from typing import Any

import psycopg
from psycopg.rows import dict_row

from app.config import get_settings
from app.crypto import decrypt_json, encrypt_json
from app.storage.models import serialize_storage_row


def _utcnow() -> datetime:
    return datetime.now(UTC)


def list_storage_providers() -> list[dict[str, Any]]:
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    id, name, provider, "isEnabled", "isDefault", status, "lastError",
                    "publicMeta", "usedBytes", "totalBytes", "objectCount",
                    "lastLatencyMs", "avgThroughputBps", "successCount", "failureCount",
                    "consecutiveFailures", "circuitOpenUntil", "isTelegramPremium",
                    "lastCheckedAt", "createdById", "createdAt", "updatedAt"
                FROM public."storageProvider"
                ORDER BY "createdAt" DESC
                """
            )
            rows = cur.fetchall()
    return [serialize_storage_row(row) for row in rows]


def get_storage_row(provider_id: str, include_secret: bool = False) -> dict[str, Any] | None:
    settings = get_settings()
    cols = (
        'id, name, provider, "isEnabled", "isDefault", status, "lastError", '
        '"encryptedConfig", "publicMeta", "usedBytes", "totalBytes", "objectCount", '
        '"lastLatencyMs", "avgThroughputBps", "successCount", "failureCount", '
        '"consecutiveFailures", "circuitOpenUntil", "isTelegramPremium", '
        '"lastCheckedAt", "createdById", "createdAt", "updatedAt"'
        if include_secret
        else 'id, name, provider, "isEnabled", "isDefault", status, "lastError", '
        '"publicMeta", "usedBytes", "totalBytes", "objectCount", '
        '"lastLatencyMs", "avgThroughputBps", "successCount", "failureCount", '
        '"consecutiveFailures", "circuitOpenUntil", "isTelegramPremium", '
        '"lastCheckedAt", "createdById", "createdAt", "updatedAt"'
    )
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f'SELECT {cols} FROM public."storageProvider" WHERE id = %s',
                (provider_id,),
            )
            row = cur.fetchone()
    return dict(row) if row else None


def get_storage_config(provider_id: str) -> tuple[dict[str, Any], dict[str, Any]] | None:
    row = get_storage_row(provider_id, include_secret=True)
    if not row:
        return None
    cfg = decrypt_json(row.get("encryptedConfig") or "")
    return row, cfg


def create_storage_provider(
    *,
    name: str,
    provider: str,
    config: dict[str, Any],
    public_meta: dict[str, Any],
    status: str = "pending",
    last_error: str | None = None,
    used_bytes: int | None = None,
    total_bytes: int | None = None,
    object_count: int | None = None,
    last_latency_ms: int | None = None,
    last_checked_at: datetime | None = None,
    is_default: bool = False,
    created_by_id: str | None = None,
    provider_id: str | None = None,
) -> dict[str, Any]:
    settings = get_settings()
    row_id = provider_id or f"stg_{uuid.uuid4().hex[:16]}"
    encrypted = encrypt_json(config)
    now = _utcnow()

    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            if is_default:
                cur.execute(
                    'UPDATE public."storageProvider" SET "isDefault" = false, "updatedAt" = %s WHERE "isDefault" = true',
                    (now,),
                )
            cur.execute(
                """
                INSERT INTO public."storageProvider" (
                    id, name, provider, "isEnabled", "isDefault", status, "lastError",
                    "encryptedConfig", "publicMeta", "usedBytes", "totalBytes",
                    "objectCount", "lastLatencyMs", "lastCheckedAt", "createdById",
                    "createdAt", "updatedAt"
                ) VALUES (
                    %s, %s, %s, true, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s
                )
                RETURNING
                    id, name, provider, "isEnabled", "isDefault", status, "lastError",
                    "publicMeta", "usedBytes", "totalBytes", "objectCount",
                    "lastLatencyMs", "avgThroughputBps", "successCount", "failureCount",
                    "consecutiveFailures", "circuitOpenUntil", "isTelegramPremium",
                    "lastCheckedAt", "createdById", "createdAt", "updatedAt"
                """,
                (
                    row_id,
                    name.strip(),
                    provider,
                    is_default,
                    status,
                    last_error,
                    encrypted,
                    json.dumps(public_meta),
                    used_bytes,
                    total_bytes,
                    object_count,
                    last_latency_ms,
                    last_checked_at,
                    created_by_id,
                    now,
                    now,
                ),
            )
            created = cur.fetchone()
        conn.commit()
    return serialize_storage_row(dict(created))  # type: ignore[arg-type]


def update_storage_provider(
    provider_id: str,
    *,
    name: str | None = None,
    is_enabled: bool | None = None,
    is_default: bool | None = None,
    status: str | None = None,
    last_error: str | None = None,
    clear_error: bool = False,
    config: dict[str, Any] | None = None,
    public_meta: dict[str, Any] | None = None,
    used_bytes: int | None = None,
    total_bytes: int | None = None,
    set_total_bytes: bool = False,
    object_count: int | None = None,
    last_latency_ms: int | None = None,
    last_checked_at: datetime | None = None,
    is_telegram_premium: bool | None = None,
) -> dict[str, Any] | None:
    settings = get_settings()
    now = _utcnow()
    updates: list[str] = ['"updatedAt" = %s']
    params: list[Any] = [now]

    if name is not None:
        updates.append("name = %s")
        params.append(name.strip())
    if is_enabled is not None:
        updates.append('"isEnabled" = %s')
        params.append(is_enabled)
    if is_default is not None:
        updates.append('"isDefault" = %s')
        params.append(is_default)
    if status is not None:
        updates.append("status = %s")
        params.append(status)
    if clear_error:
        updates.append('"lastError" = NULL')
    elif last_error is not None:
        updates.append('"lastError" = %s')
        params.append(last_error)
    if config is not None:
        updates.append('"encryptedConfig" = %s')
        params.append(encrypt_json(config))
    if public_meta is not None:
        updates.append('"publicMeta" = %s')
        params.append(json.dumps(public_meta))
    if used_bytes is not None:
        updates.append('"usedBytes" = %s')
        params.append(used_bytes)
    if set_total_bytes:
        updates.append('"totalBytes" = %s')
        params.append(total_bytes)
    if object_count is not None:
        updates.append('"objectCount" = %s')
        params.append(object_count)
    if last_latency_ms is not None:
        updates.append('"lastLatencyMs" = %s')
        params.append(last_latency_ms)
    if last_checked_at is not None:
        updates.append('"lastCheckedAt" = %s')
        params.append(last_checked_at)
    if is_telegram_premium is not None:
        updates.append('"isTelegramPremium" = %s')
        params.append(is_telegram_premium)

    params.append(provider_id)

    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            if is_default is True:
                cur.execute(
                    'UPDATE public."storageProvider" SET "isDefault" = false, "updatedAt" = %s WHERE "isDefault" = true AND id <> %s',
                    (now, provider_id),
                )
            cur.execute(
                f"""
                UPDATE public."storageProvider"
                SET {', '.join(updates)}
                WHERE id = %s
                RETURNING
                    id, name, provider, "isEnabled", "isDefault", status, "lastError",
                    "publicMeta", "usedBytes", "totalBytes", "objectCount",
                    "lastLatencyMs", "avgThroughputBps", "successCount", "failureCount",
                    "consecutiveFailures", "circuitOpenUntil", "isTelegramPremium",
                    "lastCheckedAt", "createdById", "createdAt", "updatedAt"
                """,
                params,
            )
            row = cur.fetchone()
        conn.commit()
    return serialize_storage_row(dict(row)) if row else None


def delete_storage_provider(provider_id: str) -> bool:
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                'DELETE FROM public."storageProvider" WHERE id = %s',
                (provider_id,),
            )
            deleted = cur.rowcount > 0
        conn.commit()
    return deleted


def compute_storage_summary(items: list[dict[str, Any]]) -> dict[str, Any]:
    total_count = len(items)
    connected_count = sum(1 for item in items if item["status"] == "connected" and item["isEnabled"])
    error_count = sum(1 for item in items if item["status"] == "error")
    used_bytes_sum = sum(int(item["usedBytes"]) for item in items if item.get("usedBytes") is not None)
    bounded_total_sum = sum(
        int(item["totalBytes"]) for item in items if item.get("totalBytes") is not None
    )
    has_unlimited = any(item.get("totalBytes") is None and item["status"] == "connected" for item in items)
    by_provider: dict[str, int] = {"s3": 0, "r2": 0, "gdrive": 0, "telegram": 0}
    for item in items:
        p = item.get("provider", "")
        by_provider[p] = by_provider.get(p, 0) + 1
    object_count_sum = sum(
        int(item["objectCount"]) for item in items if item.get("objectCount") is not None
    )

    return {
        "totalConnections": total_count,
        "connectedConnections": connected_count,
        "errorConnections": error_count,
        "usedBytes": str(used_bytes_sum),
        "knownCapacityBytes": str(bounded_total_sum) if bounded_total_sum > 0 else None,
        "hasUnlimited": has_unlimited,
        "objectCount": object_count_sum,
        "byProvider": by_provider,
    }
