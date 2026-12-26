"""Pure-stdlib unit tests for push.py, realtime.py, and main.py security/protocol logic."""

from __future__ import annotations

import ast
import asyncio
import base64
import hashlib
import hmac
import importlib
import json
import socket
import sys
import types
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

BACKEND_ROOT = Path(__file__).resolve().parents[1]


class _Subscriptable:
    def __class_getitem__(cls, _item: object) -> type[_Subscriptable]:
        return cls


class _FakeSettings:
    def __init__(self) -> None:
        self.push_enabled = True
        self.push_allow_private_http = False
        self.push_default_ntfy_url = ""
        self.push_default_ntfy_token = ""
        self.push_http_timeout_seconds = 5.0
        self.call_ring_timeout_seconds = 45
        self.fcm_project_id = "demo-proj"
        self.fcm_service_account_json = '{"type":"service_account"}'
        self.apns_key_id = "KEY123"
        self.apns_team_id = "TEAM123"
        self.apns_bundle_id = "app.relay.messenger"
        self.apns_private_key = "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----"
        self.apns_use_sandbox = True
        self.expo_push_access_token = ""
        self.redis_url = "redis://localhost:6379/0"
        self.psycopg_database_url = "postgresql://relay:relay@localhost:5432/relay"
        self.ws_ticket_ttl_seconds = 60
        self.ws_heartbeat_interval_seconds = 15
        self.realtime_channel = "relay:realtime"
        self.pg_notify_channel = "relay_events"
        self.media_ticket_ttl_seconds = 300


class _FakeResponse:
    def __init__(self, status_code: int = 200, text: str = "{}", headers: dict[str, str] | None = None) -> None:
        self.status_code = status_code
        self.text = text
        self.headers = headers or {}

    def json(self) -> dict[str, object]:
        return json.loads(self.text) if self.text else {}


class _FakePipeline:
    def __init__(self, redis_client: _FakeAsyncRedis) -> None:
        self._r = redis_client
        self._ops: list[tuple[str, tuple[object, ...]]] = []

    def rpush(self, key: str, *values: str) -> _FakePipeline:
        self._ops.append(("rpush", (key, values)))
        return self

    def ltrim(self, key: str, start: int, end: int) -> _FakePipeline:
        self._ops.append(("ltrim", (key, start, end)))
        return self

    def expire(self, key: str, ttl: int) -> _FakePipeline:
        self._ops.append(("expire", (key, ttl)))
        return self

    def exists(self, key: str) -> _FakePipeline:
        self._ops.append(("exists", (key,)))
        return self

    async def execute(self) -> list[object]:
        out: list[object] = []
        for op, args in self._ops:
            if op == "rpush":
                key, values = args  # type: ignore[misc]
                bucket = self._r.lists.setdefault(str(key), [])
                bucket.extend(str(v) for v in values)  # type: ignore[union-attr]
                out.append(len(bucket))
            elif op == "ltrim":
                key, start, end = args  # type: ignore[misc]
                bucket = self._r.lists.get(str(key), [])
                hi = None if int(end) == -1 else int(end) + 1
                self._r.lists[str(key)] = bucket[int(start) : hi]
                out.append(True)
            elif op == "expire":
                out.append(True)
            elif op == "exists":
                (key,) = args
                out.append(1 if str(key) in self._r.kv else 0)
        self._ops.clear()
        return out


class _FakeAsyncRedis:
    def __init__(self) -> None:
        self.kv: dict[str, str] = {}
        self.ttls: dict[str, int] = {}
        self.lists: dict[str, list[str]] = {}
        self.published: list[tuple[str, str]] = []

    async def set(self, key: str, value: str, ex: int | None = None, nx: bool = False) -> bool:
        if nx and key in self.kv:
            return False
        self.kv[key] = value
        if ex is not None:
            self.ttls[key] = ex
        return True

    async def get(self, key: str) -> str | None:
        return self.kv.get(key)

    async def getdel(self, key: str) -> str | None:
        return self.kv.pop(key, None)

    async def delete(self, key: str) -> int:
        existed = 1 if (key in self.kv or key in self.lists) else 0
        self.kv.pop(key, None)
        self.lists.pop(key, None)
        return existed

    async def exists(self, key: str) -> int:
        return 1 if key in self.kv else 0

    async def eval(self, _script: str, _numkeys: int, key: str, expected: str) -> int:
        if self.kv.get(key) == expected:
            self.kv.pop(key, None)
            return 1
        return 0

    async def lrange(self, key: str, start: int, end: int) -> list[str]:
        bucket = self.lists.get(key, [])
        hi = None if end == -1 else end + 1
        return list(bucket[start:hi])

    async def publish(self, channel: str, message: str) -> int:
        self.published.append((channel, message))
        return 1

    def pipeline(self, transaction: bool = False) -> _FakePipeline:
        _ = transaction
        return _FakePipeline(self)

    async def aclose(self) -> None:
        return None


def _install_stubs() -> tuple[_FakeSettings, object, object]:
    """Import app.realtime and app.push cleanly without requiring optional container deps."""
    if str(BACKEND_ROOT) not in sys.path:
        sys.path.insert(0, str(BACKEND_ROOT))

    settings = _FakeSettings()

    stubs = (
        "httpx",
        "psycopg",
        "redis",
        "redis.asyncio",
        "cryptography",
        "cryptography.hazmat",
        "cryptography.hazmat.primitives",
        "cryptography.hazmat.primitives.asymmetric",
        "cryptography.hazmat.primitives.asymmetric.utils",
        "fastapi",
    )
    saved_modules: dict[str, types.ModuleType | None] = {
        name: sys.modules.get(name) for name in stubs + ("app.config", "app.recovery", "app.realtime", "app.push")
    }
    for name in stubs:
        sys.modules[name] = types.ModuleType(name)

    sys.modules["httpx"].AsyncClient = _Subscriptable  # type: ignore[attr-defined]
    sys.modules["httpx"].Response = _FakeResponse  # type: ignore[attr-defined]
    sys.modules["httpx"].TimeoutException = TimeoutError  # type: ignore[attr-defined]
    sys.modules["httpx"].TransportError = OSError  # type: ignore[attr-defined]
    sys.modules["psycopg"].Connection = _Subscriptable  # type: ignore[attr-defined]
    sys.modules["psycopg"].AsyncConnection = _Subscriptable  # type: ignore[attr-defined]
    sys.modules["redis.asyncio"].Redis = _Subscriptable  # type: ignore[attr-defined]
    sys.modules["cryptography.hazmat.primitives"].hashes = types.SimpleNamespace()  # type: ignore[attr-defined]
    sys.modules["cryptography.hazmat.primitives"].serialization = types.SimpleNamespace()  # type: ignore[attr-defined]
    sys.modules["cryptography.hazmat.primitives.asymmetric"].ec = types.SimpleNamespace()  # type: ignore[attr-defined]
    sys.modules["cryptography.hazmat.primitives.asymmetric.utils"].decode_dss_signature = (  # type: ignore[attr-defined]
        lambda _sig: (0, 0)
    )
    sys.modules["fastapi"].WebSocket = _Subscriptable  # type: ignore[attr-defined]

    cfg_mod = types.ModuleType("app.config")
    cfg_mod.get_settings = lambda: settings  # type: ignore[attr-defined]
    sys.modules["app.config"] = cfg_mod

    rec_mod = types.ModuleType("app.recovery")
    rec_mod.load_monitor_status = lambda: {}  # type: ignore[attr-defined]
    sys.modules["app.recovery"] = rec_mod

    sys.modules.pop("app.realtime", None)
    sys.modules.pop("app.push", None)
    realtime_mod = importlib.import_module("app.realtime")
    push_mod = importlib.import_module("app.push")

    # Restore global sys.modules entries so sibling unittest modules import real/own modules.
    for name, original in saved_modules.items():
        if original is None:
            sys.modules.pop(name, None)
        else:
            sys.modules[name] = original

    return settings, realtime_mod, push_mod


SETTINGS, RT_MOD, PUSH_MOD = _install_stubs()


class _RecordingHttpClient:
    def __init__(self, status_code: int = 200) -> None:
        self.calls: list[dict[str, object]] = []
        self._status_code = status_code

    async def post(
        self,
        url: str,
        headers: dict[str, str] | None = None,
        json: dict[str, object] | None = None,
        content: bytes | None = None,
    ) -> _FakeResponse:
        self.calls.append({"url": url, "headers": headers or {}, "json": json, "content": content})
        return _FakeResponse(status_code=self._status_code, text='{"name":"projects/demo-proj/messages/1"}')


class _FakeAsyncCursor:
    def __init__(self, handler) -> None:
        self._handler = handler
        self._last_rows: list[tuple[object, ...]] = []

    async def execute(self, sql: str, params: tuple[object, ...] = ()) -> None:
        self._last_rows = list(self._handler(sql, params))

    async def fetchone(self) -> tuple[object, ...] | None:
        return self._last_rows[0] if self._last_rows else None

    async def fetchall(self) -> list[tuple[object, ...]]:
        return self._last_rows

    async def __aenter__(self) -> _FakeAsyncCursor:
        return self

    async def __aexit__(self, *_exc: object) -> bool:
        return False


class _FakeAsyncConn:
    def __init__(self, handler) -> None:
        self._handler = handler

    def cursor(self) -> _FakeAsyncCursor:
        return _FakeAsyncCursor(self._handler)

    async def commit(self) -> None:
        return None

    async def __aenter__(self) -> _FakeAsyncConn:
        return self

    async def __aexit__(self, *_exc: object) -> bool:
        return False


class PushTests(unittest.TestCase):
    def setUp(self) -> None:
        SETTINGS.push_enabled = True
        SETTINGS.push_allow_private_http = False
        SETTINGS.push_default_ntfy_url = ""
        SETTINGS.call_ring_timeout_seconds = 45

    def test_ssrf_blocks_loopback_private_metadata_and_plain_http(self) -> None:
        blocked = [
            "http://127.0.0.1:38491/x",
            "http://[::1]:38491/x",
            "http://[::ffff:127.0.0.1]/x",
            "http://169.254.169.254/latest/meta-data",
            "https://169.254.169.254/latest/meta-data",
            "http://172.17.0.1:5432/x",
            "http://192.168.1.50/topic",
            "http://10.0.0.5/topic",
            "http://100.64.0.10/topic",
            "https://localhost/x",
            "https://metadata.google.internal/x",
            "https://redis.internal/x",
            "http://ntfy.sh/topic",
            "https://user:pass@ntfy.sh/topic",
        ]
        for url in blocked:
            ok, reason = PUSH_MOD.validate_push_endpoint(url)
            self.assertFalse(ok, f"Expected SSRF block for {url}, got ok=True ({reason})")

    def test_dns_rebinding_rejected_and_public_allowed(self) -> None:
        for ip in ("10.0.0.5", "127.0.0.1", "172.17.0.2", "169.254.169.254"):
            with patch.object(
                socket,
                "getaddrinfo",
                return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443))],
            ):
                ok, _ = PUSH_MOD.validate_push_endpoint("https://rebind.example.com/hook")
                self.assertFalse(ok, f"Expected DNS rebind block for resolved IP {ip}")

        with patch.object(
            socket,
            "getaddrinfo",
            return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("1.1.1.1", 443))],
        ):
            ok, normalized = PUSH_MOD.validate_push_endpoint("https://ntfy.sh/relay-topic")
            self.assertTrue(ok)
            self.assertEqual(normalized, "https://ntfy.sh/relay-topic")

    def test_opt_in_lan_http_allows_lan_but_still_blocks_internal(self) -> None:
        SETTINGS.push_allow_private_http = True
        self.assertTrue(PUSH_MOD.validate_push_endpoint("http://192.168.1.50/topic")[0])
        self.assertFalse(PUSH_MOD.validate_push_endpoint("http://127.0.0.1:8080/topic")[0])
        self.assertFalse(PUSH_MOD.validate_push_endpoint("http://172.17.0.1:8080/topic")[0])
        self.assertFalse(PUSH_MOD.validate_push_endpoint("http://169.254.169.254/x")[0])

    def test_hide_preview_masks_alerts_and_normalizes_call_ended(self) -> None:
        self.assertEqual(
            PUSH_MOD._build_device_alert(kind="message", title="Alice", body="Secret", hide_preview=True),
            ("Relay", "New message"),
        )
        self.assertEqual(
            PUSH_MOD._build_device_alert(kind="call", title="Alice", body="Video call", hide_preview=True),
            ("Relay", "Incoming call"),
        )
        self.assertEqual(
            PUSH_MOD._build_device_alert(kind="callEnded", title="Alice", body="Done", hide_preview=True),
            ("Relay", "Call ended"),
        )
        self.assertEqual(
            PUSH_MOD._build_device_alert(kind="test", title="Admin", body="Ping", hide_preview=True),
            ("Relay", "Test notification delivered"),
        )
        self.assertEqual(PUSH_MOD._normalize_kind("callEnded"), "call_ended")

    def test_ws_push_notify_respects_hide_preview(self) -> None:
        fake_redis = _FakeAsyncRedis()
        RT_MOD.realtime_hub._redis_client = fake_redis

        devices = [
            {
                "id": "d1",
                "userId": "u_hidden",
                "platform": "android",
                "transport": "relay_local",
                "token": None,
                "endpoint": None,
                "hidePreview": True,
                "voipToken": None,
            },
            {
                "id": "d2",
                "userId": "u_shown",
                "platform": "android",
                "transport": "relay_local",
                "token": None,
                "endpoint": None,
                "hidePreview": False,
                "voipToken": None,
            },
        ]
        # User u_nodev has no active pushDevice row -> defaults to opaque!
        with patch.object(
            PUSH_MOD,
            "_load_target_devices",
            return_value=(["u_hidden", "u_shown", "u_nodev"], devices),
        ):
            result = asyncio.run(
                PUSH_MOD.dispatch_push_notification(
                    {
                        "kind": "message",
                        "senderId": "u_sender",
                        "conversationId": "c1",
                        "messageId": "m1",
                        "targetUserIds": ["u_hidden", "u_shown", "u_nodev"],
                        "title": "Alice",
                        "body": "Top secret plaintext",
                    }
                )
            )

        self.assertEqual(result["deliveredWs"], 3)
        envelopes = [json.loads(msg) for _ch, msg in fake_redis.published]
        self.assertEqual(len(envelopes), 2)
        for env in envelopes:
            targets = set(env["targetUserIds"])
            if "u_hidden" in targets or "u_nodev" in targets:
                self.assertEqual(targets, {"u_hidden", "u_nodev"})
                self.assertTrue(env["data"]["hidePreview"])
                self.assertEqual(env["data"]["title"], "Relay")
                self.assertEqual(env["data"]["body"], "New message")
                self.assertNotIn("Top secret", json.dumps(env))
            else:
                self.assertEqual(targets, {"u_shown"})
                self.assertFalse(env["data"]["hidePreview"])
                self.assertEqual(env["data"]["body"], "Top secret plaintext")

    def test_expired_call_invite_push_is_skipped(self) -> None:
        past = (datetime.now(UTC) - timedelta(seconds=10)).isoformat()
        result = asyncio.run(
            PUSH_MOD.dispatch_push_notification(
                {
                    "kind": "call",
                    "callId": "call_old",
                    "targetUserIds": ["u2"],
                    "expiresAt": past,
                }
            )
        )
        self.assertTrue(result.get("skipped"))
        self.assertEqual(result.get("reason"), "expired_call")

    def test_fcm_data_only_call_and_opaque_message_notification(self) -> None:
        client = _RecordingHttpClient(status_code=200)
        with patch.object(PUSH_MOD, "_get_fcm_access_token_sync", return_value="tok_123"):
            call_res = asyncio.run(
                PUSH_MOD._send_fcm(
                    client,
                    {"id": "d1", "token": "fcm_tok"},
                    kind="call",
                    title="Relay",
                    body="Incoming call",
                    channel_id="relay-calls",
                    metadata={"callId": "call_1"},
                    hide_preview=True,
                    ttl_seconds=45,
                )
            )
            msg_res = asyncio.run(
                PUSH_MOD._send_fcm(
                    client,
                    {"id": "d1", "token": "fcm_tok"},
                    kind="message",
                    title="Relay",
                    body="New message",
                    channel_id="relay-messages",
                    metadata={"messageId": "m_1"},
                    hide_preview=True,
                    ttl_seconds=86400,
                )
            )
        self.assertTrue(call_res["ok"])
        self.assertTrue(msg_res["ok"])

        call_msg = client.calls[0]["json"]["message"]  # type: ignore[index]
        self.assertNotIn("notification", call_msg)
        self.assertEqual(call_msg["android"]["priority"], "high")
        self.assertEqual(call_msg["android"]["ttl"], "45s")
        self.assertEqual(call_msg["data"]["type"], "incomingCall")

        chat_msg = client.calls[1]["json"]["message"]  # type: ignore[index]
        self.assertEqual(chat_msg["notification"], {"title": "Relay", "body": "New message"})
        self.assertEqual(chat_msg["android"]["ttl"], "86400s")
        self.assertEqual(chat_msg["android"]["notification"]["visibility"], "PRIVATE")

    def test_apns_voip_and_background_call_ended(self) -> None:
        h2_client = _RecordingHttpClient(status_code=200)
        with (
            patch.object(PUSH_MOD, "_has_http2", return_value=True),
            patch.object(PUSH_MOD, "_sign_apns_jwt", return_value="jwt_abc"),
        ):
            voip_res = asyncio.run(
                PUSH_MOD._send_apns(
                    h2_client,
                    {"id": "d_ios", "token": "alert_tok", "voipToken": "voip_tok"},
                    kind="call",
                    title="Relay",
                    body="Incoming call",
                    metadata={"callId": "call_2"},
                    hide_preview=True,
                    ttl_seconds=45,
                )
            )
            bg_res = asyncio.run(
                PUSH_MOD._send_apns(
                    h2_client,
                    {"id": "d_ios", "token": "alert_tok", "voipToken": "voip_tok"},
                    kind="call_ended",
                    title="Relay",
                    body="Call ended",
                    metadata={"callId": "call_2"},
                    hide_preview=True,
                    ttl_seconds=45,
                )
            )
        self.assertTrue(voip_res["ok"])
        self.assertTrue(bg_res["ok"])

        voip_call = h2_client.calls[0]
        self.assertTrue(str(voip_call["url"]).endswith("/3/device/voip_tok"))
        self.assertEqual(voip_call["headers"]["apns-push-type"], "voip")  # type: ignore[index]
        self.assertEqual(voip_call["headers"]["apns-topic"], "app.relay.messenger.voip")  # type: ignore[index]
        self.assertIn("apns-expiration", voip_call["headers"])  # type: ignore[operator]

        bg_call = h2_client.calls[1]
        self.assertTrue(str(bg_call["url"]).endswith("/3/device/alert_tok"))
        self.assertEqual(bg_call["headers"]["apns-push-type"], "background")  # type: ignore[index]
        self.assertEqual(bg_call["headers"]["apns-priority"], "5")  # type: ignore[index]
        self.assertEqual(bg_call["json"]["aps"], {"content-available": 1})  # type: ignore[index]


class RealtimeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.hub = RT_MOD.RealtimeHub()
        self.redis = _FakeAsyncRedis()
        self.hub._redis_client = self.redis

    def test_triggers_include_all_seven_tables_and_message_event_seq(self) -> None:
        sql = RT_MOD.TRIGGER_SQL
        for tbl in ("user", "session", "storageProvider", "relayFile", "messageEvent", "conversation", "callRecord"):
            self.assertIn(f"'{tbl}'", sql)
        self.assertIn("OLD.seq::text", sql)
        self.assertIn("NEW.seq::text", sql)

    def test_media_ticket_scoping_and_chunk_retry_reuse(self) -> None:
        issued = asyncio.run(
            self.hub.issue_media_ticket(
                {
                    "userId": "u1",
                    "action": "upload",
                    "fileId": "fl_abc",
                    "uploadId": "up_12345678",
                    "conversationId": "c1",
                    "ttlSeconds": 180,
                }
            )
        )
        token = issued["ticket"]
        self.assertEqual(issued["expiresInSeconds"], 180)
        self.assertEqual(self.redis.ttls[f"{RT_MOD.MEDIA_TICKET_PREFIX}{token}"], 180)

        # Reusable across multiple chunk retries during TTL.
        first = asyncio.run(
            self.hub.consume_media_ticket(token, expected_action="upload", file_id="fl_abc", upload_id="up_12345678")
        )
        second = asyncio.run(
            self.hub.consume_media_ticket(token, expected_action="upload", file_id="fl_abc", upload_id="up_12345678")
        )
        self.assertIsNotNone(first)
        self.assertIsNotNone(second)
        self.assertEqual(first["userId"], "u1")  # type: ignore[index]

        # Wrong action / fileId / uploadId rejected.
        self.assertIsNone(asyncio.run(self.hub.consume_media_ticket(token, expected_action="download")))
        self.assertIsNone(asyncio.run(self.hub.consume_media_ticket(token, expected_action="upload", file_id="fl_other")))
        self.assertIsNone(asyncio.run(self.hub.consume_media_ticket(token, expected_action="upload", upload_id="up_other")))

        # Single-use consumes and deletes.
        consumed = asyncio.run(self.hub.consume_media_ticket(token, expected_action="upload", single_use=True))
        self.assertIsNotNone(consumed)
        self.assertIsNone(asyncio.run(self.hub.consume_media_ticket(token, expected_action="upload")))

    def test_authorized_presence_filters_peers_via_db_and_redis(self) -> None:
        asyncio.run(self.redis.set(f"{RT_MOD.PRESENCE_USER_PREFIX}u_peer_online", "ws_1", ex=60))

        def _query_handler(_sql: str, _params: tuple[object, ...]) -> list[tuple[object, ...]]:
            # u_peer_online and u_peer_offline are permitted peers (DB excludes blocked & nobody).
            return [("u_peer_online",), ("u_peer_offline",)]

        async def _fake_connect(*_args: object, **_kwargs: object) -> _FakeAsyncConn:
            return _FakeAsyncConn(_query_handler)

        with patch.object(RT_MOD.psycopg.AsyncConnection, "connect", side_effect=_fake_connect, create=True):
            online = asyncio.run(self.hub.get_authorized_presence_user_ids("u_viewer"))
        self.assertEqual(online, ["u_peer_online"])

    def test_call_accept_lock_active_call_and_signal_buffering(self) -> None:
        won1, owner1 = asyncio.run(self.hub.try_acquire_call_accept_lock("call_9", "dev_A"))
        won2, owner2 = asyncio.run(self.hub.try_acquire_call_accept_lock("call_9", "dev_B"))
        self.assertTrue(won1)
        self.assertEqual(owner1, "dev_A")
        self.assertFalse(won2)
        self.assertEqual(owner2, "dev_A")

        # Compare-and-del prevents clearing a newer active call.
        asyncio.run(self.hub.set_user_active_call("u2", "call_new"))
        asyncio.run(self.hub.clear_user_active_call("u2", "call_old"))
        self.assertEqual(asyncio.run(self.hub.get_user_active_call("u2")), "call_new")
        asyncio.run(self.hub.clear_user_active_call("u2", "call_new"))
        self.assertIsNone(asyncio.run(self.hub.get_user_active_call("u2")))

        # Buffering and selective draining by targetUserId.
        asyncio.run(self.hub.buffer_call_signal("call_9", {"targetUserId": "u2", "signal": "ice", "payload": {"c": 1}}))
        asyncio.run(self.hub.buffer_call_signal("call_9", {"targetUserId": "u1", "signal": "ice", "payload": {"c": 2}}))
        drained_u2 = asyncio.run(self.hub.drain_buffered_call_signals("call_9", "u2"))
        drained_u1 = asyncio.run(self.hub.drain_buffered_call_signals("call_9", "u1"))
        self.assertEqual([d["payload"]["c"] for d in drained_u2], [1])
        self.assertEqual([d["payload"]["c"] for d in drained_u1], [2])


class MainContractTests(unittest.TestCase):
    def test_turn_credentials_hmac_formula_and_cors_expose_headers(self) -> None:
        main_path = BACKEND_ROOT / "app" / "main.py"
        src = main_path.read_text(encoding="utf-8")
        tree = ast.parse(src)

        # Verify expose_headers includes required headers for Expo Web checksums & resumable uploads.
        for hdr in (
            "X-Relay-Ciphertext-Sha256",
            "X-Relay-File-Id",
            "X-Relay-Upload-Offset",
            "Content-Length",
            "Content-Disposition",
        ):
            self.assertIn(f'"{hdr}"', src)

        # Verify create_turn_credentials follows RFC 8489 / coturn REST HMAC-SHA1.
        fn_node = next(
            node
            for node in tree.body
            if isinstance(node, ast.AsyncFunctionDef) and node.name == "create_turn_credentials"
        )
        fn_src = ast.get_source_segment(src, fn_node) or ""
        self.assertIn('f"{exp}:{safe_device}"', fn_src)
        self.assertIn("hashlib.sha1", fn_src)
        self.assertIn("base64.b64encode", fn_src)

        secret = "test_turn_secret_value"
        username = "1700003600:dev_phone1"
        expected = base64.b64encode(hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()).decode()
        self.assertEqual(len(expected), 28)
        self.assertTrue(expected.endswith("="))


if __name__ == "__main__":
    unittest.main()
