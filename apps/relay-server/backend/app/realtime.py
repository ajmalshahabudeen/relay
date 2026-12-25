import asyncio
import json
import logging
import secrets
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import psycopg
import redis.asyncio as aioredis
from fastapi import WebSocket

from app.config import get_settings
from app.recovery import load_monitor_status

logger = logging.getLogger("relay.realtime")

WS_TICKET_PREFIX = "relay:ws:ticket:"

TRIGGER_SQL = """
CREATE OR REPLACE FUNCTION relay_notify_change()
RETURNS trigger AS $$
DECLARE
  row_id text;
  meta jsonb := '{}'::jsonb;
  target_table text := TG_TABLE_NAME;
BEGIN
  IF TG_OP = 'DELETE' THEN
    row_id := COALESCE(OLD.id::text, '');
    IF target_table = 'user' THEN
      meta := jsonb_build_object('role', OLD.role);
    ELSIF target_table = 'storageProvider' THEN
      meta := jsonb_build_object('provider', OLD.provider, 'status', OLD.status);
    ELSIF target_table = 'relayFile' THEN
      meta := jsonb_build_object('status', OLD.status, 'storageProviderId', OLD."storageProviderId");
    END IF;
  ELSE
    row_id := COALESCE(NEW.id::text, '');
    IF target_table = 'user' THEN
      meta := jsonb_build_object('role', NEW.role, 'banned', COALESCE(NEW.banned, false));
    ELSIF target_table = 'storageProvider' THEN
      meta := jsonb_build_object('provider', NEW.provider, 'status', NEW.status);
    ELSIF target_table = 'session' THEN
      meta := jsonb_build_object('userId', NEW."userId");
    ELSIF target_table = 'relayFile' THEN
      meta := jsonb_build_object('status', NEW.status, 'storageProviderId', NEW."storageProviderId");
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
  FOREACH tbl IN ARRAY ARRAY['user', 'session', 'storageProvider', 'relayFile']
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
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class RealtimeHub:
    """Bridges PostgreSQL LISTEN/NOTIFY, Redis Pub/Sub, and FastAPI WebSockets."""

    def __init__(self) -> None:
        self._clients: dict[str, ConnectedClient] = {}
        self._lock = asyncio.Lock()
        self._redis_task: asyncio.Task[None] | None = None
        self._pg_task: asyncio.Task[None] | None = None
        self._telemetry_task: asyncio.Task[None] | None = None
        self._stopping = False
        self._redis_connected = False
        self._pg_connected = False
        self._started_at = time.monotonic()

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
        logger.info("RealtimeHub started")

    async def stop(self) -> None:
        self._stopping = True
        for task in (self._redis_task, self._pg_task, self._telemetry_task):
            if task is not None:
                task.cancel()
        for task in (self._redis_task, self._pg_task, self._telemetry_task):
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
        logger.info("RealtimeHub stopped")

    async def issue_ticket(self, user_payload: dict[str, Any]) -> dict[str, Any]:
        settings = get_settings()
        ticket = secrets.token_urlsafe(32)
        record = {
            "userId": str(user_payload.get("userId", "")),
            "email": str(user_payload.get("email", "")),
            "name": str(user_payload.get("name", "")),
            "role": str(user_payload.get("role", "admin")),
            "issuedAt": datetime.now(UTC).isoformat(),
        }
        client = aioredis.from_url(settings.redis_url, decode_responses=True, socket_timeout=5)
        try:
            await client.set(
                f"{WS_TICKET_PREFIX}{ticket}",
                json.dumps(record),
                ex=settings.ws_ticket_ttl_seconds,
            )
        finally:
            await client.aclose()
        return {
            "ticket": ticket,
            "expiresInSeconds": settings.ws_ticket_ttl_seconds,
        }

    async def consume_ticket(self, ticket: str) -> dict[str, Any] | None:
        cleaned = ticket.strip()
        if not cleaned or len(cleaned) > 128:
            return None
        settings = get_settings()
        client = aioredis.from_url(settings.redis_url, decode_responses=True, socket_timeout=5)
        try:
            raw = await client.getdel(f"{WS_TICKET_PREFIX}{cleaned}")
            if not raw:
                return None
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else None
        except Exception as exc:
            logger.warning("Failed consuming WS ticket: %s", exc)
            return None
        finally:
            await client.aclose()

    async def publish_event(
        self,
        event_type: str,
        data: dict[str, Any] | None = None,
        target_user_ids: list[str] | None = None,
    ) -> None:
        settings = get_settings()
        envelope: dict[str, Any] = {
            "type": event_type,
            "timestamp": datetime.now(UTC).isoformat(),
            "data": data or {},
        }
        if target_user_ids is not None:
            envelope["targetUserIds"] = [uid for uid in target_user_ids if uid]
        serialized = json.dumps(envelope, default=str)
        client = aioredis.from_url(settings.redis_url, decode_responses=True, socket_timeout=3)
        try:
            await client.publish(settings.realtime_channel, serialized)
        except Exception as exc:
            logger.debug("Redis publish failed (%s); falling back to local broadcast: %s", event_type, exc)
            await self.broadcast_local(serialized)
        finally:
            try:
                await client.aclose()
            except Exception:
                pass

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

    def online_user_ids(self) -> list[str]:
        return sorted({c.user_id for c in self._clients.values() if c.user_id})

    async def register(
        self,
        websocket: WebSocket,
        ticket_data: dict[str, Any],
        client_address: str,
    ) -> ConnectedClient:
        conn = ConnectedClient(
            connection_id=f"ws_{uuid.uuid4().hex[:12]}",
            websocket=websocket,
            user_id=str(ticket_data.get("userId", "")),
            email=str(ticket_data.get("email", "")),
            name=str(ticket_data.get("name", "Admin")),
            role=str(ticket_data.get("role", "admin")),
            client_address=client_address,
            connected_at=datetime.now(UTC).isoformat(),
        )
        async with self._lock:
            self._clients[conn.connection_id] = conn
        await self.publish_event(
            "presence.count",
            {"activeConnections": len(self._clients)},
        )
        return conn

    async def unregister(self, connection_id: str) -> None:
        async with self._lock:
            removed = self._clients.pop(connection_id, None)
            count = len(self._clients)
        if removed is not None:
            await self.publish_event(
                "presence.count",
                {"activeConnections": count},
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
        outbound = raw_message
        try:
            parsed = json.loads(raw_message)
            if isinstance(parsed, dict) and "targetUserIds" in parsed:
                raw_targets = parsed.pop("targetUserIds")
                if isinstance(raw_targets, list):
                    target_set = {str(uid) for uid in raw_targets if uid}
                outbound = json.dumps(parsed, default=str)
        except Exception:
            pass
        stale: list[str] = []
        for client in clients:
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
        rd_client = aioredis.from_url(settings.redis_url, decode_responses=True, socket_timeout=2)
        try:
            rd_ok = bool(await rd_client.ping())
        except Exception as exc:
            rd_err = str(exc)
        finally:
            try:
                await rd_client.aclose()
            except Exception:
                pass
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
                            if table == "user":
                                await self.publish_event("users.changed", parsed)
                            elif table == "storageProvider":
                                await self.publish_event("storage.changed", parsed)
                            elif table == "session":
                                await self.publish_event("sessions.changed", parsed)
                            elif table == "relayFile":
                                await self.publish_event("files.changed", parsed)
                            else:
                                await self.publish_event("db.changed", parsed)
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
                snapshot = await self.probe_services()
                monitor = load_monitor_status()
                snapshot["healthMonitor"] = {
                    "status": monitor.get("overall_status", monitor.get("status", "unknown")),
                    "updatedAt": monitor.get("updated_at") or monitor.get("checked_at"),
                }
                await self.publish_event("telemetry.tick", snapshot)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("Telemetry tick failed: %s", exc)


realtime_hub = RealtimeHub()
