import asyncio
import json
import logging
import secrets
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
import redis.asyncio as aioredis
from fastapi import WebSocket

from app.config import get_settings
from app.recovery import load_monitor_status

logger = logging.getLogger("relay.realtime")

WS_TICKET_PREFIX = "relay:ws:ticket:"
MEDIA_TICKET_PREFIX = "relay:media:ticket:"
PRESENCE_USER_PREFIX = "relay:presence:user:"
CALL_STATE_PREFIX = "relay:call:state:"
CALL_ACTIVE_USER_PREFIX = "relay:call:active_user:"
CALL_ACCEPT_LOCK_PREFIX = "relay:call:accept_lock:"
CALL_SIGNAL_BUF_PREFIX = "relay:call:sigbuf:"

_COMPARE_AND_DEL_LUA = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
"""

_AUTH_CACHE_TTL_SECONDS = 5.0

TRIGGER_SQL = """
CREATE OR REPLACE FUNCTION relay_notify_change()
RETURNS trigger AS $$
DECLARE
  row_id text := '';
  meta jsonb := '{}'::jsonb;
  target_table text := TG_TABLE_NAME;
BEGIN
  IF target_table = 'messageEvent' THEN
    IF TG_OP = 'DELETE' THEN
      row_id := COALESCE(OLD.seq::text, '');
      meta := jsonb_build_object(
        'seq', OLD.seq::text,
        'conversationId', OLD."conversationId",
        'messageId', OLD."messageId",
        'actorId', OLD."actorId",
        'type', OLD.type
      );
    ELSE
      row_id := COALESCE(NEW.seq::text, '');
      meta := jsonb_build_object(
        'seq', NEW.seq::text,
        'conversationId', NEW."conversationId",
        'messageId', NEW."messageId",
        'actorId', NEW."actorId",
        'type', NEW.type
      );
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    row_id := COALESCE(OLD.id::text, '');
    IF target_table = 'user' THEN
      meta := jsonb_build_object('role', OLD.role);
    ELSIF target_table = 'session' THEN
      meta := jsonb_build_object('userId', OLD."userId");
    ELSIF target_table = 'storageProvider' THEN
      meta := jsonb_build_object('provider', OLD.provider, 'status', OLD.status);
    ELSIF target_table = 'relayFile' THEN
      meta := jsonb_build_object('status', OLD.status, 'storageProviderId', OLD."storageProviderId");
    ELSIF target_table = 'conversation' THEN
      meta := jsonb_build_object('kind', OLD.kind);
    ELSIF target_table = 'callRecord' THEN
      meta := jsonb_build_object(
        'conversationId', OLD."conversationId",
        'callerId', OLD."callerId",
        'calleeId', OLD."calleeId",
        'kind', OLD.kind,
        'status', OLD.status
      );
    END IF;
  ELSE
    row_id := COALESCE(NEW.id::text, '');
    IF target_table = 'user' THEN
      meta := jsonb_build_object('role', NEW.role, 'banned', COALESCE(NEW.banned, false));
    ELSIF target_table = 'session' THEN
      meta := jsonb_build_object('userId', NEW."userId");
    ELSIF target_table = 'storageProvider' THEN
      meta := jsonb_build_object('provider', NEW.provider, 'status', NEW.status);
    ELSIF target_table = 'relayFile' THEN
      meta := jsonb_build_object('status', NEW.status, 'storageProviderId', NEW."storageProviderId");
    ELSIF target_table = 'conversation' THEN
      meta := jsonb_build_object('kind', NEW.kind);
    ELSIF target_table = 'callRecord' THEN
      meta := jsonb_build_object(
        'conversationId', NEW."conversationId",
        'callerId', NEW."callerId",
        'calleeId', NEW."calleeId",
        'kind', NEW.kind,
        'status', NEW.status
      );
    END IF;
  END IF;

  PERFORM pg_notify(
    'relay_events',
    json_build_object(
      'table', target_table,
      'op', TG_OP,
      'id', row_id,
      'meta', meta,
      'ts', extract(epoch from clock_timestamp())
    )::text
  );
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'user',
    'session',
    'storageProvider',
    'relayFile',
    'messageEvent',
    'conversation',
    'callRecord'
  ]
  LOOP
    IF to_regclass('public."' || tbl || '"') IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'relay_notify_' || tbl, tbl);
      EXECUTE format(
        'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION relay_notify_change()',
        'relay_notify_' || tbl,
        tbl
      );
    END IF;
  END LOOP;
END;
$$;
"""


@dataclass
class ConnectedClient:
    connection_id: str
    websocket: WebSocket
    user_id: str
    email: str
    name: str
    role: str
    client_address: str
    connected_at: str
    session_id: str | None = None
    device_id: str | None = None
    device_key: str | None = None
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class RealtimeHub:
    """Bridges PostgreSQL LISTEN/NOTIFY, Redis Pub/Sub, tickets, presence, call cache, and WebSockets."""

    def __init__(self) -> None:
        self._clients: dict[str, ConnectedClient] = {}
        self._auth_cache: dict[str, tuple[float, bool, str]] = {}
        self._lock = asyncio.Lock()
        self._redis_client: aioredis.Redis | None = None
        self._redis_task: asyncio.Task[None] | None = None
        self._pg_task: asyncio.Task[None] | None = None
        self._telemetry_task: asyncio.Task[None] | None = None
        self._session_guard_task: asyncio.Task[None] | None = None
        self._stopping = False
        self._redis_connected = False
        self._pg_connected = False
        self._started_at = time.monotonic()

    def _get_redis(self) -> aioredis.Redis:
        if self._redis_client is None:
            settings = get_settings()
            self._redis_client = aioredis.from_url(
                settings.redis_url,
                decode_responses=True,
                socket_timeout=5,
                max_connections=32,
            )
        return self._redis_client

    def _presence_ttl_seconds(self) -> int:
        settings = get_settings()
        heartbeat = max(10, int(getattr(settings, "ws_heartbeat_interval_seconds", 15) or 15))
        return max(60, heartbeat * 4)

    def _media_ticket_ttl_seconds(self) -> int:
        settings = get_settings()
        raw = int(getattr(settings, "media_ticket_ttl_seconds", 300) or 300)
        return max(30, min(3600, raw))

    def _call_ring_timeout_seconds(self) -> int:
        settings = get_settings()
        raw = int(getattr(settings, "call_ring_timeout_seconds", 45) or 45)
        return max(15, min(120, raw))

    @property
    def active_connections(self) -> int:
        return len(self._clients)

    @property
    def status_summary(self) -> dict[str, Any]:
        return {
            "active_connections": len(self._clients),
            "redis_pubsub_connected": self._redis_connected,
            "postgres_listen_connected": self._pg_connected,
            "uptime_seconds": int(time.monotonic() - self._started_at),
        }

    async def start(self) -> None:
        self._stopping = False
        self._redis_task = asyncio.create_task(self._redis_subscriber_loop(), name="relay-redis-sub")
        self._pg_task = asyncio.create_task(self._pg_notify_listener_loop(), name="relay-pg-listen")
        self._telemetry_task = asyncio.create_task(self._telemetry_loop(), name="relay-ws-telemetry")
        self._session_guard_task = asyncio.create_task(
            self._session_guard_loop(), name="relay-ws-session-guard"
        )
        logger.info("RealtimeHub started")

    async def stop(self) -> None:
        self._stopping = True
        tasks = (
            self._redis_task,
            self._pg_task,
            self._telemetry_task,
            self._session_guard_task,
        )
        for task in tasks:
            if task is not None:
                task.cancel()
        for task in tasks:
            if task is not None:
                try:
                    await task
                except asyncio.CancelledError:
                    pass
                except Exception:
                    pass

        async with self._lock:
            clients = list(self._clients.values())
            self._clients.clear()
        for client in clients:
            try:
                await client.websocket.close(code=1001, reason="Server shutting down")
            except Exception:
                pass
        if self._redis_client is not None:
            try:
                await self._redis_client.aclose()
            except Exception:
                pass
            self._redis_client = None
        logger.info("RealtimeHub stopped")

    # ------------------------------------------------------------------
    # WebSocket Tickets & Short-Lived Media Tickets
    # ------------------------------------------------------------------

    async def issue_ticket(self, user_payload: dict[str, Any]) -> dict[str, Any]:
        settings = get_settings()
        ticket = secrets.token_urlsafe(32)
        record = {
            "userId": str(user_payload.get("userId", "")),
            "email": str(user_payload.get("email", "")),
            "name": str(user_payload.get("name", "")),
            "role": str(user_payload.get("role", "user")),
            "sessionId": str(user_payload["sessionId"]) if user_payload.get("sessionId") else None,
            "deviceId": str(user_payload["deviceId"]) if user_payload.get("deviceId") else None,
            "deviceKey": str(user_payload["deviceKey"]) if user_payload.get("deviceKey") else None,
            "issuedAt": datetime.now(UTC).isoformat(),
        }
        client = self._get_redis()
        await client.set(
            f"{WS_TICKET_PREFIX}{ticket}",
            json.dumps(record),
            ex=settings.ws_ticket_ttl_seconds,
        )
        return {
            "ticket": ticket,
            "expiresInSeconds": settings.ws_ticket_ttl_seconds,
        }

    async def consume_ticket(self, ticket: str) -> dict[str, Any] | None:
        cleaned = ticket.strip()
        if not cleaned or len(cleaned) > 128:
            return None
        try:
            client = self._get_redis()
            raw = await client.getdel(f"{WS_TICKET_PREFIX}{cleaned}")
            if not raw:
                return None
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else None
        except Exception as exc:
            logger.warning("Failed consuming WS ticket: %s", exc)
            return None

    async def issue_media_ticket(self, payload: dict[str, Any]) -> dict[str, Any]:
        action = str(payload.get("action") or "").strip().lower()
        if action not in {"upload", "download"}:
            raise ValueError("Media ticket action must be 'upload' or 'download'.")

        user_id = str(payload.get("userId") or "").strip()
        if not user_id:
            raise ValueError("Media ticket requires userId.")

        default_ttl = self._media_ticket_ttl_seconds()
        ttl = default_ttl
        if payload.get("ttlSeconds") is not None:
            try:
                ttl = max(30, min(3600, int(payload["ttlSeconds"])))
            except (TypeError, ValueError):
                ttl = default_ttl

        recipient_ids = payload.get("recipientIds")
        cleaned_recipients = (
            [str(r).strip() for r in recipient_ids if str(r).strip()]
            if isinstance(recipient_ids, list)
            else []
        )
        file_id = str(payload["fileId"]).strip() if payload.get("fileId") else None
        conversation_id = (
            str(payload["conversationId"]).strip() if payload.get("conversationId") else None
        )
        upload_id = str(payload["uploadId"]).strip() if payload.get("uploadId") else None
        session_id = str(payload["sessionId"]).strip() if payload.get("sessionId") else None
        device_id = str(payload["deviceId"]).strip() if payload.get("deviceId") else None

        ticket = secrets.token_urlsafe(32)
        now = datetime.now(UTC)
        expires_at = (now + timedelta(seconds=ttl)).isoformat()
        record: dict[str, Any] = {
            "userId": user_id,
            "action": action,
            "fileId": file_id,
            "uploadId": upload_id,
            "conversationId": conversation_id,
            "recipientIds": cleaned_recipients,
            "sessionId": session_id,
            "deviceId": device_id,
            "maxBytes": int(payload["maxBytes"]) if payload.get("maxBytes") else None,
            "issuedAt": now.isoformat(),
            "expiresAt": expires_at,
        }
        client = self._get_redis()
        await client.set(
            f"{MEDIA_TICKET_PREFIX}{ticket}",
            json.dumps(record),
            ex=ttl,
        )
        return {
            "ticket": ticket,
            "expiresInSeconds": ttl,
            "expiresAt": expires_at,
            "action": action,
            "fileId": file_id,
            "conversationId": conversation_id,
        }

    async def consume_media_ticket(
        self,
        ticket: str,
        *,
        expected_action: str | None = None,
        file_id: str | None = None,
        upload_id: str | None = None,
        single_use: bool = False,
    ) -> dict[str, Any] | None:
        cleaned = (ticket or "").strip()
        if not cleaned or len(cleaned) > 128:
            return None
        key = f"{MEDIA_TICKET_PREFIX}{cleaned}"
        try:
            client = self._get_redis()
            raw = await (client.getdel(key) if single_use else client.get(key))
            if not raw:
                return None
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                return None
        except Exception as exc:
            logger.warning("Failed reading media ticket: %s", exc)
            return None

        if expected_action and str(parsed.get("action")) != expected_action:
            return None
        bound_file = parsed.get("fileId")
        if file_id and bound_file and str(bound_file) != file_id:
            return None
        bound_upload = parsed.get("uploadId")
        if upload_id and bound_upload and str(bound_upload) != upload_id:
            return None
        return parsed

    # ------------------------------------------------------------------
    # Session Revocation & Ban Verification
    # ------------------------------------------------------------------

    def invalidate_auth_cache(self, *, user_id: str | None = None, session_id: str | None = None) -> None:
        if not user_id and not session_id:
            self._auth_cache.clear()
            return
        keys_to_drop = [
            key
            for key in self._auth_cache
            if (user_id and key.startswith(f"{user_id}:"))
            or (session_id and key.endswith(f":{session_id}"))
        ]
        for key in keys_to_drop:
            self._auth_cache.pop(key, None)

    async def verify_client_auth(
        self,
        user_id: str,
        session_id: str | None = None,
        *,
        use_cache: bool = True,
    ) -> tuple[bool, str]:
        if not user_id:
            return False, "Missing user ID"
        cache_key = f"{user_id}:{session_id or ''}"
        now_mono = time.monotonic()
        if use_cache:
            cached = self._auth_cache.get(cache_key)
            if cached and cached[0] > now_mono:
                return cached[1], cached[2]

        settings = get_settings()
        now_utc = datetime.now(UTC)
        try:
            async with await psycopg.AsyncConnection.connect(
                settings.psycopg_database_url,
                connect_timeout=3,
            ) as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        'SELECT COALESCE(banned, false), "banExpires" FROM public."user" WHERE id = %s',
                        (user_id,),
                    )
                    user_row = await cur.fetchone()
                    if not user_row:
                        result = (False, "Account no longer exists")
                    else:
                        is_banned = bool(user_row[0])
                        ban_expires = user_row[1]
                        if ban_expires is not None and ban_expires.tzinfo is None:
                            ban_expires = ban_expires.replace(tzinfo=UTC)
                        if is_banned and (ban_expires is None or ban_expires > now_utc):
                            result = (False, "Account is banned")
                        elif session_id:
                            await cur.execute(
                                '''
                                SELECT "expiresAt" FROM public."session"
                                WHERE id = %s AND "userId" = %s
                                ''',
                                (session_id, user_id),
                            )
                            sess_row = await cur.fetchone()
                            if not sess_row:
                                result = (False, "Session revoked")
                            else:
                                exp = sess_row[0]
                                if exp is not None and exp.tzinfo is None:
                                    exp = exp.replace(tzinfo=UTC)
                                if exp is not None and exp <= now_utc:
                                    result = (False, "Session expired")
                                else:
                                    result = (True, "ok")
                        else:
                            result = (True, "ok")
        except Exception as exc:
            logger.debug("Auth verification DB error for user=%s: %s", user_id, exc)
            # On transient DB hiccup keep cached value if available, otherwise deny privileged sends.
            cached = self._auth_cache.get(cache_key)
            if cached and cached[1] and (now_mono - cached[0]) < 30.0:
                return True, "ok_stale"
            return False, "Authorization check unavailable"

        self._auth_cache[cache_key] = (now_mono + _AUTH_CACHE_TTL_SECONDS, result[0], result[1])
        return result

    async def disconnect_session(self, session_id: str, reason: str = "Session revoked") -> int:
        if not session_id:
            return 0
        self.invalidate_auth_cache(session_id=session_id)
        async with self._lock:
            targets = [c for c in self._clients.values() if c.session_id == session_id]
            for c in targets:
                self._clients.pop(c.connection_id, None)
        for client in targets:
            try:
                await client.websocket.close(code=4401, reason=reason[:120])
            except Exception:
                pass
        return len(targets)

    async def disconnect_user(self, user_id: str, reason: str = "Account disabled") -> int:
        if not user_id:
            return 0
        self.invalidate_auth_cache(user_id=user_id)
        async with self._lock:
            targets = [c for c in self._clients.values() if c.user_id == user_id]
            for c in targets:
                self._clients.pop(c.connection_id, None)
        for client in targets:
            try:
                await client.websocket.close(code=4403, reason=reason[:120])
            except Exception:
                pass
        if targets:
            await self.clear_presence(user_id)
            await self.publish_presence_update(user_id, is_online=False)
        return len(targets)

    # ------------------------------------------------------------------
    # Event Publishing & Scoped Broadcast
    # ------------------------------------------------------------------

    async def publish_event(
        self,
        event_type: str,
        data: dict[str, Any] | None = None,
        target_user_ids: list[str] | None = None,
        *,
        admin_only: bool = False,
    ) -> None:
        settings = get_settings()
        envelope: dict[str, Any] = {
            "type": event_type,
            "timestamp": datetime.now(UTC).isoformat(),
            "data": data or {},
        }
        if target_user_ids is not None:
            envelope["targetUserIds"] = [uid for uid in target_user_ids if uid]
        if admin_only:
            envelope["adminOnly"] = True
        serialized = json.dumps(envelope, default=str)
        try:
            client = self._get_redis()
            await client.publish(settings.realtime_channel, serialized)
        except Exception as exc:
            logger.debug("Redis publish failed (%s); falling back to local broadcast: %s", event_type, exc)
            await self.broadcast_local(serialized)

    async def get_conversation_member_ids(self, conversation_id: str) -> list[str]:
        settings = get_settings()
        try:
            async with await psycopg.AsyncConnection.connect(
                settings.psycopg_database_url,
                connect_timeout=2,
            ) as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        'SELECT "userId" FROM public."conversationMember" WHERE "conversationId" = %s',
                        (conversation_id,),
                    )
                    rows = await cur.fetchall()
            return [str(r[0]) for r in rows]
        except Exception as exc:
            logger.debug("Failed loading conversation members (%s): %s", conversation_id, exc)
            return []

    # ------------------------------------------------------------------
    # Privacy-Scoped Presence
    # ------------------------------------------------------------------

    def online_user_ids(self) -> list[str]:
        return sorted({c.user_id for c in self._clients.values() if c.user_id})

    async def touch_presence(self, user_id: str, connection_id: str | None = None) -> None:
        if not user_id:
            return
        ttl = self._presence_ttl_seconds()
        try:
            client = self._get_redis()
            key = f"{PRESENCE_USER_PREFIX}{user_id}"
            await client.set(key, connection_id or "online", ex=ttl)
        except Exception as exc:
            logger.debug("Presence touch failed for %s: %s", user_id, exc)

    async def clear_presence(self, user_id: str) -> None:
        if not user_id:
            return
        try:
            client = self._get_redis()
            await client.delete(f"{PRESENCE_USER_PREFIX}{user_id}")
        except Exception:
            pass
        settings = get_settings()
        try:
            async with await psycopg.AsyncConnection.connect(
                settings.psycopg_database_url,
                connect_timeout=2,
            ) as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        'UPDATE public."user" SET "lastSeenAt" = %s WHERE id = %s',
                        (datetime.now(UTC), user_id),
                    )
                await conn.commit()
        except Exception as exc:
            logger.debug("Failed updating lastSeenAt for %s: %s", user_id, exc)

    async def _is_user_online_any_node(self, user_id: str) -> bool:
        if any(c.user_id == user_id for c in self._clients.values()):
            return True
        try:
            client = self._get_redis()
            return bool(await client.exists(f"{PRESENCE_USER_PREFIX}{user_id}"))
        except Exception:
            return False

    async def get_authorized_presence_peers(self, user_id: str) -> tuple[bool, list[str]]:
        """
        Return (target_shares_presence, peer_ids) for non-blocked users sharing at least
        one conversation with `user_id`.
        """
        settings = get_settings()
        try:
            async with await psycopg.AsyncConnection.connect(
                settings.psycopg_database_url,
                connect_timeout=2,
            ) as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        'SELECT COALESCE("privacyLastSeen", \'everyone\') FROM public."user" WHERE id = %s',
                        (user_id,),
                    )
                    me = await cur.fetchone()
                    shares = bool(me and str(me[0]).lower() != "nobody")
                    await cur.execute(
                        '''
                        SELECT DISTINCT cm2."userId", COALESCE(u."privacyLastSeen", 'everyone')
                        FROM public."conversationMember" cm1
                        JOIN public."conversationMember" cm2
                          ON cm1."conversationId" = cm2."conversationId"
                         AND cm2."userId" <> cm1."userId"
                        JOIN public."user" u ON u.id = cm2."userId"
                        WHERE cm1."userId" = %s
                          AND COALESCE(u.banned, false) = false
                          AND NOT EXISTS (
                            SELECT 1 FROM public."userBlock" ub
                            WHERE (ub."blockerId" = %s AND ub."blockedId" = cm2."userId")
                               OR (ub."blockerId" = cm2."userId" AND ub."blockedId" = %s)
                          )
                        ''',
                        (user_id, user_id, user_id),
                    )
                    rows = await cur.fetchall()
            peers = [str(r[0]) for r in rows]
            return shares, peers
        except Exception as exc:
            logger.debug("Failed computing presence peers for %s: %s", user_id, exc)
            return False, []

    async def get_authorized_presence_user_ids(self, viewer_user_id: str) -> list[str]:
        """Return online peer user IDs this viewer is permitted to see (honoring privacyLastSeen & blocks)."""
        settings = get_settings()
        try:
            async with await psycopg.AsyncConnection.connect(
                settings.psycopg_database_url,
                connect_timeout=2,
            ) as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        '''
                        SELECT DISTINCT cm2."userId"
                        FROM public."conversationMember" cm1
                        JOIN public."conversationMember" cm2
                          ON cm1."conversationId" = cm2."conversationId"
                         AND cm2."userId" <> cm1."userId"
                        JOIN public."user" u ON u.id = cm2."userId"
                        WHERE cm1."userId" = %s
                          AND COALESCE(u.banned, false) = false
                          AND COALESCE(u."privacyLastSeen", 'everyone') <> 'nobody'
                          AND NOT EXISTS (
                            SELECT 1 FROM public."userBlock" ub
                            WHERE (ub."blockerId" = %s AND ub."blockedId" = cm2."userId")
                               OR (ub."blockerId" = cm2."userId" AND ub."blockedId" = %s)
                          )
                        ''',
                        (viewer_user_id, viewer_user_id, viewer_user_id),
                    )
                    rows = await cur.fetchall()
            candidates = [str(r[0]) for r in rows]
        except Exception as exc:
            logger.debug("Failed loading authorized online peers for %s: %s", viewer_user_id, exc)
            return []

        if not candidates:
            return []

        local_online = {c.user_id for c in self._clients.values() if c.user_id}
        online: set[str] = {uid for uid in candidates if uid in local_online}
        remaining = [uid for uid in candidates if uid not in online]
        if remaining:
            try:
                client = self._get_redis()
                pipe = client.pipeline(transaction=False)
                for uid in remaining:
                    pipe.exists(f"{PRESENCE_USER_PREFIX}{uid}")
                exists_results = await pipe.execute()
                for uid, present in zip(remaining, exists_results, strict=False):
                    if present:
                        online.add(uid)
            except Exception:
                pass
        return sorted(online)

    async def publish_presence_update(self, user_id: str, *, is_online: bool) -> None:
        shares, peer_ids = await self.get_authorized_presence_peers(user_id)
        if not shares or not peer_ids:
            return
        await self.publish_event(
            "presence.online",
            {
                "userId": user_id,
                "online": is_online,
                "lastSeenAt": datetime.now(UTC).isoformat(),
            },
            target_user_ids=peer_ids,
        )

    # ------------------------------------------------------------------
    # Redis-Backed Call Signaling State Cache
    # ------------------------------------------------------------------

    async def set_call_state_cache(
        self,
        call_id: str,
        state: dict[str, Any],
        ttl_seconds: int | None = None,
    ) -> None:
        ttl = ttl_seconds or max(120, self._call_ring_timeout_seconds() + 60)
        try:
            client = self._get_redis()
            await client.set(f"{CALL_STATE_PREFIX}{call_id}", json.dumps(state, default=str), ex=ttl)
        except Exception as exc:
            logger.debug("Failed caching call state %s: %s", call_id, exc)

    async def get_call_state_cache(self, call_id: str) -> dict[str, Any] | None:
        try:
            client = self._get_redis()
            raw = await client.get(f"{CALL_STATE_PREFIX}{call_id}")
            if not raw:
                return None
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else None
        except Exception:
            return None

    async def try_acquire_call_accept_lock(
        self,
        call_id: str,
        winner_token: str,
        ttl_seconds: int = 7200,
    ) -> tuple[bool, str | None]:
        key = f"{CALL_ACCEPT_LOCK_PREFIX}{call_id}"
        try:
            client = self._get_redis()
            won = await client.set(key, winner_token, nx=True, ex=ttl_seconds)
            if won:
                return True, winner_token
            existing = await client.get(key)
            return False, str(existing) if existing else None
        except Exception:
            # Let DB conditional update remain authoritative if Redis blips.
            return True, winner_token

    async def get_user_active_call(self, user_id: str) -> str | None:
        try:
            client = self._get_redis()
            val = await client.get(f"{CALL_ACTIVE_USER_PREFIX}{user_id}")
            return str(val) if val else None
        except Exception:
            return None

    async def set_user_active_call(
        self,
        user_id: str,
        call_id: str,
        ttl_seconds: int | None = None,
    ) -> None:
        ttl = ttl_seconds or max(120, self._call_ring_timeout_seconds() + 60)
        try:
            client = self._get_redis()
            await client.set(f"{CALL_ACTIVE_USER_PREFIX}{user_id}", call_id, ex=ttl)
        except Exception:
            pass

    async def clear_user_active_call(self, user_id: str, call_id: str | None = None) -> None:
        key = f"{CALL_ACTIVE_USER_PREFIX}{user_id}"
        try:
            client = self._get_redis()
            if call_id:
                await client.eval(_COMPARE_AND_DEL_LUA, 1, key, call_id)
            else:
                await client.delete(key)
        except Exception:
            pass

    async def clear_call_cache(self, call_id: str, user_ids: list[str]) -> None:
        for uid in user_ids:
            if uid:
                await self.clear_user_active_call(uid, call_id)
        try:
            client = self._get_redis()
            await client.delete(f"{CALL_ACCEPT_LOCK_PREFIX}{call_id}")
        except Exception:
            pass

    async def buffer_call_signal(
        self,
        call_id: str,
        envelope: dict[str, Any],
        ttl_seconds: int = 120,
    ) -> None:
        key = f"{CALL_SIGNAL_BUF_PREFIX}{call_id}"
        try:
            client = self._get_redis()
            pipe = client.pipeline(transaction=True)
            pipe.rpush(key, json.dumps(envelope, default=str))
            pipe.ltrim(key, -64, -1)
            pipe.expire(key, max(30, min(300, ttl_seconds)))
            await pipe.execute()
        except Exception as exc:
            logger.debug("Failed buffering call signal for %s: %s", call_id, exc)

    async def drain_buffered_call_signals(
        self,
        call_id: str,
        to_user_id: str,
    ) -> list[dict[str, Any]]:
        key = f"{CALL_SIGNAL_BUF_PREFIX}{call_id}"
        delivered: list[dict[str, Any]] = []
        retained: list[str] = []
        try:
            client = self._get_redis()
            raw_items = await client.lrange(key, 0, -1)
            if not raw_items:
                return []
            await client.delete(key)
            for raw in raw_items:
                try:
                    item = json.loads(raw)
                except Exception:
                    continue
                if isinstance(item, dict) and str(item.get("targetUserId") or "") == to_user_id:
                    delivered.append(item)
                else:
                    retained.append(raw)
            if retained:
                pipe = client.pipeline(transaction=True)
                pipe.rpush(key, *retained)
                pipe.expire(key, 120)
                await pipe.execute()
        except Exception as exc:
            logger.debug("Failed draining buffered call signals for %s: %s", call_id, exc)
        return delivered

    # ------------------------------------------------------------------
    # Client Lifecycle & Delivery
    # ------------------------------------------------------------------

    async def register(
        self,
        websocket: WebSocket,
        ticket_data: dict[str, Any],
        client_address: str,
    ) -> ConnectedClient:
        user_id = str(ticket_data.get("userId", ""))
        conn = ConnectedClient(
            connection_id=f"ws_{uuid.uuid4().hex[:12]}",
            websocket=websocket,
            user_id=user_id,
            email=str(ticket_data.get("email", "")),
            name=str(ticket_data.get("name", "User")),
            role=str(ticket_data.get("role", "user")),
            client_address=client_address,
            connected_at=datetime.now(UTC).isoformat(),
            session_id=str(ticket_data["sessionId"]) if ticket_data.get("sessionId") else None,
            device_id=str(ticket_data["deviceId"]) if ticket_data.get("deviceId") else None,
            device_key=str(ticket_data["deviceKey"]) if ticket_data.get("deviceKey") else None,
        )
        async with self._lock:
            had_existing_for_user = any(c.user_id == user_id for c in self._clients.values())
            self._clients[conn.connection_id] = conn
            count = len(self._clients)

        await self.touch_presence(user_id, conn.connection_id)
        if not had_existing_for_user:
            await self.publish_presence_update(user_id, is_online=True)
        await self.publish_event(
            "presence.count",
            {"activeConnections": count},
            admin_only=True,
        )
        return conn

    async def unregister(self, connection_id: str) -> None:
        async with self._lock:
            removed = self._clients.pop(connection_id, None)
            count = len(self._clients)
            still_local = bool(
                removed and any(c.user_id == removed.user_id for c in self._clients.values())
            )
        if removed is not None:
            if not still_local:
                await self.clear_presence(removed.user_id)
                await self.publish_presence_update(removed.user_id, is_online=False)
            await self.publish_event(
                "presence.count",
                {"activeConnections": count},
                admin_only=True,
            )

    async def send_json(self, client: ConnectedClient, payload: dict[str, Any]) -> bool:
        try:
            async with client.send_lock:
                await client.websocket.send_json(payload)
            return True
        except Exception:
            return False

    async def broadcast_local(self, raw_message: str) -> None:
        async with self._lock:
            clients = list(self._clients.values())
        if not clients:
            return
        target_set: set[str] | None = None
        admin_only = False
        outbound = raw_message
        try:
            parsed = json.loads(raw_message)
            if isinstance(parsed, dict):
                changed = False
                if "targetUserIds" in parsed:
                    raw_targets = parsed.pop("targetUserIds")
                    if isinstance(raw_targets, list):
                        target_set = {str(uid) for uid in raw_targets if uid}
                    changed = True
                if "adminOnly" in parsed:
                    admin_only = bool(parsed.pop("adminOnly"))
                    changed = True
                if changed:
                    outbound = json.dumps(parsed, default=str)
        except Exception:
            pass
        stale: list[str] = []
        for client in clients:
            if admin_only and client.role.lower() not in {"admin", "superadmin"}:
                continue
            if target_set is not None and client.user_id not in target_set:
                continue
            try:
                async with client.send_lock:
                    await client.websocket.send_text(outbound)
            except Exception:
                stale.append(client.connection_id)
        if stale:
            async with self._lock:
                for cid in stale:
                    self._clients.pop(cid, None)

    async def probe_services(self) -> dict[str, Any]:
        settings = get_settings()

        pg_start = time.perf_counter()
        pg_ok = False
        pg_err: str | None = None
        try:
            async with await psycopg.AsyncConnection.connect(
                settings.psycopg_database_url,
                connect_timeout=2,
            ) as conn:
                async with conn.cursor() as cur:
                    await cur.execute("SELECT 1")
                    await cur.fetchone()
            pg_ok = True
        except Exception as exc:
            pg_err = str(exc)
        pg_ms = round((time.perf_counter() - pg_start) * 1000, 1)

        rd_start = time.perf_counter()
        rd_ok = False
        rd_err: str | None = None
        try:
            rd_ok = bool(await self._get_redis().ping())
        except Exception as exc:
            rd_err = str(exc)
        rd_ms = round((time.perf_counter() - rd_start) * 1000, 1)

        return {
            "postgres": {
                "ok": pg_ok,
                "latencyMs": pg_ms,
                "error": pg_err,
            },
            "redis": {
                "ok": rd_ok,
                "latencyMs": rd_ms,
                "error": rd_err,
            },
            "realtime": {
                "activeConnections": len(self._clients),
                "redisPubSub": self._redis_connected,
                "postgresListen": self._pg_connected,
                "uptimeSeconds": int(time.monotonic() - self._started_at),
            },
        }

    async def ensure_pg_triggers(self) -> None:
        settings = get_settings()
        try:
            async with await psycopg.AsyncConnection.connect(
                settings.psycopg_database_url,
                autocommit=True,
                connect_timeout=5,
            ) as conn:
                async with conn.cursor() as cur:
                    await cur.execute(TRIGGER_SQL)
            logger.info("PostgreSQL realtime triggers ensured")
        except Exception as exc:
            logger.warning("Could not ensure PostgreSQL realtime triggers: %s", exc)

    # ------------------------------------------------------------------
    # Background Loops
    # ------------------------------------------------------------------

    async def _redis_subscriber_loop(self) -> None:
        settings = get_settings()
        backoff = 1.0
        while not self._stopping:
            client = None
            pubsub = None
            try:
                client = aioredis.from_url(
                    settings.redis_url,
                    decode_responses=True,
                    socket_connect_timeout=5,
                )
                pubsub = client.pubsub(ignore_subscribe_messages=True)
                await pubsub.subscribe(settings.realtime_channel)
                self._redis_connected = True
                backoff = 1.0
                logger.info("Subscribed to Redis channel %s", settings.realtime_channel)
                while not self._stopping:
                    message = await pubsub.get_message(timeout=1.0)
                    if message and message.get("type") == "message":
                        data = message.get("data")
                        if isinstance(data, str):
                            await self.broadcast_local(data)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._redis_connected = False
                logger.warning("Redis Pub/Sub listener error: %s (retrying in %.1fs)", exc, backoff)
                await asyncio.sleep(backoff)
                backoff = min(backoff * 1.8, 15.0)
            finally:
                self._redis_connected = False
                if pubsub is not None:
                    try:
                        await pubsub.aclose()
                    except Exception:
                        pass
                if client is not None:
                    try:
                        await client.aclose()
                    except Exception:
                        pass

    async def _pg_notify_listener_loop(self) -> None:
        settings = get_settings()
        backoff = 1.0
        while not self._stopping:
            try:
                await self.ensure_pg_triggers()
                async with await psycopg.AsyncConnection.connect(
                    settings.psycopg_database_url,
                    autocommit=True,
                    connect_timeout=5,
                ) as conn:
                    async with conn.cursor() as cur:
                        await cur.execute(f"LISTEN {settings.pg_notify_channel}")
                    self._pg_connected = True
                    backoff = 1.0
                    logger.info("Listening on PostgreSQL channel %s", settings.pg_notify_channel)
                    async for notify in conn.notifies():
                        if self._stopping:
                            break
                        try:
                            parsed = json.loads(notify.payload)
                            table = str(parsed.get("table", ""))
                            op = str(parsed.get("op", ""))
                            row_id = str(parsed.get("id", ""))
                            meta = parsed.get("meta") if isinstance(parsed.get("meta"), dict) else {}

                            if table == "user":
                                self.invalidate_auth_cache(user_id=row_id)
                                if op == "DELETE" or bool(meta.get("banned")):
                                    await self.disconnect_user(
                                        row_id,
                                        reason="Account banned" if meta.get("banned") else "Account removed",
                                    )
                                await self.publish_event("users.changed", parsed, admin_only=True)
                            elif table == "session":
                                self.invalidate_auth_cache(session_id=row_id)
                                if op == "DELETE":
                                    await self.disconnect_session(row_id, reason="Session revoked")
                                await self.publish_event("sessions.changed", parsed, admin_only=True)
                            elif table == "storageProvider":
                                await self.publish_event("storage.changed", parsed, admin_only=True)
                            elif table == "relayFile":
                                await self.publish_event("files.changed", parsed, admin_only=True)
                            elif table == "messageEvent":
                                conv_id = str(meta.get("conversationId") or "")
                                if conv_id:
                                    members = await self.get_conversation_member_ids(conv_id)
                                    if members:
                                        await self.publish_event(
                                            "message.event",
                                            {
                                                "seq": meta.get("seq") or row_id,
                                                "conversationId": conv_id,
                                                "messageId": meta.get("messageId"),
                                                "actorId": meta.get("actorId"),
                                                "eventType": meta.get("type"),
                                                "op": op,
                                            },
                                            target_user_ids=members,
                                        )
                            elif table == "conversation":
                                if row_id:
                                    members = await self.get_conversation_member_ids(row_id)
                                    if members:
                                        await self.publish_event(
                                            "conversation.changed",
                                            {
                                                "conversationId": row_id,
                                                "kind": meta.get("kind"),
                                                "op": op,
                                            },
                                            target_user_ids=members,
                                        )
                            elif table == "callRecord":
                                participants = [
                                    str(uid)
                                    for uid in (meta.get("callerId"), meta.get("calleeId"))
                                    if uid
                                ]
                                if participants:
                                    await self.publish_event(
                                        "call.changed",
                                        {
                                            "callId": row_id,
                                            "conversationId": meta.get("conversationId"),
                                            "callerId": meta.get("callerId"),
                                            "calleeId": meta.get("calleeId"),
                                            "kind": meta.get("kind"),
                                            "status": meta.get("status"),
                                            "op": op,
                                        },
                                        target_user_ids=participants,
                                    )
                            else:
                                await self.publish_event("db.changed", parsed, admin_only=True)
                        except Exception as exc:
                            logger.debug("Ignored malformed pg_notify payload: %s", exc)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._pg_connected = False
                logger.warning("PostgreSQL LISTEN error: %s (retrying in %.1fs)", exc, backoff)
                await asyncio.sleep(backoff)
                backoff = min(backoff * 1.8, 15.0)
            finally:
                self._pg_connected = False

    async def _telemetry_loop(self) -> None:
        settings = get_settings()
        interval = max(10, settings.ws_heartbeat_interval_seconds)
        while not self._stopping:
            await asyncio.sleep(interval)
            if not self._clients:
                continue
            try:
                # Refresh Redis presence TTL for every locally connected user.
                async with self._lock:
                    connected_users = {c.user_id for c in self._clients.values() if c.user_id}
                for uid in connected_users:
                    await self.touch_presence(uid)

                snapshot = await self.probe_services()
                monitor = load_monitor_status()
                snapshot["healthMonitor"] = {
                    "status": monitor.get("overall_status", monitor.get("status", "unknown")),
                    "updatedAt": monitor.get("updated_at") or monitor.get("checked_at"),
                }
                await self.publish_event("telemetry.tick", snapshot, admin_only=True)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("Telemetry tick failed: %s", exc)

    async def _session_guard_loop(self) -> None:
        """Periodically verify connected WebSocket sessions/bans even if a PG NOTIFY was missed."""
        while not self._stopping:
            await asyncio.sleep(30)
            async with self._lock:
                clients = list(self._clients.values())
            if not clients:
                continue
            checked_pairs: set[tuple[str, str | None]] = set()
            for client in clients:
                pair = (client.user_id, client.session_id)
                if pair in checked_pairs:
                    continue
                checked_pairs.add(pair)
                ok, reason = await self.verify_client_auth(
                    client.user_id,
                    client.session_id,
                    use_cache=False,
                )
                if not ok and reason != "Authorization check unavailable":
                    if client.session_id and "Session" in reason:
                        await self.disconnect_session(client.session_id, reason=reason)
                    else:
                        await self.disconnect_user(client.user_id, reason=reason)


realtime_hub = RealtimeHub()
