import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import psycopg
from fastapi import (
    BackgroundTasks,
    Depends,
    FastAPI,
    Header,
    HTTPException,
    Query,
    Request,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.broker import create_redis_client, get_job_state, save_job_state
from app.config import get_settings
from app.crypto import mask_identifier
from app.push import (
    dispatch_push_notification,
    get_push_capabilities,
    get_push_stats,
    validate_push_endpoint,
)
from app.realtime import realtime_hub
from app.recovery import (
    backup_postgres,
    backup_redis,
    check_postgres_health,
    check_redis_health,
    list_backups,
    load_monitor_status,
    recovery_lock,
    repair_postgres_soft,
    repair_redis_soft,
    restore_postgres_from_backup,
    restore_redis_from_backup,
)
from app.storage import (
    abort_chunked_upload,
    ack_file_recipient,
    add_file_recipients,
    cleanup_upload_chunks,
    complete_chunked_upload,
    create_staged_file,
    delete_spool_file,
    finalize_chunked_upload,
    get_file_by_upload_id,
    get_files_summary,
    get_relay_file_row,
    get_spool_stats,
    get_user_active_storage_bytes,
    init_chunked_upload,
    is_user_authorized_for_file,
    list_recent_files,
    list_upload_chunks,
    make_temp_download_path,
    record_upload_chunk,
    stage_stream_to_spool,
    stage_upload_chunk,
    sweep_expired_and_orphans,
    touch_recipient_activity,
    update_relay_file,
)
from app.storage.models import (
    GDriveStorageCreateRequest,
    MediaAckRequest,
    R2StorageCreateRequest,
    S3StorageCreateRequest,
    StorageUpdateRequest,
    TelegramCreateChannelRequest,
    TelegramSelectTargetRequest,
    TelegramStartLoginRequest,
    TelegramVerifyCodeRequest,
    TelegramVerifyPasswordRequest,
)
from app.storage.providers import (
    download_blob_from_provider,
    list_bucket_objects,
    probe_gdrive_storage,
    probe_r2_storage,
    probe_s3_storage,
    probe_telegram_storage,
    tg_create_storage_channel,
    tg_list_dialogs,
    tg_logout_session,
    tg_start_login,
    tg_verify_code,
    tg_verify_password,
)
from app.storage.repository import (
    compute_storage_summary,
    create_storage_provider,
    delete_storage_provider,
    get_storage_config,
    get_storage_row,
    list_storage_providers,
    update_storage_provider,
)
from app.storage.router import get_inflight_map, get_routing_snapshot, score_candidates
from app.tasks import (
    backup_database_task,
    backup_redis_task,
    delete_cloud_file_task,
    ping_task,
    send_push_notification_task,
    upload_staged_file_task,
)

settings = get_settings()
logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("relay.api")

STARTED_AT = time.monotonic()


def require_ops_token(x_ops_token: str | None = Header(default=None, alias="X-Ops-Token")) -> None:
    expected = settings.ops_api_token.strip()
    if not expected:
        raise HTTPException(
            status_code=403,
            detail="OPS_API_TOKEN is not configured on the server.",
        )
    if not x_ops_token or not hmac.compare_digest(x_ops_token, expected):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Ops-Token header.")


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


def _extract_client_address(websocket: WebSocket) -> str:
    forwarded = websocket.headers.get("x-forwarded-for", "").strip()
    if forwarded:
        return forwarded.split(",")[0].strip()
    real_ip = websocket.headers.get("x-real-ip", "").strip()
    if real_ip:
        return real_ip
    if websocket.client:
        return f"{websocket.client.host}:{websocket.client.port}"
    return "unknown"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    logger.info(
        "Starting %s v%s (environment=%s, port=%s)",
        settings.app_name,
        settings.app_version,
        settings.environment,
        settings.api_port,
    )
    await realtime_hub.start()
    yield
    await realtime_hub.stop()
    logger.info("Shutting down %s", settings.app_name)


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_origin_regex=(
        r"^(https?://(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|"
        r"192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|"
        r"100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|"
        r"[a-zA-Z0-9-]+\.local)|https://([a-zA-Z0-9-]+\.)*ts\.net)(:\d{1,5})?$"
    ),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "X-Relay-Ciphertext-Sha256",
        "X-Relay-File-Id",
        "X-Relay-Upload-Id",
        "X-Relay-Upload-Offset",
        "Content-Length",
        "Content-Disposition",
        "Accept-Ranges",
        "Content-Range",
    ],
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled exception: %s", exc)
    detail = str(exc) if settings.environment.lower() == "development" else "Internal server error"
    return JSONResponse(status_code=500, content={"error": detail})


class PingJobRequest(BaseModel):
    message: str = Field(default="ping", max_length=256)
    metadata: dict[str, Any] = Field(default_factory=dict)


class BackupRunRequest(BaseModel):
    target: Literal["all", "postgres", "redis"] = "all"
    async_mode: bool = False


class RepairRequest(BaseModel):
    target: Literal["all", "postgres", "redis"] = "all"
    action: Literal["repair", "restore"] = "repair"
    backup_file: str | None = Field(default=None, max_length=256)
    confirm: bool = False


class WsTicketRequest(BaseModel):
    userId: str = Field(min_length=1, max_length=128)
    email: str = Field(default="", max_length=256)
    name: str = Field(default="User", max_length=256)
    role: str = Field(default="user", max_length=64)
    sessionId: str | None = Field(default=None, max_length=128)
    deviceId: str | None = Field(default=None, max_length=128)
    deviceKey: str | None = Field(default=None, max_length=128)


class InternalEventRequest(BaseModel):
    type: str = Field(min_length=1, max_length=128)
    data: dict[str, Any] = Field(default_factory=dict)
    targetUserIds: list[str] | None = None
    adminOnly: bool = False


class TurnCredentialsRequest(BaseModel):
    userId: str = Field(min_length=1, max_length=128)
    deviceId: str = Field(default="default", min_length=1, max_length=128)
    ttlSeconds: int | None = Field(default=None, ge=60, le=86400)


class CallSignalRequest(BaseModel):
    callId: str = Field(min_length=1, max_length=128)
    fromUserId: str = Field(min_length=1, max_length=128)
    fromName: str = Field(default="", max_length=256)
    fromDeviceId: str | None = Field(default=None, max_length=128)
    targetUserId: str | None = Field(default=None, max_length=128)
    conversationId: str | None = Field(default=None, max_length=128)
    kind: Literal["voice", "video"] = "voice"
    signal: Literal[
        "invite",
        "ringing",
        "accept",
        "decline",
        "busy",
        "hangup",
        "cancel",
        "offer",
        "answer",
        "ice",
        "ice_restart",
    ]
    payload: dict[str, Any] = Field(default_factory=dict)


class CallStateUpdateRequest(BaseModel):
    actorUserId: str = Field(min_length=1, max_length=128)
    actorDeviceId: str | None = Field(default=None, max_length=128)
    status: Literal[
        "created",
        "ringing",
        "connecting",
        "active",
        "ended",
        "declined",
        "busy",
        "missed",
        "failed",
    ]
    endReason: str | None = Field(default=None, max_length=128)
    durationSec: int | None = Field(default=None, ge=0, le=86400)


class MediaTicketRequest(BaseModel):
    userId: str = Field(min_length=1, max_length=128)
    action: Literal["upload", "download"]
    fileId: str | None = Field(default=None, max_length=128)
    uploadId: str | None = Field(default=None, max_length=128)
    conversationId: str | None = Field(default=None, max_length=128)
    recipientIds: list[str] = Field(default_factory=list, max_length=500)
    sessionId: str | None = Field(default=None, max_length=128)
    deviceId: str | None = Field(default=None, max_length=128)
    maxBytes: int | None = Field(default=None, ge=1)
    ttlSeconds: int | None = Field(default=None, ge=30, le=3600)


class ChunkedUploadInitRequest(BaseModel):
    recipientId: str | None = Field(default=None, max_length=128)
    recipientIds: list[str] = Field(default_factory=list, max_length=500)
    conversationId: str | None = Field(default=None, max_length=128)
    sizeBytes: int = Field(gt=0)
    chunkSizeBytes: int | None = Field(default=None, ge=65536, le=16 * 1024 * 1024)
    expectedSha256: str | None = Field(default=None, max_length=128)


class ChunkedUploadCompleteRequest(BaseModel):
    expectedSha256: str | None = Field(default=None, max_length=128)


class PushDispatchRequest(BaseModel):
    kind: Literal["message", "call", "call_ended", "callEnded", "system", "test"] = "message"
    notificationId: str | None = Field(default=None, max_length=128)
    senderId: str | None = Field(default=None, max_length=128)
    conversationId: str | None = Field(default=None, max_length=128)
    messageId: str | None = Field(default=None, max_length=128)
    callId: str | None = Field(default=None, max_length=128)
    targetUserIds: list[str] = Field(default_factory=list, max_length=500)
    title: str = Field(default="Relay", max_length=120)
    body: str = Field(default="", max_length=240)
    hidePreview: bool = False
    expiresAt: str | None = Field(default=None, max_length=64)
    ttlSeconds: int | None = Field(default=None, ge=10, le=86400)
    ignoreMute: bool = False
    syncMode: bool = False


class PushValidateEndpointRequest(BaseModel):
    endpoint: str = Field(min_length=1, max_length=1024)


class PushTestRequest(BaseModel):
    userId: str = Field(min_length=1, max_length=128)
    title: str = Field(default="Relay", max_length=120)
    body: str = Field(default="Test notification delivered", max_length=240)
    hidePreview: bool = False
    syncMode: bool = True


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
        "realtime": realtime_hub.status_summary,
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
            "realtime": realtime_hub.status_summary,
        },
    )


# ---------------------------------------------------------------------------
# Realtime WebSocket, Calls / TURN Signaling & Internal Ticket / Event Bridge
# ---------------------------------------------------------------------------

_CALL_ALLOWED_SIGNALS = {
    "invite",
    "ringing",
    "accept",
    "decline",
    "busy",
    "hangup",
    "cancel",
    "offer",
    "answer",
    "ice",
    "ice_restart",
}
_CALL_BUFFERABLE_SIGNALS = {"offer", "answer", "ice", "ice_restart"}
_CALL_TERMINAL_STATUSES = {"ended", "declined", "busy", "missed", "failed"}
_CALL_SCHEMA_CACHE: dict[str, Any] = {"caps": None, "checked_at": 0.0}
_MEDIA_SCHEMA_CACHE: dict[str, Any] = {"caps": None, "checked_at": 0.0}


def _call_ring_timeout_seconds() -> int:
    raw = int(getattr(settings, "call_ring_timeout_seconds", 45) or 45)
    return max(15, min(120, raw))


def _safe_parse_json_dict(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            return {}
    return {}


def _is_admin_role(role: str | None) -> bool:
    return (role or "").strip().lower() in {"admin", "superadmin"}


def _get_call_schema_caps(conn: psycopg.Connection[Any]) -> dict[str, bool]:
    now = time.monotonic()
    cached = _CALL_SCHEMA_CACHE.get("caps")
    if cached and all(cached.values()):
        return cached
    if cached and (now - float(_CALL_SCHEMA_CACHE["checked_at"])) < 60.0:
        return cached
    caps = {
        "stateVersion": False,
        "acceptedByUserId": False,
        "acceptedByDeviceId": False,
        "ringExpiresAt": False,
        "answeredAt": False,
        "endReason": False,
        "callSignalQueue": False,
    }
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT column_name
                FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'callRecord'
                """
            )
            cols = {str(r[0]) for r in cur.fetchall()}
            for key in (
                "stateVersion",
                "acceptedByUserId",
                "acceptedByDeviceId",
                "ringExpiresAt",
                "answeredAt",
                "endReason",
            ):
                caps[key] = key in cols
            cur.execute("SELECT to_regclass('public.\"callSignalQueue\"') IS NOT NULL")
            row = cur.fetchone()
            caps["callSignalQueue"] = bool(row and row[0])
    except Exception:
        pass
    _CALL_SCHEMA_CACHE["caps"] = caps
    _CALL_SCHEMA_CACHE["checked_at"] = now
    return caps


def _get_media_schema_caps(conn: psycopg.Connection[Any]) -> dict[str, bool]:
    now = time.monotonic()
    cached = _MEDIA_SCHEMA_CACHE.get("caps")
    if cached and all(cached.values()):
        return cached
    if cached and (now - float(_MEDIA_SCHEMA_CACHE["checked_at"])) < 60.0:
        return cached
    caps = {
        "conversationId": False,
        "messageId": False,
        "uploadId": False,
        "chunkSizeBytes": False,
        "totalChunks": False,
        "receivedChunks": False,
        "relayFileRecipient": False,
        "relayFileChunk": False,
    }
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT column_name
                FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'relayFile'
                """
            )
            cols = {str(r[0]) for r in cur.fetchall()}
            for key in (
                "conversationId",
                "messageId",
                "uploadId",
                "chunkSizeBytes",
                "totalChunks",
                "receivedChunks",
            ):
                caps[key] = key in cols
            cur.execute("SELECT to_regclass('public.\"relayFileRecipient\"') IS NOT NULL")
            caps["relayFileRecipient"] = bool((cur.fetchone() or [False])[0])
            cur.execute("SELECT to_regclass('public.\"relayFileChunk\"') IS NOT NULL")
            caps["relayFileChunk"] = bool((cur.fetchone() or [False])[0])
    except Exception:
        pass
    _MEDIA_SCHEMA_CACHE["caps"] = caps
    _MEDIA_SCHEMA_CACHE["checked_at"] = now
    return caps


def _user_is_not_banned_sync(conn: psycopg.Connection[Any], user_id: str) -> bool:
    now = datetime.now(UTC)
    with conn.cursor() as cur:
        cur.execute(
            '''
            SELECT COALESCE(banned, false), "banExpires"
            FROM public."user"
            WHERE id = %s
            ''',
            (user_id,),
        )
        row = cur.fetchone()
    if not row:
        return False
    banned = bool(row[0])
    ban_expires = row[1]
    if ban_expires is not None and ban_expires.tzinfo is None:
        ban_expires = ban_expires.replace(tzinfo=UTC)
    return not (banned and (ban_expires is None or ban_expires > now))


def _are_users_blocked_sync(conn: psycopg.Connection[Any], user_a: str, user_b: str) -> bool:
    with conn.cursor() as cur:
        cur.execute(
            '''
            SELECT 1 FROM public."userBlock"
            WHERE ("blockerId" = %s AND "blockedId" = %s)
               OR ("blockerId" = %s AND "blockedId" = %s)
            LIMIT 1
            ''',
            (user_a, user_b, user_b, user_a),
        )
        return cur.fetchone() is not None


def _select_call_row_sync(conn: psycopg.Connection[Any], call_id: str, caps: dict[str, bool]) -> dict[str, Any] | None:
    extra_cols: list[str] = []
    for key in (
        "stateVersion",
        "acceptedByUserId",
        "acceptedByDeviceId",
        "ringExpiresAt",
        "answeredAt",
        "endReason",
    ):
        if caps.get(key):
            extra_cols.append(f'"{key}"')
    select_list = 'id, "conversationId", "callerId", "calleeId", kind, status, "durationSec", "startedAt", "endedAt"'
    if extra_cols:
        select_list += ", " + ", ".join(extra_cols)
    with conn.cursor() as cur:
        cur.execute(f'SELECT {select_list} FROM public."callRecord" WHERE id = %s', (call_id,))
        row = cur.fetchone()
    if not row:
        return None
    base: dict[str, Any] = {
        "id": str(row[0]),
        "conversationId": str(row[1]) if row[1] else None,
        "callerId": str(row[2]),
        "calleeId": str(row[3]),
        "kind": str(row[4]),
        "status": str(row[5]),
        "durationSec": int(row[6] or 0),
        "startedAt": row[7],
        "endedAt": row[8],
    }
    idx = 9
    for key in (
        "stateVersion",
        "acceptedByUserId",
        "acceptedByDeviceId",
        "ringExpiresAt",
        "answeredAt",
        "endReason",
    ):
        if caps.get(key):
            base[key] = row[idx]
            idx += 1
        else:
            base[key] = None
    return base


def _serialize_call_row(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not row:
        return None

    def _iso(val: Any) -> str | None:
        if val is None:
            return None
        if isinstance(val, datetime):
            return (val if val.tzinfo else val.replace(tzinfo=UTC)).isoformat()
        return str(val)

    return {
        "callId": row["id"],
        "conversationId": row.get("conversationId"),
        "callerId": row["callerId"],
        "calleeId": row["calleeId"],
        "kind": row["kind"],
        "status": row["status"],
        "durationSec": int(row.get("durationSec") or 0),
        "stateVersion": int(row.get("stateVersion") or 1),
        "acceptedByUserId": row.get("acceptedByUserId"),
        "acceptedByDeviceId": row.get("acceptedByDeviceId"),
        "ringExpiresAt": _iso(row.get("ringExpiresAt")),
        "answeredAt": _iso(row.get("answeredAt")),
        "endReason": row.get("endReason"),
        "startedAt": _iso(row.get("startedAt")),
        "endedAt": _iso(row.get("endedAt")),
    }


def _compute_call_ring_expiry(row: dict[str, Any], ring_timeout: int) -> datetime:
    raw = row.get("ringExpiresAt")
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=UTC)
    started = row.get("startedAt")
    if isinstance(started, datetime):
        base = started if started.tzinfo else started.replace(tzinfo=UTC)
        return base + timedelta(seconds=ring_timeout)
    return datetime.now(UTC) + timedelta(seconds=ring_timeout)


def _persist_call_signal_queue_sync(
    call_id: str,
    from_user_id: str,
    to_user_id: str,
    kind: str,
    payload: dict[str, Any],
    ttl_seconds: int = 120,
) -> bool:
    try:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=3) as conn:
            caps = _get_call_schema_caps(conn)
            if not caps.get("callSignalQueue"):
                return False
            now = datetime.now(UTC)
            with conn.cursor() as cur:
                cur.execute(
                    '''
                    INSERT INTO public."callSignalQueue" (
                        id, "callId", "fromUserId", "toUserId", kind, "payloadJson", "expiresAt"
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ''',
                    (
                        f"csq_{uuid.uuid4().hex[:18]}",
                        call_id,
                        from_user_id,
                        to_user_id,
                        kind,
                        json.dumps(payload, default=str),
                        now + timedelta(seconds=max(30, min(300, ttl_seconds))),
                    ),
                )
            conn.commit()
            return True
    except Exception as exc:
        logger.debug("CallSignalQueue persist failed for %s: %s", call_id, exc)
        return False


def _drain_call_signal_queue_sync(call_id: str, to_user_id: str) -> list[dict[str, Any]]:
    try:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=3) as conn:
            caps = _get_call_schema_caps(conn)
            if not caps.get("callSignalQueue"):
                return []
            now = datetime.now(UTC)
            items: list[dict[str, Any]] = []
            with conn.cursor() as cur:
                cur.execute(
                    '''
                    UPDATE public."callSignalQueue"
                    SET "deliveredAt" = %s
                    WHERE "callId" = %s
                      AND "toUserId" = %s
                      AND "deliveredAt" IS NULL
                      AND "expiresAt" > %s
                    RETURNING "fromUserId", "toUserId", kind, "payloadJson"
                    ''',
                    (now, call_id, to_user_id, now),
                )
                for from_uid, target_uid, kind, payload_json in cur.fetchall():
                    items.append(
                        {
                            "callId": call_id,
                            "fromUserId": str(from_uid),
                            "targetUserId": str(target_uid),
                            "signal": str(kind),
                            "payload": _safe_parse_json_dict(payload_json),
                            "replayed": True,
                        }
                    )
            conn.commit()
            return items
    except Exception as exc:
        logger.debug("CallSignalQueue drain failed for %s: %s", call_id, exc)
        return []


def _dispatch_call_push(payload: dict[str, Any]) -> None:
    try:
        send_push_notification_task.send(payload)
    except Exception:
        asyncio.create_task(dispatch_push_notification(payload))


def _call_signal_db_step_sync(
    *,
    call_id: str,
    actor_user_id: str,
    actor_device_id: str,
    target_user_id: str | None,
    conversation_id: str | None,
    call_kind: str,
    signal_kind: str,
    payload: dict[str, Any],
    ring_timeout: int,
) -> dict[str, Any]:
    now = datetime.now(UTC)
    with psycopg.connect(settings.psycopg_database_url, connect_timeout=4) as conn:
        caps = _get_call_schema_caps(conn)
        if not _user_is_not_banned_sync(conn, actor_user_id):
            return {"ok": False, "code": 403, "error": "Account is banned or unavailable."}

        row = _select_call_row_sync(conn, call_id, caps)

        # Lazily expire stale ringing calls before processing new transitions.
        if row and row["status"] in {"created", "ringing"}:
            expiry = _compute_call_ring_expiry(row, ring_timeout)
            if expiry <= now:
                set_clauses = ["status = 'missed'", '"endedAt" = %s', '"durationSec" = 0']
                params: list[Any] = [now]
                if caps.get("endReason"):
                    set_clauses.append('"endReason" = %s')
                    params.append("timeout")
                if caps.get("stateVersion"):
                    set_clauses.append('"stateVersion" = "stateVersion" + 1')
                params.append(call_id)
                with conn.cursor() as cur:
                    cur.execute(
                        f'UPDATE public."callRecord" SET {", ".join(set_clauses)} WHERE id = %s AND status IN (\'created\', \'ringing\')',
                        params,
                    )
                conn.commit()
                row = _select_call_row_sync(conn, call_id, caps)
                return {
                    "ok": False,
                    "code": 410,
                    "error": "Call ringing expired.",
                    "expired": True,
                    "call": _serialize_call_row(row),
                }

        if signal_kind == "invite":
            callee_id = (target_user_id or (row["calleeId"] if row else "")).strip()
            if not callee_id or callee_id == actor_user_id:
                return {"ok": False, "code": 400, "error": "Invalid target user for call invite."}
            if not _user_is_not_banned_sync(conn, callee_id):
                return {"ok": False, "code": 403, "error": "Recipient is unavailable."}
            if _are_users_blocked_sync(conn, actor_user_id, callee_id):
                return {"ok": False, "code": 403, "error": "Calls are blocked between these users."}
            if conversation_id:
                with conn.cursor() as cur:
                    cur.execute(
                        'SELECT 1 FROM public."conversationMember" WHERE "conversationId" = %s AND "userId" = ANY(%s)',
                        (conversation_id, [actor_user_id, callee_id]),
                    )
                    if len(cur.fetchall()) < 2:
                        return {"ok": False, "code": 403, "error": "Both users must belong to the conversation."}

            # Check whether callee is already in an active/non-expired ringing call.
            cutoff = now - timedelta(seconds=ring_timeout)
            with conn.cursor() as cur:
                cur.execute(
                    '''
                    SELECT id, status FROM public."callRecord"
                    WHERE id <> %s
                      AND ("callerId" = %s OR "calleeId" = %s)
                      AND (
                        status IN ('connecting', 'active')
                        OR (status IN ('created', 'ringing') AND "startedAt" > %s)
                      )
                    LIMIT 1
                    ''',
                    (call_id, callee_id, callee_id, cutoff),
                )
                busy_row = cur.fetchone()

            ring_expires_at = now + timedelta(seconds=ring_timeout)
            if busy_row:
                status_to_set = "busy"
                cols = ['id', '"conversationId"', '"callerId"', '"calleeId"', 'kind', 'status', '"durationSec"', '"startedAt"', '"endedAt"']
                vals: list[Any] = [call_id, conversation_id, actor_user_id, callee_id, call_kind, status_to_set, 0, now, now]
                if caps.get("endReason"):
                    cols.append('"endReason"')
                    vals.append("callee_busy")
                placeholders = ", ".join(["%s"] * len(vals))
                with conn.cursor() as cur:
                    cur.execute(
                        f'''
                        INSERT INTO public."callRecord" ({", ".join(cols)})
                        VALUES ({placeholders})
                        ON CONFLICT (id) DO NOTHING
                        ''',
                        vals,
                    )
                conn.commit()
                final_row = _select_call_row_sync(conn, call_id, caps)
                return {
                    "ok": True,
                    "busy": True,
                    "busyCallId": str(busy_row[0]),
                    "call": _serialize_call_row(final_row),
                    "callerId": actor_user_id,
                    "calleeId": callee_id,
                }

            cols = ['id', '"conversationId"', '"callerId"', '"calleeId"', 'kind', 'status', '"durationSec"', '"startedAt"']
            vals = [call_id, conversation_id, actor_user_id, callee_id, call_kind, "ringing", 0, now]
            if caps.get("ringExpiresAt"):
                cols.append('"ringExpiresAt"')
                vals.append(ring_expires_at)
            if caps.get("stateVersion"):
                cols.append('"stateVersion"')
                vals.append(1)
            placeholders = ", ".join(["%s"] * len(vals))
            with conn.cursor() as cur:
                cur.execute(
                    f'''
                    INSERT INTO public."callRecord" ({", ".join(cols)})
                    VALUES ({placeholders})
                    ON CONFLICT (id) DO UPDATE
                    SET status = CASE
                        WHEN public."callRecord".status IN ('created', 'ringing') THEN 'ringing'
                        ELSE public."callRecord".status
                    END
                    ''',
                    vals,
                )
            conn.commit()
            final_row = _select_call_row_sync(conn, call_id, caps)
            return {
                "ok": True,
                "busy": False,
                "ringExpiresAt": ring_expires_at.isoformat(),
                "call": _serialize_call_row(final_row),
                "callerId": final_row["callerId"] if final_row else actor_user_id,
                "calleeId": final_row["calleeId"] if final_row else callee_id,
            }

        # Non-invite signals require an existing call record and participant check.
        if not row:
            return {"ok": False, "code": 404, "error": "Call not found."}
        if actor_user_id not in {row["callerId"], row["calleeId"]}:
            return {"ok": False, "code": 403, "error": "Not a participant in this call."}
        other_user_id = row["calleeId"] if actor_user_id == row["callerId"] else row["callerId"]
        if _are_users_blocked_sync(conn, actor_user_id, other_user_id):
            return {"ok": False, "code": 403, "error": "Calls are blocked between these users."}

        if signal_kind == "ringing":
            if row["status"] in _CALL_TERMINAL_STATUSES:
                return {"ok": False, "code": 409, "error": "Call already ended.", "call": _serialize_call_row(row)}
            if row["status"] == "created":
                set_clauses = ["status = 'ringing'"]
                if caps.get("stateVersion"):
                    set_clauses.append('"stateVersion" = "stateVersion" + 1')
                with conn.cursor() as cur:
                    cur.execute(
                        f'UPDATE public."callRecord" SET {", ".join(set_clauses)} WHERE id = %s AND status = \'created\'',
                        (call_id,),
                    )
                conn.commit()
                row = _select_call_row_sync(conn, call_id, caps)
            return {
                "ok": True,
                "call": _serialize_call_row(row),
                "callerId": row["callerId"] if row else actor_user_id,
                "calleeId": row["calleeId"] if row else other_user_id,
            }

        if signal_kind == "accept":
            if actor_user_id != row["calleeId"]:
                return {"ok": False, "code": 403, "error": "Only the callee can accept an incoming call."}
            set_clauses = ["status = 'connecting'"]
            params = []
            if caps.get("acceptedByUserId"):
                set_clauses.append('"acceptedByUserId" = %s')
                params.append(actor_user_id)
            if caps.get("acceptedByDeviceId"):
                set_clauses.append('"acceptedByDeviceId" = %s')
                params.append(actor_device_id)
            if caps.get("answeredAt"):
                set_clauses.append('"answeredAt" = COALESCE("answeredAt", %s)')
                params.append(now)
            if caps.get("stateVersion"):
                set_clauses.append('"stateVersion" = "stateVersion" + 1')
            params.append(call_id)
            with conn.cursor() as cur:
                cur.execute(
                    f'''
                    UPDATE public."callRecord"
                    SET {", ".join(set_clauses)}
                    WHERE id = %s AND status IN ('created', 'ringing')
                    ''',
                    params,
                )
                won = cur.rowcount == 1
            conn.commit()
            updated = _select_call_row_sync(conn, call_id, caps)
            if not won:
                return {
                    "ok": False,
                    "code": 409,
                    "error": "Call was already accepted elsewhere or has ended.",
                    "alreadyAccepted": bool(updated and updated["status"] in {"connecting", "active"}),
                    "winnerDeviceId": updated.get("acceptedByDeviceId") if updated else None,
                    "call": _serialize_call_row(updated),
                    "callerId": row["callerId"],
                    "calleeId": row["calleeId"],
                }
            return {
                "ok": True,
                "wonAccept": True,
                "winnerDeviceId": actor_device_id,
                "call": _serialize_call_row(updated),
                "callerId": row["callerId"],
                "calleeId": row["calleeId"],
            }

        if signal_kind in _CALL_BUFFERABLE_SIGNALS:
            if row["status"] in _CALL_TERMINAL_STATUSES:
                return {"ok": False, "code": 409, "error": "Call already ended.", "call": _serialize_call_row(row)}
            if signal_kind == "answer" and row["status"] == "connecting":
                set_clauses = ["status = 'active'"]
                params = []
                if caps.get("answeredAt"):
                    set_clauses.append('"answeredAt" = COALESCE("answeredAt", %s)')
                    params.append(now)
                if caps.get("stateVersion"):
                    set_clauses.append('"stateVersion" = "stateVersion" + 1')
                params.append(call_id)
                with conn.cursor() as cur:
                    cur.execute(
                        f'UPDATE public."callRecord" SET {", ".join(set_clauses)} WHERE id = %s AND status = \'connecting\'',
                        params,
                    )
                conn.commit()
                row = _select_call_row_sync(conn, call_id, caps)
            return {
                "ok": True,
                "call": _serialize_call_row(row),
                "callerId": row["callerId"] if row else actor_user_id,
                "calleeId": row["calleeId"] if row else other_user_id,
                "targetUserId": other_user_id,
            }

        # Terminal transitions: decline, busy, cancel, hangup (idempotent)
        if row["status"] in _CALL_TERMINAL_STATUSES:
            return {
                "ok": True,
                "idempotent": True,
                "alreadyTerminal": True,
                "call": _serialize_call_row(row),
                "callerId": row["callerId"],
                "calleeId": row["calleeId"],
                "otherUserId": other_user_id,
            }

        if signal_kind == "decline":
            next_status = "declined"
            end_reason = "declined"
        elif signal_kind == "busy":
            next_status = "busy"
            end_reason = "callee_busy"
        elif signal_kind == "cancel":
            next_status = "missed" if row["status"] in {"created", "ringing"} else "ended"
            end_reason = "caller_cancelled"
        else:  # hangup
            next_status = "missed" if row["status"] in {"created", "ringing"} else "ended"
            end_reason = "hangup"

        duration_sec = 0
        answered_at = row.get("answeredAt")
        if isinstance(answered_at, datetime):
            a_dt = answered_at if answered_at.tzinfo else answered_at.replace(tzinfo=UTC)
            duration_sec = max(0, int((now - a_dt).total_seconds()))
        elif isinstance(payload.get("durationSec"), (int, float)) and row["status"] == "active":
            duration_sec = max(0, min(86400, int(payload["durationSec"])))

        set_clauses = ["status = %s", '"endedAt" = %s', '"durationSec" = %s']
        params = [next_status, now, duration_sec]
        if caps.get("endReason"):
            set_clauses.append('"endReason" = %s')
            params.append(end_reason)
        if caps.get("stateVersion"):
            set_clauses.append('"stateVersion" = "stateVersion" + 1')
        params.append(call_id)
        with conn.cursor() as cur:
            cur.execute(
                f'''
                UPDATE public."callRecord"
                SET {", ".join(set_clauses)}
                WHERE id = %s AND status NOT IN ('ended', 'declined', 'busy', 'missed', 'failed')
                ''',
                params,
            )
        conn.commit()
        updated = _select_call_row_sync(conn, call_id, caps)
        return {
            "ok": True,
            "ended": True,
            "endReason": end_reason,
            "durationSec": duration_sec,
            "call": _serialize_call_row(updated),
            "callerId": row["callerId"],
            "calleeId": row["calleeId"],
            "otherUserId": other_user_id,
        }


async def _replay_buffered_call_signals(call_id: str, to_user_id: str) -> None:
    db_items = await asyncio.to_thread(_drain_call_signal_queue_sync, call_id, to_user_id)
    redis_items = await realtime_hub.drain_buffered_call_signals(call_id, to_user_id)
    combined = db_items if db_items else redis_items
    for item in combined:
        await realtime_hub.publish_event(
            "call.signal",
            item,
            target_user_ids=[to_user_id],
        )


async def _process_call_signal(
    *,
    call_id: str,
    actor_user_id: str,
    actor_name: str,
    actor_device_id: str | None,
    target_user_id: str | None,
    conversation_id: str | None,
    call_kind: str,
    signal_kind: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    if signal_kind not in _CALL_ALLOWED_SIGNALS:
        return {"ok": False, "code": 400, "error": f"Unsupported call signal: {signal_kind}"}

    ring_timeout = _call_ring_timeout_seconds()
    device_token = (actor_device_id or f"usr_{actor_user_id[:12]}").strip()[:128]
    conv_id = conversation_id or (
        str(payload.get("conversationId")).strip()
        if payload.get("conversationId")
        else None
    )
    resolved_kind = "video" if call_kind == "video" or payload.get("kind") == "video" else "voice"

    # Fast Redis lock pre-check for atomic first-accept across devices.
    if signal_kind == "accept":
        won_lock, existing_winner = await realtime_hub.try_acquire_call_accept_lock(call_id, device_token)
        if not won_lock and existing_winner and existing_winner != device_token:
            await realtime_hub.publish_event(
                "call.signal",
                {
                    "callId": call_id,
                    "fromUserId": actor_user_id,
                    "targetUserId": actor_user_id,
                    "signal": "cancel",
                    "payload": {
                        "reason": "answered_elsewhere",
                        "winnerDeviceId": existing_winner,
                    },
                },
                target_user_ids=[actor_user_id],
            )
            return {
                "ok": False,
                "code": 409,
                "error": "Call already accepted on another device.",
                "winnerDeviceId": existing_winner,
            }

    step = await asyncio.to_thread(
        _call_signal_db_step_sync,
        call_id=call_id,
        actor_user_id=actor_user_id,
        actor_device_id=device_token,
        target_user_id=target_user_id,
        conversation_id=conv_id,
        call_kind=resolved_kind,
        signal_kind=signal_kind,
        payload=payload,
        ring_timeout=ring_timeout,
    )

    if step.get("expired"):
        call_obj = step.get("call") or {}
        participants = [uid for uid in (call_obj.get("callerId"), call_obj.get("calleeId")) if uid]
        await realtime_hub.clear_call_cache(call_id, participants)
        if participants:
            await realtime_hub.publish_event(
                "call.signal",
                {
                    "callId": call_id,
                    "fromUserId": actor_user_id,
                    "signal": "cancel",
                    "payload": {"reason": "timeout", "status": "missed"},
                },
                target_user_ids=participants,
            )
            _dispatch_call_push(
                {
                    "kind": "call_ended",
                    "notificationId": f"{call_id}:timeout",
                    "senderId": actor_user_id,
                    "callId": call_id,
                    "conversationId": call_obj.get("conversationId"),
                    "targetUserIds": participants,
                    "title": "Relay",
                    "body": "Missed call",
                    "ttlSeconds": ring_timeout,
                    "ignoreMute": True,
                }
            )
        return step

    if not step.get("ok"):
        if step.get("alreadyAccepted"):
            await realtime_hub.publish_event(
                "call.signal",
                {
                    "callId": call_id,
                    "fromUserId": actor_user_id,
                    "targetUserId": actor_user_id,
                    "signal": "cancel",
                    "payload": {
                        "reason": "answered_elsewhere",
                        "winnerDeviceId": step.get("winnerDeviceId"),
                    },
                },
                target_user_ids=[actor_user_id],
            )
        return step

    call_obj = step.get("call") or {}
    caller_id = str(step.get("callerId") or call_obj.get("callerId") or actor_user_id)
    callee_id = str(step.get("calleeId") or call_obj.get("calleeId") or (target_user_id or ""))
    participants = [uid for uid in {caller_id, callee_id} if uid]

    if signal_kind == "invite":
        if step.get("busy"):
            await realtime_hub.publish_event(
                "call.signal",
                {
                    "callId": call_id,
                    "fromUserId": callee_id,
                    "targetUserId": caller_id,
                    "signal": "busy",
                    "payload": {
                        "reason": "callee_busy",
                        "status": "busy",
                    },
                },
                target_user_ids=[caller_id],
            )
            return step

        ring_expires_at = step.get("ringExpiresAt") or call_obj.get("ringExpiresAt")
        await realtime_hub.set_call_state_cache(call_id, call_obj, ttl_seconds=ring_timeout + 60)
        await realtime_hub.set_user_active_call(caller_id, call_id, ttl_seconds=ring_timeout + 60)
        await realtime_hub.set_user_active_call(callee_id, call_id, ttl_seconds=ring_timeout + 60)
        await realtime_hub.publish_event(
            "call.signal",
            {
                "callId": call_id,
                "fromUserId": caller_id,
                "fromName": actor_name,
                "fromDeviceId": device_token,
                "targetUserId": callee_id,
                "signal": "invite",
                "payload": {
                    **payload,
                    "kind": resolved_kind,
                    "conversationId": conv_id,
                    "ringExpiresAt": ring_expires_at,
                    "status": call_obj.get("status", "ringing"),
                    "stateVersion": call_obj.get("stateVersion", 1),
                },
            },
            target_user_ids=participants,
        )
        _dispatch_call_push(
            {
                "kind": "call",
                "notificationId": call_id,
                "senderId": caller_id,
                "callId": call_id,
                "conversationId": conv_id,
                "targetUserIds": [callee_id],
                "title": actor_name or "Relay",
                "body": f"Incoming {resolved_kind} call",
                "expiresAt": ring_expires_at,
                "ttlSeconds": ring_timeout,
                "ignoreMute": True,
            }
        )
        return step

    if signal_kind == "ringing":
        await realtime_hub.set_call_state_cache(call_id, call_obj, ttl_seconds=ring_timeout + 60)
        await realtime_hub.publish_event(
            "call.signal",
            {
                "callId": call_id,
                "fromUserId": actor_user_id,
                "fromDeviceId": device_token,
                "targetUserId": caller_id if actor_user_id == callee_id else callee_id,
                "signal": "ringing",
                "payload": {**payload, "status": call_obj.get("status", "ringing")},
            },
            target_user_ids=participants,
        )
        return step

    if signal_kind == "accept":
        winner_device_id = str(step.get("winnerDeviceId") or device_token)
        await realtime_hub.set_call_state_cache(call_id, call_obj, ttl_seconds=7200)
        await realtime_hub.set_user_active_call(caller_id, call_id, ttl_seconds=7200)
        await realtime_hub.set_user_active_call(callee_id, call_id, ttl_seconds=7200)
        await realtime_hub.publish_event(
            "call.signal",
            {
                "callId": call_id,
                "fromUserId": callee_id,
                "fromName": actor_name,
                "fromDeviceId": winner_device_id,
                "winnerDeviceId": winner_device_id,
                "targetUserId": caller_id,
                "signal": "accept",
                "payload": {
                    **payload,
                    "winnerDeviceId": winner_device_id,
                    "status": "connecting",
                    "stateVersion": call_obj.get("stateVersion", 1),
                },
            },
            target_user_ids=participants,
        )
        # Cancel ringing on all sibling callee devices.
        await realtime_hub.publish_event(
            "call.signal",
            {
                "callId": call_id,
                "fromUserId": callee_id,
                "targetUserId": callee_id,
                "winnerDeviceId": winner_device_id,
                "signal": "cancel",
                "payload": {
                    "reason": "answered_elsewhere",
                    "winnerDeviceId": winner_device_id,
                },
            },
            target_user_ids=[callee_id],
        )
        _dispatch_call_push(
            {
                "kind": "call_ended",
                "notificationId": f"{call_id}:answered_elsewhere",
                "senderId": caller_id,
                "callId": call_id,
                "conversationId": call_obj.get("conversationId"),
                "targetUserIds": [callee_id],
                "title": "Relay",
                "body": "Call answered on another device",
                "ttlSeconds": ring_timeout,
                "ignoreMute": True,
            }
        )
        # Replay any buffered offers/answers/ICE candidates for both participants.
        await _replay_buffered_call_signals(call_id, callee_id)
        await _replay_buffered_call_signals(call_id, caller_id)
        return step

    if signal_kind in _CALL_BUFFERABLE_SIGNALS:
        dest_uid = str(step.get("targetUserId") or (callee_id if actor_user_id == caller_id else caller_id))
        envelope = {
            "callId": call_id,
            "fromUserId": actor_user_id,
            "fromName": actor_name,
            "fromDeviceId": device_token,
            "targetUserId": dest_uid,
            "signal": signal_kind,
            "payload": payload,
        }
        persisted = await asyncio.to_thread(
            _persist_call_signal_queue_sync,
            call_id,
            actor_user_id,
            dest_uid,
            signal_kind,
            payload,
            120,
        )
        if not persisted:
            await realtime_hub.buffer_call_signal(call_id, envelope, ttl_seconds=120)
        if signal_kind == "answer":
            await realtime_hub.set_call_state_cache(call_id, call_obj, ttl_seconds=7200)
        await realtime_hub.publish_event(
            "call.signal",
            envelope,
            target_user_ids=[dest_uid, actor_user_id],
        )
        return step

    # Terminal: decline / busy / cancel / hangup
    await realtime_hub.set_call_state_cache(call_id, call_obj, ttl_seconds=300)
    await realtime_hub.clear_call_cache(call_id, participants)
    if not step.get("alreadyTerminal"):
        other_uid = str(step.get("otherUserId") or (callee_id if actor_user_id == caller_id else caller_id))
        await realtime_hub.publish_event(
            "call.signal",
            {
                "callId": call_id,
                "fromUserId": actor_user_id,
                "fromDeviceId": device_token,
                "targetUserId": other_uid,
                "signal": signal_kind,
                "payload": {
                    **payload,
                    "status": call_obj.get("status", "ended"),
                    "endReason": step.get("endReason"),
                    "durationSec": step.get("durationSec", 0),
                },
            },
            target_user_ids=participants,
        )
        if other_uid:
            _dispatch_call_push(
                {
                    "kind": "call_ended",
                    "notificationId": f"{call_id}:{signal_kind}",
                    "senderId": actor_user_id,
                    "callId": call_id,
                    "conversationId": call_obj.get("conversationId"),
                    "targetUserIds": [other_uid],
                    "title": "Relay",
                    "body": "Call ended",
                    "ttlSeconds": ring_timeout,
                    "ignoreMute": True,
                }
            )
    return step


@app.post("/internal/ws/ticket", dependencies=[Depends(require_ops_token)])
async def create_ws_ticket(body: WsTicketRequest) -> dict[str, Any]:
    return await realtime_hub.issue_ticket(body.model_dump())


@app.post("/internal/events/publish", dependencies=[Depends(require_ops_token)])
async def publish_internal_event(body: InternalEventRequest) -> dict[str, Any]:
    await realtime_hub.publish_event(
        body.type,
        body.data,
        target_user_ids=body.targetUserIds,
        admin_only=body.adminOnly,
    )
    return {"ok": True, "type": body.type}


@app.post("/internal/calls/turn-credentials", dependencies=[Depends(require_ops_token)])
async def create_turn_credentials(body: TurnCredentialsRequest) -> dict[str, Any]:
    def _verify_user() -> bool:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=3) as conn:
            return _user_is_not_banned_sync(conn, body.userId)

    if not await asyncio.to_thread(_verify_user):
        raise HTTPException(status_code=403, detail="User is banned or unavailable.")

    turn_secret = str(getattr(settings, "turn_secret", "") or "").strip()
    turn_realm = str(getattr(settings, "turn_realm", "") or "").strip()
    raw_urls = str(getattr(settings, "turn_urls", "") or "").strip()
    urls = [u.strip() for u in raw_urls.split(",") if u.strip()]
    default_ttl = int(getattr(settings, "turn_ttl_seconds", 3600) or 3600)

    if not turn_secret or not urls:
        return {
            "urls": urls,
            "username": None,
            "credential": None,
            "ttlSeconds": 0,
            "realm": turn_realm or None,
            "configured": False,
        }

    ttl = max(60, min(86400, int(body.ttlSeconds or default_ttl)))
    exp = int(time.time()) + ttl
    safe_device = re.sub(r"[^A-Za-z0-9_.:-]", "", body.deviceId.strip())[:64] or "default"
    username = f"{exp}:{safe_device}"
    digest = hmac.new(
        turn_secret.encode("utf-8"),
        username.encode("utf-8"),
        hashlib.sha1,
    ).digest()
    credential = base64.b64encode(digest).decode("ascii")
    return {
        "urls": urls,
        "username": username,
        "credential": credential,
        "ttlSeconds": ttl,
        "expiresAt": datetime.fromtimestamp(exp, tz=UTC).isoformat(),
        "realm": turn_realm or None,
        "configured": True,
    }


@app.post("/internal/calls/signal", dependencies=[Depends(require_ops_token)])
async def internal_call_signal(body: CallSignalRequest) -> JSONResponse:
    result = await _process_call_signal(
        call_id=body.callId.strip(),
        actor_user_id=body.fromUserId.strip(),
        actor_name=body.fromName.strip(),
        actor_device_id=body.fromDeviceId,
        target_user_id=body.targetUserId,
        conversation_id=body.conversationId,
        call_kind=body.kind,
        signal_kind=body.signal,
        payload=body.payload,
    )
    status_code = 200 if result.get("ok") else int(result.get("code") or 400)
    return JSONResponse(status_code=status_code, content=result)


@app.get("/internal/calls/{call_id}/state", dependencies=[Depends(require_ops_token)])
async def get_call_state(call_id: str) -> dict[str, Any]:
    cached = await realtime_hub.get_call_state_cache(call_id)

    def _load() -> dict[str, Any] | None:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=3) as conn:
            caps = _get_call_schema_caps(conn)
            return _serialize_call_row(_select_call_row_sync(conn, call_id, caps))

    db_row = await asyncio.to_thread(_load)
    if not db_row and not cached:
        raise HTTPException(status_code=404, detail="Call not found.")
    return {"call": db_row or cached, "cached": cached is not None}


@app.post("/internal/calls/{call_id}/state", dependencies=[Depends(require_ops_token)])
async def update_call_state(call_id: str, body: CallStateUpdateRequest) -> JSONResponse:
    status_to_signal = {
        "ringing": "ringing",
        "connecting": "accept",
        "declined": "decline",
        "busy": "busy",
        "ended": "hangup",
        "missed": "cancel",
        "failed": "hangup",
    }
    mapped_signal = status_to_signal.get(body.status)
    if mapped_signal:
        payload: dict[str, Any] = {}
        if body.endReason:
            payload["endReason"] = body.endReason
        if body.durationSec is not None:
            payload["durationSec"] = body.durationSec
        result = await _process_call_signal(
            call_id=call_id.strip(),
            actor_user_id=body.actorUserId.strip(),
            actor_name="",
            actor_device_id=body.actorDeviceId,
            target_user_id=None,
            conversation_id=None,
            call_kind="voice",
            signal_kind=mapped_signal,
            payload=payload,
        )
        code = 200 if result.get("ok") else int(result.get("code") or 400)
        return JSONResponse(status_code=code, content=result)

    def _update_direct() -> dict[str, Any]:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=4) as conn:
            caps = _get_call_schema_caps(conn)
            if not _user_is_not_banned_sync(conn, body.actorUserId):
                return {"ok": False, "code": 403, "error": "Account is banned."}
            row = _select_call_row_sync(conn, call_id, caps)
            if not row:
                return {"ok": False, "code": 404, "error": "Call not found."}
            if body.actorUserId not in {row["callerId"], row["calleeId"]}:
                return {"ok": False, "code": 403, "error": "Not a participant in this call."}
            if row["status"] in _CALL_TERMINAL_STATUSES:
                return {"ok": True, "idempotent": True, "call": _serialize_call_row(row)}
            now = datetime.now(UTC)
            clauses = ["status = %s"]
            params: list[Any] = [body.status]
            if body.status == "active" and caps.get("answeredAt"):
                clauses.append('"answeredAt" = COALESCE("answeredAt", %s)')
                params.append(now)
            if caps.get("stateVersion"):
                clauses.append('"stateVersion" = "stateVersion" + 1')
            params.append(call_id)
            with conn.cursor() as cur:
                cur.execute(
                    f'''
                    UPDATE public."callRecord"
                    SET {", ".join(clauses)}
                    WHERE id = %s AND status NOT IN ('ended', 'declined', 'busy', 'missed', 'failed')
                    ''',
                    params,
                )
            conn.commit()
            return {"ok": True, "call": _serialize_call_row(_select_call_row_sync(conn, call_id, caps))}

    result = await asyncio.to_thread(_update_direct)
    if result.get("ok") and result.get("call"):
        await realtime_hub.set_call_state_cache(call_id, result["call"], ttl_seconds=7200)
    code = 200 if result.get("ok") else int(result.get("code") or 400)
    return JSONResponse(status_code=code, content=result)


@app.websocket("/ws")
async def realtime_websocket(websocket: WebSocket, ticket: str = Query(default="")):
    ticket_data = await realtime_hub.consume_ticket(ticket)
    if ticket_data is None:
        await websocket.close(code=4401, reason="Invalid or expired WebSocket ticket")
        return

    auth_ok, auth_reason = await realtime_hub.verify_client_auth(
        str(ticket_data.get("userId", "")),
        str(ticket_data["sessionId"]) if ticket_data.get("sessionId") else None,
        use_cache=False,
    )
    if not auth_ok:
        close_code = 4403 if "ban" in auth_reason.lower() else 4401
        await websocket.close(code=close_code, reason=auth_reason[:120])
        return

    await websocket.accept()
    client_address = _extract_client_address(websocket)
    conn = await realtime_hub.register(websocket, ticket_data, client_address)
    is_admin = _is_admin_role(conn.role)

    try:
        online_ids = (
            realtime_hub.online_user_ids()
            if is_admin
            else await realtime_hub.get_authorized_presence_user_ids(conn.user_id)
        )
        welcome_data: dict[str, Any] = {
            "connectionId": conn.connection_id,
            "clientAddress": client_address,
            "serverVersion": settings.app_version,
            "connectedAt": conn.connected_at,
            "protocol": websocket.url.scheme,
            "host": websocket.headers.get("host", ""),
            "user": {
                "id": conn.user_id,
                "name": conn.name,
                "email": conn.email,
                "role": conn.role,
            },
            "onlineUserIds": online_ids,
        }
        if is_admin:
            services = await realtime_hub.probe_services()
            monitor = load_monitor_status()
            welcome_data["services"] = services
            welcome_data["healthMonitor"] = {
                "status": monitor.get("overall_status", monitor.get("status", "unknown")),
                "updatedAt": monitor.get("updated_at") or monitor.get("checked_at"),
            }

        await realtime_hub.send_json(
            conn,
            {
                "type": "welcome",
                "timestamp": datetime.now(UTC).isoformat(),
                "data": welcome_data,
            },
        )

        while True:
            raw = await websocket.receive_text()
            if not raw:
                continue
            try:
                message = json.loads(raw)
            except Exception:
                continue
            if not isinstance(message, dict):
                continue

            msg_type = str(message.get("type", ""))
            if msg_type == "ping":
                await realtime_hub.touch_presence(conn.user_id, conn.connection_id)
                client_ts = message.get("clientTs")
                include_probes = bool(message.get("includeProbes", False)) and is_admin
                pong_data: dict[str, Any] = {
                    "clientTs": client_ts,
                    "serverTs": int(time.time() * 1000),
                }
                if is_admin:
                    pong_data["activeConnections"] = realtime_hub.active_connections
                if include_probes:
                    pong_data["services"] = await realtime_hub.probe_services()
                await realtime_hub.send_json(
                    conn,
                    {
                        "type": "pong",
                        "timestamp": datetime.now(UTC).isoformat(),
                        "data": pong_data,
                    },
                )
            elif msg_type == "refresh_status":
                ok_auth, auth_err = await realtime_hub.verify_client_auth(conn.user_id, conn.session_id)
                if not ok_auth:
                    await websocket.close(code=4401, reason=auth_err[:120])
                    return
                if is_admin:
                    services = await realtime_hub.probe_services()
                    monitor = load_monitor_status()
                    await realtime_hub.send_json(
                        conn,
                        {
                            "type": "telemetry.tick",
                            "timestamp": datetime.now(UTC).isoformat(),
                            "data": {
                                **services,
                                "onlineUserIds": realtime_hub.online_user_ids(),
                                "healthMonitor": {
                                    "status": monitor.get("overall_status", monitor.get("status", "unknown")),
                                    "updatedAt": monitor.get("updated_at") or monitor.get("checked_at"),
                                },
                            },
                        },
                    )
                else:
                    await realtime_hub.send_json(
                        conn,
                        {
                            "type": "presence.snapshot",
                            "timestamp": datetime.now(UTC).isoformat(),
                            "data": {
                                "onlineUserIds": await realtime_hub.get_authorized_presence_user_ids(conn.user_id),
                            },
                        },
                    )
            elif msg_type == "typing":
                ok_auth, auth_err = await realtime_hub.verify_client_auth(conn.user_id, conn.session_id)
                if not ok_auth:
                    await websocket.close(code=4401, reason=auth_err[:120])
                    return
                conv_id = str(message.get("conversationId", "")).strip()
                is_typing = bool(message.get("isTyping", False))
                if conv_id and len(conv_id) <= 128:
                    member_ids = await realtime_hub.get_conversation_member_ids(conv_id)
                    if conn.user_id in member_ids:
                        def _typing_targets() -> list[str]:
                            with psycopg.connect(settings.psycopg_database_url, connect_timeout=2) as pg:
                                with pg.cursor() as cur:
                                    cur.execute(
                                        'SELECT COALESCE("privacyTyping", true) FROM public."user" WHERE id = %s',
                                        (conn.user_id,),
                                    )
                                    me = cur.fetchone()
                                    if me and not bool(me[0]):
                                        return []
                                    others = [uid for uid in member_ids if uid != conn.user_id]
                                    if not others:
                                        return []
                                    cur.execute(
                                        '''
                                        SELECT "blockerId", "blockedId"
                                        FROM public."userBlock"
                                        WHERE ("blockerId" = %s AND "blockedId" = ANY(%s))
                                           OR ("blockedId" = %s AND "blockerId" = ANY(%s))
                                        ''',
                                        (conn.user_id, others, conn.user_id, others),
                                    )
                                    blocked = set()
                                    for b1, b2 in cur.fetchall():
                                        blocked.add(str(b1))
                                        blocked.add(str(b2))
                                    return [uid for uid in others if uid not in blocked]

                        targets = await asyncio.to_thread(_typing_targets)
                        if targets:
                            await realtime_hub.publish_event(
                                "chat.typing",
                                {
                                    "conversationId": conv_id,
                                    "userId": conn.user_id,
                                    "name": conn.name,
                                    "isTyping": is_typing,
                                },
                                target_user_ids=targets,
                            )
            elif msg_type == "call.signal":
                ok_auth, auth_err = await realtime_hub.verify_client_auth(conn.user_id, conn.session_id)
                if not ok_auth:
                    await websocket.close(code=4401, reason=auth_err[:120])
                    return
                target_user_id = str(message.get("targetUserId", "")).strip() or None
                call_id = str(message.get("callId", "")).strip()
                signal_kind = str(message.get("signal", "")).strip()
                payload = message.get("payload")
                payload_dict = payload if isinstance(payload, dict) else {}
                conv_id = str(payload_dict.get("conversationId")).strip() if payload_dict.get("conversationId") else None
                call_kind = "video" if payload_dict.get("kind") == "video" else "voice"
                device_id = (
                    str(message.get("deviceId") or payload_dict.get("deviceId") or conn.device_id or conn.device_key or conn.connection_id)
                )
                if call_id and signal_kind in _CALL_ALLOWED_SIGNALS:
                    res = await _process_call_signal(
                        call_id=call_id,
                        actor_user_id=conn.user_id,
                        actor_name=conn.name,
                        actor_device_id=device_id,
                        target_user_id=target_user_id,
                        conversation_id=conv_id,
                        call_kind=call_kind,
                        signal_kind=signal_kind,
                        payload=payload_dict,
                    )
                    if not res.get("ok"):
                        await realtime_hub.send_json(
                            conn,
                            {
                                "type": "call.error",
                                "timestamp": datetime.now(UTC).isoformat(),
                                "data": {
                                    "callId": call_id,
                                    "signal": signal_kind,
                                    "error": res.get("error", "Call signal rejected"),
                                    "code": res.get("code", 400),
                                    "winnerDeviceId": res.get("winnerDeviceId"),
                                },
                            },
                        )
            elif msg_type == "presence.query":
                ok_auth, auth_err = await realtime_hub.verify_client_auth(conn.user_id, conn.session_id)
                if not ok_auth:
                    await websocket.close(code=4401, reason=auth_err[:120])
                    return
                online_ids = (
                    realtime_hub.online_user_ids()
                    if is_admin and bool(message.get("includeAll", False))
                    else await realtime_hub.get_authorized_presence_user_ids(conn.user_id)
                )
                await realtime_hub.send_json(
                    conn,
                    {
                        "type": "presence.snapshot",
                        "timestamp": datetime.now(UTC).isoformat(),
                        "data": {"onlineUserIds": online_ids},
                    },
                )
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.debug("WebSocket closed (%s): %s", conn.connection_id, exc)
    finally:
        await realtime_hub.unregister(conn.connection_id)


# ---------------------------------------------------------------------------
# Background Jobs & Ops Endpoints
# ---------------------------------------------------------------------------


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


@app.get("/ops/health-monitor", dependencies=[Depends(require_ops_token)])
def get_health_monitor_status() -> dict[str, Any]:
    status = load_monitor_status()
    if not isinstance(status, dict) or not status:
        return {
            "status": "unknown",
            "overall_status": "unknown",
            "checked_at": None,
            "message": "Health monitor status file not yet available.",
        }
    return status


@app.post("/ops/health-check", dependencies=[Depends(require_ops_token)])
def run_live_health_check(deep: bool = Query(default=False)) -> JSONResponse:
    pg = check_postgres_health(deep=deep)
    rd = check_redis_health()
    ok = bool(pg["ok"] and rd["ok"])
    return JSONResponse(
        status_code=200 if ok else 503,
        content={
            "status": "healthy" if ok else "degraded",
            "checked_at": datetime.now(UTC).isoformat(),
            "postgres": pg,
            "redis": rd,
        },
    )


@app.get("/ops/backups", dependencies=[Depends(require_ops_token)])
def get_backups(
    target: Literal["all", "postgres", "redis"] = Query(default="all"),
) -> dict[str, Any]:
    return {"target": target, "backups": list_backups(target)}


@app.post("/ops/backups/run", dependencies=[Depends(require_ops_token)])
def trigger_backup(body: BackupRunRequest) -> JSONResponse:
    if body.async_mode:
        queued: list[dict[str, str]] = []
        try:
            if body.target in ("all", "postgres"):
                job_id = str(uuid.uuid4())
                save_job_state(
                    job_id,
                    {
                        "job_id": job_id,
                        "task": "backup_database_task",
                        "status": "queued",
                        "updated_at": datetime.now(UTC).isoformat(),
                    },
                )
                backup_database_task.send(job_id)
                queued.append({"target": "postgres", "job_id": job_id})
            if body.target in ("all", "redis"):
                job_id = str(uuid.uuid4())
                save_job_state(
                    job_id,
                    {
                        "job_id": job_id,
                        "task": "backup_redis_task",
                        "status": "queued",
                        "updated_at": datetime.now(UTC).isoformat(),
                    },
                )
                backup_redis_task.send(job_id)
                queued.append({"target": "redis", "job_id": job_id})
            return JSONResponse(status_code=202, content={"status": "queued", "jobs": queued})
        except Exception as exc:
            logger.exception("Failed to enqueue backup job: %s", exc)
            raise HTTPException(
                status_code=503,
                detail="Background queue is unavailable; retry with async_mode=false.",
            ) from exc

    results: dict[str, Any] = {}
    with recovery_lock(timeout_seconds=60):
        if body.target in ("all", "postgres"):
            results["postgres"] = backup_postgres(kind="manual")
        if body.target in ("all", "redis"):
            results["redis"] = backup_redis(kind="manual")
    ok = all(item.get("ok", False) for item in results.values())
    return JSONResponse(
        status_code=200 if ok else 500,
        content={"status": "ok" if ok else "failed", "results": results},
    )


@app.post("/ops/repair", dependencies=[Depends(require_ops_token)])
def trigger_repair(body: RepairRequest) -> JSONResponse:
    if body.action == "restore" and not body.confirm:
        raise HTTPException(
            status_code=400,
            detail="Destructive restore requires confirm=true.",
        )
    if body.action == "restore" and body.backup_file and body.target == "all":
        raise HTTPException(
            status_code=400,
            detail="Specify target='postgres' or target='redis' when selecting backup_file.",
        )

    results: dict[str, Any] = {}
    with recovery_lock(timeout_seconds=90):
        if body.action == "repair":
            if body.target in ("all", "postgres"):
                results["postgres"] = repair_postgres_soft()
            if body.target in ("all", "redis"):
                results["redis"] = repair_redis_soft()
        else:
            if body.target in ("all", "postgres"):
                results["postgres"] = restore_postgres_from_backup(body.backup_file)
            if body.target in ("all", "redis"):
                results["redis"] = restore_redis_from_backup(body.backup_file)

    ok = all(item.get("ok", False) for item in results.values())
    return JSONResponse(
        status_code=200 if ok else 500,
        content={
            "status": "ok" if ok else "failed",
            "action": body.action,
            "results": results,
        },
    )


# ---------------------------------------------------------------------------
# Multi-Provider Storage Management (internal X-Ops-Token protected)
# ---------------------------------------------------------------------------


@app.get("/internal/storage", dependencies=[Depends(require_ops_token)])
async def storage_list() -> dict[str, Any]:
    items = await asyncio.to_thread(list_storage_providers)
    inflight = await asyncio.to_thread(get_inflight_map, [it["id"] for it in items])
    routing = score_candidates(items, file_size_bytes=10 * 1024 * 1024, inflight_map=inflight)
    spool = await asyncio.to_thread(get_spool_stats)
    files_summary = await asyncio.to_thread(get_files_summary)
    return {
        "items": items,
        "summary": compute_storage_summary(items),
        "routing": routing,
        "spool": spool,
        "filesSummary": files_summary,
    }


@app.get("/internal/storage/routing", dependencies=[Depends(require_ops_token)])
async def storage_routing_plan(
    size_bytes: int = Query(default=10 * 1024 * 1024, ge=1),
) -> dict[str, Any]:
    candidates = await asyncio.to_thread(get_routing_snapshot, size_bytes)
    return {
        "fileSizeBytes": str(size_bytes),
        "candidates": candidates,
    }


@app.post("/internal/storage/s3", status_code=201, dependencies=[Depends(require_ops_token)])
async def storage_create_s3(body: S3StorageCreateRequest) -> dict[str, Any]:
    cfg: dict[str, Any] = {
        "endpointUrl": (body.endpointUrl or "").strip() or None,
        "region": body.region.strip(),
        "bucket": body.bucket.strip(),
        "accessKeyId": body.accessKeyId.strip(),
        "secretAccessKey": body.secretAccessKey.strip(),
        "prefix": body.prefix.strip(),
        "forcePathStyle": body.forcePathStyle,
        "quotaBytes": body.quotaBytes,
    }
    try:
        probe = await probe_s3_storage(cfg)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    public_meta = {
        "endpointUrl": cfg["endpointUrl"] or f"https://s3.{cfg['region']}.amazonaws.com",
        "region": cfg["region"],
        "bucket": cfg["bucket"],
        "prefix": cfg["prefix"] or None,
        "forcePathStyle": cfg["forcePathStyle"],
        "accessKeyMasked": mask_identifier(cfg["accessKeyId"]),
        "metricsTruncated": bool(probe.get("truncated", False)),
    }
    item = await asyncio.to_thread(
        create_storage_provider,
        name=body.name,
        provider="s3",
        config=cfg,
        public_meta=public_meta,
        status="connected",
        used_bytes=probe["usedBytes"],
        total_bytes=probe["totalBytes"],
        object_count=probe["objectCount"],
        last_latency_ms=probe["latencyMs"],
        last_checked_at=datetime.now(UTC),
        is_default=body.isDefault,
        created_by_id=body.createdById,
    )
    await realtime_hub.publish_event("storage.changed", {"op": "INSERT", "id": item["id"], "provider": "s3"})
    return item


@app.post("/internal/storage/r2", status_code=201, dependencies=[Depends(require_ops_token)])
async def storage_create_r2(body: R2StorageCreateRequest) -> dict[str, Any]:
    cfg: dict[str, Any] = {
        "accountId": body.accountId.strip(),
        "bucket": body.bucket.strip(),
        "accessKeyId": body.accessKeyId.strip(),
        "secretAccessKey": body.secretAccessKey.strip(),
        "cloudflareApiToken": (body.cloudflareApiToken or "").strip() or None,
        "prefix": body.prefix.strip(),
        "quotaBytes": body.quotaBytes,
    }
    try:
        probe = await probe_r2_storage(cfg)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    public_meta = {
        "accountIdMasked": mask_identifier(cfg["accountId"], 4, 4),
        "endpointUrl": f"https://{cfg['accountId']}.r2.cloudflarestorage.com",
        "region": "auto",
        "bucket": cfg["bucket"],
        "prefix": cfg["prefix"] or None,
        "accessKeyMasked": mask_identifier(cfg["accessKeyId"]),
        "hasUsageApiToken": bool(cfg["cloudflareApiToken"]),
        "metricsSource": probe.get("metricsSource", "s3_scan"),
        "metricsTruncated": bool(probe.get("truncated", False)),
    }
    item = await asyncio.to_thread(
        create_storage_provider,
        name=body.name,
        provider="r2",
        config=cfg,
        public_meta=public_meta,
        status="connected",
        used_bytes=probe["usedBytes"],
        total_bytes=probe["totalBytes"],
        object_count=probe["objectCount"],
        last_latency_ms=probe["latencyMs"],
        last_checked_at=datetime.now(UTC),
        is_default=body.isDefault,
        created_by_id=body.createdById,
    )
    await realtime_hub.publish_event("storage.changed", {"op": "INSERT", "id": item["id"], "provider": "r2"})
    return item


@app.post("/internal/storage/gdrive", status_code=201, dependencies=[Depends(require_ops_token)])
async def storage_create_gdrive(body: GDriveStorageCreateRequest) -> dict[str, Any]:
    cfg: dict[str, Any] = {
        "authMode": body.authMode,
        "clientId": (body.clientId or "").strip() or None,
        "clientSecret": (body.clientSecret or "").strip() or None,
        "refreshToken": (body.refreshToken or "").strip() or None,
        "serviceAccountJson": (body.serviceAccountJson or "").strip() or None,
        "folderId": (body.folderId or "").strip() or None,
    }
    try:
        probe = await probe_gdrive_storage(
            cfg,
            create_folder_if_missing=body.createFolderIfMissing,
            folder_name=body.folderName,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if probe.get("folderId"):
        cfg["folderId"] = probe["folderId"]

    public_meta = {
        "authMode": body.authMode,
        "accountEmail": probe.get("accountEmail"),
        "displayName": probe.get("displayName"),
        "folderId": probe.get("folderId"),
        "folderName": probe.get("folderName"),
    }
    item = await asyncio.to_thread(
        create_storage_provider,
        name=body.name,
        provider="gdrive",
        config=cfg,
        public_meta=public_meta,
        status="connected",
        used_bytes=probe["usedBytes"],
        total_bytes=probe["totalBytes"],
        object_count=probe["objectCount"],
        last_latency_ms=probe["latencyMs"],
        last_checked_at=datetime.now(UTC),
        is_default=body.isDefault,
        created_by_id=body.createdById,
    )
    await realtime_hub.publish_event(
        "storage.changed", {"op": "INSERT", "id": item["id"], "provider": "gdrive"}
    )
    return item


@app.post(
    "/internal/storage/telegram/start",
    status_code=201,
    dependencies=[Depends(require_ops_token)],
)
async def storage_telegram_start(body: TelegramStartLoginRequest) -> dict[str, Any]:
    provider_id = f"stg_{uuid.uuid4().hex[:16]}"
    try:
        res = await tg_start_login(provider_id, body.apiId, body.apiHash, body.phone)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    item = await asyncio.to_thread(
        create_storage_provider,
        provider_id=provider_id,
        name=body.name,
        provider="telegram",
        config={
            "apiId": body.apiId,
            "apiHash": body.apiHash.strip(),
            "phone": body.phone.strip(),
        },
        public_meta={
            "phoneMasked": res.get("phoneMasked"),
            "targetPeerId": "0",
            "targetPeerTitle": "Saved Messages",
            "targetPeerKind": "saved",
        },
        status="awaiting_code",
        is_default=body.isDefault,
        created_by_id=body.createdById,
    )
    await realtime_hub.publish_event(
        "storage.changed", {"op": "INSERT", "id": item["id"], "provider": "telegram"}
    )
    return {"phase": "awaiting_code", "item": item}


@app.post(
    "/internal/storage/telegram/{provider_id}/verify-code",
    dependencies=[Depends(require_ops_token)],
)
async def storage_telegram_verify_code(
    provider_id: str, body: TelegramVerifyCodeRequest
) -> dict[str, Any]:
    row = await asyncio.to_thread(get_storage_row, provider_id, False)
    if not row or row.get("provider") != "telegram":
        raise HTTPException(status_code=404, detail="Telegram storage provider not found.")
    try:
        res = await tg_verify_code(provider_id, body.code)
    except Exception as exc:
        await asyncio.to_thread(
            update_storage_provider,
            provider_id,
            last_error=str(exc),
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if res["phase"] == "awaiting_password":
        item = await asyncio.to_thread(
            update_storage_provider,
            provider_id,
            status="awaiting_password",
            clear_error=True,
            public_meta={
                "phoneMasked": res.get("phoneMasked"),
                "twoFactorHint": res.get("hint"),
            },
        )
        await realtime_hub.publish_event(
            "storage.changed", {"op": "UPDATE", "id": provider_id, "provider": "telegram"}
        )
        return {"phase": "awaiting_password", "hint": res.get("hint"), "item": item}

    item = await asyncio.to_thread(
        update_storage_provider,
        provider_id,
        status="connected",
        clear_error=True,
        config=res["config"],
        public_meta=res["publicMeta"],
        last_checked_at=datetime.now(UTC),
    )
    await realtime_hub.publish_event(
        "storage.changed", {"op": "UPDATE", "id": provider_id, "provider": "telegram"}
    )
    return {"phase": "connected", "item": item}


@app.post(
    "/internal/storage/telegram/{provider_id}/verify-password",
    dependencies=[Depends(require_ops_token)],
)
async def storage_telegram_verify_password(
    provider_id: str, body: TelegramVerifyPasswordRequest
) -> dict[str, Any]:
    row = await asyncio.to_thread(get_storage_row, provider_id, False)
    if not row or row.get("provider") != "telegram":
        raise HTTPException(status_code=404, detail="Telegram storage provider not found.")
    try:
        res = await tg_verify_password(provider_id, body.password)
    except Exception as exc:
        await asyncio.to_thread(
            update_storage_provider,
            provider_id,
            last_error=str(exc),
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    item = await asyncio.to_thread(
        update_storage_provider,
        provider_id,
        status="connected",
        clear_error=True,
        config=res["config"],
        public_meta=res["publicMeta"],
        last_checked_at=datetime.now(UTC),
    )
    await realtime_hub.publish_event(
        "storage.changed", {"op": "UPDATE", "id": provider_id, "provider": "telegram"}
    )
    return {"phase": "connected", "item": item}


@app.get(
    "/internal/storage/telegram/{provider_id}/dialogs",
    dependencies=[Depends(require_ops_token)],
)
async def storage_telegram_dialogs(provider_id: str) -> dict[str, Any]:
    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded or loaded[0].get("provider") != "telegram":
        raise HTTPException(status_code=404, detail="Telegram storage provider not found.")
    _row, cfg = loaded
    try:
        dialogs = await tg_list_dialogs(cfg)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"dialogs": dialogs}


@app.post(
    "/internal/storage/telegram/{provider_id}/channels",
    status_code=201,
    dependencies=[Depends(require_ops_token)],
)
async def storage_telegram_create_channel(
    provider_id: str, body: TelegramCreateChannelRequest
) -> dict[str, Any]:
    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded or loaded[0].get("provider") != "telegram":
        raise HTTPException(status_code=404, detail="Telegram storage provider not found.")
    row, cfg = loaded
    try:
        channel = await tg_create_storage_channel(cfg, body.title, body.about)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    item = None
    if body.setAsTarget:
        cfg["targetPeerId"] = int(channel["peerId"])
        cfg["targetPeerTitle"] = channel["title"]
        cfg["targetPeerKind"] = "channel"
        cfg["targetAccessHash"] = channel["accessHash"]
        meta = json.loads(row.get("publicMeta") or "{}") if isinstance(row.get("publicMeta"), str) else {}
        meta.update(
            {
                "targetPeerId": channel["peerId"],
                "targetPeerTitle": channel["title"],
                "targetPeerKind": "channel",
                "targetUsername": channel.get("username"),
            }
        )
        item = await asyncio.to_thread(
            update_storage_provider,
            provider_id,
            config=cfg,
            public_meta=meta,
            clear_error=True,
        )
        await realtime_hub.publish_event(
            "storage.changed", {"op": "UPDATE", "id": provider_id, "provider": "telegram"}
        )
    return {"channel": channel, "item": item}


@app.post(
    "/internal/storage/telegram/{provider_id}/target",
    dependencies=[Depends(require_ops_token)],
)
async def storage_telegram_select_target(
    provider_id: str, body: TelegramSelectTargetRequest
) -> dict[str, Any]:
    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded or loaded[0].get("provider") != "telegram":
        raise HTTPException(status_code=404, detail="Telegram storage provider not found.")
    row, cfg = loaded
    cfg["targetPeerId"] = body.peerId
    cfg["targetPeerTitle"] = body.title.strip()
    cfg["targetPeerKind"] = body.kind
    cfg["targetAccessHash"] = body.accessHash

    meta = json.loads(row.get("publicMeta") or "{}") if isinstance(row.get("publicMeta"), str) else {}
    meta.update(
        {
            "targetPeerId": str(body.peerId),
            "targetPeerTitle": body.title.strip(),
            "targetPeerKind": body.kind,
            "targetUsername": body.username,
        }
    )
    item = await asyncio.to_thread(
        update_storage_provider,
        provider_id,
        config=cfg,
        public_meta=meta,
    )
    await realtime_hub.publish_event(
        "storage.changed", {"op": "UPDATE", "id": provider_id, "provider": "telegram"}
    )
    return item


@app.patch("/internal/storage/{provider_id}", dependencies=[Depends(require_ops_token)])
async def storage_update(provider_id: str, body: StorageUpdateRequest) -> dict[str, Any]:
    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded:
        raise HTTPException(status_code=404, detail="Storage provider not found.")
    row, cfg = loaded

    new_cfg = None
    set_total = False
    new_total = None
    if body.quotaBytes is not None and row["provider"] in ("s3", "r2"):
        cfg["quotaBytes"] = body.quotaBytes
        new_cfg = cfg
        set_total = True
        new_total = body.quotaBytes

    item = await asyncio.to_thread(
        update_storage_provider,
        provider_id,
        name=body.name,
        is_enabled=body.isEnabled,
        is_default=body.isDefault,
        config=new_cfg,
        total_bytes=new_total,
        set_total_bytes=set_total,
        is_telegram_premium=body.isTelegramPremium,
    )
    await realtime_hub.publish_event(
        "storage.changed", {"op": "UPDATE", "id": provider_id, "provider": row["provider"]}
    )
    return item  # type: ignore[return-value]


@app.post("/internal/storage/{provider_id}/sync", dependencies=[Depends(require_ops_token)])
async def storage_sync(provider_id: str) -> dict[str, Any]:
    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded:
        raise HTTPException(status_code=404, detail="Storage provider not found.")
    row, cfg = loaded
    provider = row["provider"]
    meta = json.loads(row.get("publicMeta") or "{}") if isinstance(row.get("publicMeta"), str) else {}

    try:
        if provider == "s3":
            probe = await probe_s3_storage(cfg)
            meta["metricsTruncated"] = bool(probe.get("truncated", False))
            item = await asyncio.to_thread(
                update_storage_provider,
                provider_id,
                status="connected",
                clear_error=True,
                public_meta=meta,
                used_bytes=probe["usedBytes"],
                total_bytes=probe["totalBytes"],
                set_total_bytes=True,
                object_count=probe["objectCount"],
                last_latency_ms=probe["latencyMs"],
                last_checked_at=datetime.now(UTC),
            )
        elif provider == "r2":
            probe = await probe_r2_storage(cfg)
            meta["metricsSource"] = probe.get("metricsSource", "s3_scan")
            meta["metricsTruncated"] = bool(probe.get("truncated", False))
            item = await asyncio.to_thread(
                update_storage_provider,
                provider_id,
                status="connected",
                clear_error=True,
                public_meta=meta,
                used_bytes=probe["usedBytes"],
                total_bytes=probe["totalBytes"],
                set_total_bytes=True,
                object_count=probe["objectCount"],
                last_latency_ms=probe["latencyMs"],
                last_checked_at=datetime.now(UTC),
            )
        elif provider == "gdrive":
            probe = await probe_gdrive_storage(cfg)
            meta.update(
                {
                    "accountEmail": probe.get("accountEmail"),
                    "displayName": probe.get("displayName"),
                    "folderId": probe.get("folderId"),
                    "folderName": probe.get("folderName"),
                }
            )
            item = await asyncio.to_thread(
                update_storage_provider,
                provider_id,
                status="connected",
                clear_error=True,
                public_meta=meta,
                used_bytes=probe["usedBytes"],
                total_bytes=probe["totalBytes"],
                set_total_bytes=True,
                object_count=probe["objectCount"],
                last_latency_ms=probe["latencyMs"],
                last_checked_at=datetime.now(UTC),
            )
        elif provider == "telegram":
            probe = await probe_telegram_storage(cfg)
            meta.update(
                {
                    "userId": probe.get("userId"),
                    "firstName": probe.get("firstName"),
                    "username": probe.get("username"),
                }
            )
            item = await asyncio.to_thread(
                update_storage_provider,
                provider_id,
                status="connected",
                clear_error=True,
                public_meta=meta,
                used_bytes=probe["usedBytes"],
                total_bytes=None,
                set_total_bytes=True,
                object_count=probe["objectCount"],
                last_latency_ms=probe["latencyMs"],
                last_checked_at=datetime.now(UTC),
            )
        else:
            raise HTTPException(status_code=400, detail=f"Unsupported provider: {provider}")
    except HTTPException:
        raise
    except Exception as exc:
        item = await asyncio.to_thread(
            update_storage_provider,
            provider_id,
            status="error",
            last_error=str(exc),
            last_checked_at=datetime.now(UTC),
        )
        await realtime_hub.publish_event(
            "storage.changed", {"op": "UPDATE", "id": provider_id, "provider": provider, "status": "error"}
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    await realtime_hub.publish_event(
        "storage.changed", {"op": "UPDATE", "id": provider_id, "provider": provider, "status": "connected"}
    )
    return item  # type: ignore[return-value]


@app.get("/internal/storage/{provider_id}/objects", dependencies=[Depends(require_ops_token)])
async def storage_objects(
    provider_id: str,
    prefix: str = Query(default=""),
    limit: int = Query(default=25, ge=1, le=100),
) -> dict[str, Any]:
    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded:
        raise HTTPException(status_code=404, detail="Storage provider not found.")
    row, cfg = loaded
    if row["provider"] not in ("s3", "r2"):
        return {"objects": []}
    try:
        objects = await list_bucket_objects(cfg, is_r2=(row["provider"] == "r2"), prefix=prefix, limit=limit)
        return {"objects": objects}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/internal/storage/{provider_id}", dependencies=[Depends(require_ops_token)])
async def storage_delete(
    provider_id: str,
    logout_telegram: bool = Query(default=False),
) -> dict[str, Any]:
    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded:
        raise HTTPException(status_code=404, detail="Storage provider not found.")
    row, cfg = loaded
    if logout_telegram and row["provider"] == "telegram":
        await tg_logout_session(cfg)

    deleted = await asyncio.to_thread(delete_storage_provider, provider_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Storage provider not found.")
    await realtime_hub.publish_event(
        "storage.changed", {"op": "DELETE", "id": provider_id, "provider": row["provider"]}
    )
    return {"ok": True, "id": provider_id}


# ---------------------------------------------------------------------------
# Opaque Encrypted Media Tickets, Direct Streaming, Chunked Uploads & Lifecycle
# ---------------------------------------------------------------------------

_UPLOAD_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,128}$")
_HEX_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")


def _media_upload_ttl_seconds() -> int:
    hours = int(getattr(settings, "media_upload_ttl_hours", 24) or 24)
    return max(3600, min(7 * 86400, hours * 3600))


def _media_default_chunk_size() -> int:
    raw = int(getattr(settings, "media_chunk_size_bytes", 1024 * 1024) or (1024 * 1024))
    return max(65536, min(16 * 1024 * 1024, raw))


def _media_max_chunks() -> int:
    raw = int(getattr(settings, "media_max_chunks", 4096) or 4096)
    return max(16, min(16384, raw))


def _media_per_user_quota_bytes() -> int:
    raw = int(getattr(settings, "media_per_user_quota_bytes", 5 * 1024 * 1024 * 1024) or 0)
    return max(0, raw)


def _is_user_authorized_for_file_sync(
    file_id: str,
    user_id: str,
    *,
    require_recipient: bool = False,
) -> tuple[bool, dict[str, Any] | None]:
    row = get_relay_file_row(file_id)
    if not row:
        return False, None
    if require_recipient:
        if str(row.get("recipientId") or "") == user_id:
            return True, row
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=3) as conn:
            caps = _get_media_schema_caps(conn)
            if caps.get("relayFileRecipient"):
                with conn.cursor() as cur:
                    cur.execute(
                        '''
                        SELECT 1 FROM public."relayFileRecipient"
                        WHERE "fileId" = %s AND "recipientId" = %s
                        LIMIT 1
                        ''',
                        (file_id, user_id),
                    )
                    if cur.fetchone():
                        return True, row
            if caps.get("conversationId") and row.get("conversationId"):
                with conn.cursor() as cur:
                    cur.execute(
                        '''
                        SELECT 1 FROM public."conversationMember"
                        WHERE "conversationId" = %s AND "userId" = %s
                        LIMIT 1
                        ''',
                        (str(row["conversationId"]), user_id),
                    )
                    if cur.fetchone():
                        return True, row
        return False, row

    try:
        return is_user_authorized_for_file(file_id, user_id), row
    except Exception:
        if row.get("senderId") and str(row["senderId"]) == user_id:
            return True, row
        return str(row.get("recipientId") or "") == user_id, row


def _check_user_media_quota_sync(user_id: str, incoming_bytes: int) -> tuple[bool, int, int]:
    quota = _media_per_user_quota_bytes()
    if quota <= 0:
        return True, 0, 0
    used = get_user_active_storage_bytes(user_id)
    return (used + incoming_bytes) <= quota, used, quota


def _extract_media_ticket_token(
    request: Request,
    authorization: str | None = None,
    x_media_ticket: str | None = None,
    ticket_query: str | None = None,
) -> str:
    if x_media_ticket and x_media_ticket.strip():
        return x_media_ticket.strip()
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    if ticket_query and ticket_query.strip():
        return ticket_query.strip()
    return request.query_params.get("ticket", "").strip()


async def _require_media_ticket(
    request: Request,
    *,
    expected_action: str | None = None,
    file_id: str | None = None,
    upload_id: str | None = None,
) -> dict[str, Any]:
    token = _extract_media_ticket_token(
        request,
        authorization=request.headers.get("authorization"),
        x_media_ticket=request.headers.get("x-media-ticket"),
        ticket_query=request.query_params.get("ticket"),
    )
    if not token:
        raise HTTPException(status_code=401, detail="Missing media ticket.")
    ticket = await realtime_hub.consume_media_ticket(
        token,
        expected_action=expected_action,
        file_id=file_id,
        upload_id=upload_id,
        single_use=False,
    )
    if not ticket:
        raise HTTPException(status_code=401, detail="Invalid, expired, or out-of-scope media ticket.")

    auth_ok, auth_reason = await realtime_hub.verify_client_auth(
        str(ticket.get("userId", "")),
        str(ticket["sessionId"]) if ticket.get("sessionId") else None,
    )
    if not auth_ok:
        raise HTTPException(status_code=403, detail=auth_reason)
    return ticket


async def _stage_file_response_with_range(
    request: Request,
    *,
    file_path: Path,
    file_id: str,
    sha256: str,
    cleanup_path: str | None,
) -> StreamingResponse:
    file_size = file_path.stat().st_size
    range_header = (request.headers.get("range") or "").strip()
    start = 0
    end = max(0, file_size - 1)
    status_code = 200
    headers = {
        "Accept-Ranges": "bytes",
        "X-Relay-Ciphertext-Sha256": sha256,
        "X-Relay-File-Id": file_id,
        "Content-Disposition": f'attachment; filename="{file_id}.enc"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    }

    if range_header.lower().startswith("bytes=") and file_size > 0:
        spec = range_header[6:].split(",", 1)[0].strip()
        if "-" in spec:
            left, right = spec.split("-", 1)
            try:
                if left == "" and right:
                    suffix_len = int(right)
                    start = max(0, file_size - suffix_len)
                    end = file_size - 1
                else:
                    start = int(left) if left else 0
                    end = int(right) if right else file_size - 1
            except ValueError as exc:
                if cleanup_path:
                    delete_spool_file(cleanup_path)
                raise HTTPException(status_code=416, detail="Invalid Range header.") from exc
            if start < 0 or start >= file_size or end < start:
                if cleanup_path:
                    delete_spool_file(cleanup_path)
                raise HTTPException(
                    status_code=416,
                    detail="Requested range not satisfiable.",
                    headers={"Content-Range": f"bytes */{file_size}"},
                )
            end = min(end, file_size - 1)
            status_code = 206
            headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"

    content_length = (end - start + 1) if file_size > 0 else 0
    headers["Content-Length"] = str(content_length)

    async def _stream_range() -> AsyncIterator[bytes]:
        chunk_bytes = 512 * 1024
        remaining = content_length
        try:
            def _open_and_seek():
                handle = open(file_path, "rb")
                if start > 0:
                    handle.seek(start)
                return handle

            fh = await asyncio.to_thread(_open_and_seek)
            try:
                while remaining > 0:
                    to_read = min(chunk_bytes, remaining)
                    data = await asyncio.to_thread(fh.read, to_read)
                    if not data:
                        break
                    remaining -= len(data)
                    yield data
            finally:
                await asyncio.to_thread(fh.close)
        finally:
            if cleanup_path:
                delete_spool_file(cleanup_path)

    return StreamingResponse(
        _stream_range(),
        status_code=status_code,
        media_type="application/octet-stream",
        headers=headers,
    )


def _compute_contiguous_offset(chunks: list[dict[str, Any]], total_chunks: int) -> int:
    by_idx = {int(c["chunkIndex"]): int(c["sizeBytes"]) for c in chunks}
    offset = 0
    for idx in range(total_chunks):
        sz = by_idx.get(idx)
        if sz is None:
            break
        offset += sz
    return offset


@app.post("/internal/media/ticket", dependencies=[Depends(require_ops_token)])
async def create_media_ticket(body: MediaTicketRequest) -> dict[str, Any]:
    def _validate() -> tuple[bool, str, list[str]]:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=3) as conn:
            if not _user_is_not_banned_sync(conn, body.userId):
                return False, "User is banned or unavailable.", []
            recipients = list(body.recipientIds)
            if body.conversationId:
                with conn.cursor() as cur:
                    cur.execute(
                        'SELECT "userId" FROM public."conversationMember" WHERE "conversationId" = %s',
                        (body.conversationId,),
                    )
                    members = [str(r[0]) for r in cur.fetchall()]
                if body.userId not in members:
                    return False, "User is not a member of this conversation.", []
                if body.action == "upload" and not recipients:
                    recipients = [uid for uid in members if uid != body.userId] or [body.userId]
            return True, "ok", recipients

    ok, err, recipients = await asyncio.to_thread(_validate)
    if not ok:
        raise HTTPException(status_code=403, detail=err)

    if body.action == "download":
        if not body.fileId:
            raise HTTPException(status_code=400, detail="fileId is required for download tickets.")
        authorized, row = await asyncio.to_thread(
            _is_user_authorized_for_file_sync,
            body.fileId,
            body.userId,
        )
        if not row:
            raise HTTPException(status_code=404, detail="File not found.")
        if not authorized:
            raise HTTPException(status_code=403, detail="User is not authorized to download this file.")

    return await realtime_hub.issue_media_ticket(
        {
            **body.model_dump(),
            "recipientIds": recipients,
        }
    )


@app.post("/api/media/upload", status_code=202)
async def public_media_upload(
    request: Request,
    recipient_id: str | None = Query(default=None, max_length=128),
    expected_sha256: str | None = Query(default=None, max_length=128),
) -> JSONResponse:
    """Ticket-authenticated direct binary upload streaming straight into /spool -> Dramatiq."""
    ticket = await _require_media_ticket(request, expected_action="upload")
    user_id = str(ticket["userId"])
    ticket_recipients = [str(r) for r in (ticket.get("recipientIds") or []) if r]
    primary_recipient = (recipient_id or "").strip() or (
        ticket_recipients[0] if ticket_recipients else user_id
    )
    if ticket_recipients and primary_recipient not in ticket_recipients and primary_recipient != user_id:
        raise HTTPException(status_code=403, detail="Recipient is outside ticket scope.")

    max_bytes = int(settings.spool_max_file_bytes)
    if ticket.get("maxBytes"):
        max_bytes = min(max_bytes, int(ticket["maxBytes"]))

    content_len_hdr = request.headers.get("content-length")
    if content_len_hdr:
        try:
            declared = int(content_len_hdr)
            if declared > max_bytes:
                raise HTTPException(status_code=413, detail="File exceeds allowed upload size limit.")
            quota_ok, used_b, quota_b = await asyncio.to_thread(_check_user_media_quota_sync, user_id, declared)
            if not quota_ok:
                raise HTTPException(
                    status_code=413,
                    detail=f"Storage quota exceeded ({used_b}/{quota_b} bytes).",
                )
        except ValueError:
            pass

    file_id = str(ticket.get("fileId") or f"fl_{uuid.uuid4().hex[:18]}")
    try:
        staged = await stage_stream_to_spool(file_id, request.stream(), max_bytes=max_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    exp_sha = (expected_sha256 or request.headers.get("x-expected-sha256") or "").strip().lower()
    if exp_sha and exp_sha != staged["ciphertextSha256"].lower():
        delete_spool_file(staged["spoolPath"])
        raise HTTPException(status_code=400, detail="Ciphertext SHA-256 mismatch; upload discarded.")

    quota_ok, _used_b, _quota_b = await asyncio.to_thread(
        _check_user_media_quota_sync, user_id, int(staged["sizeBytes"])
    )
    if not quota_ok:
        delete_spool_file(staged["spoolPath"])
        raise HTTPException(status_code=413, detail="Storage quota exceeded.")

    item = await asyncio.to_thread(
        create_staged_file,
        file_id=file_id,
        sender_id=user_id,
        recipient_id=primary_recipient,
        size_bytes=staged["sizeBytes"],
        ciphertext_sha256=staged["ciphertextSha256"],
        spool_path=staged["spoolPath"],
        conversation_id=ticket.get("conversationId"),
    )
    all_recipients = sorted(set(ticket_recipients or [primary_recipient]))
    if all_recipients:
        await asyncio.to_thread(add_file_recipients, file_id, all_recipients)
    await realtime_hub.publish_event(
        "files.changed", {"op": "INSERT", "id": file_id, "status": "staged"}, admin_only=True
    )

    try:
        upload_staged_file_task.send(file_id)
    except Exception as exc:
        logger.warning("Failed enqueueing upload_staged_file_task for %s: %s", file_id, exc)
        raise HTTPException(
            status_code=503,
            detail="Background upload queue unavailable; file remains staged.",
        ) from exc

    return JSONResponse(
        status_code=202,
        content={"file": item, "fileId": file_id, "sha256": staged["ciphertextSha256"], "queued": True},
        headers={
            "X-Relay-File-Id": file_id,
            "X-Relay-Ciphertext-Sha256": staged["ciphertextSha256"],
        },
    )


@app.post("/api/media/uploads/init", status_code=201)
async def public_chunked_upload_init(
    request: Request,
    body: ChunkedUploadInitRequest,
) -> JSONResponse:
    """Initialize a resumable chunked encrypted blob upload via app.storage."""
    ticket = await _require_media_ticket(request, expected_action="upload")
    user_id = str(ticket["userId"])

    max_bytes = int(settings.spool_max_file_bytes)
    if ticket.get("maxBytes"):
        max_bytes = min(max_bytes, int(ticket["maxBytes"]))
    if body.sizeBytes > max_bytes:
        raise HTTPException(status_code=413, detail="File exceeds allowed upload size limit.")

    quota_ok, used_b, quota_b = await asyncio.to_thread(
        _check_user_media_quota_sync, user_id, body.sizeBytes
    )
    if not quota_ok:
        raise HTTPException(
            status_code=413,
            detail=f"Storage quota exceeded ({used_b}/{quota_b} bytes).",
        )

    chunk_size = int(body.chunkSizeBytes or _media_default_chunk_size())
    total_chunks = (body.sizeBytes + chunk_size - 1) // chunk_size
    if total_chunks > _media_max_chunks():
        raise HTTPException(
            status_code=400,
            detail=f"Too many chunks ({total_chunks}); increase chunkSizeBytes.",
        )

    ticket_recipients = [str(r) for r in (ticket.get("recipientIds") or []) if r]
    requested_recipients = [r.strip() for r in body.recipientIds if r.strip()]
    if body.recipientId and body.recipientId.strip():
        requested_recipients.insert(0, body.recipientId.strip())
    recipients = sorted(set(requested_recipients or ticket_recipients or [user_id]))
    if ticket_recipients:
        outside = [r for r in recipients if r not in ticket_recipients and r != user_id]
        if outside:
            raise HTTPException(status_code=403, detail="Recipient is outside ticket scope.")
    primary_recipient = recipients[0]
    conv_id = body.conversationId or ticket.get("conversationId")

    expected_sha = (body.expectedSha256 or "").strip().lower()
    if expected_sha and not _HEX_SHA256_RE.fullmatch(expected_sha):
        raise HTTPException(status_code=400, detail="expectedSha256 must be a 64-character hex digest.")

    file_id = str(ticket.get("fileId") or f"fl_{uuid.uuid4().hex[:18]}")
    upload_id = f"up_{uuid.uuid4().hex[:20]}"
    expires_at = (datetime.now(UTC) + timedelta(seconds=_media_upload_ttl_seconds())).isoformat()

    created = await asyncio.to_thread(
        init_chunked_upload,
        sender_id=user_id,
        recipient_id=primary_recipient,
        total_size_bytes=body.sizeBytes,
        chunk_size_bytes=chunk_size,
        total_chunks=total_chunks,
        expected_sha256=expected_sha,
        file_id=file_id,
        upload_id=upload_id,
        conversation_id=conv_id,
    )
    if recipients:
        await asyncio.to_thread(add_file_recipients, file_id, recipients)

    return JSONResponse(
        status_code=201,
        content={
            "uploadId": upload_id,
            "fileId": file_id,
            "sizeBytes": body.sizeBytes,
            "chunkSizeBytes": chunk_size,
            "totalChunks": total_chunks,
            "uploadedChunks": [],
            "nextOffset": 0,
            "expiresAt": created.get("expiresAt") or expires_at,
        },
        headers={
            "X-Relay-File-Id": file_id,
            "X-Relay-Upload-Id": upload_id,
            "X-Relay-Upload-Offset": "0",
        },
    )


@app.put("/api/media/uploads/{upload_id}/chunks/{chunk_index}")
async def public_chunked_upload_part(
    upload_id: str,
    chunk_index: int,
    request: Request,
) -> JSONResponse:
    """Stream one encrypted chunk into /spool/chunks/<upload_id>/ (idempotent retry supported)."""
    if not _UPLOAD_ID_RE.fullmatch(upload_id):
        raise HTTPException(status_code=400, detail="Invalid upload ID.")
    ticket = await _require_media_ticket(request, expected_action="upload", upload_id=upload_id)
    row = await asyncio.to_thread(get_file_by_upload_id, upload_id)
    if not row:
        raise HTTPException(status_code=404, detail="Upload session not found or expired.")
    if str(row.get("senderId") or "") != str(ticket["userId"]):
        raise HTTPException(status_code=403, detail="Upload belongs to a different user.")
    if row["status"] != "uploading_chunks":
        raise HTTPException(status_code=409, detail=f"Upload is already {row['status']}.")

    total_chunks = int(row.get("totalChunks") or 0)
    chunk_size_cap = int(row.get("chunkSizeBytes") or _media_default_chunk_size())
    if chunk_index < 0 or chunk_index >= total_chunks:
        raise HTTPException(status_code=400, detail=f"chunk_index must be in 0..{max(0, total_chunks - 1)}.")

    try:
        staged_chunk = await stage_upload_chunk(
            upload_id,
            chunk_index,
            request.stream(),
            max_chunk_bytes=chunk_size_cap,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    expected_chunk_sha = (request.headers.get("x-chunk-sha256") or "").strip().lower()
    if expected_chunk_sha and expected_chunk_sha != str(staged_chunk["sha256"]).lower():
        delete_spool_file(staged_chunk["spoolPath"])
        raise HTTPException(status_code=400, detail="Chunk SHA-256 mismatch.")

    file_id = str(row["id"])
    recorded = await asyncio.to_thread(
        record_upload_chunk,
        file_id=file_id,
        chunk_index=chunk_index,
        size_bytes=int(staged_chunk["sizeBytes"]),
        sha256=str(staged_chunk["sha256"]),
        spool_path=str(staged_chunk["spoolPath"]),
    )
    all_chunks = await asyncio.to_thread(list_upload_chunks, file_id)
    next_offset = _compute_contiguous_offset(all_chunks, total_chunks)

    return JSONResponse(
        status_code=200,
        content={
            "uploadId": upload_id,
            "fileId": file_id,
            "chunkIndex": chunk_index,
            "sizeBytes": int(staged_chunk["sizeBytes"]),
            "sha256": str(staged_chunk["sha256"]),
            "receivedChunks": int(recorded["receivedChunks"]),
            "totalChunks": total_chunks,
            "nextOffset": next_offset,
        },
        headers={
            "X-Relay-File-Id": file_id,
            "X-Relay-Upload-Id": upload_id,
            "X-Relay-Upload-Offset": str(next_offset),
        },
    )


@app.post("/api/media/uploads/{upload_id}/complete", status_code=202)
async def public_chunked_upload_complete(
    upload_id: str,
    request: Request,
    body: ChunkedUploadCompleteRequest | None = None,
) -> JSONResponse:
    """Assemble uploaded chunks into /spool/incoming/{file_id}.enc, verify SHA-256, and enqueue cloud upload."""
    if not _UPLOAD_ID_RE.fullmatch(upload_id):
        raise HTTPException(status_code=400, detail="Invalid upload ID.")
    ticket = await _require_media_ticket(request, expected_action="upload", upload_id=upload_id)
    row = await asyncio.to_thread(get_file_by_upload_id, upload_id)
    if not row:
        raise HTTPException(status_code=404, detail="Upload session not found or expired.")
    if str(row.get("senderId") or "") != str(ticket["userId"]):
        raise HTTPException(status_code=403, detail="Upload belongs to a different user.")

    file_id = str(row["id"])
    if row["status"] in {"staged", "uploading", "stored"}:
        return JSONResponse(
            status_code=202,
            content={
                "ok": True,
                "idempotent": True,
                "fileId": file_id,
                "status": row["status"],
                "sha256": row.get("ciphertextSha256"),
            },
        )
    if row["status"] != "uploading_chunks":
        raise HTTPException(status_code=409, detail=f"Cannot complete upload in status '{row['status']}'.")

    total_chunks = int(row.get("totalChunks") or 0)
    chunks = await asyncio.to_thread(list_upload_chunks, file_id)
    by_idx = {int(c["chunkIndex"]): c for c in chunks}
    missing = [i for i in range(total_chunks) if i not in by_idx]
    if missing:
        raise HTTPException(
            status_code=409,
            detail=f"Upload incomplete; missing {len(missing)} chunk(s).",
        )

    ordered_paths = [str(by_idx[i]["spoolPath"]) for i in range(total_chunks)]
    max_bytes = int(settings.spool_max_file_bytes)
    if ticket.get("maxBytes"):
        max_bytes = min(max_bytes, int(ticket["maxBytes"]))

    try:
        assembled = await asyncio.to_thread(
            complete_chunked_upload,
            upload_id,
            file_id,
            ordered_paths,
            max_bytes=max_bytes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail="Failed assembling uploaded chunks.") from exc

    actual_size = int(assembled["sizeBytes"])
    actual_sha = str(assembled["ciphertextSha256"]).lower()
    expected_size = int(row["sizeBytes"])
    if expected_size > 0 and actual_size != expected_size:
        delete_spool_file(assembled["spoolPath"])
        raise HTTPException(
            status_code=400,
            detail=f"Assembled size ({actual_size}) does not match declared sizeBytes ({expected_size}).",
        )

    expected_sha = (
        (body.expectedSha256 if body else None)
        or str(row.get("ciphertextSha256") or "")
    ).strip().lower()
    if expected_sha and expected_sha != actual_sha:
        delete_spool_file(assembled["spoolPath"])
        raise HTTPException(status_code=400, detail="Assembled ciphertext SHA-256 mismatch.")

    updated = await asyncio.to_thread(
        finalize_chunked_upload,
        file_id=file_id,
        spool_path=str(assembled["spoolPath"]),
        size_bytes=actual_size,
        ciphertext_sha256=actual_sha,
    )
    await realtime_hub.publish_event(
        "files.changed", {"op": "UPDATE", "id": file_id, "status": "staged"}, admin_only=True
    )

    try:
        upload_staged_file_task.send(file_id)
    except Exception as exc:
        logger.warning("Failed enqueueing upload_staged_file_task for %s: %s", file_id, exc)
        raise HTTPException(
            status_code=503,
            detail="Background upload queue unavailable; assembled file remains staged.",
        ) from exc

    return JSONResponse(
        status_code=202,
        content={
            "ok": True,
            "fileId": file_id,
            "uploadId": upload_id,
            "sizeBytes": actual_size,
            "sha256": actual_sha,
            "status": updated["status"] if updated else "staged",
            "queued": True,
        },
        headers={
            "X-Relay-File-Id": file_id,
            "X-Relay-Ciphertext-Sha256": actual_sha,
        },
    )


@app.delete("/api/media/uploads/{upload_id}")
async def public_chunked_upload_abort(upload_id: str, request: Request) -> dict[str, Any]:
    """Abort an in-progress chunked upload and discard temporary chunks."""
    if not _UPLOAD_ID_RE.fullmatch(upload_id):
        raise HTTPException(status_code=400, detail="Invalid upload ID.")
    ticket = await _require_media_ticket(request, expected_action="upload", upload_id=upload_id)
    row = await asyncio.to_thread(get_file_by_upload_id, upload_id)
    if not row:
        return {"ok": True, "uploadId": upload_id, "alreadyAborted": True}
    if str(row.get("senderId") or "") != str(ticket["userId"]):
        raise HTTPException(status_code=403, detail="Upload belongs to a different user.")

    file_id = str(row["id"])
    await asyncio.to_thread(cleanup_upload_chunks, upload_id)
    await asyncio.to_thread(abort_chunked_upload, upload_id)
    return {"ok": True, "uploadId": upload_id, "fileId": file_id, "aborted": True}


@app.get("/api/media/{file_id}/download")
async def public_media_download(file_id: str, request: Request):
    """Ticket-authenticated streaming download with Range support and SHA-256 verification header."""
    ticket = await _require_media_ticket(request, expected_action="download", file_id=file_id)
    user_id = str(ticket["userId"])
    authorized, row = await asyncio.to_thread(_is_user_authorized_for_file_sync, file_id, user_id)
    if not row:
        raise HTTPException(status_code=404, detail="Encrypted file not found.")
    if not authorized:
        raise HTTPException(status_code=403, detail="Not authorized to download this file.")

    # Serve directly from spool if still freshly staged/uploading before cloud dispatch finishes.
    spool_path = row.get("spoolPath")
    if row["status"] in {"staged", "uploading"} and spool_path and Path(str(spool_path)).is_file():
        await asyncio.to_thread(touch_recipient_activity, user_id)
        return await _stage_file_response_with_range(
            request,
            file_path=Path(str(spool_path)),
            file_id=file_id,
            sha256=str(row["ciphertextSha256"]),
            cleanup_path=None,
        )

    if row["status"] != "stored":
        raise HTTPException(status_code=404, detail="Stored encrypted file not available yet.")

    provider_id = row.get("storageProviderId")
    remote_key = row.get("remoteKey")
    if not provider_id or not remote_key:
        raise HTTPException(status_code=404, detail="Cloud object reference missing.")

    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded:
        raise HTTPException(status_code=404, detail="Assigned storage provider no longer exists.")
    provider_row, cfg = loaded
    remote_meta = _safe_parse_json_dict(row.get("remoteMeta"))

    dest_path = make_temp_download_path(file_id)
    try:
        await download_blob_from_provider(
            provider_row["provider"],
            cfg,
            remote_key=str(remote_key),
            remote_meta=remote_meta,
            dest_path=str(dest_path),
        )
    except Exception as exc:
        delete_spool_file(str(dest_path))
        raise HTTPException(status_code=502, detail=f"Failed fetching from cloud storage: {exc}") from exc

    await asyncio.to_thread(touch_recipient_activity, user_id)
    return await _stage_file_response_with_range(
        request,
        file_path=dest_path,
        file_id=file_id,
        sha256=str(row["ciphertextSha256"]),
        cleanup_path=str(dest_path),
    )


@app.get("/api/media/{file_id}/status")
async def public_media_status(file_id: str, request: Request) -> dict[str, Any]:
    """Ticket-authenticated status check without leaking storage credentials or remote keys."""
    ticket = await _require_media_ticket(request, file_id=file_id)
    user_id = str(ticket["userId"])
    authorized, row = await asyncio.to_thread(_is_user_authorized_for_file_sync, file_id, user_id)
    if not row:
        raise HTTPException(status_code=404, detail="File not found.")
    if not authorized:
        raise HTTPException(status_code=403, detail="Not authorized to inspect this file.")

    status = str(row["status"])
    total_chunks = int(row.get("totalChunks") or 0)
    received_chunks = int(row.get("receivedChunks") or 0)
    if status == "stored":
        progress = 1.0
    elif status == "staged":
        progress = 0.85
    elif status == "uploading":
        progress = 0.9
    elif status == "uploading_chunks" and total_chunks > 0:
        progress = round(min(0.8, (received_chunks / total_chunks) * 0.8), 3)
    else:
        progress = 0.0

    expires_val = row.get("expiresAt")
    expires_iso = (
        (expires_val if expires_val.tzinfo else expires_val.replace(tzinfo=UTC)).isoformat()
        if isinstance(expires_val, datetime)
        else str(expires_val)
        if expires_val
        else None
    )
    return {
        "fileId": file_id,
        "status": status,
        "progress": progress,
        "sizeBytes": str(int(row["sizeBytes"])),
        "receivedChunks": received_chunks if total_chunks > 0 else None,
        "totalChunks": total_chunks if total_chunks > 0 else None,
        "sha256": str(row["ciphertextSha256"]),
        "receiptStatus": str(row.get("receiptStatus") or "pending"),
        "expiresAt": expires_iso,
    }


@app.get("/internal/media/files", dependencies=[Depends(require_ops_token)])
async def media_list_files(limit: int = Query(default=40, ge=1, le=200)) -> dict[str, Any]:
    files = await asyncio.to_thread(list_recent_files, limit)
    summary = await asyncio.to_thread(get_files_summary)
    spool = await asyncio.to_thread(get_spool_stats)
    return {
        "files": files,
        "summary": summary,
        "spool": spool,
    }


@app.post("/internal/media/upload", status_code=202, dependencies=[Depends(require_ops_token)])
async def media_upload_encrypted_blob(
    request: Request,
    recipient_id: str = Query(..., min_length=1, max_length=128),
    sender_id: str | None = Query(default=None, max_length=128),
    expected_sha256: str | None = Query(default=None, max_length=128),
    sync_dispatch: bool = Query(default=False),
) -> dict[str, Any]:
    """
    Accepts an opaque client-encrypted binary blob stream, stages it temporarily
    inside the Docker spool volume (`/spool/incoming`), records metadata in
    PostgreSQL, and dispatches it via Dramatiq to the highest-scoring healthy
    cloud storage. The temp spool file is deleted immediately after cloud upload.
    """
    file_id = f"fl_{uuid.uuid4().hex[:18]}"
    try:
        staged = await stage_stream_to_spool(file_id, request.stream())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if expected_sha256 and expected_sha256.strip().lower() != staged["ciphertextSha256"].lower():
        delete_spool_file(staged["spoolPath"])
        raise HTTPException(
            status_code=400,
            detail="Ciphertext SHA-256 mismatch; staged upload discarded.",
        )

    item = await asyncio.to_thread(
        create_staged_file,
        file_id=file_id,
        sender_id=sender_id,
        recipient_id=recipient_id,
        size_bytes=staged["sizeBytes"],
        ciphertext_sha256=staged["ciphertextSha256"],
        spool_path=staged["spoolPath"],
    )
    await realtime_hub.publish_event(
        "files.changed", {"op": "INSERT", "id": file_id, "status": "staged"}
    )

    if sync_dispatch:
        from app.storage.orchestrator import dispatch_staged_file

        result = await dispatch_staged_file(file_id)
        return {"file": result.get("file") or item, "dispatch": result}

    try:
        upload_staged_file_task.send(file_id)
    except Exception as exc:
        logger.warning("Failed enqueueing upload_staged_file_task for %s: %s", file_id, exc)
        raise HTTPException(
            status_code=503,
            detail="Background upload queue unavailable; file remains staged in spool.",
        ) from exc

    return {"file": item, "queued": True}


@app.post("/internal/media/{file_id}/retry", status_code=202, dependencies=[Depends(require_ops_token)])
async def media_retry_upload(file_id: str) -> dict[str, Any]:
    row = await asyncio.to_thread(get_relay_file_row, file_id)
    if not row:
        raise HTTPException(status_code=404, detail="File not found.")
    if row["status"] == "stored":
        return {"ok": True, "alreadyStored": True}
    if not row.get("spoolPath"):
        raise HTTPException(
            status_code=400,
            detail="Temporary spool file is no longer available to retry.",
        )
    upload_staged_file_task.send(file_id)
    return {"ok": True, "queued": True, "fileId": file_id}


@app.get("/internal/media/{file_id}/download", dependencies=[Depends(require_ops_token)])
async def media_download_encrypted_blob(
    file_id: str,
    background_tasks: BackgroundTasks,
    recipient_id: str = Query(..., min_length=1, max_length=128),
):
    authorized, row = await asyncio.to_thread(
        _is_user_authorized_for_file_sync,
        file_id,
        recipient_id,
        require_recipient=True,
    )
    if not row or row["status"] != "stored":
        raise HTTPException(status_code=404, detail="Stored encrypted file not found.")
    if not authorized:
        raise HTTPException(status_code=403, detail="Recipient mismatch.")

    provider_id = row.get("storageProviderId")
    remote_key = row.get("remoteKey")
    if not provider_id or not remote_key:
        raise HTTPException(status_code=404, detail="Cloud object reference missing.")

    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded:
        raise HTTPException(status_code=404, detail="Assigned storage provider no longer exists.")
    provider_row, cfg = loaded
    remote_meta = _safe_parse_json_dict(row.get("remoteMeta"))

    dest_path = make_temp_download_path(file_id)
    try:
        await download_blob_from_provider(
            provider_row["provider"],
            cfg,
            remote_key=str(remote_key),
            remote_meta=remote_meta,
            dest_path=str(dest_path),
        )
    except Exception as exc:
        delete_spool_file(str(dest_path))
        raise HTTPException(status_code=502, detail=f"Failed fetching from cloud storage: {exc}") from exc

    # Fetching counts as recipient activity, resetting the 60-day inactivity clock.
    await asyncio.to_thread(touch_recipient_activity, row["recipientId"])
    background_tasks.add_task(delete_spool_file, str(dest_path))
    return FileResponse(
        path=str(dest_path),
        media_type="application/octet-stream",
        filename=f"{file_id}.enc",
        headers={
            "X-Relay-Ciphertext-Sha256": str(row["ciphertextSha256"]),
            "X-Relay-File-Id": file_id,
        },
    )


@app.post("/internal/media/{file_id}/ack", dependencies=[Depends(require_ops_token)])
async def media_ack_received(
    file_id: str,
    body: MediaAckRequest,
    device_id: str = Query(default="", max_length=128),
) -> dict[str, Any]:
    """
    Condition 2 automatic cloud deletion: once every intended receiver client confirms
    it downloaded, decrypted, and persisted the file locally on-device, delete the
    encrypted blob from cloud storage and reset the receiver's 60-day clock.
    """
    authorized, row = await asyncio.to_thread(
        _is_user_authorized_for_file_sync,
        file_id,
        body.recipientId,
        require_recipient=True,
    )
    if not row:
        raise HTTPException(status_code=404, detail="File not found.")
    if not authorized:
        raise HTTPException(status_code=403, detail="Recipient mismatch.")
    if (
        body.ciphertextSha256
        and body.ciphertextSha256.strip().lower() != str(row["ciphertextSha256"]).lower()
    ):
        raise HTTPException(
            status_code=400,
            detail="Ciphertext SHA-256 verification failed; cloud copy retained.",
        )

    now = datetime.now(UTC)
    resolved_device_id = (device_id or str(getattr(body, "deviceId", "") or "")).strip()

    def _record_ack() -> dict[str, Any]:
        try:
            return ack_file_recipient(file_id, body.recipientId, resolved_device_id)
        except Exception:
            return {"ok": True, "totalRecipients": 0, "remainingCount": 0, "allAcked": True}

    ack_res = await asyncio.to_thread(_record_ack)
    all_acked = bool(ack_res.get("allAcked", True))
    touched = await asyncio.to_thread(touch_recipient_activity, body.recipientId)

    if not all_acked:
        return {
            "ok": True,
            "queuedDelete": False,
            "allRecipientsAcked": False,
            "remainingRecipients": int(ack_res.get("remainingCount") or 0),
            "touchedPending": touched,
        }

    await asyncio.to_thread(
        update_relay_file,
        file_id,
        receipt_status="confirmed",
        received_at=now,
    )

    try:
        delete_cloud_file_task.send(file_id, "receiver_confirmed")
    except Exception as exc:
        logger.warning("Failed enqueueing delete_cloud_file_task for %s: %s", file_id, exc)
        from app.storage.orchestrator import delete_cloud_file

        res = await delete_cloud_file(file_id, reason="receiver_confirmed")
        return {
            "ok": res.get("ok", False),
            "deletedSync": True,
            "allRecipientsAcked": True,
            "touchedPending": touched,
        }

    return {
        "ok": True,
        "queuedDelete": True,
        "allRecipientsAcked": True,
        "touchedPending": touched,
    }


@app.post(
    "/internal/media/recipient/{recipient_id}/heartbeat",
    dependencies=[Depends(require_ops_token)],
)
async def media_recipient_heartbeat(recipient_id: str) -> dict[str, Any]:
    touched = await asyncio.to_thread(touch_recipient_activity, recipient_id)
    return {"ok": True, "recipientId": recipient_id, "touchedFiles": touched}


@app.post("/internal/media/sweep", dependencies=[Depends(require_ops_token)])
async def media_trigger_sweep() -> dict[str, Any]:
    return await sweep_expired_and_orphans()


# ---------------------------------------------------------------------------
# Push Notification Service (internal X-Ops-Token protected, Firebase-optional)
# ---------------------------------------------------------------------------


@app.get("/internal/push/status", dependencies=[Depends(require_ops_token)])
async def push_status() -> dict[str, Any]:
    return await asyncio.to_thread(get_push_stats)


@app.post("/internal/push/validate-endpoint", dependencies=[Depends(require_ops_token)])
def push_validate_endpoint(body: PushValidateEndpointRequest) -> dict[str, Any]:
    ok, detail = validate_push_endpoint(body.endpoint)
    return {"ok": ok, "endpoint": detail if ok else None, "error": None if ok else detail}


@app.post("/internal/push/dispatch", dependencies=[Depends(require_ops_token)])
async def push_dispatch(body: PushDispatchRequest, background_tasks: BackgroundTasks) -> dict[str, Any]:
    payload = body.model_dump(exclude={"syncMode"})
    if payload.get("kind") == "callEnded":
        payload["kind"] = "call_ended"
    if body.syncMode:
        return await dispatch_push_notification(payload)
    try:
        send_push_notification_task.send(payload)
        return {"ok": True, "queued": True}
    except Exception as exc:
        logger.warning("Push queue unavailable; falling back to inline background dispatch: %s", exc)
        background_tasks.add_task(dispatch_push_notification, payload)
        return {"ok": True, "queued": False, "fallback": "background_task"}


@app.post("/internal/push/test", dependencies=[Depends(require_ops_token)])
async def push_test(body: PushTestRequest) -> dict[str, Any]:
    payload = {
        "kind": "test",
        "notificationId": f"test_{uuid.uuid4().hex[:12]}",
        "targetUserIds": [body.userId],
        "title": body.title,
        "body": body.body,
        "hidePreview": body.hidePreview,
        "ignoreMute": True,
    }
    if body.syncMode:
        return await dispatch_push_notification(payload)
    try:
        send_push_notification_task.send(payload)
        return {"ok": True, "queued": True}
    except Exception as exc:
        logger.warning("Push test queue unavailable; dispatching inline: %s", exc)
        return await dispatch_push_notification(payload)


# ---------------------------------------------------------------------------
# User Profile Photo Storage (Docker volume /avatars, X-Ops-Token protected)
# ---------------------------------------------------------------------------

_AVATAR_USER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_AVATAR_FILENAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,160}\.(jpg|png|webp|gif)$")
_AVATAR_MIME_BY_EXT = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
    "gif": "image/gif",
}


def _avatars_root() -> Path:
    root = Path(settings.avatars_dir)
    root.mkdir(parents=True, exist_ok=True)
    return root


def _sniff_image_ext(header: bytes) -> str | None:
    if len(header) >= 3 and header[:3] == b"\xff\xd8\xff":
        return "jpg"
    if len(header) >= 8 and header[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return "webp"
    if len(header) >= 6 and header[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    return None


def _remove_user_avatars(root: Path, user_id: str) -> int:
    removed = 0
    prefix = f"{user_id}-"
    for entry in root.iterdir():
        if not entry.is_file():
            continue
        if entry.name.startswith(prefix) and not entry.name.endswith(".part"):
            try:
                entry.unlink(missing_ok=True)
                removed += 1
            except OSError:
                logger.warning("Failed removing old avatar %s", entry.name)
    return removed


@app.post("/internal/avatars/{user_id}", dependencies=[Depends(require_ops_token)])
async def upload_user_avatar(user_id: str, request: Request) -> dict[str, Any]:
    if not _AVATAR_USER_ID_RE.fullmatch(user_id):
        raise HTTPException(status_code=400, detail="Invalid user ID format.")

    max_bytes = max(64 * 1024, int(settings.avatar_max_bytes))
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        if not chunk:
            continue
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Profile photo exceeds {max_bytes // (1024 * 1024)} MB limit.",
            )
        chunks.append(chunk)

    data = b"".join(chunks)
    if total < 16:
        raise HTTPException(status_code=400, detail="Uploaded image is empty or invalid.")

    ext = _sniff_image_ext(data[:16])
    if not ext:
        raise HTTPException(
            status_code=400,
            detail="Unsupported image format. Upload JPEG, PNG, WebP, or GIF.",
        )

    root = _avatars_root()
    suffix = uuid.uuid4().hex[:12]
    filename = f"{user_id}-{suffix}.{ext}"
    tmp_path = root / f".{filename}.part"
    final_path = root / filename

    try:
        def _persist() -> None:
            tmp_path.write_bytes(data)
            _remove_user_avatars(root, user_id)
            os.replace(tmp_path, final_path)

        await asyncio.to_thread(_persist)
    except Exception as exc:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        logger.exception("Failed saving avatar for %s: %s", user_id, exc)
        raise HTTPException(status_code=500, detail="Failed saving profile photo.") from exc

    return {
        "ok": True,
        "filename": filename,
        "sizeBytes": total,
        "contentType": _AVATAR_MIME_BY_EXT[ext],
    }


@app.get("/internal/avatars/{filename}", dependencies=[Depends(require_ops_token)])
async def fetch_user_avatar(filename: str):
    if not _AVATAR_FILENAME_RE.fullmatch(filename):
        raise HTTPException(status_code=400, detail="Invalid avatar filename.")

    root = _avatars_root().resolve()
    target = (root / filename).resolve()
    if target.parent != root or not target.is_file():
        raise HTTPException(status_code=404, detail="Profile photo not found.")

    ext = filename.rsplit(".", 1)[-1].lower()
    return FileResponse(
        path=str(target),
        media_type=_AVATAR_MIME_BY_EXT.get(ext, "application/octet-stream"),
        headers={
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.delete("/internal/avatars/{user_id}", dependencies=[Depends(require_ops_token)])
async def delete_user_avatar(user_id: str) -> dict[str, Any]:
    if not _AVATAR_USER_ID_RE.fullmatch(user_id):
        raise HTTPException(status_code=400, detail="Invalid user ID format.")

    root = _avatars_root()
    removed = await asyncio.to_thread(_remove_user_avatars, root, user_id)
    return {"ok": True, "deleted": removed}
