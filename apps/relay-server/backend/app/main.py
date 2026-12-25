import asyncio
import hmac
import json
import logging
import time
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, Literal

import psycopg
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.broker import create_redis_client, get_job_state, save_job_state
from app.config import get_settings
from app.crypto import mask_identifier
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
from app.storage.models import (
    GDriveStorageCreateRequest,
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
from app.tasks import (
    backup_database_task,
    backup_redis_task,
    ping_task,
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
    await realtime_hub.publish_event(body.type, body.data)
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
                            "healthMonitor": {
                                "status": monitor.get("overall_status", monitor.get("status", "unknown")),
                                "updatedAt": monitor.get("updated_at") or monitor.get("checked_at"),
                            },
                        },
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
    return {
        "items": items,
        "summary": compute_storage_summary(items),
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
