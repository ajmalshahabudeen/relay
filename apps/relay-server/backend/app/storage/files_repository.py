import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
from psycopg.rows import dict_row

from app.config import get_settings


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        if val.tzinfo is None:
            return val.replace(tzinfo=UTC).isoformat()
        return val.isoformat()
    return str(val)


def serialize_relay_file(row: dict[str, Any]) -> dict[str, Any]:
    raw_meta = row.get("remoteMeta")
    remote_meta: dict[str, Any] = {}
    if isinstance(raw_meta, str) and raw_meta.strip():
        try:
            parsed = json.loads(raw_meta)
            if isinstance(parsed, dict):
                remote_meta = parsed
        except Exception:
            remote_meta = {}
    elif isinstance(raw_meta, dict):
        remote_meta = raw_meta

    return {
        "id": row["id"],
        "senderId": row.get("senderId"),
        "recipientId": row["recipientId"],
        "sizeBytes": str(int(row["sizeBytes"])),
        "ciphertextSha256": row["ciphertextSha256"],
        "status": row["status"],
        "spoolCleared": row.get("spoolPath") is None,
        "spoolDeletedAt": _iso(row.get("spoolDeletedAt")),
        "storageProviderId": row.get("storageProviderId"),
        "storageProviderName": row.get("storageProviderName"),
        "storageProviderKind": row.get("storageProviderKind"),
        "remoteKey": row.get("remoteKey"),
        "remoteMeta": remote_meta,
        "routingScore": float(row["routingScore"]) if row.get("routingScore") is not None else None,
        "uploadDurationMs": (
            int(row["uploadDurationMs"]) if row.get("uploadDurationMs") is not None else None
        ),
        "uploadThroughputBps": (
            str(int(row["uploadThroughputBps"]))
            if row.get("uploadThroughputBps") is not None
            else None
        ),
        "attempts": int(row.get("attempts") or 0),
        "lastError": row.get("lastError"),
        "receiptStatus": row.get("receiptStatus", "pending"),
        "receivedAt": _iso(row.get("receivedAt")),
        "lastRecipientActivityAt": _iso(row.get("lastRecipientActivityAt")),
        "expiresAt": _iso(row.get("expiresAt")),
        "deleteReason": row.get("deleteReason"),
        "deletedAt": _iso(row.get("deletedAt")),
        "createdAt": _iso(row.get("createdAt")),
        "updatedAt": _iso(row.get("updatedAt")),
    }


FILE_SELECT_COLS = (
    'id, "senderId", "recipientId", "sizeBytes", "ciphertextSha256", status, '
    '"spoolPath", "spoolDeletedAt", "storageProviderId", "storageProviderName", '
    '"storageProviderKind", "remoteKey", "remoteMeta", "routingScore", '
    '"uploadDurationMs", "uploadThroughputBps", attempts, "lastError", '
    '"receiptStatus", "receivedAt", "lastRecipientActivityAt", "expiresAt", '
    '"deleteReason", "deletedAt", "createdAt", "updatedAt"'
)


def create_staged_file(
    *,
    file_id: str | None = None,
    sender_id: str | None,
    recipient_id: str,
    size_bytes: int,
    ciphertext_sha256: str,
    spool_path: str,
) -> dict[str, Any]:
    settings = get_settings()
    fid = file_id or f"fl_{uuid.uuid4().hex[:18]}"
    now = _utcnow()
    expires_at = now + timedelta(days=max(1, settings.file_inactivity_days))

    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                INSERT INTO public."relayFile" (
                    id, "senderId", "recipientId", "sizeBytes", "ciphertextSha256",
                    status, "spoolPath", attempts, "receiptStatus",
                    "lastRecipientActivityAt", "expiresAt", "createdAt", "updatedAt"
                ) VALUES (
                    %s, %s, %s, %s, %s,
                    'staged', %s, 0, 'pending',
                    %s, %s, %s, %s
                )
                RETURNING {FILE_SELECT_COLS}
                """,
                (
                    fid,
                    sender_id,
                    recipient_id.strip(),
                    size_bytes,
                    ciphertext_sha256,
                    spool_path,
                    now,
                    expires_at,
                    now,
                    now,
                ),
            )
            row = cur.fetchone()
        conn.commit()
    return serialize_relay_file(dict(row))  # type: ignore[arg-type]


def get_relay_file_row(file_id: str) -> dict[str, Any] | None:
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f'SELECT {FILE_SELECT_COLS} FROM public."relayFile" WHERE id = %s',
                (file_id,),
            )
            row = cur.fetchone()
    return dict(row) if row else None


def update_relay_file(
    file_id: str,
    *,
    status: str | None = None,
    spool_path: str | None = None,
    clear_spool: bool = False,
    storage_provider_id: str | None = None,
    storage_provider_name: str | None = None,
    storage_provider_kind: str | None = None,
    remote_key: str | None = None,
    remote_meta: dict[str, Any] | None = None,
    routing_score: float | None = None,
    upload_duration_ms: int | None = None,
    upload_throughput_bps: int | None = None,
    increment_attempts: bool = False,
    last_error: str | None = None,
    clear_error: bool = False,
    receipt_status: str | None = None,
    received_at: datetime | None = None,
    delete_reason: str | None = None,
    deleted_at: datetime | None = None,
) -> dict[str, Any] | None:
    settings = get_settings()
    now = _utcnow()
    updates = ['"updatedAt" = %s']
    params: list[Any] = [now]

    if status is not None:
        updates.append("status = %s")
        params.append(status)
    if clear_spool:
        updates.append('"spoolPath" = NULL')
        updates.append('"spoolDeletedAt" = %s')
        params.append(now)
    elif spool_path is not None:
        updates.append('"spoolPath" = %s')
        params.append(spool_path)
    if storage_provider_id is not None:
        updates.append('"storageProviderId" = %s')
        params.append(storage_provider_id)
    if storage_provider_name is not None:
        updates.append('"storageProviderName" = %s')
        params.append(storage_provider_name)
    if storage_provider_kind is not None:
        updates.append('"storageProviderKind" = %s')
        params.append(storage_provider_kind)
    if remote_key is not None:
        updates.append('"remoteKey" = %s')
        params.append(remote_key)
    if remote_meta is not None:
        updates.append('"remoteMeta" = %s')
        params.append(json.dumps(remote_meta))
    if routing_score is not None:
        updates.append('"routingScore" = %s')
        params.append(routing_score)
    if upload_duration_ms is not None:
        updates.append('"uploadDurationMs" = %s')
        params.append(upload_duration_ms)
    if upload_throughput_bps is not None:
        updates.append('"uploadThroughputBps" = %s')
        params.append(upload_throughput_bps)
    if increment_attempts:
        updates.append("attempts = attempts + 1")
    if clear_error:
        updates.append('"lastError" = NULL')
    elif last_error is not None:
        updates.append('"lastError" = %s')
        params.append(last_error[:500])
    if receipt_status is not None:
        updates.append('"receiptStatus" = %s')
        params.append(receipt_status)
    if received_at is not None:
        updates.append('"receivedAt" = %s')
        params.append(received_at)
    if delete_reason is not None:
        updates.append('"deleteReason" = %s')
        params.append(delete_reason)
    if deleted_at is not None:
        updates.append('"deletedAt" = %s')
        params.append(deleted_at)

    params.append(file_id)

    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f'UPDATE public."relayFile" SET {", ".join(updates)} WHERE id = %s RETURNING {FILE_SELECT_COLS}',
                params,
            )
            row = cur.fetchone()
        conn.commit()
    return serialize_relay_file(dict(row)) if row else None


def touch_recipient_activity(recipient_id: str) -> int:
    """Reset the 60-day inactivity clock whenever a receiver accepts or fetches data."""
    settings = get_settings()
    now = _utcnow()
    new_expiry = now + timedelta(days=max(1, settings.file_inactivity_days))
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public."relayFile"
                SET "lastRecipientActivityAt" = %s, "expiresAt" = %s, "updatedAt" = %s
                WHERE "recipientId" = %s AND status IN ('staged', 'uploading', 'stored')
                """,
                (now, new_expiry, now, recipient_id),
            )
            updated = cur.rowcount
        conn.commit()
    return updated


def list_recent_files(limit: int = 40) -> list[dict[str, Any]]:
    settings = get_settings()
    safe_limit = max(1, min(limit, 200))
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f'SELECT {FILE_SELECT_COLS} FROM public."relayFile" ORDER BY "createdAt" DESC LIMIT %s',
                (safe_limit,),
            )
            rows = cur.fetchall()
    return [serialize_relay_file(dict(row)) for row in rows]


def list_active_spool_paths() -> set[str]:
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT "spoolPath" FROM public."relayFile"
                WHERE "spoolPath" IS NOT NULL AND status IN ('staged', 'uploading', 'failed')
                """
            )
            rows = cur.fetchall()
    return {str(r[0]) for r in rows if r and r[0]}


def list_expired_cloud_files(limit: int = 100) -> list[dict[str, Any]]:
    settings = get_settings()
    now = _utcnow()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT {FILE_SELECT_COLS} FROM public."relayFile"
                WHERE status = 'stored' AND "expiresAt" <= %s
                ORDER BY "expiresAt" ASC
                LIMIT %s
                """,
                (now, max(1, min(limit, 500))),
            )
            rows = cur.fetchall()
    return [dict(r) for r in rows]


def get_files_summary() -> dict[str, Any]:
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    COUNT(*) FILTER (WHERE status IN ('staged', 'uploading')) AS staged_count,
                    COUNT(*) FILTER (WHERE status = 'stored') AS stored_count,
                    COALESCE(SUM("sizeBytes") FILTER (WHERE status = 'stored'), 0) AS stored_bytes,
                    COUNT(*) FILTER (WHERE status = 'failed') AS failed_count,
                    COUNT(*) FILTER (WHERE status = 'deleted' AND "deleteReason" = 'receiver_confirmed') AS deleted_received_count,
                    COUNT(*) FILTER (WHERE status = 'deleted' AND "deleteReason" = 'inactivity_60d') AS deleted_expired_count
                FROM public."relayFile"
                """
            )
            row = cur.fetchone() or {}
    return {
        "stagedCount": int(row.get("staged_count") or 0),
        "storedCount": int(row.get("stored_count") or 0),
        "storedBytes": str(int(row.get("stored_bytes") or 0)),
        "failedCount": int(row.get("failed_count") or 0),
        "deletedReceivedCount": int(row.get("deleted_received_count") or 0),
        "deletedExpiredCount": int(row.get("deleted_expired_count") or 0),
        "inactivityDays": settings.file_inactivity_days,
    }


def record_storage_upload_success(
    provider_id: str,
    *,
    size_bytes: int,
    duration_ms: int,
    throughput_bps: int,
) -> None:
    settings = get_settings()
    now = _utcnow()
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public."storageProvider"
                SET
                    "avgThroughputBps" = CASE
                        WHEN "avgThroughputBps" IS NULL THEN %s
                        ELSE ROUND(("avgThroughputBps" * 0.65) + (%s * 0.35))::bigint
                    END,
                    "usedBytes" = COALESCE("usedBytes", 0) + %s,
                    "objectCount" = COALESCE("objectCount", 0) + 1,
                    "lastLatencyMs" = COALESCE(%s, "lastLatencyMs"),
                    "successCount" = "successCount" + 1,
                    "consecutiveFailures" = 0,
                    "circuitOpenUntil" = NULL,
                    "lastCheckedAt" = %s,
                    "lastError" = NULL,
                    "updatedAt" = %s
                WHERE id = %s
                """,
                (
                    throughput_bps,
                    throughput_bps,
                    max(0, size_bytes),
                    min(duration_ms, 60000),
                    now,
                    now,
                    provider_id,
                ),
            )
        conn.commit()


def record_storage_delete_success(provider_id: str, *, size_bytes: int) -> None:
    settings = get_settings()
    now = _utcnow()
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public."storageProvider"
                SET
                    "usedBytes" = GREATEST(0, COALESCE("usedBytes", 0) - %s),
                    "objectCount" = GREATEST(0, COALESCE("objectCount", 0) - 1),
                    "updatedAt" = %s
                WHERE id = %s
                """,
                (max(0, size_bytes), now, provider_id),
            )
        conn.commit()


def record_storage_upload_failure(provider_id: str, error: str) -> None:
    settings = get_settings()
    now = _utcnow()
    cooldown = now + timedelta(seconds=settings.storage_circuit_cooldown_seconds)
    threshold = max(1, settings.storage_circuit_failure_threshold)
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public."storageProvider"
                SET
                    "failureCount" = "failureCount" + 1,
                    "consecutiveFailures" = "consecutiveFailures" + 1,
                    "circuitOpenUntil" = CASE
                        WHEN "consecutiveFailures" + 1 >= %s THEN %s
                        ELSE "circuitOpenUntil"
                    END,
                    "lastError" = %s,
                    "updatedAt" = %s
                WHERE id = %s
                """,
                (threshold, cooldown, error[:500], now, provider_id),
            )
        conn.commit()
