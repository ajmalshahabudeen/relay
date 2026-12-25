"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowClockwiseIcon,
  CloudIcon,
  FolderOpenIcon,
  GoogleDriveLogoIcon,
  HardDrivesIcon,
  MagnifyingGlassIcon,
  PaperPlaneTiltIcon,
  PlusIcon,
  StarIcon,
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
  getUsagePercent,
  PROVIDER_META,
  type StorageListResponse,
  type StorageProviderItem,
  type StorageProviderKind,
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
  initialError,
}: {
  initialData: StorageListResponse;
  initialError?: string | null;
}) {
  const rt = useRealtime();
  const [items, setItems] = useState<StorageProviderItem[]>(initialData.items);
  const [summary, setSummary] = useState(initialData.summary);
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
    } catch {
      if (!silent) toast.error("Network error loading storage.");
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (initialError) {
      toast.error(initialError);
    }
  }, [initialError]);

  useEffect(() => {
    return rt.subscribe("storage.changed", () => {
      void loadStorage(true);
    });
  }, [loadStorage, rt]);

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
            Connect unlimited S3, Cloudflare R2, Google Drive, and Telegram
            channel backends for persistent chat media.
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

            return (
              <article
                key={item.id}
                className={cn(
                  "flex flex-col gap-4 rounded-3xl border bg-[#050507] p-5 transition-colors",
                  item.status === "error"
                    ? "border-rose-500/35"
                    : item.isDefault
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
                        {item.isDefault ? (
                          <Badge className="gap-1 bg-primary/18 text-[10px] font-semibold text-primary ring-1 ring-primary/30">
                            <StarIcon weight="fill" className="size-2.5" />
                            Default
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

                    {!item.isDefault && item.status === "connected" ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        isDisabled={isBusy}
                        onPress={() => {
                          void handlePatch(item, { isDefault: true });
                        }}
                        className="h-8 rounded-full px-3 text-xs text-muted-foreground hover:text-foreground"
                      >
                        Set default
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
