import asyncio
import base64
import importlib.util
import ipaddress
import json
import logging
import random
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
_voip_col_cache: dict[str, Any] = {"present": False, "checked_at": 0.0}

_REMOTE_FANOUT_CONCURRENCY = 8
_MAX_TRANSIENT_RETRIES = 2
_CGNAT_NETWORK = ipaddress.ip_network("100.64.0.0/10")
_DOCKER_BRIDGE_NETWORK = ipaddress.ip_network("172.17.0.0/16")
_METADATA_HOSTNAMES = {"metadata", "metadata.google.internal", "instance-data"}


def _has_http2() -> bool:
    return importlib.util.find_spec("h2") is not None


def _allow_private_http() -> bool:
    settings = get_settings()
    return bool(getattr(settings, "push_allow_private_http", False))


def _call_ttl_seconds() -> int:
    settings = get_settings()
    raw = int(getattr(settings, "call_ring_timeout_seconds", 45) or 45)
    return max(15, min(120, raw))


def _normalize_kind(raw_kind: str) -> str:
    cleaned = (raw_kind or "message").strip()
    if cleaned in {"callEnded", "call_ended", "call.ended"}:
        return "call_ended"
    if cleaned in {"incomingCall", "call", "call.invite"}:
        return "call"
    if cleaned in {"test", "system"}:
        return cleaned
    return "message"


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
    apns_ready = _is_apns_configured()
    return {
        "enabled": bool(settings.push_enabled),
        "firebaseRequired": False,
        "allowPrivateHttp": _allow_private_http(),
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
                "dataOnlyCalls": True,
                "description": "Optional direct FCM HTTP v1 (server-side service account, no SDK).",
            },
            "apns": {
                "enabled": apns_ready,
                "configured": apns_ready,
                "requiresFirebase": False,
                "http2Installed": _has_http2(),
                "voipSupported": apns_ready,
                "sandbox": bool(settings.apns_use_sandbox),
                "description": "Optional direct Apple APNs HTTP/2 (.p8 ES256 token, alert/background/voip).",
            },
        },
    }


def _unwrap_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return ip_obj.ipv4_mapped
    return ip_obj


def _check_resolved_ip(
    addr_str: str,
    *,
    allow_private_http: bool,
    is_default_ntfy_host: bool,
    scheme: str,
) -> tuple[bool, str | None]:
    cleaned = addr_str.strip().strip("[]")
    if "%" in cleaned:
        cleaned = cleaned.split("%", 1)[0]
    try:
        ip = _unwrap_ip(ipaddress.ip_address(cleaned))
    except ValueError:
        return False, "Endpoint resolved to an invalid IP address."

    # Never permit link-local (includes 169.254.169.254 metadata), multicast, unspecified, or reserved.
    if ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved:
        return False, "Endpoint address is not permitted."

    if is_default_ntfy_host:
        return True, None

    is_cgnat = isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT_NETWORK
    is_docker_bridge = isinstance(ip, ipaddress.IPv4Address) and ip in _DOCKER_BRIDGE_NETWORK
    is_non_global = ip.is_loopback or ip.is_private or is_cgnat or is_docker_bridge

    if is_non_global:
        if not allow_private_http:
            return False, "Push endpoints cannot target loopback, private, or internal addresses."
        # Even with opt-in dev LAN HTTP, block loopback and Docker bridge unless admin-configured ntfy.
        if ip.is_loopback or is_docker_bridge:
            return False, "Push endpoints cannot target loopback or Docker bridge addresses."
        if scheme != "http":
            return False, "Private LAN endpoints require explicit opt-in HTTP mode."

    return True, None


def validate_push_endpoint(
    raw_url: str,
    *,
    require_dns_resolution: bool = True,
) -> tuple[bool, str]:
    """Validate user-supplied UnifiedPush / ntfy URLs and prevent SSRF / DNS rebinding."""
    url = (raw_url or "").strip()
    if not url or len(url) > 1024:
        return False, "Endpoint URL must be between 1 and 1024 characters."
    try:
        parsed = urlsplit(url)
    except Exception:
        return False, "Invalid endpoint URL."

    if parsed.scheme not in {"https", "http"}:
        return False, "Endpoint URL must use https:// (or opt-in LAN http://)."
    if parsed.username or parsed.password:
        return False, "Endpoint URL must not embed credentials."
    host = (parsed.hostname or "").strip().lower().strip("[]").rstrip(".")
    if not host:
        return False, "Endpoint URL is missing a hostname."

    settings = get_settings()
    allow_private = _allow_private_http()
    default_host = ""
    default_scheme = ""
    if settings.push_default_ntfy_url.strip():
        try:
            default_parsed = urlsplit(settings.push_default_ntfy_url.strip())
            default_host = (default_parsed.hostname or "").strip().lower().strip("[]").rstrip(".")
            default_scheme = default_parsed.scheme.lower()
        except Exception:
            default_host = ""
            default_scheme = ""

    is_default_ntfy_host = bool(
        default_host and host == default_host and parsed.scheme.lower() == default_scheme
    )

    if not is_default_ntfy_host:
        if host in _METADATA_HOSTNAMES or host.endswith(".internal"):
            return False, "Endpoint hostname is not permitted."
        if host in {"localhost"} or host.endswith(".localhost"):
            return False, "Loopback push endpoints are not permitted."
        if parsed.scheme == "http" and not allow_private:
            return False, "Public push endpoints must use https://."

    port = parsed.port or (443 if parsed.scheme == "https" else 80)

    # First check IP literals directly (including IPv4-mapped IPv6).
    try:
        ipaddress.ip_address(host)
        ok, err = _check_resolved_ip(
            host,
            allow_private_http=allow_private,
            is_default_ntfy_host=is_default_ntfy_host,
            scheme=parsed.scheme,
        )
        return (True, url) if ok else (False, err or "Endpoint host is not permitted.")
    except ValueError:
        pass

    # Resolve hostname and verify every returned address to block DNS rebinding / hex / decimal IPs.
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        if require_dns_resolution:
            return False, "Endpoint hostname could not be resolved."
        return True, url

    if not infos and require_dns_resolution:
        return False, "Endpoint hostname did not resolve to any address."

    for info in infos:
        addr = str(info[4][0])
        ok, err = _check_resolved_ip(
            addr,
            allow_private_http=allow_private,
            is_default_ntfy_host=is_default_ntfy_host,
            scheme=parsed.scheme,
        )
        if not ok:
            return False, err or "Endpoint resolves to a blocked address."

    return True, url


async def _validate_push_endpoint_async(
    raw_url: str,
    *,
    require_dns_resolution: bool = True,
) -> tuple[bool, str]:
    return await asyncio.to_thread(
        validate_push_endpoint,
        raw_url,
        require_dns_resolution=require_dns_resolution,
    )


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


def _get_fcm_access_token_sync(*, force_refresh: bool = False) -> str:
    settings = get_settings()
    raw_json = _load_secret_or_file(settings.fcm_service_account_json)
    fingerprint = f"{settings.fcm_project_id.strip()}:{len(raw_json)}"
    now = time.time()
    if (
        not force_refresh
        and _fcm_token_cache["token"]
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


def _has_voip_token_column(conn: psycopg.Connection[Any]) -> bool:
    now = time.monotonic()
    if _voip_col_cache["present"]:
        return True
    if (now - float(_voip_col_cache["checked_at"])) < 60.0:
        return False
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT 1
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'pushDevice'
                  AND column_name = 'voipToken'
                LIMIT 1
                """
            )
            present = cur.fetchone() is not None
        _voip_col_cache["present"] = present
        _voip_col_cache["checked_at"] = now
        return present
    except Exception:
        return False


def _mark_device_result(
    device_id: str,
    ok: bool,
    error: str | None = None,
    deactivate: bool = False,
    clear_voip_token: bool = False,
) -> None:
    settings = get_settings()
    try:
        with psycopg.connect(settings.psycopg_database_url, connect_timeout=4) as conn:
            now = datetime.now(UTC)
            with conn.cursor() as cur:
                if ok:
                    cur.execute(
                        'UPDATE public."pushDevice" SET "lastSuccessAt" = %s, "lastError" = NULL, "updatedAt" = %s WHERE id = %s',
                        (now, now, device_id),
                    )
                elif clear_voip_token and _has_voip_token_column(conn):
                    cur.execute(
                        'UPDATE public."pushDevice" SET "voipToken" = NULL, "lastError" = %s, "updatedAt" = %s WHERE id = %s',
                        ((error or "Invalid VoIP token")[:300], now, device_id),
                    )
                else:
                    cur.execute(
                        'UPDATE public."pushDevice" SET "lastError" = %s, "isActive" = CASE WHEN %s THEN false ELSE "isActive" END, "updatedAt" = %s WHERE id = %s',
                        ((error or "Push failed")[:300], deactivate, now, device_id),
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
            # Exclude banned users (respecting temporary banExpires).
            cur.execute(
                '''
                SELECT id FROM public."user"
                WHERE id = ANY(%s)
                  AND (
                    COALESCE(banned, false) = false
                    OR ("banExpires" IS NOT NULL AND "banExpires" <= %s)
                  )
                ''',
                (list(allowed_users), now),
            )
            allowed_users = {str(r[0]) for r in cur.fetchall()}
            if not allowed_users:
                return [], []

            # Exclude blocked pairs when sender is known.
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

            # Verify conversation membership and honor mute status.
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

            has_voip = _has_voip_token_column(conn)
            voip_select = ', "voipToken"' if has_voip else ", NULL"
            cur.execute(
                f'''
                SELECT id, "userId", platform, transport, token, endpoint, "hidePreview"{voip_select}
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
                    "voipToken": str(r[7]) if r[7] else None,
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
    normalized = _normalize_kind(kind)
    if hide_preview:
        if normalized == "call":
            return "Relay", "Incoming call"
        if normalized == "call_ended":
            return "Relay", "Call ended"
        if normalized == "test":
            return "Relay", "Test notification delivered"
        return "Relay", "New message"
    default_body = (
        "Incoming call"
        if normalized == "call"
        else "Call ended"
        if normalized == "call_ended"
        else "New message"
    )
    safe_title = (title or "Relay").strip()[:120]
    safe_body = (body or default_body).strip()[:240]
    return safe_title, safe_body


def _parse_retry_after(value: str | None) -> float | None:
    if not value:
        return None
    try:
        secs = float(value.strip())
        if secs >= 0:
            return min(secs, 5.0)
    except ValueError:
        return None
    return None


def _is_retryable_status(status_code: int) -> bool:
    return status_code == 429 or 500 <= status_code <= 599


async def _post_with_retry(
    client: httpx.AsyncClient,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
    content: bytes | None = None,
    max_retries: int = _MAX_TRANSIENT_RETRIES,
) -> tuple[httpx.Response | None, str | None]:
    last_err: str | None = None
    for attempt in range(max_retries + 1):
        try:
            resp = await client.post(url, headers=headers, json=json_body, content=content)
            if _is_retryable_status(resp.status_code) and attempt < max_retries:
                wait_s = _parse_retry_after(resp.headers.get("Retry-After"))
                if wait_s is None:
                    wait_s = min(4.0, 0.35 * (2**attempt)) * random.uniform(0.6, 1.0)
                await asyncio.sleep(wait_s)
                continue
            return resp, None
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            last_err = str(exc) or exc.__class__.__name__
            if attempt < max_retries:
                wait_s = min(4.0, 0.35 * (2**attempt)) * random.uniform(0.6, 1.0)
                await asyncio.sleep(wait_s)
                continue
            return None, last_err
    return None, last_err or "Request failed after retries"


def _is_expired_timestamp(raw_value: Any) -> bool:
    if not raw_value:
        return False
    try:
        if isinstance(raw_value, (int, float)):
            return float(raw_value) <= time.time()
        dt = datetime.fromisoformat(str(raw_value).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return dt <= datetime.now(UTC)
    except Exception:
        return False


async def _send_unifiedpush(
    client: httpx.AsyncClient,
    device: dict[str, Any],
    *,
    kind: str,
    title: str,
    body: str,
    deep_link: str,
    metadata: dict[str, Any],
    ttl_seconds: int,
) -> dict[str, Any]:
    endpoint = (device.get("endpoint") or "").strip()
    valid, reason = await _validate_push_endpoint_async(endpoint, require_dns_resolution=True)
    if not valid:
        return {"ok": False, "error": reason, "deactivate": False, "retryable": False, "status": None}

    settings = get_settings()
    headers: dict[str, str] = {
        "Title": title,
        "Priority": "urgent" if kind == "call" else "high",
        "Click": deep_link,
        "Tags": "telephone_receiver" if kind in {"call", "call_ended"} else "speech_balloon",
        "TTL": str(ttl_seconds),
        "Content-Type": "text/plain; charset=utf-8",
    }

    default_url = settings.push_default_ntfy_url.strip()
    if default_url and settings.push_default_ntfy_token.strip():
        try:
            if urlsplit(endpoint).hostname == urlsplit(default_url).hostname:
                headers["Authorization"] = f"Bearer {settings.push_default_ntfy_token.strip()}"
        except Exception:
            pass

    parsed = urlsplit(endpoint)
    is_ntfy_like = "ntfy" in (parsed.hostname or "").lower() or (
        bool(default_url) and parsed.hostname == urlsplit(default_url).hostname
    )
    if is_ntfy_like:
        resp, net_err = await _post_with_retry(
            client,
            endpoint,
            content=body.encode("utf-8"),
            headers=headers,
        )
    else:
        json_payload = {
            "title": title,
            "body": body,
            "message": body,
            "kind": kind,
            "url": deep_link,
            "ttlSeconds": ttl_seconds,
            **metadata,
        }
        resp, net_err = await _post_with_retry(
            client,
            endpoint,
            json_body=json_payload,
            headers={k: v for k, v in headers.items() if k != "Content-Type"},
        )

    if resp is None:
        return {"ok": False, "error": f"UnifiedPush network error: {net_err}", "deactivate": False, "retryable": True, "status": None}
    if 200 <= resp.status_code < 300:
        return {"ok": True, "error": None, "deactivate": False, "retryable": False, "status": resp.status_code}
    deactivate = resp.status_code in {404, 410}
    return {
        "ok": False,
        "error": f"UnifiedPush HTTP {resp.status_code}",
        "deactivate": deactivate,
        "retryable": _is_retryable_status(resp.status_code),
        "status": resp.status_code,
    }


async def _send_expo(
    client: httpx.AsyncClient,
    device: dict[str, Any],
    *,
    kind: str,
    title: str,
    body: str,
    channel_id: str,
    metadata: dict[str, Any],
    ttl_seconds: int,
) -> dict[str, Any]:
    token = (device.get("token") or "").strip()
    if not token:
        return {"ok": False, "error": "Missing Expo push token", "deactivate": True, "retryable": False, "status": None}

    settings = get_settings()
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    if settings.expo_push_access_token.strip():
        headers["Authorization"] = f"Bearer {settings.expo_push_access_token.strip()}"

    payload: dict[str, Any] = {
        "to": token,
        "priority": "high",
        "ttl": ttl_seconds,
        "expiration": int(time.time()) + ttl_seconds,
        "channelId": channel_id,
        "data": metadata,
    }
    if kind == "call_ended":
        payload["_contentAvailable"] = True
    else:
        payload["title"] = title
        payload["body"] = body
        payload["sound"] = "default"
        payload["categoryId"] = "incoming_call" if kind == "call" else "message"

    resp, net_err = await _post_with_retry(
        client,
        "https://exp.host/--/api/v2/push/send",
        json_body=payload,
        headers=headers,
    )
    if resp is None:
        return {"ok": False, "error": f"Expo Push network error: {net_err}", "deactivate": False, "retryable": True, "status": None}
    if resp.status_code >= 400:
        return {
            "ok": False,
            "error": f"Expo Push HTTP {resp.status_code}",
            "deactivate": False,
            "retryable": _is_retryable_status(resp.status_code),
            "status": resp.status_code,
        }

    try:
        parsed = resp.json()
        ticket = parsed.get("data", {})
        if isinstance(ticket, list):
            ticket = ticket[0] if ticket else {}
        if ticket.get("status") == "ok":
            return {"ok": True, "error": None, "deactivate": False, "retryable": False, "status": resp.status_code}
        details = ticket.get("details") or {}
        err_code = str(details.get("error") or ticket.get("message") or "Expo Push error")
        return {
            "ok": False,
            "error": err_code,
            "deactivate": err_code == "DeviceNotRegistered",
            "retryable": err_code in {"MessageRateExceeded", "InternalError"},
            "status": resp.status_code,
        }
    except Exception:
        return {"ok": True, "error": None, "deactivate": False, "retryable": False, "status": resp.status_code}


async def _send_fcm(
    client: httpx.AsyncClient,
    device: dict[str, Any],
    *,
    kind: str,
    title: str,
    body: str,
    channel_id: str,
    metadata: dict[str, Any],
    hide_preview: bool,
    ttl_seconds: int,
) -> dict[str, Any]:
    if not _is_fcm_configured():
        return {"ok": False, "error": "FCM is not configured on this server.", "deactivate": False, "retryable": False, "status": None}
    token = (device.get("token") or "").strip()
    if not token:
        return {"ok": False, "error": "Missing FCM device token", "deactivate": True, "retryable": False, "status": None}

    settings = get_settings()
    url = f"https://fcm.googleapis.com/v1/projects/{settings.fcm_project_id.strip()}/messages:send"
    event_type = (
        "incomingCall"
        if kind == "call"
        else "callEnded"
        if kind == "call_ended"
        else kind
    )
    str_data = {str(k): str(v) for k, v in metadata.items() if v is not None}
    str_data.update(
        {
            "type": event_type,
            "hidePreview": "1" if hide_preview else "0",
            "ttlSeconds": str(ttl_seconds),
            "sentAt": datetime.now(UTC).isoformat(),
            "channelId": channel_id,
        }
    )

    is_call_event = kind in {"call", "call_ended"}
    message: dict[str, Any] = {
        "token": token,
        "data": str_data,
        "android": {
            "priority": "high",
            "ttl": f"{ttl_seconds}s",
        },
    }

    if is_call_event:
        # Data-only high-priority payload so background handlers ring / dismiss immediately
        # without Android displaying an un-synced duplicate system notification.
        str_data["title"] = title
        str_data["body"] = body
    else:
        # Chat / system / test messages include an opaque notification block when hidePreview=True
        # so killed Android devices still display a notification without leaking message content.
        message["notification"] = {
            "title": title,
            "body": body,
        }
        message["android"]["notification"] = {
            "channel_id": channel_id,
            "color": "#A5FB2A",
            "sound": "default",
            "visibility": "PRIVATE" if hide_preview else "PUBLIC",
        }

    access_token = await asyncio.to_thread(_get_fcm_access_token_sync)
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
    }
    resp, net_err = await _post_with_retry(client, url, json_body={"message": message}, headers=headers)

    # Refresh OAuth2 token once if FCM returns 401.
    if resp is not None and resp.status_code == 401:
        access_token = await asyncio.to_thread(_get_fcm_access_token_sync, force_refresh=True)
        headers["Authorization"] = f"Bearer {access_token}"
        resp, net_err = await _post_with_retry(client, url, json_body={"message": message}, headers=headers)

    if resp is None:
        return {"ok": False, "error": f"FCM network error: {net_err}", "deactivate": False, "retryable": True, "status": None}
    if 200 <= resp.status_code < 300:
        return {"ok": True, "error": None, "deactivate": False, "retryable": False, "status": resp.status_code}
    text = resp.text[:300]
    upper = text.upper()
    deactivate = resp.status_code == 404 or "UNREGISTERED" in upper
    retryable = _is_retryable_status(resp.status_code) or "UNAVAILABLE" in upper or "QUOTA_EXCEEDED" in upper
    return {
        "ok": False,
        "error": f"FCM HTTP {resp.status_code}: {text}",
        "deactivate": deactivate,
        "retryable": retryable,
        "status": resp.status_code,
    }


async def _send_apns(
    h2_client: httpx.AsyncClient,
    device: dict[str, Any],
    *,
    kind: str,
    title: str,
    body: str,
    metadata: dict[str, Any],
    hide_preview: bool,
    ttl_seconds: int,
) -> dict[str, Any]:
    if not _is_apns_configured():
        return {"ok": False, "error": "APNs is not configured on this server.", "deactivate": False, "retryable": False, "status": None}

    settings = get_settings()
    bundle_id = settings.apns_bundle_id.strip()
    host = "api.sandbox.push.apple.com" if settings.apns_use_sandbox else "api.push.apple.com"
    jwt_token = await asyncio.to_thread(_sign_apns_jwt)
    expiration = str(int(time.time()) + max(1, ttl_seconds))

    regular_token = (device.get("token") or "").strip()
    voip_token = (device.get("voipToken") or "").strip()

    use_voip = kind == "call" and bool(voip_token)
    use_background = kind == "call_ended"

    target_token = voip_token if use_voip else regular_token
    if not target_token:
        return {
            "ok": False,
            "error": "Missing APNs device token",
            "deactivate": True,
            "clearVoipToken": False,
            "retryable": False,
            "status": None,
        }

    url = f"https://{host}/3/device/{target_token}"
    if use_voip:
        headers = {
            "authorization": f"bearer {jwt_token}",
            "apns-topic": f"{bundle_id}.voip",
            "apns-push-type": "voip",
            "apns-priority": "10",
            "apns-expiration": expiration,
        }
        payload = {
            "aps": {},
            **metadata,
            "type": "incomingCall",
            "title": title,
            "body": body,
            "hidePreview": hide_preview,
        }
    elif use_background:
        headers = {
            "authorization": f"bearer {jwt_token}",
            "apns-topic": bundle_id,
            "apns-push-type": "background",
            "apns-priority": "5",
            "apns-expiration": expiration,
        }
        payload = {
            "aps": {"content-available": 1},
            **metadata,
            "type": "callEnded",
            "hidePreview": hide_preview,
        }
    else:
        headers = {
            "authorization": f"bearer {jwt_token}",
            "apns-topic": bundle_id,
            "apns-push-type": "alert",
            "apns-priority": "10",
            "apns-expiration": expiration,
        }
        payload = {
            "aps": {
                "alert": {"title": title, "body": body},
                "sound": "default",
                "interruption-level": "time-sensitive" if kind == "call" else "active",
            },
            **metadata,
            "hidePreview": hide_preview,
        }

    resp, net_err = await _post_with_retry(h2_client, url, json_body=payload, headers=headers)
    if resp is None:
        return {"ok": False, "error": f"APNs network error: {net_err}", "deactivate": False, "retryable": True, "status": None}
    if 200 <= resp.status_code < 300:
        return {"ok": True, "error": None, "deactivate": False, "retryable": False, "status": resp.status_code}
    text = resp.text[:300]
    token_invalid = resp.status_code == 410 or "Unregistered" in text or "BadDeviceToken" in text
    return {
        "ok": False,
        "error": f"APNs HTTP {resp.status_code}: {text}",
        "deactivate": token_invalid and not use_voip,
        "clearVoipToken": token_invalid and use_voip,
        "retryable": _is_retryable_status(resp.status_code),
        "status": resp.status_code,
    }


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

    kind = _normalize_kind(str(payload.get("kind") or "message"))
    if kind == "call" and _is_expired_timestamp(payload.get("expiresAt")):
        return {"ok": True, "skipped": True, "reason": "expired_call"}

    sender_id = str(payload["senderId"]) if payload.get("senderId") else None
    conversation_id = str(payload["conversationId"]) if payload.get("conversationId") else None
    message_id = str(payload["messageId"]) if payload.get("messageId") else None
    call_id = str(payload["callId"]) if payload.get("callId") else None
    notification_id = str(
        payload.get("notificationId") or message_id or call_id or f"ntf_{int(time.time() * 1000)}"
    )
    raw_targets = payload.get("targetUserIds") or []
    if not isinstance(raw_targets, list):
        raw_targets = []
    ignore_mute = bool(payload.get("ignoreMute", kind in {"call", "call_ended", "test"}))
    force_hide_preview = bool(payload.get("hidePreview", False))
    raw_title = str(payload.get("title") or "Relay")
    raw_body = str(payload.get("body") or "")

    ttl_seconds = _call_ttl_seconds() if kind in {"call", "call_ended"} else 86400
    if payload.get("ttlSeconds") is not None:
        try:
            ttl_seconds = max(10, min(86400, int(payload["ttlSeconds"])))
        except (TypeError, ValueError):
            pass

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
        if conversation_id and kind not in {"call", "call_ended"}
        else f"relay://call/{call_id}"
        if call_id
        else "relay://"
    )
    channel_id = (
        "relay-calls"
        if kind in {"call", "call_ended"}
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
    if payload.get("expiresAt"):
        metadata["expiresAt"] = str(payload["expiresAt"])

    # Compute per-user strict hidePreview for WS push.notify:
    # if forced, or if ANY active device of the user sets hidePreview=True,
    # or if the user has no active pushDevice row recorded, emit opaque minimal hint only.
    devices_by_user: dict[str, list[dict[str, Any]]] = {}
    for dev in devices:
        devices_by_user.setdefault(dev["userId"], []).append(dev)

    preview_users: list[str] = []
    opaque_users: list[str] = []
    for uid in eligible_users:
        user_devices = devices_by_user.get(uid)
        if force_hide_preview or not user_devices or any(d.get("hidePreview") for d in user_devices):
            opaque_users.append(uid)
        else:
            preview_users.append(uid)

    now_iso = datetime.now(UTC).isoformat()
    if opaque_users:
        opaque_title, opaque_body = _build_device_alert(
            kind=kind,
            title=raw_title,
            body=raw_body,
            hide_preview=True,
        )
        await realtime_hub.publish_event(
            "push.notify",
            {
                **metadata,
                "title": opaque_title,
                "body": opaque_body,
                "hidePreview": True,
                "channelId": channel_id,
                "createdAt": now_iso,
            },
            target_user_ids=opaque_users,
        )
    if preview_users:
        shown_title, shown_body = _build_device_alert(
            kind=kind,
            title=raw_title,
            body=raw_body,
            hide_preview=False,
        )
        await realtime_hub.publish_event(
            "push.notify",
            {
                **metadata,
                "title": shown_title,
                "body": shown_body,
                "hidePreview": False,
                "channelId": channel_id,
                "createdAt": now_iso,
            },
            target_user_ids=preview_users,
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
            "remoteRetryableFailures": 0,
            "results": [],
        }

    semaphore = asyncio.Semaphore(_REMOTE_FANOUT_CONCURRENCY)
    has_apns_targets = any(d["transport"] == "apns" for d in remote_devices) and _has_http2()

    async def _deliver_one(
        device: dict[str, Any],
        http_client: httpx.AsyncClient,
        h2_client: httpx.AsyncClient | None,
    ) -> dict[str, Any]:
        async with semaphore:
            hide_preview = force_hide_preview or bool(device.get("hidePreview"))
            title, body = _build_device_alert(
                kind=kind,
                title=raw_title,
                body=raw_body,
                hide_preview=hide_preview,
            )
            transport = device["transport"]
            try:
                if transport == "unifiedpush":
                    outcome = await _send_unifiedpush(
                        http_client,
                        device,
                        kind=kind,
                        title=title,
                        body=body,
                        deep_link=deep_link,
                        metadata=metadata,
                        ttl_seconds=ttl_seconds,
                    )
                elif transport == "expo":
                    outcome = await _send_expo(
                        http_client,
                        device,
                        kind=kind,
                        title=title,
                        body=body,
                        channel_id=channel_id,
                        metadata=metadata,
                        ttl_seconds=ttl_seconds,
                    )
                elif transport == "fcm":
                    outcome = await _send_fcm(
                        http_client,
                        device,
                        kind=kind,
                        title=title,
                        body=body,
                        channel_id=channel_id,
                        metadata=metadata,
                        hide_preview=hide_preview,
                        ttl_seconds=ttl_seconds,
                    )
                elif transport == "apns":
                    if h2_client is None:
                        outcome = {
                            "ok": False,
                            "error": "APNs HTTP/2 client unavailable.",
                            "deactivate": False,
                            "retryable": False,
                            "status": None,
                        }
                    else:
                        outcome = await _send_apns(
                            h2_client,
                            device,
                            kind=kind,
                            title=title,
                            body=body,
                            metadata=metadata,
                            hide_preview=hide_preview,
                            ttl_seconds=ttl_seconds,
                        )
                else:
                    outcome = {
                        "ok": False,
                        "error": f"Unsupported transport: {transport}",
                        "deactivate": False,
                        "retryable": False,
                        "status": None,
                    }
            except Exception as exc:
                outcome = {
                    "ok": False,
                    "error": str(exc),
                    "deactivate": False,
                    "retryable": True,
                    "status": None,
                }

            await asyncio.to_thread(
                _mark_device_result,
                device["id"],
                bool(outcome.get("ok")),
                outcome.get("error"),
                bool(outcome.get("deactivate")),
                bool(outcome.get("clearVoipToken")),
            )
            return {
                "deviceId": device["id"],
                "transport": transport,
                "ok": bool(outcome.get("ok")),
                "error": outcome.get("error"),
                "deactivated": bool(outcome.get("deactivate")),
                "voipTokenCleared": bool(outcome.get("clearVoipToken")),
                "retryable": bool(outcome.get("retryable")),
                "httpStatus": outcome.get("status"),
            }

    timeout = float(getattr(settings, "push_http_timeout_seconds", 8.0) or 8.0)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as http_client:
        if has_apns_targets:
            async with httpx.AsyncClient(http2=True, timeout=timeout, follow_redirects=False) as h2_client:
                results = await asyncio.gather(
                    *(_deliver_one(d, http_client, h2_client) for d in remote_devices)
                )
        else:
            results = await asyncio.gather(
                *(_deliver_one(d, http_client, None) for d in remote_devices)
            )

    succeeded = sum(1 for r in results if r["ok"])
    retryable_failures = sum(1 for r in results if not r["ok"] and r["retryable"])
    return {
        "ok": True,
        "eligibleUsers": len(eligible_users),
        "deliveredWs": len(eligible_users),
        "remoteAttempted": len(results),
        "remoteSucceeded": succeeded,
        "remoteRetryableFailures": retryable_failures,
        "results": list(results),
    }
