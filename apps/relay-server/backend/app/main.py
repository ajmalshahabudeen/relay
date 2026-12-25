import asyncio
import hmac
import json
import logging
import os
import re
import time
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

import psycopg
from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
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
from app.storage.files_repository import (
    create_staged_file,
    get_files_summary,
    get_relay_file_row,
    list_recent_files,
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
from app.storage.orchestrator import sweep_expired_and_orphans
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
from app.storage.spool import (
    delete_spool_file,
    get_spool_stats,
    make_temp_download_path,
    stage_stream_to_spool,
)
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
    name: str = Field(default="Admin", max_length=256)
    role: str = Field(default="admin", max_length=64)


class InternalEventRequest(BaseModel):
    type: str = Field(min_length=1, max_length=128)
    data: dict[str, Any] = Field(default_factory=dict)
    targetUserIds: list[str] | None = None


class PushDispatchRequest(BaseModel):
    kind: Literal["message", "call", "system", "test"] = "message"
    notificationId: str | None = Field(default=None, max_length=128)
    senderId: str | None = Field(default=None, max_length=128)
    conversationId: str | None = Field(default=None, max_length=128)
    messageId: str | None = Field(default=None, max_length=128)
    callId: str | None = Field(default=None, max_length=128)
    targetUserIds: list[str] = Field(default_factory=list, max_length=500)
    title: str = Field(default="Relay", max_length=120)
    body: str = Field(default="", max_length=240)
    ignoreMute: bool = False
    syncMode: bool = False


class PushValidateEndpointRequest(BaseModel):
    endpoint: str = Field(min_length=1, max_length=1024)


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
# Realtime WebSocket & Internal Ticket / Event Bridge
# ---------------------------------------------------------------------------


@app.post("/internal/ws/ticket", dependencies=[Depends(require_ops_token)])
async def create_ws_ticket(body: WsTicketRequest) -> dict[str, Any]:
    return await realtime_hub.issue_ticket(body.model_dump())


@app.post("/internal/events/publish", dependencies=[Depends(require_ops_token)])
async def publish_internal_event(body: InternalEventRequest) -> dict[str, Any]:
    await realtime_hub.publish_event(
        body.type,
        body.data,
        target_user_ids=body.targetUserIds,
    )
    return {"ok": True, "type": body.type}


@app.websocket("/ws")
async def realtime_websocket(websocket: WebSocket, ticket: str = Query(default="")):
    ticket_data = await realtime_hub.consume_ticket(ticket)
    if ticket_data is None:
        await websocket.close(code=4401, reason="Invalid or expired WebSocket ticket")
        return

    await websocket.accept()
    client_address = _extract_client_address(websocket)
    conn = await realtime_hub.register(websocket, ticket_data, client_address)

    try:
        services = await realtime_hub.probe_services()
        monitor = load_monitor_status()
        await realtime_hub.send_json(
            conn,
            {
                "type": "welcome",
                "timestamp": datetime.now(UTC).isoformat(),
                "data": {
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
                    "services": services,
                    "onlineUserIds": realtime_hub.online_user_ids(),
                    "healthMonitor": {
                        "status": monitor.get("overall_status", monitor.get("status", "unknown")),
                        "updatedAt": monitor.get("updated_at") or monitor.get("checked_at"),
                    },
                },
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
                client_ts = message.get("clientTs")
                include_probes = bool(message.get("includeProbes", False))
                pong_data: dict[str, Any] = {
                    "clientTs": client_ts,
                    "serverTs": int(time.time() * 1000),
                    "activeConnections": realtime_hub.active_connections,
                }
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
            elif msg_type == "typing":
                conv_id = str(message.get("conversationId", "")).strip()
                is_typing = bool(message.get("isTyping", False))
                if conv_id and len(conv_id) <= 128:
                    member_ids = await realtime_hub.get_conversation_member_ids(conv_id)
                    if conn.user_id in member_ids:
                        targets = [uid for uid in member_ids if uid != conn.user_id]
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
                target_user_id = str(message.get("targetUserId", "")).strip()
                call_id = str(message.get("callId", "")).strip()
                signal_kind = str(message.get("signal", "")).strip()
                payload = message.get("payload")
                allowed_signals = {
                    "invite",
                    "ringing",
                    "accept",
                    "decline",
                    "busy",
                    "hangup",
                    "offer",
                    "answer",
                    "ice",
                }
                if (
                    target_user_id
                    and call_id
                    and signal_kind in allowed_signals
                    and target_user_id != conn.user_id
                ):
                    await realtime_hub.publish_event(
                        "call.signal",
                        {
                            "callId": call_id,
                            "fromUserId": conn.user_id,
                            "fromName": conn.name,
                            "targetUserId": target_user_id,
                            "signal": signal_kind,
                            "payload": payload if isinstance(payload, dict) else {},
                        },
                        target_user_ids=[target_user_id, conn.user_id],
                    )
                    if signal_kind == "invite":
                        call_kind = (
                            "video"
                            if isinstance(payload, dict) and payload.get("kind") == "video"
                            else "voice"
                        )
                        conv_id = (
                            str(payload.get("conversationId"))
                            if isinstance(payload, dict) and payload.get("conversationId")
                            else None
                        )
                        push_payload: dict[str, Any] = {
                            "kind": "call",
                            "notificationId": call_id,
                            "senderId": conn.user_id,
                            "callId": call_id,
                            "conversationId": conv_id,
                            "targetUserIds": [target_user_id],
                            "title": conn.name or "Relay",
                            "body": f"Incoming {call_kind} call",
                            "ignoreMute": True,
                        }
                        try:
                            send_push_notification_task.send(push_payload)
                        except Exception:
                            asyncio.create_task(dispatch_push_notification(push_payload))
            elif msg_type == "presence.query":
                await realtime_hub.send_json(
                    conn,
                    {
                        "type": "presence.snapshot",
                        "timestamp": datetime.now(UTC).isoformat(),
                        "data": {"onlineUserIds": realtime_hub.online_user_ids()},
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
    return load_monitor_status()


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
# Opaque Encrypted Media Staging, Smart Parallel Dispatch & Auto-Deletion
# ---------------------------------------------------------------------------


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
    recipient_id: str | None = Query(default=None),
):
    row = await asyncio.to_thread(get_relay_file_row, file_id)
    if not row or row["status"] != "stored":
        raise HTTPException(status_code=404, detail="Stored encrypted file not found.")
    if recipient_id and row["recipientId"] != recipient_id:
        raise HTTPException(status_code=403, detail="Recipient mismatch.")

    provider_id = row.get("storageProviderId")
    remote_key = row.get("remoteKey")
    if not provider_id or not remote_key:
        raise HTTPException(status_code=404, detail="Cloud object reference missing.")

    loaded = await asyncio.to_thread(get_storage_config, provider_id)
    if not loaded:
        raise HTTPException(status_code=404, detail="Assigned storage provider no longer exists.")
    provider_row, cfg = loaded
    raw_meta = row.get("remoteMeta")
    remote_meta = json.loads(raw_meta) if isinstance(raw_meta, str) and raw_meta.strip() else {}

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
        headers={"X-Relay-Ciphertext-Sha256": str(row["ciphertextSha256"])},
    )


@app.post("/internal/media/{file_id}/ack", dependencies=[Depends(require_ops_token)])
async def media_ack_received(file_id: str, body: MediaAckRequest) -> dict[str, Any]:
    """
    Condition 2 automatic cloud deletion: once the receiver client confirms it
    downloaded, decrypted, and persisted the file locally on-device, delete the
    encrypted blob from cloud storage and reset the receiver's 60-day clock.
    """
    row = await asyncio.to_thread(get_relay_file_row, file_id)
    if not row:
        raise HTTPException(status_code=404, detail="File not found.")
    if row["recipientId"] != body.recipientId:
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
    await asyncio.to_thread(
        update_relay_file,
        file_id,
        receipt_status="confirmed",
        received_at=now,
    )
    touched = await asyncio.to_thread(touch_recipient_activity, body.recipientId)

    try:
        delete_cloud_file_task.send(file_id, "receiver_confirmed")
    except Exception as exc:
        logger.warning("Failed enqueueing delete_cloud_file_task for %s: %s", file_id, exc)
        from app.storage.orchestrator import delete_cloud_file

        res = await delete_cloud_file(file_id, reason="receiver_confirmed")
        return {"ok": res.get("ok", False), "deletedSync": True, "touchedPending": touched}

    return {"ok": True, "queuedDelete": True, "touchedPending": touched}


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
    if body.syncMode:
        return await dispatch_push_notification(payload)
    try:
        send_push_notification_task.send(payload)
        return {"ok": True, "queued": True}
    except Exception as exc:
        logger.warning("Push queue unavailable; falling back to inline background dispatch: %s", exc)
        background_tasks.add_task(dispatch_push_notification, payload)
        return {"ok": True, "queued": False, "fallback": "background_task"}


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
