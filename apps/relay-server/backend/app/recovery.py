import base64
import fcntl
import gzip
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import time
from collections.abc import Generator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit, urlunsplit

import psycopg
import redis
from psycopg import sql

from app.config import get_settings

logger = logging.getLogger("relay.recovery")

CORRUPTION_PATTERNS = (
    "corrupt",
    "invalid page",
    "could not read block",
    "could not open file",
    "zero page",
    "missing chunk",
    "cache lookup failed",
    "unexpected data beyond eof",
    "contains unexpected zero page",
    "xlog",
    "checksum failure",
)

REDIS_PERSISTENCE_ERROR_PATTERNS = (
    "misconf",
    "aof_last_write_status",
    "background saving error",
    "can't save in background",
    "oom command not allowed",
)

CANARY_PREFIX = "relay:health:canary:"
SAFE_BACKUP_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
MAX_AUDIT_LINES = 500


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _timestamp_slug() -> str:
    return datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")


def _backup_root() -> Path:
    return Path(get_settings().backup_dir)


def _pg_dir() -> Path:
    path = _backup_root() / "postgres"
    path.mkdir(parents=True, exist_ok=True)
    (path / "corrupt").mkdir(parents=True, exist_ok=True)
    return path


def _redis_dir() -> Path:
    path = _backup_root() / "redis"
    path.mkdir(parents=True, exist_ok=True)
    (path / "corrupt").mkdir(parents=True, exist_ok=True)
    return path


def _state_dir() -> Path:
    path = _backup_root() / "state"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _lock_path() -> Path:
    _backup_root().mkdir(parents=True, exist_ok=True)
    return _backup_root() / ".recovery.lock"


def _status_path() -> Path:
    return _state_dir() / "monitor_status.json"


def _heartbeat_path() -> Path:
    return _state_dir() / "monitor_heartbeat.json"


def _audit_log_path() -> Path:
    return _state_dir() / "repair_events.jsonl"


def _sanitize_text(text: str, secret: str = "") -> str:
    cleaned = text.strip()
    if secret:
        cleaned = cleaned.replace(secret, "***")
    return cleaned[:1000]


def write_json_atomic(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(f"{path.suffix}.tmp.{os.getpid()}")
    tmp_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp_path, path)


def read_json_safe(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def append_event(event_type: str, target: str, ok: bool, details: dict[str, Any]) -> None:
    entry = {
        "timestamp": _utc_now(),
        "event": event_type,
        "target": target,
        "ok": ok,
        "details": details,
    }
    try:
        log_path = _audit_log_path()
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry) + "\n")
        # Keep the audit log bounded so it does not grow indefinitely.
        lines = log_path.read_text(encoding="utf-8").splitlines()
        if len(lines) > MAX_AUDIT_LINES:
            tmp_path = log_path.with_suffix(".jsonl.tmp")
            tmp_path.write_text("\n".join(lines[-MAX_AUDIT_LINES:]) + "\n", encoding="utf-8")
            os.replace(tmp_path, log_path)
    except Exception as exc:
        logger.warning("Failed to append audit event: %s", exc)


def read_recent_events(limit: int = 25) -> list[dict[str, Any]]:
    log_path = _audit_log_path()
    if not log_path.is_file():
        return []
    try:
        lines = log_path.read_text(encoding="utf-8").splitlines()
        events: list[dict[str, Any]] = []
        for raw in lines[-limit:]:
            try:
                events.append(json.loads(raw))
            except Exception:
                continue
        return list(reversed(events))
    except Exception:
        return []


def write_heartbeat(status: str = "ok") -> None:
    write_json_atomic(
        _heartbeat_path(),
        {
            "status": status,
            "pid": os.getpid(),
            "epoch": time.time(),
            "timestamp": _utc_now(),
        },
    )


def load_monitor_status() -> dict[str, Any]:
    data = read_json_safe(_status_path())
    if data is None:
        return {
            "status": "initializing",
            "updated_at": None,
            "postgres": None,
            "redis": None,
            "backups": {"postgres": [], "redis": []},
            "recent_events": read_recent_events(20),
        }
    data["recent_events"] = read_recent_events(20)
    return data


def save_monitor_status(data: dict[str, Any]) -> None:
    payload = dict(data)
    payload["updated_at"] = _utc_now()
    write_json_atomic(_status_path(), payload)


@contextmanager
def recovery_lock(timeout_seconds: float = 30.0) -> Generator[None, None, None]:
    lock_file = _lock_path()
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    with lock_file.open("a+", encoding="utf-8") as fh:
        deadline = time.monotonic() + timeout_seconds
        acquired = False
        while time.monotonic() < deadline:
            try:
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
                break
            except BlockingIOError:
                time.sleep(0.25)
        if not acquired:
            raise TimeoutError(
                f"Could not acquire recovery lock within {timeout_seconds:.0f}s."
            )
        try:
            yield
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def _validate_backup_filename(filename: str, base_dir: Path, suffix: str) -> Path:
    if (
        not filename
        or Path(filename).name != filename
        or not SAFE_BACKUP_NAME_RE.match(filename)
        or not filename.endswith(suffix)
    ):
        raise ValueError(f"Invalid backup filename: {filename!r}")
    resolved = (base_dir / filename).resolve()
    if resolved.parent != base_dir.resolve():
        raise ValueError(f"Backup path escapes directory: {filename!r}")
    if not resolved.is_file():
        raise FileNotFoundError(f"Backup file not found: {filename}")
    return resolved


def parse_pg_conn_info(url: str | None = None) -> dict[str, Any]:
    raw = url if url is not None else get_settings().psycopg_database_url
    parts = urlsplit(raw)
    dbname = unquote(parts.path.lstrip("/")) or "relay"
    user = unquote(parts.username) if parts.username else "relay"
    password = unquote(parts.password) if parts.password else ""
    host = parts.hostname or "postgres"
    port = parts.port or 5432
    maintenance_url = urlunsplit(
        (parts.scheme or "postgresql", parts.netloc, "/postgres", parts.query, parts.fragment)
    )
    return {
        "url": raw,
        "maintenance_url": maintenance_url,
        "host": host,
        "port": port,
        "user": user,
        "password": password,
        "dbname": dbname,
    }


def _has_corruption_signal(message: str) -> bool:
    lower = message.lower()
    return any(pattern in lower for pattern in CORRUPTION_PATTERNS)


def _has_redis_persistence_error(message: str) -> bool:
    lower = message.lower()
    return any(pattern in lower for pattern in REDIS_PERSISTENCE_ERROR_PATTERNS)


def check_postgres_health(deep: bool = False) -> dict[str, Any]:
    settings = get_settings()
    info = parse_pg_conn_info(settings.psycopg_database_url)
    started = time.perf_counter()
    missing_tables: list[str] = []
    corruption_signals: list[str] = []
    table_count = 0
    db_size_bytes: int | None = None

    try:
        with psycopg.connect(info["url"], connect_timeout=5) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()

                cur.execute(
                    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
                )
                present_tables = [row[0] for row in cur.fetchall()]
                table_count = len(present_tables)

                present_set = set(present_tables)
                missing_tables = [
                    name for name in settings.required_tables if name not in present_set
                ]

                cur.execute("SELECT pg_database_size(current_database())")
                size_row = cur.fetchone()
                db_size_bytes = int(size_row[0]) if size_row and size_row[0] is not None else None

                if deep:
                    for table in present_tables:
                        try:
                            cur.execute(
                                sql.SQL("SELECT 1 FROM {}.{} LIMIT 1").format(
                                    sql.Identifier("public"), sql.Identifier(table)
                                )
                            )
                            cur.fetchone()
                        except Exception as tbl_exc:
                            err_text = _sanitize_text(str(tbl_exc), info["password"])
                            corruption_signals.append(f"{table}: {err_text}")
                            conn.rollback()

        if corruption_signals:
            status = "corrupt"
            ok = False
            error = f"Table integrity errors detected: {'; '.join(corruption_signals[:3])}"
        elif missing_tables:
            status = "schema_missing"
            ok = False
            error = f"Missing required tables: {', '.join(missing_tables)}"
        else:
            status = "healthy"
            ok = True
            error = None

        return {
            "ok": ok,
            "status": status,
            "deep": deep,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "table_count": table_count,
            "missing_tables": missing_tables,
            "db_size_bytes": db_size_bytes,
            "corruption_signals": corruption_signals,
            "error": error,
            "checked_at": _utc_now(),
        }
    except Exception as exc:
        err_text = _sanitize_text(str(exc), info["password"])
        status = "corrupt" if _has_corruption_signal(err_text) else "unreachable"
        if "does not exist" in err_text.lower() and "database" in err_text.lower():
            status = "database_missing"
        return {
            "ok": False,
            "status": status,
            "deep": deep,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "table_count": table_count,
            "missing_tables": missing_tables,
            "db_size_bytes": db_size_bytes,
            "corruption_signals": [err_text] if status == "corrupt" else [],
            "error": err_text,
            "checked_at": _utc_now(),
        }


def _create_binary_redis_client() -> redis.Redis:
    return redis.Redis.from_url(
        get_settings().redis_url,
        decode_responses=False,
        socket_connect_timeout=5,
        socket_timeout=10,
    )


def _create_text_redis_client() -> redis.Redis:
    return redis.Redis.from_url(
        get_settings().redis_url,
        decode_responses=True,
        socket_connect_timeout=5,
        socket_timeout=5,
    )


def check_redis_health() -> dict[str, Any]:
    started = time.perf_counter()
    canary_key = f"{CANARY_PREFIX}{os.getpid()}"
    canary_val = f"ok:{time.time_ns()}"
    persistence_ok = True
    persistence_issues: list[str] = []
    key_count: int | None = None
    used_memory_human: str | None = None
    client: redis.Redis | None = None

    try:
        client = _create_text_redis_client()
        if not client.ping():
            raise RuntimeError("Redis PING returned falsy value.")

        client.set(canary_key, canary_val, ex=30)
        got = client.get(canary_key)
        client.delete(canary_key)
        if got != canary_val:
            raise RuntimeError("Redis canary read/write mismatch.")

        key_count = int(client.dbsize())
        persistence_info = client.info("persistence")
        if persistence_info.get("aof_last_write_status") not in (None, "ok"):
            persistence_ok = False
            persistence_issues.append(
                f"aof_last_write_status={persistence_info.get('aof_last_write_status')}"
            )
        if persistence_info.get("aof_last_bgrewrite_status") not in (None, "ok"):
            persistence_ok = False
            persistence_issues.append(
                f"aof_last_bgrewrite_status={persistence_info.get('aof_last_bgrewrite_status')}"
            )
        if persistence_info.get("rdb_last_bgsave_status") not in (None, "ok"):
            persistence_ok = False
            persistence_issues.append(
                f"rdb_last_bgsave_status={persistence_info.get('rdb_last_bgsave_status')}"
            )

        mem_info = client.info("memory")
        used_memory_human = mem_info.get("used_memory_human")

        status = "healthy" if persistence_ok else "persistence_error"
        return {
            "ok": persistence_ok,
            "status": status,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "persistence_ok": persistence_ok,
            "persistence_issues": persistence_issues,
            "key_count": key_count,
            "used_memory_human": used_memory_human,
            "error": "; ".join(persistence_issues) if persistence_issues else None,
            "checked_at": _utc_now(),
        }
    except Exception as exc:
        err_text = _sanitize_text(str(exc))
        status = (
            "persistence_error"
            if _has_redis_persistence_error(err_text)
            else "unreachable"
        )
        return {
            "ok": False,
            "status": status,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "persistence_ok": False,
            "persistence_issues": [err_text] if status == "persistence_error" else [],
            "key_count": key_count,
            "used_memory_human": used_memory_human,
            "error": err_text,
            "checked_at": _utc_now(),
        }
    finally:
        if client is not None:
            client.close()


def _prune_backups(directory: Path, suffix: str, retention: int) -> list[str]:
    removed: list[str] = []
    if retention < 1:
        retention = 1
    files = sorted(
        [
            p
            for p in directory.iterdir()
            if p.is_file() and p.name.endswith(suffix) and not p.name.startswith("emergency-")
        ],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for old_file in files[retention:]:
        try:
            stem = old_file.name[: -len(suffix)]
            old_file.unlink(missing_ok=True)
            (directory / f"{stem}.sha256").unlink(missing_ok=True)
            (directory / f"{stem}.meta.json").unlink(missing_ok=True)
            removed.append(old_file.name)
        except Exception as exc:
            logger.warning("Failed to prune old backup %s: %s", old_file.name, exc)
    return removed


def _quarantine_backup(path: Path, suffix: str, reason: str) -> None:
    corrupt_dir = path.parent / "corrupt"
    corrupt_dir.mkdir(parents=True, exist_ok=True)
    stem = path.name[: -len(suffix)]
    for candidate in (
        path,
        path.parent / f"{stem}.sha256",
        path.parent / f"{stem}.meta.json",
    ):
        if candidate.is_file():
            dest = corrupt_dir / candidate.name
            try:
                shutil.move(str(candidate), str(dest))
            except Exception as exc:
                logger.warning("Failed to quarantine %s: %s", candidate.name, exc)
    logger.warning("Quarantined corrupt backup %s (%s)", path.name, reason)


def verify_postgres_backup(dump_path: Path) -> tuple[bool, str, int]:
    if not dump_path.is_file() or dump_path.stat().st_size == 0:
        return False, "Backup file is missing or empty.", 0

    stem = dump_path.name[: -len(".dump")]
    sha_path = dump_path.parent / f"{stem}.sha256"
    if sha_path.is_file():
        expected = sha_path.read_text(encoding="utf-8").strip().split()[0]
        actual = sha256_file(dump_path)
        if expected != actual:
            return False, "SHA-256 checksum mismatch.", 0

    proc = subprocess.run(
        ["pg_restore", "--list", str(dump_path)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if proc.returncode != 0:
        return False, f"pg_restore --list failed: {proc.stderr.strip()[:300]}", 0

    toc_lines = [
        line for line in proc.stdout.splitlines() if line.strip() and not line.startswith(";")
    ]
    if not toc_lines:
        return False, "pg_restore TOC is empty.", 0

    return True, "ok", len(toc_lines)


def backup_postgres(kind: str = "scheduled") -> dict[str, Any]:
    settings = get_settings()
    info = parse_pg_conn_info(settings.psycopg_database_url)
    pg_dir = _pg_dir()
    prefix = "emergency-relay-pg" if kind == "emergency" else "relay-pg"
    stem = f"{prefix}-{_timestamp_slug()}"
    tmp_dump = pg_dir / f"{stem}.dump.tmp"
    final_dump = pg_dir / f"{stem}.dump"
    sha_path = pg_dir / f"{stem}.sha256"
    meta_path = pg_dir / f"{stem}.meta.json"

    env = os.environ.copy()
    if info["password"]:
        env["PGPASSWORD"] = info["password"]

    try:
        proc = subprocess.run(
            [
                "pg_dump",
                "-Fc",
                "--no-owner",
                "--no-privileges",
                "-h",
                str(info["host"]),
                "-p",
                str(info["port"]),
                "-U",
                str(info["user"]),
                "-d",
                str(info["dbname"]),
                "-f",
                str(tmp_dump),
            ],
            env=env,
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        if proc.returncode != 0:
            err = _sanitize_text(proc.stderr or proc.stdout, info["password"])
            tmp_dump.unlink(missing_ok=True)
            result = {"ok": False, "target": "postgres", "kind": kind, "error": f"pg_dump failed: {err}"}
            append_event("postgres_backup", "postgres", False, result)
            return result

        # Verify dump archive integrity before committing atomically.
        verify_proc = subprocess.run(
            ["pg_restore", "--list", str(tmp_dump)],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        if verify_proc.returncode != 0:
            err = _sanitize_text(verify_proc.stderr, info["password"])
            tmp_dump.unlink(missing_ok=True)
            result = {
                "ok": False,
                "target": "postgres",
                "kind": kind,
                "error": f"Backup verification failed: {err}",
            }
            append_event("postgres_backup", "postgres", False, result)
            return result

        toc_entries = len(
            [
                line
                for line in verify_proc.stdout.splitlines()
                if line.strip() and not line.startswith(";")
            ]
        )
        if toc_entries == 0:
            tmp_dump.unlink(missing_ok=True)
            result = {
                "ok": False,
                "target": "postgres",
                "kind": kind,
                "error": "Backup verification failed: empty archive TOC.",
            }
            append_event("postgres_backup", "postgres", False, result)
            return result

        checksum = sha256_file(tmp_dump)
        size_bytes = tmp_dump.stat().st_size
        os.replace(tmp_dump, final_dump)
        sha_path.write_text(f"{checksum}  {final_dump.name}\n", encoding="utf-8")

        meta = {
            "target": "postgres",
            "filename": final_dump.name,
            "kind": kind,
            "database": info["dbname"],
            "created_at": _utc_now(),
            "size_bytes": size_bytes,
            "sha256": checksum,
            "toc_entries": toc_entries,
            "verified": True,
        }
        write_json_atomic(meta_path, meta)

        if kind != "emergency":
            write_json_atomic(pg_dir / "latest.json", meta)
            pruned = _prune_backups(pg_dir, ".dump", settings.backup_retention_count)
            meta["pruned"] = pruned

        append_event(
            "postgres_backup",
            "postgres",
            True,
            {
                "filename": final_dump.name,
                "kind": kind,
                "size_bytes": size_bytes,
                "toc_entries": toc_entries,
            },
        )
        return {"ok": True, **meta}
    except Exception as exc:
        tmp_dump.unlink(missing_ok=True)
        err = _sanitize_text(str(exc), info["password"])
        result = {"ok": False, "target": "postgres", "kind": kind, "error": err}
        append_event("postgres_backup", "postgres", False, result)
        return result


def repair_postgres_soft() -> dict[str, Any]:
    info = parse_pg_conn_info()
    actions: list[str] = []
    try:
        with psycopg.connect(info["url"], autocommit=True, connect_timeout=5) as conn:
            with conn.cursor() as cur:
                # Terminate stale idle-in-transaction sessions older than 5 minutes.
                cur.execute(
                    """
                    SELECT pg_terminate_backend(pid)
                    FROM pg_stat_activity
                    WHERE datname = current_database()
                      AND pid <> pg_backend_pid()
                      AND state = 'idle in transaction'
                      AND state_change < now() - interval '5 minutes'
                    """
                )
                terminated = len(cur.fetchall())
                if terminated:
                    actions.append(f"terminated_idle_in_tx={terminated}")

                cur.execute(
                    sql.SQL("REINDEX DATABASE {}").format(sql.Identifier(info["dbname"]))
                )
                actions.append("reindex_database")

                cur.execute("VACUUM ANALYZE")
                actions.append("vacuum_analyze")

        post_health = check_postgres_health(deep=True)
        result = {
            "ok": bool(post_health["ok"]),
            "target": "postgres",
            "action": "soft_repair",
            "steps": actions,
            "post_health": post_health,
        }
        append_event("postgres_soft_repair", "postgres", result["ok"], {"steps": actions, "status": post_health["status"]})
        return result
    except Exception as exc:
        err = _sanitize_text(str(exc), info["password"])
        result = {
            "ok": False,
            "target": "postgres",
            "action": "soft_repair",
            "steps": actions,
            "error": err,
        }
        append_event("postgres_soft_repair", "postgres", False, {"steps": actions, "error": err})
        return result


def _select_verified_postgres_backup(backup_file: str | None = None) -> Path | None:
    pg_dir = _pg_dir()
    if backup_file:
        candidate = _validate_backup_filename(backup_file, pg_dir, ".dump")
        ok, reason, _toc = verify_postgres_backup(candidate)
        if not ok:
            raise ValueError(f"Requested backup failed integrity check: {reason}")
        return candidate

    candidates = sorted(
        [
            p
            for p in pg_dir.iterdir()
            if p.is_file() and p.name.endswith(".dump") and not p.name.startswith("emergency-")
        ],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for candidate in candidates:
        ok, reason, _toc = verify_postgres_backup(candidate)
        if ok:
            return candidate
        _quarantine_backup(candidate, ".dump", reason)
        append_event(
            "postgres_backup_quarantined",
            "postgres",
            False,
            {"filename": candidate.name, "reason": reason},
        )
    return None


def restore_postgres_from_backup(backup_file: str | None = None) -> dict[str, Any]:
    info = parse_pg_conn_info()
    try:
        dump_path = _select_verified_postgres_backup(backup_file)
    except Exception as exc:
        err = _sanitize_text(str(exc), info["password"])
        result = {"ok": False, "target": "postgres", "action": "restore", "error": err}
        append_event("postgres_restore", "postgres", False, result)
        return result

    if dump_path is None:
        result = {
            "ok": False,
            "target": "postgres",
            "action": "restore",
            "error": "No verified PostgreSQL backup available; refusing destructive drop/recreate.",
        }
        append_event("postgres_restore", "postgres", False, result)
        return result

    env = os.environ.copy()
    if info["password"]:
        env["PGPASSWORD"] = info["password"]

    try:
        # Drop and recreate the target database via the maintenance `postgres` DB.
        with psycopg.connect(info["maintenance_url"], autocommit=True, connect_timeout=10) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT pg_terminate_backend(pid)
                    FROM pg_stat_activity
                    WHERE datname = %s
                      AND pid <> pg_backend_pid()
                    """,
                    (info["dbname"],),
                )
                cur.execute(
                    sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                        sql.Identifier(info["dbname"])
                    )
                )
                cur.execute(
                    sql.SQL("CREATE DATABASE {} OWNER {}").format(
                        sql.Identifier(info["dbname"]),
                        sql.Identifier(info["user"]),
                    )
                )

        proc = subprocess.run(
            [
                "pg_restore",
                "--no-owner",
                "--no-privileges",
                "--exit-on-error",
                "-h",
                str(info["host"]),
                "-p",
                str(info["port"]),
                "-U",
                str(info["user"]),
                "-d",
                str(info["dbname"]),
                str(dump_path),
            ],
            env=env,
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        if proc.returncode != 0:
            err = _sanitize_text(proc.stderr or proc.stdout, info["password"])
            result = {
                "ok": False,
                "target": "postgres",
                "action": "restore",
                "backup_file": dump_path.name,
                "error": f"pg_restore failed: {err}",
            }
            append_event("postgres_restore", "postgres", False, result)
            return result

        post_health = check_postgres_health(deep=True)
        result = {
            "ok": bool(post_health["ok"]),
            "target": "postgres",
            "action": "restore",
            "backup_file": dump_path.name,
            "post_health": post_health,
        }
        append_event(
            "postgres_restore",
            "postgres",
            result["ok"],
            {"backup_file": dump_path.name, "status": post_health["status"]},
        )
        return result
    except Exception as exc:
        err = _sanitize_text(str(exc), info["password"])
        result = {
            "ok": False,
            "target": "postgres",
            "action": "restore",
            "backup_file": dump_path.name,
            "error": err,
        }
        append_event("postgres_restore", "postgres", False, result)
        return result


def verify_redis_backup(backup_path: Path) -> tuple[bool, str, int]:
    if not backup_path.is_file() or backup_path.stat().st_size == 0:
        return False, "Backup file is missing or empty.", 0

    stem = backup_path.name[: -len(".json.gz")]
    sha_path = backup_path.parent / f"{stem}.sha256"
    if sha_path.is_file():
        expected = sha_path.read_text(encoding="utf-8").strip().split()[0]
        actual = sha256_file(backup_path)
        if expected != actual:
            return False, "SHA-256 checksum mismatch.", 0

    try:
        with gzip.open(backup_path, "rt", encoding="utf-8") as fh:
            payload = json.load(fh)
        if payload.get("version") != 1 or not isinstance(payload.get("entries"), list):
            return False, "Invalid Redis snapshot schema.", 0
        return True, "ok", len(payload["entries"])
    except Exception as exc:
        return False, f"Redis snapshot read failed: {exc}", 0


def backup_redis(kind: str = "scheduled") -> dict[str, Any]:
    settings = get_settings()
    redis_dir = _redis_dir()
    prefix = "emergency-relay-redis" if kind == "emergency" else "relay-redis"
    stem = f"{prefix}-{_timestamp_slug()}"
    tmp_path = redis_dir / f"{stem}.json.gz.tmp"
    final_path = redis_dir / f"{stem}.json.gz"
    sha_path = redis_dir / f"{stem}.sha256"
    meta_path = redis_dir / f"{stem}.meta.json"

    client: redis.Redis | None = None
    try:
        client = _create_binary_redis_client()
        # Trigger a non-blocking RDB snapshot on Redis server best-effort.
        try:
            client.bgsave()
        except redis.ResponseError:
            pass

        entries: list[dict[str, Any]] = []
        cursor = 0
        while True:
            cursor, keys = client.scan(cursor=cursor, count=200)
            for raw_key in keys:
                key_text = raw_key.decode("utf-8", errors="surrogateescape")
                if key_text.startswith(CANARY_PREFIX):
                    continue
                pipe = client.pipeline(transaction=False)
                pipe.pttl(raw_key)
                pipe.dump(raw_key)
                pttl_ms, dumped = pipe.execute()
                if dumped is None or pttl_ms == -2:
                    continue
                entries.append(
                    {
                        "key_b64": base64.b64encode(raw_key).decode("ascii"),
                        "pttl_ms": int(pttl_ms),
                        "dump_b64": base64.b64encode(dumped).decode("ascii"),
                    }
                )
            if cursor == 0:
                break

        # Guard against overwriting a populated backup history with an accidental empty scheduled dump.
        latest_meta = read_json_safe(redis_dir / "latest.json")
        if (
            kind == "scheduled"
            and len(entries) == 0
            and latest_meta
            and int(latest_meta.get("key_count", 0)) > 0
        ):
            result = {
                "ok": True,
                "target": "redis",
                "kind": kind,
                "skipped": True,
                "key_count": 0,
                "reason": "Skipped empty scheduled Redis backup to preserve prior non-empty snapshot.",
            }
            append_event("redis_backup_skipped", "redis", True, result)
            return result

        payload = {
            "version": 1,
            "created_at": _utc_now(),
            "kind": kind,
            "key_count": len(entries),
            "entries": entries,
        }
        with gzip.open(tmp_path, "wt", encoding="utf-8") as fh:
            json.dump(payload, fh)

        # Verify gzip + JSON payload before atomic commit.
        with gzip.open(tmp_path, "rt", encoding="utf-8") as fh:
            verified_payload = json.load(fh)
        if verified_payload.get("version") != 1 or not isinstance(verified_payload.get("entries"), list):
            raise RuntimeError("Snapshot verification failed after write.")

        checksum = sha256_file(tmp_path)
        size_bytes = tmp_path.stat().st_size
        os.replace(tmp_path, final_path)
        sha_path.write_text(f"{checksum}  {final_path.name}\n", encoding="utf-8")

        meta = {
            "target": "redis",
            "filename": final_path.name,
            "kind": kind,
            "created_at": payload["created_at"],
            "size_bytes": size_bytes,
            "sha256": checksum,
            "key_count": len(entries),
            "verified": True,
        }
        write_json_atomic(meta_path, meta)

        if kind != "emergency":
            write_json_atomic(redis_dir / "latest.json", meta)
            pruned = _prune_backups(redis_dir, ".json.gz", settings.backup_retention_count)
            meta["pruned"] = pruned

        append_event(
            "redis_backup",
            "redis",
            True,
            {"filename": final_path.name, "kind": kind, "key_count": len(entries), "size_bytes": size_bytes},
        )
        return {"ok": True, **meta}
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        err = _sanitize_text(str(exc))
        result = {"ok": False, "target": "redis", "kind": kind, "error": err}
        append_event("redis_backup", "redis", False, result)
        return result
    finally:
        if client is not None:
            client.close()


def repair_redis_soft() -> dict[str, Any]:
    actions: list[str] = []
    client: redis.Redis | None = None
    try:
        client = _create_text_redis_client()
        client.ping()

        # Clear any leftover health canary keys.
        deleted_canaries = 0
        for key in client.scan_iter(match=f"{CANARY_PREFIX}*", count=50):
            deleted_canaries += int(client.delete(key))
        if deleted_canaries:
            actions.append(f"deleted_canaries={deleted_canaries}")

        try:
            client.execute_command("MEMORY", "PURGE")
            actions.append("memory_purge")
        except Exception:
            pass

        persistence = client.info("persistence")
        if persistence.get("aof_last_write_status") not in (None, "ok") or persistence.get(
            "aof_last_bgrewrite_status"
        ) not in (None, "ok"):
            try:
                client.bgrewriteaof()
                actions.append("bgrewriteaof")
            except redis.ResponseError as exc:
                actions.append(f"bgrewriteaof_skipped={exc}")

        if persistence.get("rdb_last_bgsave_status") not in (None, "ok"):
            try:
                client.bgsave()
                actions.append("bgsave")
            except redis.ResponseError as exc:
                actions.append(f"bgsave_skipped={exc}")

        time.sleep(1)
        post_health = check_redis_health()
        result = {
            "ok": bool(post_health["ok"]),
            "target": "redis",
            "action": "soft_repair",
            "steps": actions,
            "post_health": post_health,
        }
        append_event("redis_soft_repair", "redis", result["ok"], {"steps": actions, "status": post_health["status"]})
        return result
    except Exception as exc:
        err = _sanitize_text(str(exc))
        result = {"ok": False, "target": "redis", "action": "soft_repair", "steps": actions, "error": err}
        append_event("redis_soft_repair", "redis", False, {"steps": actions, "error": err})
        return result
    finally:
        if client is not None:
            client.close()


def _select_verified_redis_backup(backup_file: str | None = None) -> Path | None:
    redis_dir = _redis_dir()
    if backup_file:
        candidate = _validate_backup_filename(backup_file, redis_dir, ".json.gz")
        ok, reason, _count = verify_redis_backup(candidate)
        if not ok:
            raise ValueError(f"Requested Redis backup failed integrity check: {reason}")
        return candidate

    candidates = sorted(
        [
            p
            for p in redis_dir.iterdir()
            if p.is_file() and p.name.endswith(".json.gz") and not p.name.startswith("emergency-")
        ],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for candidate in candidates:
        ok, reason, _count = verify_redis_backup(candidate)
        if ok:
            return candidate
        _quarantine_backup(candidate, ".json.gz", reason)
        append_event(
            "redis_backup_quarantined",
            "redis",
            False,
            {"filename": candidate.name, "reason": reason},
        )
    return None


def restore_redis_from_backup(backup_file: str | None = None) -> dict[str, Any]:
    try:
        backup_path = _select_verified_redis_backup(backup_file)
    except Exception as exc:
        err = _sanitize_text(str(exc))
        result = {"ok": False, "target": "redis", "action": "restore", "error": err}
        append_event("redis_restore", "redis", False, result)
        return result

    if backup_path is None:
        result = {
            "ok": False,
            "target": "redis",
            "action": "restore",
            "error": "No verified Redis backup available; refusing destructive FLUSHALL.",
        }
        append_event("redis_restore", "redis", False, result)
        return result

    client: redis.Redis | None = None
    try:
        with gzip.open(backup_path, "rt", encoding="utf-8") as fh:
            payload = json.load(fh)
        entries = payload.get("entries", [])

        client = _create_binary_redis_client()
        client.ping()
        client.execute_command("FLUSHALL", "SYNC")

        restored_count = 0
        for entry in entries:
            raw_key = base64.b64decode(entry["key_b64"])
            raw_dump = base64.b64decode(entry["dump_b64"])
            pttl_ms = int(entry.get("pttl_ms", -1))
            if pttl_ms == -2:
                continue
            ttl_arg = pttl_ms if pttl_ms > 0 else 0
            client.execute_command("RESTORE", raw_key, ttl_arg, raw_dump, "REPLACE")
            restored_count += 1

        try:
            client.bgsave()
        except redis.ResponseError:
            pass

        post_health = check_redis_health()
        result = {
            "ok": bool(post_health["ok"]),
            "target": "redis",
            "action": "restore",
            "backup_file": backup_path.name,
            "restored_keys": restored_count,
            "post_health": post_health,
        }
        append_event(
            "redis_restore",
            "redis",
            result["ok"],
            {"backup_file": backup_path.name, "restored_keys": restored_count, "status": post_health["status"]},
        )
        return result
    except Exception as exc:
        err = _sanitize_text(str(exc))
        result = {
            "ok": False,
            "target": "redis",
            "action": "restore",
            "backup_file": backup_path.name,
            "error": err,
        }
        append_event("redis_restore", "redis", False, result)
        return result
    finally:
        if client is not None:
            client.close()


def list_backups(target: str = "all") -> dict[str, list[dict[str, Any]]]:
    result: dict[str, list[dict[str, Any]]] = {}
    if target in ("all", "postgres"):
        pg_dir = _pg_dir()
        pg_items: list[dict[str, Any]] = []
        for dump in sorted(
            [p for p in pg_dir.iterdir() if p.is_file() and p.name.endswith(".dump")],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        ):
            stem = dump.name[: -len(".dump")]
            meta = read_json_safe(pg_dir / f"{stem}.meta.json") or {}
            pg_items.append(
                {
                    "target": "postgres",
                    "filename": dump.name,
                    "kind": meta.get("kind", "unknown"),
                    "created_at": meta.get("created_at"),
                    "size_bytes": dump.stat().st_size,
                    "sha256_prefix": str(meta.get("sha256", ""))[:12],
                    "toc_entries": meta.get("toc_entries"),
                    "verified": bool(meta.get("verified", False)),
                }
            )
        result["postgres"] = pg_items

    if target in ("all", "redis"):
        redis_dir = _redis_dir()
        redis_items: list[dict[str, Any]] = []
        for snap in sorted(
            [p for p in redis_dir.iterdir() if p.is_file() and p.name.endswith(".json.gz")],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        ):
            stem = snap.name[: -len(".json.gz")]
            meta = read_json_safe(redis_dir / f"{stem}.meta.json") or {}
            redis_items.append(
                {
                    "target": "redis",
                    "filename": snap.name,
                    "kind": meta.get("kind", "unknown"),
                    "created_at": meta.get("created_at"),
                    "size_bytes": snap.stat().st_size,
                    "sha256_prefix": str(meta.get("sha256", ""))[:12],
                    "key_count": meta.get("key_count"),
                    "verified": bool(meta.get("verified", False)),
                }
            )
        result["redis"] = redis_items
    return result


def can_attempt_repair(
    history_epochs: list[float],
    now_epoch: float | None = None,
) -> tuple[bool, str]:
    settings = get_settings()
    now = now_epoch if now_epoch is not None else time.time()
    recent = [ts for ts in history_epochs if (now - ts) < 3600]
    if recent and (now - max(recent)) < settings.auto_repair_cooldown_seconds:
        remaining = int(settings.auto_repair_cooldown_seconds - (now - max(recent)))
        return False, f"cooldown_active ({remaining}s remaining)"
    if len(recent) >= settings.max_repairs_per_hour:
        return False, f"circuit_breaker_open ({len(recent)}/{settings.max_repairs_per_hour} repairs in last hour)"
    return True, "ok"


def auto_fix_postgres(health_snapshot: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    status = health_snapshot.get("status")
    logger.warning("Starting PostgreSQL auto-fix (status=%s, error=%s)", status, health_snapshot.get("error"))

    with recovery_lock(timeout_seconds=60):
        # Step 1: Non-destructive soft repair when DB itself is reachable.
        if status in ("corrupt", "schema_missing"):
            if status == "corrupt":
                soft = repair_postgres_soft()
                if soft["ok"]:
                    return {"ok": True, "stage": "soft_repair", "detail": soft}

        if status == "unreachable":
            # Postgres process may be restarting or refusing connections.
            recheck = check_postgres_health(deep=False)
            if recheck["ok"]:
                return {"ok": True, "stage": "transient_recovered", "detail": recheck}
            if recheck["status"] == "unreachable":
                append_event(
                    "postgres_auto_fix_deferred",
                    "postgres",
                    False,
                    {"reason": "Database server is unreachable; waiting for container restart/recovery."},
                )
                return {
                    "ok": False,
                    "stage": "deferred_unreachable",
                    "error": recheck.get("error"),
                }
            status = recheck["status"]

        # Step 2: Escalate to verified backup restore (drop/recreate + pg_restore).
        if not settings.auto_restore_enabled:
            return {
                "ok": False,
                "stage": "restore_disabled",
                "error": "AUTO_RESTORE_ENABLED is false; manual intervention required.",
            }

        if status == "corrupt":
            backup_postgres(kind="emergency")

        restored = restore_postgres_from_backup()
        return {
            "ok": bool(restored["ok"]),
            "stage": "restore_from_backup",
            "detail": restored,
        }


def auto_fix_redis(health_snapshot: dict[str, Any]) -> dict[str, Any]:
    settings = get_settings()
    status = health_snapshot.get("status")
    logger.warning("Starting Redis auto-fix (status=%s, error=%s)", status, health_snapshot.get("error"))

    with recovery_lock(timeout_seconds=60):
        if status == "unreachable":
            recheck = check_redis_health()
            if recheck["ok"]:
                return {"ok": True, "stage": "transient_recovered", "detail": recheck}
            if recheck["status"] == "unreachable":
                append_event(
                    "redis_auto_fix_deferred",
                    "redis",
                    False,
                    {"reason": "Redis server is unreachable; waiting for container restart/AOF self-heal."},
                )
                return {
                    "ok": False,
                    "stage": "deferred_unreachable",
                    "error": recheck.get("error"),
                }

        soft = repair_redis_soft()
        if soft["ok"]:
            return {"ok": True, "stage": "soft_repair", "detail": soft}

        if not settings.auto_restore_enabled:
            return {
                "ok": False,
                "stage": "restore_disabled",
                "error": "AUTO_RESTORE_ENABLED is false; manual intervention required.",
            }

        restored = restore_redis_from_backup()
        return {
            "ok": bool(restored["ok"]),
            "stage": "restore_from_backup",
            "detail": restored,
        }
