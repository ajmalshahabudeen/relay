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
        "conversationId": row.get("conversationId"),
        "messageId": row.get("messageId"),
        "uploadId": row.get("uploadId"),
        "chunkSizeBytes": (
            int(row["chunkSizeBytes"]) if row.get("chunkSizeBytes") is not None else None
        ),
        "totalChunks": int(row["totalChunks"]) if row.get("totalChunks") is not None else None,
        "receivedChunks": (
            int(row["receivedChunks"]) if row.get("receivedChunks") is not None else None
        ),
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
    'id, "senderId", "recipientId", "conversationId", "messageId", "uploadId", '
    '"chunkSizeBytes", "totalChunks", "receivedChunks", "sizeBytes", "ciphertextSha256", '
    'status, "spoolPath", "spoolDeletedAt", "storageProviderId", "storageProviderName", '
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
    conversation_id: str | None = None,
    message_id: str | None = None,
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
                    id, "senderId", "recipientId", "conversationId", "messageId",
                    "sizeBytes", "ciphertextSha256", status, "spoolPath", attempts,
                    "receiptStatus", "lastRecipientActivityAt", "expiresAt", "createdAt", "updatedAt"
                ) VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, 'staged', %s, 0,
                    'pending', %s, %s, %s, %s
                )
                RETURNING {FILE_SELECT_COLS}
                """,
                (
                    fid,
                    sender_id,
                    recipient_id.strip(),
                    conversation_id,
                    message_id,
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


def create_chunked_upload(
    *,
    sender_id: str | None,
    recipient_id: str,
    total_size_bytes: int,
    chunk_size_bytes: int,
    total_chunks: int,
    expected_sha256: str = "",
    file_id: str | None = None,
    upload_id: str | None = None,
    conversation_id: str | None = None,
    message_id: str | None = None,
) -> dict[str, Any]:
    """Initialize a resumable chunked upload row in relayFile."""
    settings = get_settings()
    fid = file_id or f"fl_{uuid.uuid4().hex[:18]}"
    uid = upload_id or f"up_{uuid.uuid4().hex[:20]}"
    now = _utcnow()
    expires_at = now + timedelta(days=max(1, settings.file_inactivity_days))

    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                INSERT INTO public."relayFile" (
                    id, "senderId", "recipientId", "conversationId", "messageId",
                    "uploadId", "chunkSizeBytes", "totalChunks", "receivedChunks",
                    "sizeBytes", "ciphertextSha256", status, attempts, "receiptStatus",
                    "lastRecipientActivityAt", "expiresAt", "createdAt", "updatedAt"
                ) VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, 0,
                    %s, %s, 'uploading_chunks', 0, 'pending',
                    %s, %s, %s, %s
                )
                RETURNING {FILE_SELECT_COLS}
                """,
                (
                    fid,
                    sender_id,
                    recipient_id.strip(),
                    conversation_id,
                    message_id,
                    uid,
                    max(1, int(chunk_size_bytes)),
                    max(1, int(total_chunks)),
                    max(0, int(total_size_bytes)),
                    (expected_sha256 or "").strip().lower(),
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


def get_file_by_upload_id(upload_id: str) -> dict[str, Any] | None:
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f'SELECT {FILE_SELECT_COLS} FROM public."relayFile" WHERE "uploadId" = %s',
                (upload_id,),
            )
            row = cur.fetchone()
    return dict(row) if row else None


def record_upload_chunk(
    *,
    file_id: str,
    chunk_index: int,
    size_bytes: int,
    sha256: str,
    spool_path: str,
) -> dict[str, Any]:
    """Upsert one chunk row and atomically update receivedChunks on relayFile."""
    settings = get_settings()
    now = _utcnow()
    cid = f"chk_{uuid.uuid4().hex[:18]}"
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public."relayFileChunk" (
                    id, "fileId", "chunkIndex", "sizeBytes", sha256, "spoolPath", "createdAt"
                ) VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT ("fileId", "chunkIndex") DO UPDATE SET
                    "sizeBytes" = EXCLUDED."sizeBytes",
                    sha256 = EXCLUDED.sha256,
                    "spoolPath" = EXCLUDED."spoolPath"
                RETURNING id, "fileId", "chunkIndex", "sizeBytes", sha256, "spoolPath", "createdAt"
                """,
                (cid, file_id, int(chunk_index), int(size_bytes), sha256.lower(), spool_path, now),
            )
            chunk_row = cur.fetchone()
            cur.execute(
                'SELECT COUNT(*) AS cnt FROM public."relayFileChunk" WHERE "fileId" = %s',
                (file_id,),
            )
            count_row = cur.fetchone()
            received_chunks = int(count_row["cnt"]) if count_row else 0
            cur.execute(
                'UPDATE public."relayFile" SET "receivedChunks" = %s, "updatedAt" = %s WHERE id = %s',
                (received_chunks, now, file_id),
            )
        conn.commit()
    return {
        "id": chunk_row["id"],  # type: ignore[index]
        "fileId": chunk_row["fileId"],  # type: ignore[index]
        "chunkIndex": int(chunk_row["chunkIndex"]),  # type: ignore[index]
        "sizeBytes": str(int(chunk_row["sizeBytes"])),  # type: ignore[index]
        "sha256": chunk_row["sha256"],  # type: ignore[index]
        "spoolPath": chunk_row["spoolPath"],  # type: ignore[index]
        "receivedChunks": received_chunks,
    }


def list_upload_chunks(file_id: str) -> list[dict[str, Any]]:
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, "fileId", "chunkIndex", "sizeBytes", sha256, "spoolPath", "createdAt"
                FROM public."relayFileChunk"
                WHERE "fileId" = %s
                ORDER BY "chunkIndex" ASC
                """,
                (file_id,),
            )
            rows = cur.fetchall()
    return [
        {
            "id": r["id"],
            "fileId": r["fileId"],
            "chunkIndex": int(r["chunkIndex"]),
            "sizeBytes": int(r["sizeBytes"]),
            "sha256": r["sha256"],
            "spoolPath": r["spoolPath"],
            "createdAt": _iso(r["createdAt"]),
        }
        for r in rows
    ]


def finalize_chunked_upload(
    *,
    file_id: str,
    spool_path: str,
    size_bytes: int,
    ciphertext_sha256: str,
) -> dict[str, Any] | None:
    """Promote an assembled chunked upload to status='staged' and remove chunk records."""
    settings = get_settings()
    now = _utcnow()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                'DELETE FROM public."relayFileChunk" WHERE "fileId" = %s',
                (file_id,),
            )
            cur.execute(
                f"""
                UPDATE public."relayFile"
                SET
                    status = 'staged',
                    "spoolPath" = %s,
                    "sizeBytes" = %s,
                    "ciphertextSha256" = %s,
                    "lastError" = NULL,
                    "updatedAt" = %s
                WHERE id = %s
                RETURNING {FILE_SELECT_COLS}
                """,
                (spool_path, int(size_bytes), ciphertext_sha256.lower(), now, file_id),
            )
            row = cur.fetchone()
        conn.commit()
    return serialize_relay_file(dict(row)) if row else None


def abort_chunked_upload(upload_id_or_file_id: str) -> dict[str, Any] | None:
    """Mark an in-progress chunked upload aborted and remove chunk tracking rows."""
    settings = get_settings()
    now = _utcnow()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT {FILE_SELECT_COLS} FROM public."relayFile"
                WHERE id = %s OR "uploadId" = %s
                LIMIT 1
                """,
                (upload_id_or_file_id, upload_id_or_file_id),
            )
            existing = cur.fetchone()
            if not existing:
                return None
            fid = existing["id"]
            cur.execute('DELETE FROM public."relayFileChunk" WHERE "fileId" = %s', (fid,))
            cur.execute(
                f"""
                UPDATE public."relayFile"
                SET
                    status = 'aborted',
                    "spoolPath" = NULL,
                    "spoolDeletedAt" = %s,
                    "deleteReason" = COALESCE("deleteReason", 'upload_aborted'),
                    "updatedAt" = %s
                WHERE id = %s
                RETURNING {FILE_SELECT_COLS}
                """,
                (now, now, fid),
            )
            row = cur.fetchone()
        conn.commit()
    return serialize_relay_file(dict(row)) if row else None


def list_expired_chunked_uploads(limit: int = 100) -> list[dict[str, Any]]:
    settings = get_settings()
    cutoff = _utcnow() - timedelta(hours=max(1, settings.media_upload_ttl_hours))
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT {FILE_SELECT_COLS} FROM public."relayFile"
                WHERE status = 'uploading_chunks' AND "updatedAt" <= %s
                ORDER BY "updatedAt" ASC
                LIMIT %s
                """,
                (cutoff, max(1, min(limit, 500))),
            )
            rows = cur.fetchall()
    return [dict(r) for r in rows]


def add_file_recipients(
    file_id: str,
    recipient_ids: list[str],
    device_id: str = "",
) -> int:
    """Register one or more authorized recipients/devices for a group or multi-device file."""
    cleaned = sorted({uid.strip() for uid in recipient_ids if uid and uid.strip()})
    if not cleaned:
        return 0
    settings = get_settings()
    inserted = 0
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            for uid in cleaned:
                rid = f"frc_{uuid.uuid4().hex[:18]}"
                cur.execute(
                    """
                    INSERT INTO public."relayFileRecipient" (
                        id, "fileId", "recipientId", "deviceId", "receiptStatus"
                    ) VALUES (%s, %s, %s, %s, 'pending')
                    ON CONFLICT ("fileId", "recipientId", "deviceId") DO NOTHING
                    """,
                    (rid, file_id, uid, device_id or ""),
                )
                inserted += max(0, cur.rowcount or 0)
        conn.commit()
    return inserted


def ack_file_recipient(
    file_id: str,
    recipient_id: str,
    device_id: str = "",
) -> dict[str, Any]:
    """Record a recipient/device confirmation and report whether all recipients have ACKed."""
    settings = get_settings()
    now = _utcnow()
    rid = f"frc_{uuid.uuid4().hex[:18]}"
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public."relayFileRecipient" (
                    id, "fileId", "recipientId", "deviceId", "receiptStatus", "ackedAt"
                ) VALUES (%s, %s, %s, %s, 'confirmed', %s)
                ON CONFLICT ("fileId", "recipientId", "deviceId") DO UPDATE SET
                    "receiptStatus" = 'confirmed',
                    "ackedAt" = COALESCE(public."relayFileRecipient"."ackedAt", EXCLUDED."ackedAt")
                """,
                (rid, file_id, recipient_id, device_id or "", now),
            )
            cur.execute(
                """
                SELECT
                    COUNT(*) AS total_cnt,
                    COUNT(*) FILTER (WHERE "receiptStatus" <> 'confirmed') AS pending_cnt
                FROM public."relayFileRecipient"
                WHERE "fileId" = %s
                """,
                (file_id,),
            )
            stats = cur.fetchone() or {"total_cnt": 0, "pending_cnt": 0}
        conn.commit()
    total_cnt = int(stats["total_cnt"] or 0)
    pending_cnt = int(stats["pending_cnt"] or 0)
    return {
        "ok": True,
        "totalRecipients": total_cnt,
        "remainingCount": pending_cnt,
        "allAcked": total_cnt > 0 and pending_cnt == 0,
    }


def are_all_recipients_acked(file_id: str) -> bool:
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    COUNT(*) AS total_cnt,
                    COUNT(*) FILTER (WHERE "receiptStatus" <> 'confirmed') AS pending_cnt
                FROM public."relayFileRecipient"
                WHERE "fileId" = %s
                """,
                (file_id,),
            )
            stats = cur.fetchone() or {"total_cnt": 0, "pending_cnt": 0}
    total_cnt = int(stats["total_cnt"] or 0)
    pending_cnt = int(stats["pending_cnt"] or 0)
    return total_cnt > 0 and pending_cnt == 0


def is_user_authorized_for_file(file_id: str, user_id: str) -> bool:
    """Return True if user is sender, primary recipient, explicit recipient, or conversation member."""
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT 1
                FROM public."relayFile" f
                WHERE f.id = %s
                  AND (
                    f."senderId" = %s
                    OR f."recipientId" = %s
                    OR EXISTS (
                      SELECT 1 FROM public."relayFileRecipient" r
                      WHERE r."fileId" = f.id AND r."recipientId" = %s
                    )
                    OR (
                      f."conversationId" IS NOT NULL
                      AND EXISTS (
                        SELECT 1 FROM public."conversationMember" m
                        WHERE m."conversationId" = f."conversationId" AND m."userId" = %s
                      )
                    )
                  )
                LIMIT 1
                """,
                (file_id, user_id, user_id, user_id, user_id),
            )
            return cur.fetchone() is not None


def get_user_active_storage_bytes(user_id: str) -> int:
    """Total active/staged/stored bytes attributed to a sender for per-user quota checks."""
    settings = get_settings()
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT COALESCE(SUM("sizeBytes"), 0) AS total_bytes
                FROM public."relayFile"
                WHERE "senderId" = %s
                  AND status IN ('uploading_chunks', 'staged', 'uploading', 'stored', 'failed')
                """,
                (user_id,),
            )
            row = cur.fetchone() or {}
    return int(row.get("total_bytes") or 0)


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
    conversation_id: str | None = None,
    message_id: str | None = None,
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
    if conversation_id is not None:
        updates.append('"conversationId" = %s')
        params.append(conversation_id)
    if message_id is not None:
        updates.append('"messageId" = %s')
        params.append(message_id)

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
                WHERE (
                  "recipientId" = %s
                  OR EXISTS (
                    SELECT 1 FROM public."relayFileRecipient" r
                    WHERE r."fileId" = public."relayFile".id AND r."recipientId" = %s
                  )
                )
                  AND status IN ('uploading_chunks', 'staged', 'uploading', 'stored')
                """,
                (now, new_expiry, now, recipient_id, recipient_id),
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
    """Return spool paths for active files and recent failed files (expired failures can be reaped)."""
    settings = get_settings()
    failed_cutoff = _utcnow() - timedelta(seconds=max(300, settings.failed_spool_retention_seconds))
    paths: set[str] = set()
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT "spoolPath" FROM public."relayFile"
                WHERE "spoolPath" IS NOT NULL
                  AND (
                    status IN ('uploading_chunks', 'staged', 'uploading')
                    OR (status = 'failed' AND "updatedAt" > %s)
                  )
                """,
                (failed_cutoff,),
            )
            for row in cur.fetchall():
                if row and row[0]:
                    paths.add(str(row[0]))

            cur.execute(
                """
                SELECT c."spoolPath"
                FROM public."relayFileChunk" c
                INNER JOIN public."relayFile" f ON f.id = c."fileId"
                WHERE f.status = 'uploading_chunks'
                """
            )
            for row in cur.fetchall():
                if row and row[0]:
                    paths.add(str(row[0]))
    return paths


def list_stale_staged_files(older_than_seconds: int = 120, limit: int = 50) -> list[dict[str, Any]]:
    """Find staged files stranded after API/worker restart so health-monitor can re-dispatch them."""
    settings = get_settings()
    cutoff = _utcnow() - timedelta(seconds=max(30, older_than_seconds))
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT {FILE_SELECT_COLS} FROM public."relayFile"
                WHERE status = 'staged'
                  AND "spoolPath" IS NOT NULL
                  AND "updatedAt" <= %s
                ORDER BY "updatedAt" ASC
                LIMIT %s
                """,
                (cutoff, max(1, min(limit, 200))),
            )
            rows = cur.fetchall()
    return [dict(r) for r in rows]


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
                    COUNT(*) FILTER (WHERE status IN ('uploading_chunks', 'staged', 'uploading')) AS staged_count,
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


# ---------------------------------------------------------------------------
# Periodic DB Hygiene Helpers (disappearing messages & call signaling cleanup)
# ---------------------------------------------------------------------------


def purge_expired_disappearing_messages(limit: int = 500) -> int:
    """Tombstone disappearing messages whose expiresAt has passed (best-effort server purge)."""
    settings = get_settings()
    now = _utcnow()
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                WITH expired AS (
                    SELECT id FROM public."message"
                    WHERE "expiresAt" IS NOT NULL
                      AND "expiresAt" <= %s
                      AND "deletedForEveryoneAt" IS NULL
                    ORDER BY "expiresAt" ASC
                    LIMIT %s
                )
                UPDATE public."message" m
                SET
                    body = '',
                    "attachmentJson" = NULL,
                    "pollJson" = NULL,
                    pinned = false,
                    "deletedForEveryoneAt" = %s
                FROM expired
                WHERE m.id = expired.id
                """,
                (now, max(1, min(limit, 2000)), now),
            )
            purged = max(0, cur.rowcount or 0)
        conn.commit()
    return purged


def cleanup_expired_call_signals(limit: int = 1000) -> int:
    """Delete expired transient call signaling / ICE candidate queue rows."""
    settings = get_settings()
    now = _utcnow()
    with psycopg.connect(settings.psycopg_database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                DELETE FROM public."callSignalQueue"
                WHERE id IN (
                    SELECT id FROM public."callSignalQueue"
                    WHERE "expiresAt" <= %s
                    ORDER BY "expiresAt" ASC
                    LIMIT %s
                )
                """,
                (now, max(1, min(limit, 5000))),
            )
            removed = max(0, cur.rowcount or 0)
        conn.commit()
    return removed


def expire_stuck_ringing_calls(limit: int = 200) -> list[dict[str, Any]]:
    """Transition calls stuck in 'created'/'ringing' past timeout to 'missed'."""
    settings = get_settings()
    now = _utcnow()
    fallback_cutoff = now - timedelta(seconds=max(15, settings.call_ring_timeout_seconds))
    with psycopg.connect(settings.psycopg_database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                WITH stuck AS (
                    SELECT id FROM public."callRecord"
                    WHERE status IN ('created', 'ringing')
                      AND (
                        ("ringExpiresAt" IS NOT NULL AND "ringExpiresAt" <= %s)
                        OR ("ringExpiresAt" IS NULL AND "startedAt" <= %s)
                      )
                    ORDER BY "startedAt" ASC
                    LIMIT %s
                )
                UPDATE public."callRecord" c
                SET
                    status = 'missed',
                    "endedAt" = %s,
                    "endReason" = 'timeout',
                    "stateVersion" = c."stateVersion" + 1
                FROM stuck
                WHERE c.id = stuck.id
                RETURNING c.id, c."callerId", c."calleeId", c."conversationId", c.kind, c.status, c."stateVersion"
                """,
                (now, fallback_cutoff, max(1, min(limit, 500)), now),
            )
            rows = cur.fetchall()
        conn.commit()
    return [dict(r) for r in rows]
