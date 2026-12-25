import hashlib
import logging
import os
import shutil
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from app.config import get_settings

logger = logging.getLogger("relay.spool")

CHUNK_SIZE = 1024 * 1024  # 1 MiB streaming buffer


def _spool_root() -> Path:
    return Path(get_settings().spool_dir).resolve()


def incoming_dir() -> Path:
    return _spool_root() / "incoming"


def tmp_dir() -> Path:
    return _spool_root() / "tmp"


def ensure_spool_dirs() -> None:
    incoming_dir().mkdir(parents=True, exist_ok=True)
    tmp_dir().mkdir(parents=True, exist_ok=True)


def _is_within_spool(candidate: Path) -> bool:
    try:
        resolved = candidate.resolve()
        root = _spool_root()
        return resolved == root or root in resolved.parents
    except Exception:
        return False


async def stage_stream_to_spool(
    file_id: str,
    chunks: AsyncIterator[bytes],
    *,
    max_bytes: int | None = None,
) -> dict[str, Any]:
    """Stream an opaque encrypted file blob to the temporary Docker spool volume."""
    ensure_spool_dirs()
    limit = max_bytes if max_bytes is not None else get_settings().spool_max_file_bytes
    part_path = incoming_dir() / f"{file_id}.part"
    final_path = incoming_dir() / f"{file_id}.enc"

    hasher = hashlib.sha256()
    size_bytes = 0

    try:
        with open(part_path, "wb") as handle:
            async for chunk in chunks:
                if not chunk:
                    continue
                size_bytes += len(chunk)
                if size_bytes > limit:
                    raise ValueError(
                        f"File exceeds maximum allowed spool size ({limit} bytes)."
                    )
                hasher.update(chunk)
                handle.write(chunk)
            handle.flush()
            os.fsync(handle.fileno())

        if size_bytes == 0:
            raise ValueError("Uploaded file is empty.")

        os.replace(part_path, final_path)
        return {
            "spoolPath": str(final_path),
            "sizeBytes": size_bytes,
            "ciphertextSha256": hasher.hexdigest(),
        }
    except Exception:
        try:
            if part_path.exists():
                part_path.unlink()
        except Exception:
            pass
        raise


def make_temp_download_path(file_id: str) -> Path:
    ensure_spool_dirs()
    return tmp_dir() / f"dl_{file_id}_{int(time.time() * 1000)}.enc"


def delete_spool_file(spool_path: str | None) -> bool:
    if not spool_path:
        return False
    candidate = Path(spool_path)
    if not _is_within_spool(candidate):
        logger.warning("Refused to delete path outside spool directory: %s", spool_path)
        return False
    try:
        if candidate.exists():
            candidate.unlink()
            return True
        return False
    except Exception as exc:
        logger.warning("Failed deleting spool file %s: %s", spool_path, exc)
        return False


def get_spool_stats() -> dict[str, Any]:
    ensure_spool_dirs()
    root = _spool_root()
    incoming = incoming_dir()
    temp = tmp_dir()

    file_count = 0
    used_bytes = 0
    for folder in (incoming, temp):
        if not folder.exists():
            continue
        for entry in folder.iterdir():
            if entry.is_file():
                try:
                    used_bytes += entry.stat().st_size
                    file_count += 1
                except OSError:
                    continue

    try:
        usage = shutil.disk_usage(root)
        disk_total = int(usage.total)
        disk_free = int(usage.free)
    except OSError:
        disk_total = 0
        disk_free = 0

    return {
        "spoolDir": str(root),
        "fileCount": file_count,
        "usedBytes": str(used_bytes),
        "diskTotalBytes": str(disk_total),
        "diskFreeBytes": str(disk_free),
    }


def sweep_orphan_spool_files(active_paths: set[str], max_age_seconds: int | None = None) -> dict[str, Any]:
    """Delete temp files older than max_age_seconds that are not actively staged/uploading."""
    ensure_spool_dirs()
    max_age = (
        max_age_seconds
        if max_age_seconds is not None
        else get_settings().spool_orphan_max_age_seconds
    )
    now = time.time()
    normalized_active = {str(Path(p).resolve()) for p in active_paths if p}

    removed = 0
    reclaimed_bytes = 0

    for folder in (incoming_dir(), tmp_dir()):
        if not folder.exists():
            continue
        for entry in folder.iterdir():
            if not entry.is_file():
                continue
            try:
                resolved = str(entry.resolve())
                if resolved in normalized_active:
                    continue
                stat = entry.stat()
                if (now - stat.st_mtime) < max_age:
                    continue
                entry.unlink()
                removed += 1
                reclaimed_bytes += int(stat.st_size)
            except Exception as exc:
                logger.debug("Skipped orphan sweep on %s: %s", entry, exc)

    return {"removedFiles": removed, "reclaimedBytes": reclaimed_bytes}
