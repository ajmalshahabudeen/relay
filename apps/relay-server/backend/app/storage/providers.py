import asyncio
import json
import logging
import time
from typing import Any

import boto3
import httpx
import redis.asyncio as aioredis
from botocore.config import Config as BotoConfig
from botocore.exceptions import ClientError, EndpointConnectionError
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2 import service_account
from telethon import TelegramClient
from telethon.errors import (
    PasswordHashInvalidError,
    PhoneCodeExpiredError,
    PhoneCodeInvalidError,
    SessionPasswordNeededError,
)
from telethon.sessions import StringSession
from telethon.tl.functions.account import GetPasswordRequest
from telethon.tl.functions.channels import CreateChannelRequest
from telethon.tl.types import Channel, Chat, InputPeerChannel, User

from app.config import get_settings
from app.crypto import decrypt_json, encrypt_json, mask_phone

logger = logging.getLogger("relay.storage")

TG_PENDING_PREFIX = "relay:tg:pending:"
TG_PENDING_TTL_SECONDS = 900
S3_MAX_SCAN_OBJECTS = 5000
TG_MAX_SCAN_MESSAGES = 500


# ---------------------------------------------------------------------------
# S3 & Cloudflare R2 (native boto3 + optional Cloudflare R2 usage API)
# ---------------------------------------------------------------------------


def _build_s3_client(cfg: dict[str, Any], is_r2: bool = False):
    endpoint_url = (
        f"https://{cfg['accountId'].strip()}.r2.cloudflarestorage.com"
        if is_r2
        else (cfg.get("endpointUrl") or "").strip() or None
    )
    region = "auto" if is_r2 else (cfg.get("region") or "us-east-1").strip()
    force_path_style = False if is_r2 else bool(cfg.get("forcePathStyle", True))
    boto_cfg = BotoConfig(
        signature_version="s3v4",
        connect_timeout=8,
        read_timeout=15,
        retries={"max_attempts": 2, "mode": "standard"},
        s3={"addressing_style": "path" if force_path_style else "virtual"},
    )
    return boto3.client(
        "s3",
        endpoint_url=endpoint_url,
        region_name=region,
        aws_access_key_id=cfg["accessKeyId"].strip(),
        aws_secret_access_key=cfg["secretAccessKey"].strip(),
        config=boto_cfg,
    )


def _scan_s3_usage_sync(cfg: dict[str, Any], is_r2: bool = False) -> dict[str, Any]:
    bucket = cfg["bucket"].strip()
    prefix = (cfg.get("prefix") or "").strip().lstrip("/")
    client = _build_s3_client(cfg, is_r2=is_r2)

    started = time.perf_counter()
    try:
        client.head_bucket(Bucket=bucket)
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "Error")
        msg = exc.response.get("Error", {}).get("Message", str(exc))
        raise RuntimeError(f"Bucket check failed ({code}): {msg}") from exc
    except EndpointConnectionError as exc:
        raise RuntimeError(f"Could not connect to endpoint: {exc}") from exc
    latency_ms = int(round((time.perf_counter() - started) * 1000))

    used_bytes = 0
    object_count = 0
    truncated = False

    paginator = client.get_paginator("list_objects_v2")
    list_kwargs: dict[str, Any] = {"Bucket": bucket, "PaginationConfig": {"PageSize": 1000}}
    if prefix:
        list_kwargs["Prefix"] = prefix

    for page in paginator.paginate(**list_kwargs):
        contents = page.get("Contents") or []
        for obj in contents:
            used_bytes += int(obj.get("Size") or 0)
            object_count += 1
            if object_count >= S3_MAX_SCAN_OBJECTS:
                truncated = True
                break
        if truncated:
            break

    return {
        "latencyMs": latency_ms,
        "usedBytes": used_bytes,
        "totalBytes": cfg.get("quotaBytes"),
        "objectCount": object_count,
        "truncated": truncated,
    }


async def probe_s3_storage(cfg: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_scan_s3_usage_sync, cfg, False)


async def probe_r2_storage(cfg: dict[str, Any]) -> dict[str, Any]:
    account_id = cfg["accountId"].strip()
    bucket = cfg["bucket"].strip()
    api_token = (cfg.get("cloudflareApiToken") or "").strip()

    # Validate S3 credentials via head_bucket first (also measures real S3 latency).
    def _head_only() -> int:
        client = _build_s3_client(cfg, is_r2=True)
        started = time.perf_counter()
        try:
            client.head_bucket(Bucket=bucket)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "Error")
            msg = exc.response.get("Error", {}).get("Message", str(exc))
            raise RuntimeError(f"R2 bucket check failed ({code}): {msg}") from exc
        except EndpointConnectionError as exc:
            raise RuntimeError(f"Could not reach R2 endpoint: {exc}") from exc
        return int(round((time.perf_counter() - started) * 1000))

    if api_token:
        latency_ms = await asyncio.to_thread(_head_only)
        async with httpx.AsyncClient(timeout=12.0) as http:
            resp = await http.get(
                f"https://api.cloudflare.com/client/v4/accounts/{account_id}/r2/buckets/{bucket}/usage",
                headers={"Authorization": f"Bearer {api_token}"},
            )
            if resp.status_code == 200:
                data = resp.json().get("result") or {}
                payload_size = int(data.get("payloadSize") or 0)
                metadata_size = int(data.get("metadataSize") or 0)
                object_count = int(data.get("objectCount") or 0)
                return {
                    "latencyMs": latency_ms,
                    "usedBytes": payload_size + metadata_size,
                    "totalBytes": cfg.get("quotaBytes"),
                    "objectCount": object_count,
                    "truncated": False,
                    "metricsSource": "cloudflare_api",
                }
            logger.info(
                "Cloudflare R2 usage API returned %s for bucket=%s; falling back to S3 list scan",
                resp.status_code,
                bucket,
            )

    res = await asyncio.to_thread(_scan_s3_usage_sync, cfg, True)
    res["metricsSource"] = "s3_scan"
    return res


def _list_s3_objects_sync(
    cfg: dict[str, Any], is_r2: bool, prefix: str = "", limit: int = 25
) -> list[dict[str, Any]]:
    client = _build_s3_client(cfg, is_r2=is_r2)
    base_prefix = (cfg.get("prefix") or "").strip().lstrip("/")
    combined_prefix = f"{base_prefix.rstrip('/')}/{prefix.lstrip('/')}" if base_prefix and prefix else (base_prefix or prefix)
    kwargs: dict[str, Any] = {"Bucket": cfg["bucket"].strip(), "MaxKeys": max(1, min(limit, 100))}
    if combined_prefix:
        kwargs["Prefix"] = combined_prefix
    resp = client.list_objects_v2(**kwargs)
    items = []
    for obj in resp.get("Contents") or []:
        lm = obj.get("LastModified")
        items.append(
            {
                "key": obj.get("Key", ""),
                "sizeBytes": str(int(obj.get("Size") or 0)),
                "lastModified": lm.isoformat() if lm else None,
            }
        )
    return items


async def list_bucket_objects(
    cfg: dict[str, Any], is_r2: bool, prefix: str = "", limit: int = 25
) -> list[dict[str, Any]]:
    return await asyncio.to_thread(_list_s3_objects_sync, cfg, is_r2, prefix, limit)


# ---------------------------------------------------------------------------
# Google Drive (native REST v3 via google-auth + httpx)
# ---------------------------------------------------------------------------


def _get_gdrive_service_account_token(service_account_json: str) -> tuple[str, str | None]:
    info = json.loads(service_account_json)
    creds = service_account.Credentials.from_service_account_info(
        info,
        scopes=["https://www.googleapis.com/auth/drive"],
    )
    creds.refresh(GoogleAuthRequest())
    if not creds.token:
        raise RuntimeError("Failed to obtain Google service account access token.")
    return creds.token, info.get("client_email")


async def _get_gdrive_access_token(cfg: dict[str, Any]) -> tuple[str, str | None]:
    auth_mode = cfg.get("authMode", "oauth")
    if auth_mode == "service_account":
        raw_json = (cfg.get("serviceAccountJson") or "").strip()
        if not raw_json:
            raise RuntimeError("Service account JSON is required.")
        return await asyncio.to_thread(_get_gdrive_service_account_token, raw_json)

    client_id = (cfg.get("clientId") or "").strip()
    client_secret = (cfg.get("clientSecret") or "").strip()
    refresh_token = (cfg.get("refreshToken") or "").strip()
    if not (client_id and client_secret and refresh_token):
        raise RuntimeError("OAuth client ID, client secret, and refresh token are required.")

    async with httpx.AsyncClient(timeout=15.0) as http:
        resp = await http.post(
            "https://oauth2.googleapis.com/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
    if resp.status_code != 200:
        err_text = resp.text[:300]
        raise RuntimeError(f"Google OAuth token refresh failed ({resp.status_code}): {err_text}")
    payload = resp.json()
    token = payload.get("access_token")
    if not token:
        raise RuntimeError("Google OAuth response did not include an access token.")
    return str(token), None


async def probe_gdrive_storage(
    cfg: dict[str, Any],
    *,
    create_folder_if_missing: bool = False,
    folder_name: str = "Relay Storage",
) -> dict[str, Any]:
    started = time.perf_counter()
    token, sa_email = await _get_gdrive_access_token(cfg)
    headers = {"Authorization": f"Bearer {token}"}

    async with httpx.AsyncClient(timeout=15.0) as http:
        about_resp = await http.get(
            "https://www.googleapis.com/drive/v3/about",
            params={"fields": "user(displayName,emailAddress),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)"},
            headers=headers,
        )
        if about_resp.status_code != 200:
            raise RuntimeError(
                f"Google Drive API check failed ({about_resp.status_code}): {about_resp.text[:300]}"
            )
        about = about_resp.json()
        latency_ms = int(round((time.perf_counter() - started) * 1000))

        quota = about.get("storageQuota") or {}
        user = about.get("user") or {}
        used_bytes = int(quota.get("usage") or 0)
        limit_raw = quota.get("limit")
        total_bytes = int(limit_raw) if limit_raw is not None and str(limit_raw).isdigit() else None

        folder_id = (cfg.get("folderId") or "").strip() or None
        resolved_folder_name: str | None = None
        object_count = 0

        if folder_id:
            f_resp = await http.get(
                f"https://www.googleapis.com/drive/v3/files/{folder_id}",
                params={"fields": "id,name,mimeType,trashed", "supportsAllDrives": "true"},
                headers=headers,
            )
            if f_resp.status_code != 200:
                raise RuntimeError(
                    f"Configured folder ID '{folder_id}' is inaccessible ({f_resp.status_code})."
                )
            f_info = f_resp.json()
            if f_info.get("trashed"):
                raise RuntimeError(f"Configured folder '{f_info.get('name', folder_id)}' is in Trash.")
            if f_info.get("mimeType") != "application/vnd.google-apps.folder":
                raise RuntimeError("Configured folder ID does not point to a Google Drive folder.")
            resolved_folder_name = f_info.get("name")
        elif create_folder_if_missing:
            c_resp = await http.post(
                "https://www.googleapis.com/drive/v3/files",
                params={"fields": "id,name", "supportsAllDrives": "true"},
                headers=headers,
                json={
                    "name": folder_name.strip() or "Relay Storage",
                    "mimeType": "application/vnd.google-apps.folder",
                },
            )
            if c_resp.status_code in (200, 201):
                created = c_resp.json()
                folder_id = created.get("id")
                resolved_folder_name = created.get("name")
            else:
                logger.warning("Could not create Relay Storage folder on Drive: %s", c_resp.text[:200])

        # Count non-trashed files inside the target folder (or root sample).
        query = (
            f"'{folder_id}' in parents and trashed = false"
            if folder_id
            else "trashed = false and mimeType != 'application/vnd.google-apps.folder'"
        )
        list_resp = await http.get(
            "https://www.googleapis.com/drive/v3/files",
            params={
                "q": query,
                "pageSize": 1000,
                "fields": "files(id)",
                "includeItemsFromAllDrives": "true",
                "supportsAllDrives": "true",
            },
            headers=headers,
        )
        if list_resp.status_code == 200:
            object_count = len(list_resp.json().get("files") or [])

    return {
        "latencyMs": latency_ms,
        "usedBytes": used_bytes,
        "totalBytes": total_bytes,
        "objectCount": object_count,
        "accountEmail": user.get("emailAddress") or sa_email,
        "displayName": user.get("displayName"),
        "folderId": folder_id,
        "folderName": resolved_folder_name,
    }


# ---------------------------------------------------------------------------
# Telegram MTProto (Telethon — inspired by ajmalshahabudeen/telegram-mega)
# ---------------------------------------------------------------------------


async def _save_tg_pending(provider_id: str, data: dict[str, Any]) -> None:
    settings = get_settings()
    encrypted = encrypt_json(data)
    client = aioredis.from_url(settings.redis_url, decode_responses=True, socket_timeout=5)
    try:
        await client.set(f"{TG_PENDING_PREFIX}{provider_id}", encrypted, ex=TG_PENDING_TTL_SECONDS)
    finally:
        await client.aclose()


async def _load_tg_pending(provider_id: str) -> dict[str, Any] | None:
    settings = get_settings()
    client = aioredis.from_url(settings.redis_url, decode_responses=True, socket_timeout=5)
    try:
        raw = await client.get(f"{TG_PENDING_PREFIX}{provider_id}")
        if not raw:
            return None
        return decrypt_json(raw)
    finally:
        await client.aclose()


async def _clear_tg_pending(provider_id: str) -> None:
    settings = get_settings()
    client = aioredis.from_url(settings.redis_url, decode_responses=True, socket_timeout=5)
    try:
        await client.delete(f"{TG_PENDING_PREFIX}{provider_id}")
    finally:
        await client.aclose()


def _make_tg_client(session_string: str, api_id: int, api_hash: str) -> TelegramClient:
    return TelegramClient(
        StringSession(session_string),
        int(api_id),
        api_hash.strip(),
        connection_retries=2,
        request_retries=2,
        timeout=20,
    )


async def tg_start_login(provider_id: str, api_id: int, api_hash: str, phone: str) -> dict[str, Any]:
    cleaned_phone = phone.strip()
    if not cleaned_phone.startswith("+"):
        raise RuntimeError("Enter phone number in international format (for example +14155550132).")

    client = _make_tg_client("", api_id, api_hash)
    await client.connect()
    try:
        sent = await client.send_code_request(cleaned_phone)
        session_str = client.session.save()
        await _save_tg_pending(
            provider_id,
            {
                "apiId": int(api_id),
                "apiHash": api_hash.strip(),
                "phone": cleaned_phone,
                "phoneCodeHash": sent.phone_code_hash,
                "sessionString": session_str,
            },
        )
        return {
            "phase": "awaiting_code",
            "phoneMasked": mask_phone(cleaned_phone),
        }
    finally:
        await client.disconnect()


async def tg_verify_code(provider_id: str, code: str) -> dict[str, Any]:
    pending = await _load_tg_pending(provider_id)
    if not pending:
        raise RuntimeError("Telegram login session expired. Start a new login code request.")

    client = _make_tg_client(
        pending["sessionString"],
        int(pending["apiId"]),
        pending["apiHash"],
    )
    await client.connect()
    try:
        try:
            me = await client.sign_in(
                phone=pending["phone"],
                code=code.strip().replace(" ", "").replace("-", ""),
                phone_code_hash=pending["phoneCodeHash"],
            )
        except SessionPasswordNeededError:
            hint = None
            try:
                pwd_info = await client(GetPasswordRequest())
                hint = pwd_info.hint
            except Exception:
                hint = None
            pending["sessionString"] = client.session.save()
            await _save_tg_pending(provider_id, pending)
            return {
                "phase": "awaiting_password",
                "hint": hint,
                "phoneMasked": mask_phone(pending["phone"]),
            }
        except PhoneCodeInvalidError as exc:
            raise RuntimeError("Invalid verification code. Check Telegram and try again.") from exc
        except PhoneCodeExpiredError as exc:
            raise RuntimeError("Verification code expired. Request a fresh code.") from exc

        session_str = client.session.save()
        await _clear_tg_pending(provider_id)
        return {
            "phase": "connected",
            "config": {
                "apiId": int(pending["apiId"]),
                "apiHash": pending["apiHash"],
                "phone": pending["phone"],
                "sessionString": session_str,
                "targetPeerId": 0,
                "targetPeerTitle": "Saved Messages",
                "targetPeerKind": "saved",
                "targetAccessHash": None,
            },
            "publicMeta": {
                "userId": str(me.id),
                "firstName": getattr(me, "first_name", None) or "Telegram User",
                "username": getattr(me, "username", None),
                "phoneMasked": mask_phone(pending["phone"]),
                "targetPeerId": "0",
                "targetPeerTitle": "Saved Messages",
                "targetPeerKind": "saved",
                "targetUsername": None,
                "perFileLimit": "4 GiB (Premium) / 2 GiB (Standard)",
            },
        }
    finally:
        await client.disconnect()


async def tg_verify_password(provider_id: str, password: str) -> dict[str, Any]:
    pending = await _load_tg_pending(provider_id)
    if not pending:
        raise RuntimeError("Telegram 2FA session expired. Start a new login code request.")

    client = _make_tg_client(
        pending["sessionString"],
        int(pending["apiId"]),
        pending["apiHash"],
    )
    await client.connect()
    try:
        try:
            me = await client.sign_in(password=password)
        except PasswordHashInvalidError as exc:
            raise RuntimeError("Incorrect Telegram 2FA password.") from exc

        session_str = client.session.save()
        await _clear_tg_pending(provider_id)
        return {
            "phase": "connected",
            "config": {
                "apiId": int(pending["apiId"]),
                "apiHash": pending["apiHash"],
                "phone": pending["phone"],
                "sessionString": session_str,
                "targetPeerId": 0,
                "targetPeerTitle": "Saved Messages",
                "targetPeerKind": "saved",
                "targetAccessHash": None,
            },
            "publicMeta": {
                "userId": str(me.id),
                "firstName": getattr(me, "first_name", None) or "Telegram User",
                "username": getattr(me, "username", None),
                "phoneMasked": mask_phone(pending["phone"]),
                "targetPeerId": "0",
                "targetPeerTitle": "Saved Messages",
                "targetPeerKind": "saved",
                "targetUsername": None,
                "perFileLimit": "4 GiB (Premium) / 2 GiB (Standard)",
            },
        }
    finally:
        await client.disconnect()


async def tg_list_dialogs(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    client = _make_tg_client(cfg["sessionString"], int(cfg["apiId"]), cfg["apiHash"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram session expired. Reconnect this account.")
        results: list[dict[str, Any]] = [
            {
                "peerId": "0",
                "title": "Saved Messages",
                "kind": "saved",
                "username": None,
                "accessHash": None,
            }
        ]
        async for dialog in client.iter_dialogs(limit=500):
            entity = dialog.entity
            if isinstance(entity, Channel):
                kind = "group" if getattr(entity, "megagroup", False) else "channel"
                results.append(
                    {
                        "peerId": str(entity.id),
                        "title": dialog.name or entity.title or "Untitled Channel",
                        "kind": kind,
                        "username": getattr(entity, "username", None),
                        "accessHash": str(entity.access_hash) if getattr(entity, "access_hash", None) else None,
                    }
                )
            elif isinstance(entity, Chat):
                results.append(
                    {
                        "peerId": str(entity.id),
                        "title": dialog.name or entity.title or "Untitled Group",
                        "kind": "group",
                        "username": None,
                        "accessHash": None,
                    }
                )
            elif isinstance(entity, User) and getattr(entity, "is_self", False):
                continue
        return results
    finally:
        await client.disconnect()


async def tg_create_storage_channel(cfg: dict[str, Any], title: str, about: str) -> dict[str, Any]:
    client = _make_tg_client(cfg["sessionString"], int(cfg["apiId"]), cfg["apiHash"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram session expired. Reconnect this account.")
        res = await client(
            CreateChannelRequest(
                title=title.strip(),
                about=about.strip(),
                megagroup=False,
            )
        )
        channel = res.chats[0]
        peer_entity = InputPeerChannel(channel.id, channel.access_hash)
        # Seed channel with a structured manifest marker matching the telegram-mega pattern.
        await client.send_message(
            peer_entity,
            json.dumps(
                {
                    "tag": "relay-storage:v1",
                    "type": "channel_init",
                    "title": channel.title,
                    "createdAt": int(time.time()),
                }
            ),
        )
        return {
            "peerId": str(channel.id),
            "accessHash": str(channel.access_hash),
            "title": channel.title,
            "kind": "channel",
            "username": getattr(channel, "username", None),
        }
    finally:
        await client.disconnect()


async def probe_telegram_storage(cfg: dict[str, Any]) -> dict[str, Any]:
    if not cfg.get("sessionString"):
        raise RuntimeError("Telegram login has not been completed yet.")

    client = _make_tg_client(cfg["sessionString"], int(cfg["apiId"]), cfg["apiHash"])
    started = time.perf_counter()
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram session is no longer authorized. Please sign in again.")
        me = await client.get_me()
        latency_ms = int(round((time.perf_counter() - started) * 1000))

        target_peer_id = int(cfg.get("targetPeerId") or 0)
        target_kind = cfg.get("targetPeerKind") or "saved"
        target_access_hash = cfg.get("targetAccessHash")

        if target_peer_id == 0 or target_kind == "saved":
            entity: Any = "me"
        elif target_kind == "channel" and target_access_hash:
            entity = InputPeerChannel(target_peer_id, int(target_access_hash))
        else:
            entity = target_peer_id

        used_bytes = 0
        object_count = 0
        async for msg in client.iter_messages(entity, limit=TG_MAX_SCAN_MESSAGES):
            doc = getattr(msg, "document", None)
            if doc is not None and getattr(doc, "size", None):
                used_bytes += int(doc.size)
                object_count += 1
            elif getattr(msg, "photo", None) is not None:
                object_count += 1

        return {
            "latencyMs": latency_ms,
            "usedBytes": used_bytes,
            "totalBytes": None,  # Telegram cloud storage has no fixed total quota.
            "objectCount": object_count,
            "userId": str(me.id),
            "firstName": getattr(me, "first_name", None) or "Telegram User",
            "username": getattr(me, "username", None),
        }
    finally:
        await client.disconnect()


async def tg_logout_session(cfg: dict[str, Any]) -> None:
    session_str = cfg.get("sessionString")
    if not session_str:
        return
    client = _make_tg_client(session_str, int(cfg["apiId"]), cfg["apiHash"])
    await client.connect()
    try:
        if await client.is_user_authorized():
            await client.log_out()
    except Exception as exc:
        logger.debug("Ignoring Telegram logout error: %s", exc)
    finally:
        await client.disconnect()


# ---------------------------------------------------------------------------
# Opaque encrypted blob Upload / Download / Delete across all 4 providers
# (Server never inspects or decrypts plaintext contents or filenames.)
# ---------------------------------------------------------------------------


def _build_remote_object_key(cfg: dict[str, Any], file_id: str) -> str:
    prefix = (cfg.get("prefix") or "").strip().strip("/")
    key = f"relay/files/{file_id}.enc"
    return f"{prefix}/{key}" if prefix else key


def _upload_s3_sync(
    cfg: dict[str, Any], is_r2: bool, local_path: str, file_id: str
) -> dict[str, Any]:
    client = _build_s3_client(cfg, is_r2=is_r2)
    bucket = cfg["bucket"].strip()
    remote_key = _build_remote_object_key(cfg, file_id)
    client.upload_file(
        local_path,
        bucket,
        remote_key,
        ExtraArgs={"ContentType": "application/octet-stream"},
    )
    return {
        "remoteKey": remote_key,
        "remoteMeta": {"bucket": bucket, "isR2": is_r2},
    }


def _download_s3_sync(
    cfg: dict[str, Any], is_r2: bool, remote_key: str, dest_path: str
) -> None:
    client = _build_s3_client(cfg, is_r2=is_r2)
    client.download_file(cfg["bucket"].strip(), remote_key, dest_path)


def _delete_s3_sync(cfg: dict[str, Any], is_r2: bool, remote_key: str) -> None:
    client = _build_s3_client(cfg, is_r2=is_r2)
    client.delete_object(Bucket=cfg["bucket"].strip(), Key=remote_key)


async def _upload_gdrive(
    cfg: dict[str, Any], local_path: str, file_id: str, size_bytes: int
) -> dict[str, Any]:
    token, _ = await _get_gdrive_access_token(cfg)
    folder_id = (cfg.get("folderId") or "").strip() or None
    metadata: dict[str, Any] = {
        "name": f"{file_id}.enc",
        "mimeType": "application/octet-stream",
    }
    if folder_id:
        metadata["parents"] = [folder_id]

    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "application/octet-stream",
        "X-Upload-Content-Length": str(size_bytes),
    }

    async with httpx.AsyncClient(timeout=120.0) as http:
        init_resp = await http.post(
            "https://www.googleapis.com/upload/drive/v3/files",
            params={"uploadType": "resumable", "supportsAllDrives": "true"},
            headers=headers,
            json=metadata,
        )
        if init_resp.status_code not in (200, 201):
            raise RuntimeError(
                f"Google Drive resumable upload init failed ({init_resp.status_code}): {init_resp.text[:250]}"
            )
        upload_url = init_resp.headers.get("Location")
        if not upload_url:
            raise RuntimeError("Google Drive did not return an upload Location URL.")

        def _file_chunks():
            with open(local_path, "rb") as handle:
                while True:
                    chunk = handle.read(1024 * 1024)
                    if not chunk:
                        break
                    yield chunk

        put_resp = await http.put(
            upload_url,
            headers={
                "Content-Type": "application/octet-stream",
                "Content-Length": str(size_bytes),
            },
            content=_file_chunks(),
        )
        if put_resp.status_code not in (200, 201):
            raise RuntimeError(
                f"Google Drive upload failed ({put_resp.status_code}): {put_resp.text[:250]}"
            )
        created = put_resp.json()
        drive_id = created.get("id")
        if not drive_id:
            raise RuntimeError("Google Drive upload succeeded without returning file ID.")
        return {
            "remoteKey": str(drive_id),
            "remoteMeta": {"driveFileId": str(drive_id), "folderId": folder_id},
        }


async def _download_gdrive(cfg: dict[str, Any], remote_file_id: str, dest_path: str) -> None:
    token, _ = await _get_gdrive_access_token(cfg)
    async with httpx.AsyncClient(timeout=120.0) as http:
        async with http.stream(
            "GET",
            f"https://www.googleapis.com/drive/v3/files/{remote_file_id}",
            params={"alt": "media", "supportsAllDrives": "true"},
            headers={"Authorization": f"Bearer {token}"},
        ) as resp:
            if resp.status_code != 200:
                raise RuntimeError(
                    f"Google Drive download failed ({resp.status_code})."
                )
            with open(dest_path, "wb") as handle:
                async for chunk in resp.aiter_bytes(chunk_size=1024 * 1024):
                    handle.write(chunk)


async def _delete_gdrive(cfg: dict[str, Any], remote_file_id: str) -> None:
    token, _ = await _get_gdrive_access_token(cfg)
    async with httpx.AsyncClient(timeout=30.0) as http:
        resp = await http.delete(
            f"https://www.googleapis.com/drive/v3/files/{remote_file_id}",
            params={"supportsAllDrives": "true"},
            headers={"Authorization": f"Bearer {token}"},
        )
        if resp.status_code not in (200, 204, 404):
            raise RuntimeError(
                f"Google Drive delete failed ({resp.status_code}): {resp.text[:200]}"
            )


def _tg_resolve_target_entity(cfg: dict[str, Any]) -> Any:
    target_peer_id = int(cfg.get("targetPeerId") or 0)
    target_kind = cfg.get("targetPeerKind") or "saved"
    target_access_hash = cfg.get("targetAccessHash")
    if target_peer_id == 0 or target_kind == "saved":
        return "me"
    if target_kind == "channel" and target_access_hash:
        return InputPeerChannel(target_peer_id, int(target_access_hash))
    return target_peer_id


async def _upload_telegram(
    cfg: dict[str, Any],
    local_path: str,
    file_id: str,
    size_bytes: int,
    ciphertext_sha256: str,
) -> dict[str, Any]:
    if not cfg.get("sessionString"):
        raise RuntimeError("Telegram session is not authorized.")
    client = _make_tg_client(cfg["sessionString"], int(cfg["apiId"]), cfg["apiHash"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram session expired.")
        entity = _tg_resolve_target_entity(cfg)
        caption = json.dumps(
            {
                "tag": "relay-storage:v1",
                "fileId": file_id,
                "sizeBytes": size_bytes,
                "sha256": ciphertext_sha256,
            }
        )
        msg = await client.send_file(
            entity,
            file=local_path,
            caption=caption,
            force_document=True,
        )
        return {
            "remoteKey": str(msg.id),
            "remoteMeta": {
                "messageId": int(msg.id),
                "targetPeerId": str(cfg.get("targetPeerId") or 0),
                "targetPeerKind": cfg.get("targetPeerKind") or "saved",
                "targetAccessHash": cfg.get("targetAccessHash"),
            },
        }
    finally:
        await client.disconnect()


async def _download_telegram(
    cfg: dict[str, Any], remote_meta: dict[str, Any], remote_key: str, dest_path: str
) -> None:
    if not cfg.get("sessionString"):
        raise RuntimeError("Telegram session is not authorized.")
    msg_id = int(remote_meta.get("messageId") or remote_key)
    peer_id = int(remote_meta.get("targetPeerId") or cfg.get("targetPeerId") or 0)
    peer_kind = remote_meta.get("targetPeerKind") or cfg.get("targetPeerKind") or "saved"
    access_hash = remote_meta.get("targetAccessHash") or cfg.get("targetAccessHash")

    client = _make_tg_client(cfg["sessionString"], int(cfg["apiId"]), cfg["apiHash"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram session expired.")
        if peer_id == 0 or peer_kind == "saved":
            entity: Any = "me"
        elif peer_kind == "channel" and access_hash:
            entity = InputPeerChannel(peer_id, int(access_hash))
        else:
            entity = peer_id
        msg = await client.get_messages(entity, ids=msg_id)
        if msg is None:
            raise RuntimeError(f"Telegram message {msg_id} was not found.")
        await client.download_media(msg, file=dest_path)
    finally:
        await client.disconnect()


async def _delete_telegram(
    cfg: dict[str, Any], remote_meta: dict[str, Any], remote_key: str
) -> None:
    if not cfg.get("sessionString"):
        raise RuntimeError("Telegram session is not authorized.")
    msg_id = int(remote_meta.get("messageId") or remote_key)
    peer_id = int(remote_meta.get("targetPeerId") or cfg.get("targetPeerId") or 0)
    peer_kind = remote_meta.get("targetPeerKind") or cfg.get("targetPeerKind") or "saved"
    access_hash = remote_meta.get("targetAccessHash") or cfg.get("targetAccessHash")

    client = _make_tg_client(cfg["sessionString"], int(cfg["apiId"]), cfg["apiHash"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram session expired.")
        if peer_id == 0 or peer_kind == "saved":
            entity: Any = "me"
        elif peer_kind == "channel" and access_hash:
            entity = InputPeerChannel(peer_id, int(access_hash))
        else:
            entity = peer_id
        await client.delete_messages(entity, [msg_id])
    finally:
        await client.disconnect()


async def upload_blob_to_provider(
    provider_kind: str,
    cfg: dict[str, Any],
    *,
    local_path: str,
    file_id: str,
    size_bytes: int,
    ciphertext_sha256: str,
) -> dict[str, Any]:
    if provider_kind == "s3":
        return await asyncio.to_thread(_upload_s3_sync, cfg, False, local_path, file_id)
    if provider_kind == "r2":
        return await asyncio.to_thread(_upload_s3_sync, cfg, True, local_path, file_id)
    if provider_kind == "gdrive":
        return await _upload_gdrive(cfg, local_path, file_id, size_bytes)
    if provider_kind == "telegram":
        return await _upload_telegram(cfg, local_path, file_id, size_bytes, ciphertext_sha256)
    raise RuntimeError(f"Unsupported storage provider: {provider_kind}")


async def download_blob_from_provider(
    provider_kind: str,
    cfg: dict[str, Any],
    *,
    remote_key: str,
    remote_meta: dict[str, Any],
    dest_path: str,
) -> None:
    if provider_kind == "s3":
        await asyncio.to_thread(_download_s3_sync, cfg, False, remote_key, dest_path)
        return
    if provider_kind == "r2":
        await asyncio.to_thread(_download_s3_sync, cfg, True, remote_key, dest_path)
        return
    if provider_kind == "gdrive":
        await _download_gdrive(cfg, remote_key, dest_path)
        return
    if provider_kind == "telegram":
        await _download_telegram(cfg, remote_meta, remote_key, dest_path)
        return
    raise RuntimeError(f"Unsupported storage provider: {provider_kind}")


async def delete_blob_from_provider(
    provider_kind: str,
    cfg: dict[str, Any],
    *,
    remote_key: str,
    remote_meta: dict[str, Any],
) -> None:
    if provider_kind == "s3":
        await asyncio.to_thread(_delete_s3_sync, cfg, False, remote_key)
        return
    if provider_kind == "r2":
        await asyncio.to_thread(_delete_s3_sync, cfg, True, remote_key)
        return
    if provider_kind == "gdrive":
        await _delete_gdrive(cfg, remote_key)
        return
    if provider_kind == "telegram":
        await _delete_telegram(cfg, remote_meta, remote_key)
        return
    raise RuntimeError(f"Unsupported storage provider: {provider_kind}")
