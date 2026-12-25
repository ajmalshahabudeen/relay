"use client";

import { useEffect, useState } from "react";
import { FileIcon } from "@phosphor-icons/react";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Skeleton } from "@workspace/ui/components/skeleton";
import {
  formatBytes,
  type BucketObjectItem,
  type StorageProviderItem,
} from "@/lib/storage-types";

export function BucketObjectsDialog({
  item,
  onClose,
}: {
  item: StorageProviderItem | null;
  onClose: () => void;
}) {
  const [objects, setObjects] = useState<BucketObjectItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!item) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(
      `/api/admin/storage/${encodeURIComponent(item.id)}/objects?limit=30`,
      { cache: "no-store" }
    )
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as {
          objects?: BucketObjectItem[];
          error?: string;
        } | null;
        if (!res.ok) {
          throw new Error(data?.error || "Unable to list bucket objects.");
        }
        if (!cancelled) setObjects(data?.objects || []);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed listing objects.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item]);

  return (
    <Dialog
      isOpen={Boolean(item)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="relay-glass-deep border border-white/14 bg-[#0a0a0c] sm:max-w-[540px]"
    >
      <DialogHeader>
        <DialogTitle className="text-lg font-bold text-foreground">
          {item?.name} — objects
        </DialogTitle>
        <DialogDescription className="text-xs text-muted-foreground">
          Latest objects inside bucket{" "}
          <span className="font-mono text-foreground">
            {item?.publicMeta.bucket}
          </span>
          {item?.publicMeta.prefix ? ` (${item.publicMeta.prefix})` : ""}.
        </DialogDescription>
      </DialogHeader>

      {loading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-10 rounded-2xl bg-white/6" />
          <Skeleton className="h-10 rounded-2xl bg-white/6" />
          <Skeleton className="h-10 rounded-2xl bg-white/6" />
        </div>
      ) : error ? (
        <p className="rounded-2xl bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </p>
      ) : objects.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          Bucket is currently empty.
        </p>
      ) : (
        <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto pe-1">
          {objects.map((obj) => (
            <div
              key={obj.key}
              className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.03] px-3 py-2 text-xs ring-1 ring-white/8"
            >
              <div className="flex min-w-0 items-center gap-2">
                <FileIcon weight="bold" className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate font-mono text-[11px] text-foreground">
                  {obj.key}
                </span>
              </div>
              <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
                {formatBytes(obj.sizeBytes)}
              </span>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
