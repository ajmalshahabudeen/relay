import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { StorageView } from "@/components/dashboard/storage/storage-view";
import { requireAdminSession } from "@/lib/auth-session";
import { callInternalApi } from "@/lib/internal-api";
import type { RelayFileItem, StorageListResponse } from "@/lib/storage-types";

export const metadata: Metadata = {
  title: "Storage",
  description: "Unlimited auto-routed storage pool for encrypted Relay files.",
};

const EMPTY_STORAGE: StorageListResponse = {
  items: [],
  summary: {
    totalConnections: 0,
    connectedConnections: 0,
    errorConnections: 0,
    usedBytes: "0",
    knownCapacityBytes: null,
    hasUnlimited: false,
    objectCount: 0,
    byProvider: { s3: 0, r2: 0, gdrive: 0, telegram: 0 },
  },
};

async function StorageContent() {
  await requireAdminSession();
  const [res, filesRes] = await Promise.all([
    callInternalApi<StorageListResponse>("/internal/storage"),
    callInternalApi<{ files: RelayFileItem[] }>("/internal/media/files?limit=25"),
  ]);
  return (
    <StorageView
      initialData={res.ok ? res.data : EMPTY_STORAGE}
      initialFiles={filesRes.ok ? filesRes.data.files : []}
      initialError={res.ok ? null : res.error}
    />
  );
}

export default function StoragePage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-6">
          <Skeleton className="h-10 w-56 rounded-2xl bg-white/8" />
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-14 rounded-2xl bg-white/6" />
            ))}
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <Skeleton className="h-52 rounded-3xl bg-white/6" />
            <Skeleton className="h-52 rounded-3xl bg-white/6" />
          </div>
        </div>
      }
    >
      <StorageContent />
    </Suspense>
  );
}
