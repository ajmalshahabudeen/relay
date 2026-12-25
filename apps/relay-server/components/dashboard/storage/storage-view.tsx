"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowClockwiseIcon,
  BroomIcon,
  CloudIcon,
  FolderOpenIcon,
  GoogleDriveLogoIcon,
  HardDrivesIcon,
  MagnifyingGlassIcon,
  PaperPlaneTiltIcon,
  PlusIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import {
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@workspace/ui/components/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Separator } from "@workspace/ui/components/separator";
import { Switch } from "@workspace/ui/components/switch";
import { cn } from "@workspace/ui/lib/utils";
import {
  formatBytes,
  formatSpeed,
  getUsagePercent,
  PROVIDER_META,
  type RelayFileItem,
  type RelayFilesSummary,
  type SpoolStats,
  type StorageListResponse,
  type StorageProviderItem,
  type StorageProviderKind,
  type StorageRoutingCandidate,
} from "@/lib/storage-types";
import { useRealtime } from "../realtime-provider";
import { BucketObjectsDialog } from "./bucket-objects-dialog";
import { ConnectStorageDialog } from "./connect-storage-dialog";
import { TelegramChannelDialog } from "./telegram-channel-dialog";

function ProviderIcon({
  provider,
  className,
}: {
  provider: StorageProviderKind;
  className?: string;
}) {
  switch (provider) {
    case "r2":
      return <CloudIcon weight="bold" className={className} />;
    case "s3":
      return <HardDrivesIcon weight="bold" className={className} />;
    case "gdrive":
      return <GoogleDriveLogoIcon weight="bold" className={className} />;
    case "telegram":
      return <PaperPlaneTiltIcon weight="bold" className={className} />;
  }
}

export function StorageView({
  initialData,
  initialFiles,
  initialError,
}: {
  initialData: StorageListResponse;
  initialFiles?: RelayFileItem[];
  initialError?: string | null;
}) {
  const rt = useRealtime();
  const [items, setItems] = useState<StorageProviderItem[]>(initialData.items);
  const [summary, setSummary] = useState(initialData.summary);
  const [routing, setRouting] = useState<StorageRoutingCandidate[]>(
    initialData.routing || []
  );
  const [spool, setSpool] = useState<SpoolStats | null>(
    initialData.spool || null
  );
  const [filesSummary, setFilesSummary] = useState<RelayFilesSummary | null>(
    initialData.filesSummary || null
  );
  const [recentFiles, setRecentFiles] = useState<RelayFileItem[]>(
    initialFiles || []
  );
  const [sweeping, setSweeping] = useState(false);
  const [filter, setFilter] = useState<"all" | StorageProviderKind>("all");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "connected" | "pending" | "error" | "paused"
  >("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [connectOpen, setConnectOpen] = useState(false);
  const [connectProvider, setConnectProvider] =
    useState<StorageProviderKind>("r2");
  const [resumeTelegram, setResumeTelegram] =
    useState<StorageProviderItem | null>(null);
  const [channelTarget, setChannelTarget] =
    useState<StorageProviderItem | null>(null);
  const [browseTarget, setBrowseTarget] =
    useState<StorageProviderItem | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<StorageProviderItem | null>(null);
  const [logoutTelegramOnDelete, setLogoutTelegramOnDelete] = useState(false);

  const loadFiles = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/storage/files?limit=25", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        files?: RelayFileItem[];
        summary?: RelayFilesSummary;
        spool?: SpoolStats;
      };
      if (data.files) setRecentFiles(data.files);
      if (data.summary) setFilesSummary(data.summary);
      if (data.spool) setSpool(data.spool);
    } catch {
      // Non-fatal background refresh.
    }
  }, []);

  const loadStorage = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const res = await fetch("/api/admin/storage", { cache: "no-store" });
      if (!res.ok) {
        if (!silent) toast.error("Failed to refresh storage connections.");
        return;
      }
      const data = (await res.json()) as StorageListResponse;
      setItems(data.items || []);
      setSummary(data.summary);
      if (data.routing) setRouting(data.routing);
      if (data.spool) setSpool(data.spool);
      if (data.filesSummary) setFilesSummary(data.filesSummary);
    } catch {
      if (!silent) toast.error("Network error loading storage.");
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, []);

  const routingById = useMemo(() => {
    const map = new Map<string, StorageRoutingCandidate>();
    for (const r of routing) {
      map.set(r.id, r);
    }
    return map;
  }, [routing]);

  const handleSweep = async () => {
    setSweeping(true);
    try {
      const res = await fetch("/api/admin/storage/sweep", { method: "POST" });
      const data = (await res.json().catch(() => null)) as {
        expiredDeleted?: number;
        orphans?: { removedFiles?: number };
        error?: string;
      } | null;
      if (!res.ok) {
        toast.error(data?.error || "Cleanup sweep failed.");
        return;
      }
      toast.success(
        `Cleanup done: ${data?.expiredDeleted ?? 0} expired cloud file(s), ${data?.orphans?.removedFiles ?? 0} orphan temp file(s) removed.`
      );
      void loadStorage(true);
      void loadFiles();
    } catch {
      toast.error("Network error running cleanup.");
    } finally {
      setSweeping(false);
    }
  };

  useEffect(() => {
    if (initialError) {
      toast.error(initialError);
    }
  }, [initialError]);

  useEffect(() => {
    const unsubStorage = rt.subscribe("storage.changed", () => {
      void loadStorage(true);
    });
    const unsubFiles = rt.subscribe("files.changed", () => {
      void loadFiles();
      void loadStorage(true);
    });
    return () => {
      unsubStorage();
      unsubFiles();
    };
  }, [loadFiles, loadStorage, rt]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== "all" && item.provider !== filter) return false;
      if (statusFilter === "connected" && !(item.status === "connected" && item.isEnabled)) {
        return false;
      }
      if (
        statusFilter === "pending" &&
        item.status !== "awaiting_code" &&
        item.status !== "awaiting_password" &&
        item.status !== "pending"
      ) {
        return false;
      }
      if (statusFilter === "error" && item.status !== "error") return false;
      if (statusFilter === "paused" && item.isEnabled) return false;
      if (q) {
        const hay = [
          item.name,
          item.provider,
          item.id,
          item.publicMeta.bucket || "",
          item.publicMeta.endpointUrl || "",
          item.publicMeta.region || "",
          item.publicMeta.accountEmail || "",
          item.publicMeta.folderName || "",
          item.publicMeta.targetPeerTitle || "",
          item.publicMeta.username || "",
          item.publicMeta.phoneMasked || "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [filter, items, searchQuery, statusFilter]);

  const handleSyncAll = async () => {
    const syncable = items.filter(
      (item) =>
        item.isEnabled &&
        item.status !== "awaiting_code" &&
        item.status !== "awaiting_password"
    );
    if (syncable.length === 0) {
      toast.info("No active storage connections to sync.");
      return;
    }
    setSyncingAll(true);
    let okCount = 0;
    let failCount = 0;
    const BATCH_SIZE = 4;
    try {
      for (let i = 0; i < syncable.length; i += BATCH_SIZE) {
        const batch = syncable.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(
          batch.map(async (entry) => {
            try {
              const res = await fetch(
                `/api/admin/storage/${encodeURIComponent(entry.id)}/sync`,
                { method: "POST" }
              );
              return res.ok;
            } catch {
              return false;
            }
          })
        );
        for (const ok of results) {
          if (ok) okCount += 1;
          else failCount += 1;
        }
      }
      await loadStorage(true);
      if (failCount === 0) {
        toast.success(`Synced all ${okCount} connection(s).`);
      } else {
        toast.warning(`Synced ${okCount}; ${failCount} failed.`);
      }
    } finally {
      setSyncingAll(false);
    }
  };

  const handleSync = async (item: StorageProviderItem) => {
    setSyncingId(item.id);
    try {
      const res = await fetch(
        `/api/admin/storage/${encodeURIComponent(item.id)}/sync`,
        { method: "POST" }
      );
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem;
        error?: string;
      } | null;
      if (!res.ok) {
        toast.error(data?.error || `Sync failed for ${item.name}.`);
        void loadStorage(true);
        return;
      }
      if (data?.item) {
        setItems((prev) =>
          prev.map((row) => (row.id === item.id ? data.item! : row))
        );
      }
      toast.success(`Synced ${item.name}.`);
      void loadStorage(true);
    } catch {
      toast.error("Network error syncing storage.");
    } finally {
      setSyncingId(null);
    }
  };

  const handlePatch = async (
    item: StorageProviderItem,
    patch: { isEnabled?: boolean; isDefault?: boolean }
  ) => {
    setBusyId(item.id);
    try {
      const res = await fetch(
        `/api/admin/storage/${encodeURIComponent(item.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem;
        error?: string;
      } | null;
      if (!res.ok) {
        toast.error(data?.error || "Update failed.");
        return;
      }
      void loadStorage(true);
    } catch {
      toast.error("Network error updating storage.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      const res = await fetch(
        `/api/admin/storage/${encodeURIComponent(deleteTarget.id)}?logoutTelegram=${logoutTelegramOnDelete ? "true" : "false"}`,
        { method: "DELETE" }
      );
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        toast.error(data?.error || "Failed deleting storage.");
        return;
      }
      toast.success(`Removed ${deleteTarget.name}.`);
      setDeleteTarget(null);
      setLogoutTelegramOnDelete(false);
      void loadStorage(true);
    } catch {
      toast.error("Network error removing storage.");
    } finally {
      setBusyId(null);
    }
  };

  const openAdd = (provider: StorageProviderKind) => {
    setResumeTelegram(null);
    setConnectProvider(provider);
    setConnectOpen(true);
  };

  return (
    <div className="flex flex-col gap-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-balance text-3xl font-extrabold tracking-[-0.04em] text-foreground sm:text-4xl">
            Storage
          </h1>
          <p className="text-sm text-muted-foreground">
            Unlimited storage pool with automatic smart routing — no fixed
            default. Encrypted blobs stage briefly on disk, fan out to the
            fastest healthy provider, then clear immediately.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {items.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              isDisabled={syncingAll}
              onPress={() => {
                void handleSyncAll();
              }}
              className="h-9 rounded-full border-white/12 bg-white/4 px-3.5 text-xs font-semibold text-foreground hover:bg-white/10"
            >
              <ArrowClockwiseIcon
                weight="bold"
                className={cn("size-3.5", syncingAll && "animate-spin")}
              />
              {syncingAll ? "Syncing…" : "Sync all"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            isDisabled={refreshing}
            onPress={() => {
              void loadStorage(false);
            }}
            className="h-9 rounded-full border-white/12 bg-white/4 px-3.5 text-xs font-semibold text-foreground hover:bg-white/10"
          >
            <ArrowClockwiseIcon
              weight="bold"
              className={cn("size-3.5", refreshing && "animate-spin")}
            />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            onPress={() => openAdd(filter === "all" ? "r2" : filter)}
            className="h-9 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
          >
            <PlusIcon weight="bold" className="size-4" />
            {filter === "all"
              ? "Connect storage"
              : `Add ${PROVIDER_META[filter].shortLabel}`}
          </Button>
        </div>
      </div>

      {/* Summary hairline strip */}
      <section aria-label="Storage summary" className="flex flex-col gap-4">
        <Separator className="bg-white/10" />
        <dl className="grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5">
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Connections</dt>
            <dd className="text-2xl font-bold tabular-nums text-foreground">
              {summary.totalConnections}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Connected</dt>
            <dd className="text-2xl font-bold tabular-nums text-primary">
              {summary.connectedConnections}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Used storage</dt>
            <dd className="text-2xl font-bold tabular-nums text-foreground">
              {formatBytes(summary.usedBytes)}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Capacity</dt>
            <dd className="text-2xl font-bold tabular-nums text-foreground">
              {summary.hasUnlimited
                ? summary.knownCapacityBytes
                  ? `${formatBytes(summary.knownCapacityBytes)} + ∞`
                  : "Unlimited"
                : summary.knownCapacityBytes
                  ? formatBytes(summary.knownCapacityBytes)
                  : "—"}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Stored files</dt>
            <dd className="text-2xl font-bold tabular-nums text-foreground">
              {summary.objectCount.toLocaleString()}
            </dd>
          </div>
        </dl>
        <Separator className="bg-white/10" />
      </section>

      {/* Temporary Docker spool & 60-day auto-deletion metrics */}
      <section
        aria-label="Staging spool and retention policy"
        className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-white/10 bg-white/[0.02] px-5 py-4"
      >
        <dl className="flex flex-wrap items-center gap-x-7 gap-y-2 text-xs">
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">Temp Docker spool</dt>
            <dd className="tabular-nums font-semibold text-foreground">
              {spool
                ? `${spool.fileCount} file(s) · ${formatBytes(spool.usedBytes)}`
                : "0 file(s) · 0 B"}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">In cloud</dt>
            <dd className="tabular-nums font-semibold text-foreground">
              {filesSummary
                ? `${filesSummary.storedCount} (${formatBytes(filesSummary.storedBytes)})`
                : "0 (0 B)"}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">Cleared on receipt</dt>
            <dd className="tabular-nums font-semibold text-primary">
              {filesSummary?.deletedReceivedCount ?? 0}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">
              Expired ({filesSummary?.inactivityDays ?? 60}d inactive)
            </dt>
            <dd className="tabular-nums font-semibold text-foreground">
              {filesSummary?.deletedExpiredCount ?? 0}
            </dd>
          </div>
        </dl>

        <Button
          type="button"
          variant="outline"
          size="sm"
          isDisabled={sweeping}
          onPress={() => {
            void handleSweep();
          }}
          className="h-8 rounded-full border-white/12 bg-white/4 px-3.5 text-xs font-semibold hover:bg-white/10"
        >
          <BroomIcon weight="bold" className="size-3.5" />
          {sweeping ? "Cleaning…" : "Run cleanup"}
        </Button>
      </section>

      {/* Filter pills + search/status toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: "all", label: `All (${summary.totalConnections})` },
              { id: "r2", label: `R2 (${summary.byProvider.r2 || 0})` },
              { id: "s3", label: `S3 (${summary.byProvider.s3 || 0})` },
              {
                id: "gdrive",
                label: `Google Drive (${summary.byProvider.gdrive || 0})`,
              },
              {
                id: "telegram",
                label: `Telegram (${summary.byProvider.telegram || 0})`,
              },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={cn(
                  "rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-foreground"
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {items.length > 0 ? (
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="relative min-w-[200px] flex-1 sm:w-56">
              <MagnifyingGlassIcon
                weight="bold"
                className="pointer-events-none absolute top-1/2 start-3 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search label, bucket, email…"
                aria-label="Search storage connections"
                className="h-8 border-white/12 bg-white/4 ps-8 text-xs"
              />
            </div>
            <Select
              selectedKey={statusFilter}
              onSelectionChange={(key) => {
                if (
                  key === "all" ||
                  key === "connected" ||
                  key === "pending" ||
                  key === "error" ||
                  key === "paused"
                ) {
                  setStatusFilter(key);
                }
              }}
              className="w-[132px]"
            >
              <SelectTrigger size="sm" className="border-white/12 bg-white/4 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="relay-glass-deep border border-white/14">
                <SelectItem id="all">All statuses</SelectItem>
                <SelectItem id="connected">Connected</SelectItem>
                <SelectItem id="pending">Needs setup</SelectItem>
                <SelectItem id="error">Error</SelectItem>
                <SelectItem id="paused">Paused</SelectItem>
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {/* Connections grid */}
      {filteredItems.length === 0 && (searchQuery.trim() || statusFilter !== "all") ? (
        <div className="flex flex-col items-center gap-2 rounded-3xl border border-white/10 bg-white/[0.02] px-6 py-12 text-center">
          <p className="text-sm font-semibold text-foreground">
            No matching storage connections
          </p>
          <p className="text-xs text-muted-foreground">
            Clear your search or status filter to view all connected backends.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onPress={() => {
              setSearchQuery("");
              setStatusFilter("all");
            }}
            className="mt-1 h-8 rounded-full border-white/12 bg-white/4 text-xs"
          >
            Reset filters
          </Button>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {(["r2", "s3", "gdrive", "telegram"] as StorageProviderKind[]).map(
            (kind) => {
              const meta = PROVIDER_META[kind];
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => openAdd(kind)}
                  className="group flex flex-col items-start gap-3 rounded-3xl border border-white/10 bg-white/[0.02] p-5 text-start transition-colors hover:border-primary/40 hover:bg-white/[0.05]"
                >
                  <div className="flex w-full items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="flex size-10 items-center justify-center rounded-2xl bg-primary/12 text-primary">
                        <ProviderIcon provider={kind} className="size-5" />
                      </span>
                      <div>
                        <p className="text-sm font-bold text-foreground">
                          {meta.label}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {meta.quotaNote}
                        </p>
                      </div>
                    </div>
                    <PlusIcon
                      weight="bold"
                      className="size-4 text-muted-foreground transition-transform group-hover:scale-110 group-hover:text-primary"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {meta.description}
                  </p>
                </button>
              );
            }
          )}
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {filteredItems.map((item) => {
            const meta = PROVIDER_META[item.provider];
            const pct = getUsagePercent(item.usedBytes, item.totalBytes);
            const isSyncing = syncingId === item.id;
            const isBusy = busyId === item.id;
            const needsTgAuth =
              item.provider === "telegram" &&
              (item.status === "awaiting_code" ||
                item.status === "awaiting_password");

            const subtitle =
              item.provider === "r2" || item.provider === "s3"
                ? `${item.publicMeta.bucket || "bucket"}${item.publicMeta.region ? ` · ${item.publicMeta.region}` : ""}`
                : item.provider === "gdrive"
                  ? item.publicMeta.accountEmail ||
                    item.publicMeta.folderName ||
                    "Google Drive"
                  : item.publicMeta.targetPeerTitle
                    ? `${item.publicMeta.targetPeerTitle}${item.publicMeta.username ? ` · @${item.publicMeta.username}` : ""}`
                    : item.publicMeta.phoneMasked || "Telegram";

            const routeInfo = routingById.get(item.id);

            return (
              <article
                key={item.id}
                className={cn(
                  "flex flex-col gap-4 rounded-3xl border bg-[#050507] p-5 transition-colors",
                  item.status === "error" || routeInfo?.circuitOpen
                    ? "border-rose-500/35"
                    : routeInfo?.rank === 1
                      ? "border-primary/35"
                      : "border-white/10"
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-white/6 text-primary">
                      <ProviderIcon
                        provider={item.provider}
                        className="size-5"
                      />
                    </span>
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-sm font-bold text-foreground">
                          {item.name}
                        </h2>
                        {routeInfo?.rank ? (
                          <Badge className="bg-primary/14 text-[10px] font-semibold tabular-nums text-primary ring-1 ring-primary/25">
                            #{routeInfo.rank} · {routeInfo.score.toFixed(0)}
                          </Badge>
                        ) : routeInfo?.circuitOpen ? (
                          <Badge variant="destructive" className="text-[10px]">
                            Cooldown
                          </Badge>
                        ) : null}
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {meta.shortLabel} · {subtitle}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <StatusPill status={item.status} enabled={item.isEnabled} />
                    <Switch
                      size="sm"
                      isDisabled={isBusy || needsTgAuth}
                      isSelected={item.isEnabled}
                      onChange={(enabled) => {
                        void handlePatch(item, { isEnabled: enabled });
                      }}
                      aria-label={`Toggle ${item.name}`}
                    />
                  </div>
                </div>

                {item.lastError ? (
                  <p className="rounded-2xl bg-rose-500/10 px-3 py-2 text-xs text-rose-300 ring-1 ring-rose-500/20">
                    {item.lastError}
                  </p>
                ) : null}

                {/* Usage meter */}
                <div className="flex flex-col gap-2 rounded-2xl bg-white/[0.03] p-3.5 ring-1 ring-white/8">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="tabular-nums font-semibold text-foreground">
                      {formatBytes(item.usedBytes)} used
                      {item.totalBytes
                        ? ` of ${formatBytes(item.totalBytes)}`
                        : item.provider === "telegram"
                          ? " · Unlimited total"
                          : ""}
                    </span>
                    <span className="tabular-nums text-muted-foreground">
                      {pct !== null
                        ? `${pct}%`
                        : item.objectCount !== null
                          ? `${item.objectCount.toLocaleString()} items`
                          : "—"}
                    </span>
                  </div>
                  {pct !== null ? (
                    <Progress value={pct} aria-label={`${item.name} usage`}>
                      <ProgressTrack className="h-2 bg-white/10">
                        <ProgressIndicator
                          className={cn(
                            pct > 90
                              ? "bg-rose-400"
                              : pct > 75
                                ? "bg-amber-400"
                                : "bg-primary"
                          )}
                        />
                      </ProgressTrack>
                    </Progress>
                  ) : null}
                  <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[11px] text-muted-foreground">
                    <div>
                      <dt className="inline">Items: </dt>
                      <dd className="inline tabular-nums text-zinc-200">
                        {item.objectCount !== null
                          ? `${item.objectCount.toLocaleString()}${item.publicMeta.metricsTruncated ? "+" : ""}`
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="inline">Latency: </dt>
                      <dd className="inline tabular-nums text-zinc-200">
                        {item.lastLatencyMs !== null
                          ? `${item.lastLatencyMs} ms`
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="inline">Speed: </dt>
                      <dd className="inline tabular-nums text-zinc-200">
                        {formatSpeed(item.avgThroughputBps)}
                      </dd>
                    </div>
                    {routeInfo ? (
                      <div>
                        <dt className="inline">Reliability: </dt>
                        <dd className="inline tabular-nums text-zinc-200">
                          {routeInfo.reliabilityPct}%
                        </dd>
                      </div>
                    ) : null}
                    {routeInfo && routeInfo.inFlightCount > 0 ? (
                      <div className="text-primary">
                        {routeInfo.inFlightCount} uploading
                      </div>
                    ) : null}
                    {item.publicMeta.metricsSource === "cloudflare_api" ? (
                      <div className="text-primary/90">CF API exact</div>
                    ) : null}
                    <div>
                      <dt className="inline">Checked: </dt>
                      <dd className="inline tabular-nums text-zinc-200">
                        {item.lastCheckedAt
                          ? new Date(item.lastCheckedAt).toLocaleTimeString()
                          : "Never"}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {needsTgAuth ? (
                      <Button
                        type="button"
                        size="sm"
                        onPress={() => {
                          setResumeTelegram(item);
                          setConnectProvider("telegram");
                          setConnectOpen(true);
                        }}
                        className="h-8 rounded-full bg-primary px-3.5 text-xs font-semibold text-primary-foreground"
                      >
                        Resume login
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        isDisabled={isSyncing}
                        onPress={() => {
                          void handleSync(item);
                        }}
                        className="h-8 rounded-full border-white/12 bg-white/4 px-3 text-xs font-semibold hover:bg-white/10"
                      >
                        <ArrowClockwiseIcon
                          weight="bold"
                          className={cn(
                            "size-3.5",
                            isSyncing && "animate-spin"
                          )}
                        />
                        Sync
                      </Button>
                    )}

                    {item.provider === "telegram" &&
                    item.status === "connected" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onPress={() => setChannelTarget(item)}
                        className="h-8 rounded-full border-white/12 bg-white/4 px-3 text-xs font-semibold hover:bg-white/10"
                      >
                        <PaperPlaneTiltIcon
                          weight="bold"
                          className="size-3.5 text-primary"
                        />
                        Channel
                      </Button>
                    ) : null}

                    {(item.provider === "s3" || item.provider === "r2") &&
                    item.status === "connected" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onPress={() => setBrowseTarget(item)}
                        className="h-8 rounded-full border-white/12 bg-white/4 px-3 text-xs font-semibold hover:bg-white/10"
                      >
                        <FolderOpenIcon weight="bold" className="size-3.5" />
                        Objects
                      </Button>
                    ) : null}
                  </div>

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${item.name}`}
                    onPress={() => {
                      setLogoutTelegramOnDelete(false);
                      setDeleteTarget(item);
                    }}
                    className="rounded-full text-muted-foreground hover:bg-rose-500/15 hover:text-rose-400"
                  >
                    <TrashIcon weight="bold" className="size-4" />
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Recent encrypted blob transfers */}
      {recentFiles.length > 0 ? (
        <section aria-label="Recent encrypted transfers" className="flex flex-col gap-3 pt-2">
          <Separator className="bg-white/10" />
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">
              Recent encrypted transfers
            </h2>
            <span className="text-xs text-muted-foreground">
              Opaque ciphertext only · auto-deleted on receipt or 60d inactivity
            </span>
          </div>
          <div className="flex flex-col gap-2">
            {recentFiles.slice(0, 12).map((file) => (
              <div
                key={file.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/8 bg-[#050507] px-4 py-2.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span className="font-mono text-[11px] text-foreground">
                    {file.id}
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {formatBytes(file.sizeBytes)}
                  </span>
                  {file.storageProviderName ? (
                    <span className="truncate text-zinc-300">
                      → {file.storageProviderName}
                      {file.routingScore !== null
                        ? ` (${file.routingScore.toFixed(0)})`
                        : ""}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-3">
                  {file.uploadThroughputBps ? (
                    <span className="tabular-nums text-[11px] text-muted-foreground">
                      {formatSpeed(file.uploadThroughputBps)}
                    </span>
                  ) : null}
                  <span className="capitalize text-[11px] text-zinc-300">
                    {file.status === "deleted" && file.deleteReason
                      ? file.deleteReason.replaceAll("_", " ")
                      : file.status}
                  </span>
                  {file.status === "failed" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onPress={async () => {
                        const r = await fetch(
                          `/api/admin/storage/files/${encodeURIComponent(file.id)}/retry`,
                          { method: "POST" }
                        );
                        if (r.ok) {
                          toast.success(`Retrying ${file.id}`);
                          void loadFiles();
                        } else {
                          toast.error("Retry failed.");
                        }
                      }}
                      className="h-6 rounded-full border-white/12 px-2.5 text-[11px]"
                    >
                      Retry
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Credential setup reference */}
      <section aria-label="Setup guide" className="flex flex-col gap-4 pt-2">
        <Separator className="bg-white/10" />
        <h2 className="text-sm font-semibold text-foreground">
          Where to get credentials
        </h2>
        <div className="grid gap-4 text-xs text-muted-foreground sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-1">
            <span className="font-semibold text-foreground">Cloudflare R2</span>
            <p>
              Dashboard → R2 → Manage R2 API Tokens → create Object Read &
              Write token. Copy Account ID, Access Key ID, and Secret. Optional
              Account API token (R2 Read) gives exact bucket byte usage.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <span className="font-semibold text-foreground">S3-Compatible</span>
            <p>
              Create a bucket + IAM/access key pair in AWS, MinIO, Backblaze B2,
              Wasabi, or Spaces. Leave endpoint blank for AWS S3.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <span className="font-semibold text-foreground">Google Drive</span>
            <p>
              Enable Drive API in Google Cloud Console. Use OAuth2 (Client ID,
              Secret, Refresh Token) for personal quota, or Service Account JSON
              for Shared Drives.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <span className="font-semibold text-foreground">Telegram</span>
            <p>
              Open <span className="font-mono text-zinc-200">my.telegram.org</span>{" "}
              → API development tools to copy <span className="font-mono text-zinc-200">api_id</span>{" "}
              and <span className="font-mono text-zinc-200">api_hash</span>, then
              verify by code and pick or create a private storage channel.
            </p>
          </div>
        </div>
      </section>

      {/* Dialogs */}
      <ConnectStorageDialog
        isOpen={connectOpen}
        initialProvider={connectProvider}
        resumeTelegramItem={resumeTelegram}
        onOpenChange={(open) => {
          setConnectOpen(open);
          if (!open) setResumeTelegram(null);
        }}
        onSaved={() => {
          void loadStorage(true);
        }}
      />

      <TelegramChannelDialog
        item={channelTarget}
        onClose={() => setChannelTarget(null)}
        onUpdated={() => {
          void loadStorage(true);
        }}
      />

      <BucketObjectsDialog
        item={browseTarget}
        onClose={() => setBrowseTarget(null)}
      />

      <Dialog
        isOpen={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        className="relay-glass-deep border border-white/14 bg-[#0a0a0c] sm:max-w-[420px]"
      >
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-foreground">
            Remove storage?
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Disconnect{" "}
            <span className="font-semibold text-foreground">
              {deleteTarget?.name}
            </span>{" "}
            from Relay. Existing files in your bucket, Drive, or Telegram
            channel are not deleted.
          </DialogDescription>
        </DialogHeader>
        {deleteTarget?.provider === "telegram" &&
        deleteTarget.status === "connected" ? (
          <div className="flex items-center gap-2.5 text-xs text-zinc-300">
            <Checkbox
              isSelected={logoutTelegramOnDelete}
              onChange={setLogoutTelegramOnDelete}
            >
              Also sign out this Telegram MTProto session
            </Checkbox>
          </div>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onPress={() => setDeleteTarget(null)}
            className="rounded-full"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            isDisabled={busyId === deleteTarget?.id}
            onPress={() => {
              void handleDelete();
            }}
            className="rounded-full"
          >
            Remove
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}

function StatusPill({ status, enabled }: { status: string; enabled: boolean }) {
  if (!enabled && status === "connected") {
    return (
      <Badge variant="secondary" className="bg-white/8 text-[11px] text-zinc-400">
        Paused
      </Badge>
    );
  }
  if (status === "connected") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
        <span className="size-1.5 rounded-full bg-primary" />
        Connected
      </span>
    );
  }
  if (status === "awaiting_code" || status === "awaiting_password") {
    return (
      <Badge className="bg-amber-500/15 text-[11px] text-amber-300 ring-1 ring-amber-500/25">
        {status === "awaiting_password" ? "Needs 2FA" : "Needs code"}
      </Badge>
    );
  }
  if (status === "error") {
    return (
      <Badge variant="destructive" className="text-[11px]">
        Error
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[11px] capitalize">
      {status}
    </Badge>
  );
}
