import asyncio
import hashlib
import logging
import os
import re
import shutil
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from app.config import get_settings

logger = logging.getLogger("relay.spool")

CHUNK_SIZE = 1024 * 1024  # 1 MiB streaming buffer
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


def _validate_safe_id(value: str, label: str = "identifier") -> str:
    cleaned = (value or "").strip()
    if not _SAFE_ID_RE.fullmatch(cleaned):
        raise ValueError(f"Invalid {label} format.")
    return cleaned


def _spool_root() -> Path:
    return Path(get_settings().spool_dir).resolve()


def incoming_dir() -> Path:
    return _spool_root() / "incoming"


def tmp_dir() -> Path:
    return _spool_root() / "tmp"


def chunks_dir() -> Path:
    return _spool_root() / "chunks"


def ensure_spool_dirs() -> None:
    incoming_dir().mkdir(parents=True, exist_ok=True)
    tmp_dir().mkdir(parents=True, exist_ok=True)
    chunks_dir().mkdir(parents=True, exist_ok=True)


def _is_within_spool(candidate: Path) -> bool:
    try:
        resolved = candidate.resolve()
        root = _spool_root()
        return resolved == root or root in resolved.parents
    except Exception:
        return False


def _write_and_hash(handle: Any, chunk: bytes, hasher: Any) -> None:
    hasher.update(chunk)
    handle.write(chunk)


def _finalize_handle(handle: Any, part_path: Path, final_path: Path) -> None:
    handle.flush()
    os.fsync(handle.fileno())
    handle.close()
    os.replace(part_path, final_path)


def _safe_unlink(path: Path) -> None:
    try:
        if path.exists():
            path.unlink()
    except OSError:
        pass


async def _stream_to_atomic_file(
    chunks: AsyncIterator[bytes],
    part_path: Path,
    final_path: Path,
    *,
    max_bytes: int,
    allow_empty: bool = False,
) -> dict[str, Any]:
    """Stream async chunks to disk off the event loop with live SHA-256 and atomic swap."""
    hasher = hashlib.sha256()
    size_bytes = 0
    handle = await asyncio.to_thread(open, part_path, "wb")
    finalized = False

    try:
        async for chunk in chunks:
            if not chunk:
                continue
            size_bytes += len(chunk)
            if size_bytes > max_bytes:
                raise ValueError(
                    f"File exceeds maximum allowed spool size ({max_bytes} bytes)."
                )
            await asyncio.to_thread(_write_and_hash, handle, chunk, hasher)

        if size_bytes == 0 and not allow_empty:
            raise ValueError("Uploaded file is empty.")

        await asyncio.to_thread(_finalize_handle, handle, part_path, final_path)
        finalized = True
        return {
            "spoolPath": str(final_path),
            "sizeBytes": size_bytes,
            "sha256": hasher.hexdigest(),
        }
    except Exception:
        if not finalized:
            try:
                await asyncio.to_thread(handle.close)
            except Exception:
                pass
            await asyncio.to_thread(_safe_unlink, part_path)
        raise


async def stage_stream_to_spool(
    file_id: str,
    chunks: AsyncIterator[bytes],
    *,
    max_bytes: int | None = None,
) -> dict[str, Any]:
    """Stream an opaque encrypted file blob to the temporary Docker spool volume."""
    safe_file_id = _validate_safe_id(file_id, "file_id")
    await asyncio.to_thread(ensure_spool_dirs)
    limit = max_bytes if max_bytes is not None else get_settings().spool_max_file_bytes
    part_path = incoming_dir() / f"{safe_file_id}.part"
    final_path = incoming_dir() / f"{safe_file_id}.enc"

    res = await _stream_to_atomic_file(chunks, part_path, final_path, max_bytes=limit)
    return {
        "spoolPath": res["spoolPath"],
        "sizeBytes": res["sizeBytes"],
        "ciphertextSha256": res["sha256"],
    }


async def write_chunk_to_spool(
    upload_id: str,
    chunk_index: int,
    chunks: AsyncIterator[bytes],
    *,
    max_chunk_bytes: int | None = None,
) -> dict[str, Any]:
    """Stage one resumable upload chunk atomically under /spool/chunks/<upload_id>/."""
    safe_upload_id = _validate_safe_id(upload_id, "upload_id")
    settings = get_settings()
    if chunk_index < 0 or chunk_index >= settings.media_max_chunks:
        raise ValueError("chunk_index is out of allowed range.")

    limit = (
        max_chunk_bytes
        if max_chunk_bytes is not None
        else max(64 * 1024, settings.media_chunk_size_bytes * 4)
    )
    upload_dir = chunks_dir() / safe_upload_id
    await asyncio.to_thread(upload_dir.mkdir, parents=True, exist_ok=True)
    part_path = upload_dir / f"{chunk_index:06d}.part"
    final_path = upload_dir / f"{chunk_index:06d}.chunk"

    res = await _stream_to_atomic_file(chunks, part_path, final_path, max_bytes=limit)
    return {
        "spoolPath": res["spoolPath"],
        "sizeBytes": res["sizeBytes"],
        "sha256": res["sha256"],
        "chunkIndex": chunk_index,
    }


def assemble_chunks_to_spool(
    upload_id: str,
    file_id: str,
    chunk_paths: list[str],
    *,
    max_bytes: int | None = None,
) -> dict[str, Any]:
    """Concatenate ordered chunk files into /spool/incoming/<file_id>.enc and verify size."""
    safe_upload_id = _validate_safe_id(upload_id, "upload_id")
    safe_file_id = _validate_safe_id(file_id, "file_id")
    if not chunk_paths:
        raise ValueError("No uploaded chunks to assemble.")

    ensure_spool_dirs()
    limit = max_bytes if max_bytes is not None else get_settings().spool_max_file_bytes
    part_path = incoming_dir() / f"{safe_file_id}.part"
    final_path = incoming_dir() / f"{safe_file_id}.enc"

    hasher = hashlib.sha256()
    size_bytes = 0

    try:
        with open(part_path, "wb") as out_handle:
            for raw_chunk_path in chunk_paths:
                cpath = Path(raw_chunk_path)
                if not _is_within_spool(cpath) or not cpath.is_file():
                    raise ValueError(f"Missing or invalid chunk file: {raw_chunk_path}")
                with open(cpath, "rb") as in_handle:
                    while True:
                        buf = in_handle.read(CHUNK_SIZE)
                        if not buf:
                            break
                        size_bytes += len(buf)
                        if size_bytes > limit:
                            raise ValueError(
                                f"Assembled file exceeds maximum spool size ({limit} bytes)."
                            )
                        hasher.update(buf)
                        out_handle.write(buf)
            out_handle.flush()
            os.fsync(out_handle.fileno())

        if size_bytes == 0:
            raise ValueError("Assembled file is empty.")

        os.replace(part_path, final_path)
    except Exception:
        _safe_unlink(part_path)
        raise

    # Only delete chunk directory after the assembled .enc file is atomically finalized.
    cleanup_upload_chunks(safe_upload_id)
    return {
        "spoolPath": str(final_path),
        "sizeBytes": size_bytes,
        "ciphertextSha256": hasher.hexdigest(),
    }


def cleanup_upload_chunks(upload_id: str) -> int:
    """Remove all staged chunks for an upload_id safely inside /spool/chunks/."""
    try:
        safe_upload_id = _validate_safe_id(upload_id, "upload_id")
    except ValueError:
        return 0
    target_dir = (chunks_dir() / safe_upload_id).resolve()
    root = chunks_dir().resolve()
    if target_dir.parent != root or not target_dir.exists():
        return 0
    removed = 0
    for entry in target_dir.iterdir():
        if entry.is_file():
            try:
                entry.unlink()
                removed += 1
            except OSError:
                pass
    try:
        target_dir.rmdir()
    except OSError:
        pass
    return removed


def make_temp_download_path(file_id: str) -> Path:
    safe_file_id = _validate_safe_id(file_id, "file_id")
    ensure_spool_dirs()
    return tmp_dir() / f"dl_{safe_file_id}_{int(time.time() * 1000)}.enc"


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

    file_count = 0
    used_bytes = 0
    for folder in (incoming_dir(), tmp_dir()):
        if not folder.exists():
            continue
        for entry in folder.iterdir():
            if entry.is_file():
                try:
                    used_bytes += entry.stat().st_size
                    file_count += 1
                except OSError:
                    continue

    croot = chunks_dir()
    if croot.exists():
        for entry in croot.rglob("*"):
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

    croot = chunks_dir()
    if croot.exists():
        for upload_dir in list(croot.iterdir()):
            if not upload_dir.is_dir():
                continue
            for entry in list(upload_dir.iterdir()):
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
                    logger.debug("Skipped orphan chunk sweep on %s: %s", entry, exc)
            try:
                if not any(upload_dir.iterdir()):
                    upload_dir.rmdir()
            except OSError:
                pass

    return {"removedFiles": removed, "reclaimedBytes": reclaimed_bytes}
