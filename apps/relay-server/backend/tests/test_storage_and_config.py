"""Unit tests for backend config, spooling, smart router, orchestrator, and Dramatiq retries.

Runs with pure Python stdlib `unittest` (no extra dependencies required on host).
Third-party runtime packages absent on a minimal host environment are stubbed
only when missing so the real application modules execute unchanged inside Docker.
"""

from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import os
import sys
import tempfile
import types
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _has_package(root: str) -> bool:
    if root in sys.modules:
        mod = sys.modules[root]
        return getattr(mod, "__spec__", None) is not None and not getattr(mod, "_is_relay_test_stub", False)
    try:
        return importlib.util.find_spec(root) is not None
    except ValueError:
        return False


def _ensure_stub(name: str, builder) -> None:
    if name in sys.modules:
        return
    if _has_package(name.split(".")[0]):
        return
    mod = builder()
    mod._is_relay_test_stub = True  # type: ignore[attr-defined]
    sys.modules[name] = mod


def _install_missing_runtime_stubs() -> None:
    def _dramatiq() -> types.ModuleType:
        mod = types.ModuleType("dramatiq")

        def actor(*_args, **_kwargs):
            def decorator(fn):
                return fn

            return decorator

        mod.actor = actor  # type: ignore[attr-defined]
        mod.set_broker = lambda _broker: None  # type: ignore[attr-defined]
        return mod

    def _dramatiq_redis() -> types.ModuleType:
        mod = types.ModuleType("dramatiq.brokers.redis")

        class _RedisBroker:
            def __init__(self, **_kwargs) -> None:
                pass

            def add_middleware(self, _mw) -> None:
                pass

        mod.RedisBroker = _RedisBroker  # type: ignore[attr-defined]
        return mod

    def _dramatiq_results() -> types.ModuleType:
        mod = types.ModuleType("dramatiq.results")
        mod.Results = object  # type: ignore[attr-defined]
        return mod

    def _dramatiq_middleware() -> types.ModuleType:
        mod = types.ModuleType("dramatiq.middleware")

        class _Retries:
            def __init__(self, **_kwargs) -> None:
                pass

        mod.Retries = _Retries  # type: ignore[attr-defined]
        return mod

    def _psycopg() -> types.ModuleType:
        mod = types.ModuleType("psycopg")
        mod.connect = mock.MagicMock()  # type: ignore[attr-defined]
        return mod

    def _psycopg_rows() -> types.ModuleType:
        mod = types.ModuleType("psycopg.rows")
        mod.dict_row = object()  # type: ignore[attr-defined]
        return mod

    def _redis() -> types.ModuleType:
        mod = types.ModuleType("redis")
        mod.__path__ = []  # type: ignore[attr-defined]
        mod.Redis = mock.MagicMock()  # type: ignore[attr-defined]
        mod.from_url = mock.MagicMock()  # type: ignore[attr-defined]
        return mod

    def _redis_asyncio() -> types.ModuleType:
        mod = types.ModuleType("redis.asyncio")
        mod.Redis = mock.MagicMock()  # type: ignore[attr-defined]
        mod.from_url = mock.MagicMock()  # type: ignore[attr-defined]
        return mod

    def _app_broker() -> types.ModuleType:
        mod = types.ModuleType("app.broker")
        mod.create_redis_client = mock.MagicMock()  # type: ignore[attr-defined]
        mod.publish_realtime_event = mock.MagicMock()  # type: ignore[attr-defined]
        mod.save_job_state = mock.MagicMock()  # type: ignore[attr-defined]
        return mod

    def _empty(name: str) -> types.ModuleType:
        return types.ModuleType(name)

    def _providers() -> types.ModuleType:
        mod = types.ModuleType("app.storage.providers")
        mod.upload_blob_to_provider = mock.AsyncMock()  # type: ignore[attr-defined]
        mod.delete_blob_from_provider = mock.AsyncMock()  # type: ignore[attr-defined]
        mod.download_blob_to_file = mock.AsyncMock()  # type: ignore[attr-defined]
        return mod

    def _push() -> types.ModuleType:
        mod = types.ModuleType("app.push")
        mod.dispatch_push_notification = mock.AsyncMock()  # type: ignore[attr-defined]
        return mod

    def _recovery() -> types.ModuleType:
        mod = types.ModuleType("app.recovery")
        for attr in (
            "backup_postgres",
            "backup_redis",
            "check_postgres_health",
            "check_redis_health",
            "recovery_lock",
            "repair_postgres_soft",
            "repair_redis_soft",
        ):
            setattr(mod, attr, mock.MagicMock())
        return mod

    _ensure_stub("dramatiq", _dramatiq)
    _ensure_stub("dramatiq.brokers", lambda: _empty("dramatiq.brokers"))
    _ensure_stub("dramatiq.brokers.redis", _dramatiq_redis)
    _ensure_stub("dramatiq.results", _dramatiq_results)
    _ensure_stub("dramatiq.middleware", _dramatiq_middleware)
    _ensure_stub("psycopg", _psycopg)
    _ensure_stub("psycopg.rows", _psycopg_rows)
    _ensure_stub("redis", _redis)
    _ensure_stub("redis.asyncio", _redis_asyncio)

    # Stub app.broker / providers / push / recovery only if runtime deps are absent.
    if not _has_package("redis") or not _has_package("dramatiq"):
        sys.modules.setdefault("app.broker", _app_broker())
    if not _has_package("boto3") or not _has_package("telethon"):
        sys.modules.setdefault("app.storage.providers", _providers())
    if not _has_package("httpx") or not _has_package("cryptography") or not _has_package("redis") or not _has_package("psycopg"):
        sys.modules.setdefault("app.push", _push())
    if not _has_package("psycopg") or not _has_package("redis"):
        sys.modules.setdefault("app.recovery", _recovery())


_install_missing_runtime_stubs()

from app.config import Settings  # noqa: E402
from app.storage import orchestrator, router, spool  # noqa: E402
from app import tasks  # noqa: E402


async def _iter_bytes(parts: list[bytes]):
    for part in parts:
        yield part


class ConfigDefaultsTests(unittest.TestCase):
    def test_new_turn_media_and_push_defaults(self) -> None:
        cfg = Settings(_env_file=None)
        self.assertEqual(cfg.turn_secret, "")
        self.assertEqual(cfg.turn_realm, "relay.local")
        self.assertEqual(cfg.turn_url_list, [])
        self.assertEqual(cfg.turn_ttl_seconds, 3600)
        self.assertEqual(cfg.call_ring_timeout_seconds, 45)
        self.assertEqual(cfg.call_signal_ttl_seconds, 120)
        self.assertEqual(cfg.media_ticket_ttl_seconds, 300)
        self.assertEqual(cfg.media_chunk_size_bytes, 1024 * 1024)
        self.assertEqual(cfg.media_max_chunks, 4096)
        self.assertEqual(cfg.media_upload_ttl_hours, 24)
        self.assertEqual(cfg.media_per_user_quota_bytes, 5 * 1024 * 1024 * 1024)
        self.assertEqual(cfg.failed_spool_retention_seconds, 86400)
        self.assertFalse(cfg.push_allow_private_http)

    def test_turn_url_list_parses_csv(self) -> None:
        cfg = Settings(
            _env_file=None,
            turn_urls=" stun:turn.example:3478 , turn:turn.example:3478?transport=udp , ",
        )
        self.assertEqual(
            cfg.turn_url_list,
            ["stun:turn.example:3478", "turn:turn.example:3478?transport=udp"],
        )


class SpoolTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.spool_root = Path(self._tmp.name)
        self.settings = Settings(
            _env_file=None,
            spool_dir=str(self.spool_root),
            spool_max_file_bytes=2048,
            media_chunk_size_bytes=256,
            media_max_chunks=16,
            spool_orphan_max_age_seconds=60,
        )
        self._patch = mock.patch.object(spool, "get_settings", return_value=self.settings)
        self._patch.start()

    def tearDown(self) -> None:
        self._patch.stop()
        self._tmp.cleanup()

    def test_rejects_path_traversal_ids(self) -> None:
        bad_ids = ["", "../escape", "a/b", "a\\b", "id with spaces", "bad;cmd", "x" * 129]
        for bad in bad_ids:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    asyncio.run(spool.stage_stream_to_spool(bad, _iter_bytes([b"abc"])))
                with self.assertRaises(ValueError):
                    asyncio.run(spool.write_chunk_to_spool(bad, 0, _iter_bytes([b"abc"])))
                with self.assertRaises(ValueError):
                    spool.make_temp_download_path(bad)
        outside = self.spool_root.parent / "outside.txt"
        self.assertFalse(spool.delete_spool_file(str(outside)))

    def test_chunk_write_assemble_sha256_and_cleanup(self) -> None:
        part0 = b"Relay-" * 10
        part1 = b"Encrypted-Chunk-" * 8
        combined = part0 + part1
        expected_sha = hashlib.sha256(combined).hexdigest()

        c0 = asyncio.run(spool.write_chunk_to_spool("up_1", 0, _iter_bytes([part0])))
        c1 = asyncio.run(spool.write_chunk_to_spool("up_1", 1, _iter_bytes([part1])))
        self.assertEqual(c0["sha256"], hashlib.sha256(part0).hexdigest())
        self.assertEqual(c1["sizeBytes"], len(part1))
        self.assertEqual(c0["chunkIndex"], 0)
        self.assertEqual(c1["chunkIndex"], 1)

        assembled = spool.assemble_chunks_to_spool(
            "up_1",
            "file_1",
            [c0["spoolPath"], c1["spoolPath"]],
        )
        self.assertEqual(assembled["sizeBytes"], len(combined))
        self.assertEqual(assembled["ciphertextSha256"], expected_sha)
        self.assertTrue(Path(assembled["spoolPath"]).is_file())
        self.assertEqual(Path(assembled["spoolPath"]).read_bytes(), combined)
        # Chunk directory must be removed automatically after atomic finalize.
        self.assertFalse((self.spool_root / "chunks" / "up_1").exists())

    def test_chunk_size_and_assembled_limit_enforced(self) -> None:
        with self.assertRaises(ValueError):
            asyncio.run(
                spool.write_chunk_to_spool(
                    "up_big",
                    0,
                    _iter_bytes([b"x" * 200]),
                    max_chunk_bytes=128,
                )
            )
        chunk = asyncio.run(spool.write_chunk_to_spool("up_lim", 0, _iter_bytes([b"a" * 100])))
        with self.assertRaises(ValueError):
            spool.assemble_chunks_to_spool("up_lim", "file_lim", [chunk["spoolPath"]], max_bytes=50)
        self.assertFalse((self.spool_root / "incoming" / "file_lim.part").exists())
        removed = spool.cleanup_upload_chunks("up_lim")
        self.assertEqual(removed, 1)
        self.assertFalse((self.spool_root / "chunks" / "up_lim").exists())

    def test_sweep_orphan_spool_files_respects_active_and_cleans_chunks(self) -> None:
        spool.ensure_spool_dirs()
        old_ts = datetime.now(UTC).timestamp() - 3600

        active_inc = spool.incoming_dir() / "keep.enc"
        stale_inc = spool.incoming_dir() / "orphan.enc"
        active_chunk_dir = spool.chunks_dir() / "up_active"
        stale_chunk_dir = spool.chunks_dir() / "up_stale"
        active_chunk_dir.mkdir(parents=True)
        stale_chunk_dir.mkdir(parents=True)
        active_chunk = active_chunk_dir / "000000.chunk"
        stale_chunk = stale_chunk_dir / "000000.chunk"

        for p in (active_inc, stale_inc, active_chunk, stale_chunk):
            p.write_bytes(b"12345")
            os.utime(p, (old_ts, old_ts))

        result = spool.sweep_orphan_spool_files(
            {str(active_inc), str(active_chunk)},
            max_age_seconds=60,
        )
        self.assertEqual(result["removedFiles"], 2)
        self.assertEqual(result["reclaimedBytes"], 10)
        self.assertTrue(active_inc.exists())
        self.assertTrue(active_chunk.exists())
        self.assertFalse(stale_inc.exists())
        self.assertFalse(stale_chunk_dir.exists())


class RouterTests(unittest.TestCase):
    def test_score_candidates_ignores_default_and_enforces_limits(self) -> None:
        now = datetime.now(UTC)
        providers = [
            {
                "id": "p_slow_default",
                "name": "Default Slow",
                "provider": "s3",
                "isEnabled": True,
                "isDefault": True,
                "status": "connected",
                "usedBytes": 800 * 1024**2,
                "totalBytes": 1000 * 1024**2,
                "lastLatencyMs": 900,
                "avgThroughputBps": 1 * 1024**2,
                "successCount": 5,
                "failureCount": 5,
                "consecutiveFailures": 2,
                "circuitOpenUntil": (now + timedelta(minutes=5)).isoformat(),
            },
            {
                "id": "p_fast",
                "name": "Fast Reliable",
                "provider": "r2",
                "isEnabled": True,
                "isDefault": False,
                "status": "connected",
                "usedBytes": 10 * 1024**2,
                "totalBytes": 10 * 1024**3,
                "lastLatencyMs": 35,
                "avgThroughputBps": 40 * 1024**2,
                "successCount": 50,
                "failureCount": 0,
                "consecutiveFailures": 0,
                "circuitOpenUntil": None,
            },
            {
                "id": "p_full",
                "name": "Nearly Full",
                "provider": "gdrive",
                "isEnabled": True,
                "isDefault": False,
                "status": "connected",
                "usedBytes": 990 * 1024**2,
                "totalBytes": 1000 * 1024**2,
                "lastLatencyMs": 20,
                "avgThroughputBps": 50 * 1024**2,
                "successCount": 10,
                "failureCount": 0,
                "consecutiveFailures": 0,
                "circuitOpenUntil": None,
            },
            {
                "id": "p_tg_std",
                "name": "Telegram Std",
                "provider": "telegram",
                "isEnabled": True,
                "isDefault": False,
                "status": "connected",
                "isTelegramPremium": False,
                "successCount": 10,
                "failureCount": 0,
            },
            {
                "id": "p_tg_prem",
                "name": "Telegram Prem",
                "provider": "telegram",
                "isEnabled": True,
                "isDefault": False,
                "status": "connected",
                "isTelegramPremium": True,
                "successCount": 10,
                "failureCount": 0,
            },
        ]

        # Normal 20 MiB file: Fast Reliable wins over isDefault=True, Nearly Full is skipped.
        ranked = router.score_candidates(providers, file_size_bytes=20 * 1024**2, now=now)
        by_id = {item["id"]: item for item in ranked}
        self.assertEqual(ranked[0]["id"], "p_fast")
        self.assertEqual(ranked[0]["rank"], 1)
        self.assertFalse(by_id["p_full"]["eligible"])
        self.assertTrue(by_id["p_slow_default"]["circuitOpen"])

        # 3 GiB file: Telegram standard rejected, Telegram premium eligible.
        big_ranked = router.score_candidates(providers, file_size_bytes=3 * 1024**3, now=now)
        big_by_id = {item["id"]: item for item in big_ranked}
        self.assertFalse(big_by_id["p_tg_std"]["eligible"])
        self.assertTrue(big_by_id["p_tg_prem"]["eligible"])

    def test_release_inflight_uses_atomic_lua_eval(self) -> None:
        fake_client = mock.MagicMock()
        with mock.patch.object(router, "create_redis_client", return_value=fake_client):
            router.release_inflight("prov_1", 4096)

        self.assertEqual(fake_client.eval.call_count, 2)
        first_call = fake_client.eval.call_args_list[0].args
        second_call = fake_client.eval.call_args_list[1].args
        self.assertEqual(first_call, (router._RELEASE_INFLIGHT_LUA, 1, "relay:storage:inflight:prov_1", 1))
        self.assertEqual(second_call, (router._RELEASE_INFLIGHT_LUA, 1, "relay:storage:inflight_bytes:prov_1", 4096))
        fake_client.close.assert_called_once()


class OrchestratorAndTasksTests(unittest.TestCase):
    def test_safe_parse_json_dict(self) -> None:
        self.assertEqual(orchestrator._safe_parse_json_dict({"a": 1}), {"a": 1})
        self.assertEqual(orchestrator._safe_parse_json_dict('{"k":"v"}'), {"k": "v"})
        self.assertEqual(orchestrator._safe_parse_json_dict("[1,2,3]"), {})
        self.assertEqual(orchestrator._safe_parse_json_dict("{bad-json"), {})
        self.assertEqual(orchestrator._safe_parse_json_dict(None), {})
        self.assertEqual(orchestrator._safe_parse_json_dict("   "), {})

    def test_delete_cloud_file_handles_dict_and_malformed_remote_meta(self) -> None:
        for meta in ({"bucket": "b"}, "{corrupt"):
            with self.subTest(meta=meta):
                row = {
                    "id": "file_1",
                    "status": "stored",
                    "spoolPath": None,
                    "storageProviderId": "prov_1",
                    "remoteKey": "obj/1",
                    "remoteMeta": meta,
                    "sizeBytes": 123,
                }
                with (
                    mock.patch.object(orchestrator, "get_relay_file_row", return_value=row),
                    mock.patch.object(orchestrator, "get_storage_config", return_value=({"provider": "r2"}, {})),
                    mock.patch.object(orchestrator, "delete_blob_from_provider", new=mock.AsyncMock()) as del_blob,
                    mock.patch.object(orchestrator, "record_storage_delete_success"),
                    mock.patch.object(orchestrator, "update_relay_file", return_value={"id": "file_1", "status": "deleted"}),
                    mock.patch.object(orchestrator, "publish_realtime_event"),
                ):
                    res = asyncio.run(orchestrator.delete_cloud_file("file_1", reason="test"))
                self.assertTrue(res["ok"])
                expected_meta = meta if isinstance(meta, dict) else {}
                self.assertEqual(del_blob.await_args.kwargs["remote_meta"], expected_meta)

    def test_upload_staged_file_task_raises_only_when_retryable(self) -> None:
        with mock.patch.object(
            tasks,
            "dispatch_staged_file",
            new=mock.AsyncMock(return_value={"ok": False, "retryable": True, "error": "transient error"}),
        ):
            with self.assertRaisesRegex(RuntimeError, "transient error"):
                tasks.upload_staged_file_task("file_retry")

        with mock.patch.object(
            tasks,
            "dispatch_staged_file",
            new=mock.AsyncMock(return_value={"ok": False, "retryable": False, "error": "missing spool"}),
        ):
            tasks.upload_staged_file_task("file_permanent")

        with mock.patch.object(
            tasks,
            "dispatch_staged_file",
            new=mock.AsyncMock(return_value={"ok": True, "fileId": "file_ok"}),
        ):
            tasks.upload_staged_file_task("file_ok")


if __name__ == "__main__":
    unittest.main()
