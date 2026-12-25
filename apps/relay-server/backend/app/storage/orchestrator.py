import asyncio
import json
import logging
import os
import time
from datetime import UTC, datetime
from typing import Any

from app.broker import publish_realtime_event
from app.storage.files_repository import (
    get_relay_file_row,
    list_active_spool_paths,
    list_expired_cloud_files,
    record_storage_delete_success,
    record_storage_upload_failure,
    record_storage_upload_success,
    update_relay_file,
)
from app.storage.providers import (
    delete_blob_from_provider,
    upload_blob_to_provider,
)
from app.storage.repository import get_storage_config
from app.storage.router import (
    acquire_inflight,
    release_inflight,
    select_best_storages_for_file,
)
from app.storage.spool import delete_spool_file, sweep_orphan_spool_files

logger = logging.getLogger("relay.storage.orchestrator")


async def dispatch_staged_file(file_id: str) -> dict[str, Any]:
    """
    Intelligently assign a staged encrypted blob to the highest-scoring
    available cloud storage (NO fixed default), failover across ranked
    candidates on failure, record real speed/reliability telemetry, and
    immediately delete the temporary Docker spool file once uploaded.
    """
    row = await asyncio.to_thread(get_relay_file_row, file_id)
    if not row:
        return {"ok": False, "error": "File record not found."}

    if row["status"] == "stored":
        # Ensure spool file is cleared if previously left behind.
        if row.get("spoolPath"):
            delete_spool_file(row["spoolPath"])
            await asyncio.to_thread(update_relay_file, file_id, clear_spool=True)
        return {"ok": True, "alreadyStored": True, "fileId": file_id}

    spool_path = row.get("spoolPath")
    if not spool_path or not os.path.exists(spool_path):
        await asyncio.to_thread(
            update_relay_file,
            file_id,
            status="failed",
            last_error="Temporary spool file is missing.",
        )
        publish_realtime_event("files.changed", {"id": file_id, "status": "failed"})
        return {"ok": False, "error": "Temporary spool file is missing."}

    size_bytes = int(row["sizeBytes"])
    ciphertext_sha256 = str(row["ciphertextSha256"])

    await asyncio.to_thread(update_relay_file, file_id, status="uploading", clear_error=True)
    publish_realtime_event("files.changed", {"id": file_id, "status": "uploading"})

    attempted: set[str] = set()
    last_error = "No eligible healthy storage provider is connected."

    while True:
        candidates = await asyncio.to_thread(
            select_best_storages_for_file,
            size_bytes,
            attempted,
        )
        if not candidates:
            break

        chosen = candidates[0]
        provider_id = chosen["id"]
        attempted.add(provider_id)

        loaded = await asyncio.to_thread(get_storage_config, provider_id)
        if not loaded:
            continue
        provider_row, cfg = loaded
        provider_kind = provider_row["provider"]
        provider_name = provider_row["name"]

        await asyncio.to_thread(acquire_inflight, provider_id, size_bytes)
        started = time.perf_counter()
        try:
            await asyncio.to_thread(
                update_relay_file,
                file_id,
                increment_attempts=True,
                storage_provider_id=provider_id,
                storage_provider_name=provider_name,
                storage_provider_kind=provider_kind,
                routing_score=chosen["score"],
            )
            upload_res = await upload_blob_to_provider(
                provider_kind,
                cfg,
                local_path=spool_path,
                file_id=file_id,
                size_bytes=size_bytes,
                ciphertext_sha256=ciphertext_sha256,
            )
            elapsed_s = max(0.001, time.perf_counter() - started)
            duration_ms = int(round(elapsed_s * 1000))
            throughput_bps = int(round(size_bytes / elapsed_s))

            await asyncio.to_thread(
                record_storage_upload_success,
                provider_id,
                size_bytes=size_bytes,
                duration_ms=duration_ms,
                throughput_bps=throughput_bps,
            )

            # Delete temp Docker spool file only after cloud storage confirmed the upload.
            delete_spool_file(spool_path)

            updated = await asyncio.to_thread(
                update_relay_file,
                file_id,
                status="stored",
                clear_spool=True,
                remote_key=upload_res["remoteKey"],
                remote_meta=upload_res.get("remoteMeta") or {},
                upload_duration_ms=duration_ms,
                upload_throughput_bps=throughput_bps,
                routing_score=chosen["score"],
                clear_error=True,
            )
            publish_realtime_event(
                "files.changed",
                {
                    "id": file_id,
                    "status": "stored",
                    "storageProviderId": provider_id,
                    "storageProviderName": provider_name,
                    "score": chosen["score"],
                },
            )
            publish_realtime_event(
                "storage.changed",
                {"op": "TELEMETRY", "id": provider_id, "provider": provider_kind},
            )
            return {"ok": True, "file": updated, "provider": provider_name, "score": chosen["score"]}
        except Exception as exc:
            last_error = str(exc)
            logger.warning(
                "Upload failover triggered for file=%s provider=%s (%s): %s",
                file_id,
                provider_name,
                provider_kind,
                last_error,
            )
            await asyncio.to_thread(record_storage_upload_failure, provider_id, last_error)
            publish_realtime_event(
                "storage.changed",
                {"op": "TELEMETRY", "id": provider_id, "provider": provider_kind},
            )
        finally:
            await asyncio.to_thread(release_inflight, provider_id, size_bytes)

    await asyncio.to_thread(
        update_relay_file,
        file_id,
        status="failed",
        last_error=last_error,
    )
    publish_realtime_event("files.changed", {"id": file_id, "status": "failed"})
    return {"ok": False, "fileId": file_id, "error": last_error}


async def delete_cloud_file(file_id: str, reason: str) -> dict[str, Any]:
    """Delete an encrypted blob from its assigned cloud provider and clear spool if any."""
    row = await asyncio.to_thread(get_relay_file_row, file_id)
    if not row:
        return {"ok": False, "error": "File not found."}
    if row["status"] == "deleted":
        return {"ok": True, "alreadyDeleted": True, "fileId": file_id}

    if row.get("spoolPath"):
        delete_spool_file(row["spoolPath"])

    provider_id = row.get("storageProviderId")
    remote_key = row.get("remoteKey")
    raw_meta = row.get("remoteMeta")
    remote_meta = json.loads(raw_meta) if isinstance(raw_meta, str) and raw_meta.strip() else {}
    size_bytes = int(row["sizeBytes"])

    await asyncio.to_thread(update_relay_file, file_id, status="deleting")

    if provider_id and remote_key:
        loaded = await asyncio.to_thread(get_storage_config, provider_id)
        if loaded:
            provider_row, cfg = loaded
            try:
                await delete_blob_from_provider(
                    provider_row["provider"],
                    cfg,
                    remote_key=str(remote_key),
                    remote_meta=remote_meta,
                )
                await asyncio.to_thread(
                    record_storage_delete_success,
                    provider_id,
                    size_bytes=size_bytes,
                )
            except Exception as exc:
                logger.warning(
                    "Cloud delete failed for file=%s provider=%s: %s",
                    file_id,
                    provider_id,
                    exc,
                )
                await asyncio.to_thread(
                    update_relay_file,
                    file_id,
                    status="stored",
                    last_error=f"Delete failed ({reason}): {exc}",
                )
                return {"ok": False, "fileId": file_id, "error": str(exc)}

    now = datetime.now(UTC)
    updated = await asyncio.to_thread(
        update_relay_file,
        file_id,
        status="deleted",
        clear_spool=True,
        delete_reason=reason,
        deleted_at=now,
        clear_error=True,
    )
    publish_realtime_event(
        "files.changed",
        {"id": file_id, "status": "deleted", "reason": reason},
    )
    if provider_id:
        publish_realtime_event("storage.changed", {"op": "TELEMETRY", "id": provider_id})
    return {"ok": True, "file": updated}


async def sweep_expired_and_orphans() -> dict[str, Any]:
    """
    Runs automatically via health-monitor (and on demand via API):
    1. Condition 1 auto-delete: remove any stored cloud file whose receiver has
       been inactive for 60 days (`expiresAt <= now`).
    2. Sweep orphaned temporary files from the Docker spool directory.
    """
    expired = await asyncio.to_thread(list_expired_cloud_files, 100)
    deleted_count = 0
    failed_count = 0
    for row in expired:
        res = await delete_cloud_file(row["id"], reason="inactivity_60d")
        if res.get("ok"):
            deleted_count += 1
        else:
            failed_count += 1

    active_paths = await asyncio.to_thread(list_active_spool_paths)
    orphan_result = await asyncio.to_thread(sweep_orphan_spool_files, active_paths)

    return {
        "expiredChecked": len(expired),
        "expiredDeleted": deleted_count,
        "expiredFailed": failed_count,
        "orphans": orphan_result,
    }
