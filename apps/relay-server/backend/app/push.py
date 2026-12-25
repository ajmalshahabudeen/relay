import asyncio
import base64
import importlib.util
import ipaddress
import json
import logging
import socket
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import psycopg
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

from app.config import get_settings
from app.realtime import realtime_hub

logger = logging.getLogger("relay.push")

_fcm_token_cache: dict[str, Any] = {"token": None, "expires_at": 0.0, "fingerprint": ""}
_apns_jwt_cache: dict[str, Any] = {"token": None, "issued_at": 0.0, "fingerprint": ""}


def _has_http2() -> bool:
    return importlib.util.find_spec("h2") is not None


def _load_secret_or_file(value: str) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    if raw.startswith("{") or raw.startswith("-----BEGIN"):
        return raw
    candidate = Path(raw)
    try:
        if candidate.is_file():
            return candidate.read_text(encoding="utf-8").strip()
    except OSError:
        pass
    return raw


def _is_fcm_configured() -> bool:
    settings = get_settings()
    return bool(
        settings.fcm_project_id.strip() and _load_secret_or_file(settings.fcm_service_account_json)
    )


def _is_apns_configured() -> bool:
    settings = get_settings()
    return bool(
        settings.apns_key_id.strip()
        and settings.apns_team_id.strip()
        and settings.apns_bundle_id.strip()
        and _load_secret_or_file(settings.apns_private_key)
        and _has_http2()
    )


def get_push_capabilities() -> dict[str, Any]:
    settings = get_settings()
    ntfy_url = settings.push_default_ntfy_url.strip()
    return {
        "enabled": bool(settings.push_enabled),
        "firebaseRequired": False,
        "transports": {
            "relay_ws": {
                "enabled": True,
                "configured": True,
                "requiresFirebase": False,
                "description": "Self-hosted live notifications and offline catch-up queue.",
            },
            "unifiedpush": {
                "enabled": True,
                "configured": True,
                "requiresFirebase": False,
                "defaultServerConfigured": bool(ntfy_url),
                "description": "Self-hosted ntfy / UnifiedPush HTTP endpoint delivery.",
            },
            "expo": {
                "enabled": True,
                "configured": True,
                "requiresFirebase": False,
                "hasAccessToken": bool(settings.expo_push_access_token.strip()),
                "description": "Opt-in Expo Push API relay.",
            },
            "fcm": {
                "enabled": _is_fcm_configured(),
                "configured": _is_fcm_configured(),
                "requiresFirebase": True,
                "description": "Optional direct FCM HTTP v1 (server-side service account, no SDK).",
            },
            "apns": {
                "enabled": _is_apns_configured(),
                "configured": _is_apns_configured(),
                "requiresFirebase": False,
                "http2Installed": _has_http2(),
                "sandbox": bool(settings.apns_use_sandbox),
                "description": "Optional direct Apple APNs HTTP/2 (.p8 ES256 token).",
            },
        },
    }


def _is_private_or_local_host(hostname: str) -> bool:
    host = hostname.strip().lower().strip("[]")
    if host in {"localhost", "127.0.0.1", "::1"} or host.endswith(".local"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_private or ip.is_loopback
    except ValueError:
        return False


def validate_push_endpoint(raw_url: str) -> tuple[bool, str]:
    """Validate user-supplied UnifiedPush / ntfy URLs and prevent SSRF abuse."""
    url = (raw_url or "").strip()
    if not url or len(url) > 1024:
        return False, "Endpoint URL must be between 1 and 1024 characters."
    try:
        parsed = urlsplit(url)
    except Exception:
        return False, "Invalid endpoint URL."

    if parsed.scheme not in {"https", "http"}:
        return False, "Endpoint URL must use https:// (or http:// on a private network)."
    if parsed.username or parsed.password:
        return False, "Endpoint URL must not embed credentials."
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, "Endpoint URL is missing a hostname."

    settings = get_settings()
    default_host = ""
    if settings.push_default_ntfy_url.strip():
        try:
            default_host = (urlsplit(settings.push_default_ntfy_url.strip()).hostname or "").lower()
        except Exception:
            default_host = ""

    # Allow http:// only on private LAN hosts or the admin-configured ntfy server.
    if parsed.scheme == "http" and not _is_private_or_local_host(host) and host != default_host:
        return False, "Public push endpoints must use https://."

    # Block link-local / cloud metadata addresses explicitly.
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
        if ip.is_link_local or ip.is_multicast or ip.is_unspecified:
            return False, "Endpoint host is not permitted."
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
            for info in infos:
                addr = info[4][0]
                ip = ipaddress.ip_address(addr)
                if ip.is_link_local or ip.is_multicast or ip.is_unspecified:
                    return False, "Endpoint resolves to a blocked address."
        except OSError:
            # DNS might be temporarily unavailable during registration; allow https public hostnames.
            pass

    return True, url


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sign_apns_jwt() -> str:
    settings = get_settings()
    pem_text = _load_secret_or_file(settings.apns_private_key)
    key_id = settings.apns_key_id.strip()
    team_id = settings.apns_team_id.strip()
    fingerprint = f"{team_id}:{key_id}:{len(pem_text)}"
    now = time.time()
    if (
        _apns_jwt_cache["token"]
        and _apns_jwt_cache["fingerprint"] == fingerprint
        and (now - float(_apns_jwt_cache["issued_at"])) < 2700
    ):
        return str(_apns_jwt_cache["token"])

    private_key = serialization.load_pem_private_key(pem_text.encode("utf-8"), password=None)
    if not isinstance(private_key, ec.EllipticCurvePrivateKey):
        raise ValueError("APNs private key must be an EC P-256 (.p8) key.")

    header = _b64url(json.dumps({"alg": "ES256", "kid": key_id}, separators=(",", ":")).encode())
    payload = _b64url(
        json.dumps({"iss": team_id, "iat": int(now)}, separators=(",", ":")).encode()
    )
    signing_input = f"{header}.{payload}".encode("ascii")
    der_sig = private_key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der_sig)
    raw_sig = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    jwt_token = f"{header}.{payload}.{_b64url(raw_sig)}"
    _apns_jwt_cache.update({"token": jwt_token, "issued_at": now, "fingerprint": fingerprint})
    return jwt_token


def _get_fcm_access_token_sync() -> str:
    settings = get_settings()
    raw_json = _load_secret_or_file(settings.fcm_service_account_json)
    fingerprint = f"{settings.fcm_project_id.strip()}:{len(raw_json)}"
    now = time.time()
    if (
        _fcm_token_cache["token"]
        and _fcm_token_cache["fingerprint"] == fingerprint
        and now < float(_fcm_token_cache["expires_at"]) - 120
    ):
        return str(_fcm_token_cache["token"])

    from google.auth.transport.requests import Request as GoogleAuthRequest
    from google.oauth2 import service_account

    info = json.loads(raw_json)
    creds = service_account.Credentials.from_service_account_info(
        info,
        scopes=["https://www.googleapis.com/auth/firebase.messaging"],
    )
    creds.refresh(GoogleAuthRequest())
    if not creds.token:
        raise RuntimeError("Could not obtain FCM OAuth2 access token.")
    expiry = creds.expiry.timestamp() if creds.expiry else now + 3000
    _fcm_token_cache.update(
        {"token": creds.token, "expires_at": expiry, "fingerprint": fingerprint}
    )
    return str(creds.token)


def _mark_device_result(device_id: str, ok: bool, error: str | None = None, deactivate: bool = False) -> None:
    settings = get_settings()
    try:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=4) as conn:
            with conn.cursor() as cur:
                if ok:
                    cur.execute(
                        'UPDATE public."pushDevice" SET "lastSuccessAt" = %s, "lastError" = NULL, "updatedAt" = %s WHERE id = %s',
                        (datetime.now(UTC), datetime.now(UTC), device_id),
                    )
                else:
                    cur.execute(
                        'UPDATE public."pushDevice" SET "lastError" = %s, "isActive" = CASE WHEN %s THEN false ELSE "isActive" END, "updatedAt" = %s WHERE id = %s',
                        ((error or "Push failed")[:300], deactivate, datetime.now(UTC), device_id),
                    )
            conn.commit()
    except Exception as exc:
        logger.debug("Failed updating pushDevice %s result: %s", device_id, exc)


def _load_target_devices(
    target_user_ids: list[str],
    *,
    sender_id: str | None = None,
    conversation_id: str | None = None,
    ignore_mute: bool = False,
) -> tuple[list[str], list[dict[str, Any]]]:
    settings = get_settings()
    cleaned_targets = sorted({uid.strip() for uid in target_user_ids if uid and uid.strip()})
    if sender_id:
        cleaned_targets = [uid for uid in cleaned_targets if uid != sender_id]
    if not cleaned_targets:
        return [], []

    now = datetime.now(UTC)
    allowed_users = set(cleaned_targets)

    with psycopg.connect(settings.psycopg_database_url, connect_timeout=4) as conn:
        with conn.cursor() as cur:
            # Exclude banned users
            cur.execute(
                'SELECT id FROM public."user" WHERE id = ANY(%s) AND COALESCE(banned, false) = false',
                (list(allowed_users),),
            )
            allowed_users = {str(r[0]) for r in cur.fetchall()}
            if not allowed_users:
                return [], []

            # Exclude blocked pairs when sender is known
            if sender_id:
                cur.execute(
                    '''
                    SELECT "blockerId", "blockedId"
                    FROM public."userBlock"
                    WHERE ("blockerId" = %s AND "blockedId" = ANY(%s))
                       OR ("blockedId" = %s AND "blockerId" = ANY(%s))
                    ''',
                    (sender_id, list(allowed_users), sender_id, list(allowed_users)),
                )
                for blocker_id, blocked_id in cur.fetchall():
                    allowed_users.discard(str(blocker_id))
                    allowed_users.discard(str(blocked_id))

            # Verify conversation membership and honor mute status
            if conversation_id:
                cur.execute(
                    '''
                    SELECT "userId", "mutedUntil"
                    FROM public."conversationMember"
                    WHERE "conversationId" = %s AND "userId" = ANY(%s)
                    ''',
                    (conversation_id, list(allowed_users)),
                )
                eligible: set[str] = set()
                for uid, muted_until in cur.fetchall():
                    if not ignore_mute and muted_until is not None:
                        dt = muted_until if muted_until.tzinfo else muted_until.replace(tzinfo=UTC)
                        if dt > now:
                            continue
                    eligible.add(str(uid))
                allowed_users = eligible

            if not allowed_users:
                return [], []

            cur.execute(
                '''
                SELECT id, "userId", platform, transport, token, endpoint, "hidePreview"
                FROM public."pushDevice"
                WHERE "userId" = ANY(%s) AND "isActive" = true
                ''',
                (list(allowed_users),),
            )
            devices = [
                {
                    "id": str(r[0]),
                    "userId": str(r[1]),
                    "platform": str(r[2]),
                    "transport": str(r[3]),
                    "token": str(r[4]) if r[4] else None,
                    "endpoint": str(r[5]) if r[5] else None,
                    "hidePreview": bool(r[6]),
                }
                for r in cur.fetchall()
            ]

    return sorted(allowed_users), devices


def _build_device_alert(
    *,
    kind: str,
    title: str,
    body: str,
    hide_preview: bool,
) -> tuple[str, str]:
    if hide_preview:
        if kind == "call":
            return "Relay", "Incoming call"
        if kind == "test":
            return "Relay", "Test notification delivered"
        return "Relay", "New message"
    safe_title = (title or "Relay").strip()[:120]
    safe_body = (body or ("Incoming call" if kind == "call" else "New message")).strip()[:240]
    return safe_title, safe_body


async def _send_unifiedpush(
    client: httpx.AsyncClient,
    device: dict[str, Any],
    *,
    kind: str,
    title: str,
    body: str,
    deep_link: str,
    metadata: dict[str, Any],
) -> tuple[bool, str | None, bool]:
    endpoint = (device.get("endpoint") or "").strip()
    valid, reason = validate_push_endpoint(endpoint)
    if not valid:
        return False, reason, False

    settings = get_settings()
    headers: dict[str, str] = {
        "Title": title,
        "Priority": "urgent" if kind == "call" else "high",
        "Click": deep_link,
        "Tags": "telephone_receiver" if kind == "call" else "speech_balloon",
        "Content-Type": "text/plain; charset=utf-8",
    }

    default_url = settings.push_default_ntfy_url.strip()
    if default_url and settings.push_default_ntfy_token.strip():
        try:
            if urlsplit(endpoint).hostname == urlsplit(default_url).hostname:
                headers["Authorization"] = f"Bearer {settings.push_default_ntfy_token.strip()}"
        except Exception:
            pass

    # If the endpoint explicitly asks for raw JSON UnifiedPush, support it cleanly;
    # ntfy topic URLs work natively with plain text body + Title/Click/Priority headers.
    parsed = urlsplit(endpoint)
    is_ntfy_like = "ntfy" in (parsed.hostname or "").lower() or (
        bool(default_url) and parsed.hostname == urlsplit(default_url).hostname
    )
    if is_ntfy_like:
        resp = await client.post(endpoint, content=body.encode("utf-8"), headers=headers)
    else:
        json_payload = {
            "title": title,
            "body": body,
            "message": body,
            "kind": kind,
            "url": deep_link,
            **metadata,
        }
        resp = await client.post(
            endpoint,
            json=json_payload,
            headers={k: v for k, v in headers.items() if k != "Content-Type"},
        )

    if 200 <= resp.status_code < 300:
        return True, None, False
    deactivate = resp.status_code in {404, 410}
    return False, f"UnifiedPush HTTP {resp.status_code}", deactivate


async def _send_expo(
    client: httpx.AsyncClient,
    device: dict[str, Any],
    *,
    kind: str,
    title: str,
    body: str,
    channel_id: str,
    metadata: dict[str, Any],
) -> tuple[bool, str | None, bool]:
    token = (device.get("token") or "").strip()
    if not token:
        return False, "Missing Expo push token", True

    settings = get_settings()
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    if settings.expo_push_access_token.strip():
        headers["Authorization"] = f"Bearer {settings.expo_push_access_token.strip()}"

    payload = {
        "to": token,
        "title": title,
        "body": body,
        "sound": "default",
        "priority": "high",
        "channelId": channel_id,
        "data": metadata,
    }
    resp = await client.post("https://exp.host/--/api/v2/push/send", json=payload, headers=headers)
    if resp.status_code >= 400:
        return False, f"Expo Push HTTP {resp.status_code}", False

    try:
        parsed = resp.json()
        ticket = parsed.get("data", {})
        if isinstance(ticket, list):
            ticket = ticket[0] if ticket else {}
        if ticket.get("status") == "ok":
            return True, None, False
        details = ticket.get("details") or {}
        err_code = str(details.get("error") or ticket.get("message") or "Expo Push error")
        return False, err_code, err_code == "DeviceNotRegistered"
    except Exception:
        return True, None, False


async def _send_fcm(
    client: httpx.AsyncClient,
    device: dict[str, Any],
    *,
    kind: str,
    title: str,
    body: str,
    channel_id: str,
    metadata: dict[str, Any],
) -> tuple[bool, str | None, bool]:
    if not _is_fcm_configured():
        return False, "FCM is not configured on this server.", False
    token = (device.get("token") or "").strip()
    if not token:
        return False, "Missing FCM device token", True

    settings = get_settings()
    access_token = await asyncio.to_thread(_get_fcm_access_token_sync)
    url = f"https://fcm.googleapis.com/v1/projects/{settings.fcm_project_id.strip()}/messages:send"
    str_data = {str(k): str(v) for k, v in metadata.items() if v is not None}
    payload = {
        "message": {
            "token": token,
            "notification": {
                "title": title,
                "body": body,
            },
            "data": str_data,
            "android": {
                "priority": "high",
                "notification": {
                    "channel_id": channel_id,
                    "color": "#A5FB2A",
                    "sound": "default",
                },
            },
        }
    }

    resp = await client.post(
        url,
        json=payload,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
        },
    )
    if 200 <= resp.status_code < 300:
        return True, None, False
    text = resp.text[:300]
    deactivate = resp.status_code == 404 or "UNREGISTERED" in text.upper()
    return False, f"FCM HTTP {resp.status_code}: {text}", deactivate


async def _send_apns(
    device: dict[str, Any],
    *,
    kind: str,
    title: str,
    body: str,
    metadata: dict[str, Any],
) -> tuple[bool, str | None, bool]:
    if not _is_apns_configured():
        return False, "APNs is not configured on this server.", False
    token = (device.get("token") or "").strip()
    if not token:
        return False, "Missing APNs device token", True

    settings = get_settings()
    jwt_token = await asyncio.to_thread(_sign_apns_jwt)
    host = "api.sandbox.push.apple.com" if settings.apns_use_sandbox else "api.push.apple.com"
    url = f"https://{host}/3/device/{token}"
    headers = {
        "authorization": f"bearer {jwt_token}",
        "apns-topic": settings.apns_bundle_id.strip(),
        "apns-push-type": "alert",
        "apns-priority": "10",
    }
    payload = {
        "aps": {
            "alert": {"title": title, "body": body},
            "sound": "default",
            "interruption-level": "time-sensitive" if kind == "call" else "active",
        },
        **metadata,
    }

    async with httpx.AsyncClient(http2=True, timeout=settings.push_http_timeout_seconds) as h2_client:
        resp = await h2_client.post(url, json=payload, headers=headers)
    if 200 <= resp.status_code < 300:
        return True, None, False
    text = resp.text[:300]
    deactivate = resp.status_code == 410 or "Unregistered" in text or "BadDeviceToken" in text
    return False, f"APNs HTTP {resp.status_code}: {text}", deactivate


def get_push_stats() -> dict[str, Any]:
    settings = get_settings()
    by_transport: dict[str, int] = {}
    total_active = 0
    try:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=4) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    '''
                    SELECT transport, COUNT(*)
                    FROM public."pushDevice"
                    WHERE "isActive" = true
                    GROUP BY transport
                    '''
                )
                for transport, count in cur.fetchall():
                    c = int(count)
                    by_transport[str(transport)] = c
                    total_active += c
    except Exception as exc:
        logger.debug("Failed reading push stats: %s", exc)
    return {
        "capabilities": get_push_capabilities(),
        "activeDevices": total_active,
        "byTransport": by_transport,
    }


async def dispatch_push_notification(payload: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    if not settings.push_enabled:
        return {"ok": True, "skipped": True, "reason": "push_disabled"}

    kind = str(payload.get("kind") or "message")
    sender_id = str(payload["senderId"]) if payload.get("senderId") else None
    conversation_id = str(payload["conversationId"]) if payload.get("conversationId") else None
    message_id = str(payload["messageId"]) if payload.get("messageId") else None
    call_id = str(payload["callId"]) if payload.get("callId") else None
    notification_id = str(payload.get("notificationId") or message_id or call_id or f"ntf_{int(time.time() * 1000)}")
    raw_targets = payload.get("targetUserIds") or []
    if not isinstance(raw_targets, list):
        raw_targets = []
    ignore_mute = bool(payload.get("ignoreMute", kind in {"call", "test"}))
    raw_title = str(payload.get("title") or "Relay")
    raw_body = str(payload.get("body") or "")

    eligible_users, devices = await asyncio.to_thread(
        _load_target_devices,
        [str(u) for u in raw_targets],
        sender_id=sender_id,
        conversation_id=conversation_id,
        ignore_mute=ignore_mute,
    )
    if not eligible_users:
        return {"ok": True, "deliveredWs": 0, "remoteAttempted": 0, "remoteSucceeded": 0}

    deep_link = (
        f"relay://chat/{conversation_id}"
        if conversation_id and kind != "call"
        else f"relay://call/{call_id}"
        if call_id
        else "relay://"
    )
    channel_id = (
        "relay-calls"
        if kind == "call"
        else "relay-system"
        if kind == "test"
        else "relay-messages"
    )
    metadata: dict[str, Any] = {
        "notificationId": notification_id,
        "kind": kind,
        "url": deep_link,
    }
    if conversation_id:
        metadata["conversationId"] = conversation_id
    if message_id:
        metadata["messageId"] = message_id
    if call_id:
        metadata["callId"] = call_id
    if sender_id:
        metadata["senderId"] = sender_id

    # Always emit a scoped self-hosted WebSocket push event first (zero Firebase required!).
    await realtime_hub.publish_event(
        "push.notify",
        {
            **metadata,
            "title": raw_title[:120],
            "body": raw_body[:240],
            "channelId": channel_id,
            "createdAt": datetime.now(UTC).isoformat(),
        },
        target_user_ids=eligible_users,
    )

    remote_devices = [
        d for d in devices if d["transport"] in {"unifiedpush", "expo", "fcm", "apns"}
    ]
    if not remote_devices:
        return {
            "ok": True,
            "eligibleUsers": len(eligible_users),
            "deliveredWs": len(eligible_users),
            "remoteAttempted": 0,
            "remoteSucceeded": 0,
            "results": [],
        }

    results: list[dict[str, Any]] = []
    async with httpx.AsyncClient(
        timeout=settings.push_http_timeout_seconds,
        follow_redirects=False,
    ) as client:
        for device in remote_devices:
            title, body = _build_device_alert(
                kind=kind,
                title=raw_title,
                body=raw_body,
                hide_preview=bool(device.get("hidePreview")),
            )
            transport = device["transport"]
            try:
                if transport == "unifiedpush":
                    ok, err, deactivate = await _send_unifiedpush(
                        client,
                        device,
                        kind=kind,
                        title=title,
                        body=body,
                        deep_link=deep_link,
                        metadata=metadata,
                    )
                elif transport == "expo":
                    ok, err, deactivate = await _send_expo(
                        client,
                        device,
                        kind=kind,
                        title=title,
                        body=body,
                        channel_id=channel_id,
                        metadata=metadata,
                    )
                elif transport == "fcm":
                    ok, err, deactivate = await _send_fcm(
                        client,
                        device,
                        kind=kind,
                        title=title,
                        body=body,
                        channel_id=channel_id,
                        metadata=metadata,
                    )
                elif transport == "apns":
                    ok, err, deactivate = await _send_apns(
                        device,
                        kind=kind,
                        title=title,
                        body=body,
                        metadata=metadata,
                    )
                else:
                    ok, err, deactivate = False, f"Unsupported transport: {transport}", False
            except Exception as exc:
                ok, err, deactivate = False, str(exc), False

            await asyncio.to_thread(_mark_device_result, device["id"], ok, err, deactivate)
            results.append(
                {
                    "deviceId": device["id"],
                    "transport": transport,
                    "ok": ok,
                    "error": err,
                    "deactivated": deactivate,
                }
            )

    succeeded = sum(1 for r in results if r["ok"])
    return {
        "ok": True,
        "eligibleUsers": len(eligible_users),
        "deliveredWs": len(eligible_users),
        "remoteAttempted": len(results),
        "remoteSucceeded": succeeded,
        "results": results,
    }
