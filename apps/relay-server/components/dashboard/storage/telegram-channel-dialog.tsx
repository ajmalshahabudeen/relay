"use client";

import { useEffect, useState } from "react";
import { CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Spinner } from "@workspace/ui/components/spinner";
import type {
  StorageProviderItem,
  TelegramDialogOption,
} from "@/lib/storage-types";

export function TelegramChannelDialog({
  item,
  onClose,
  onUpdated,
}: {
  item: StorageProviderItem | null;
  onClose: () => void;
  onUpdated: (item: StorageProviderItem) => void;
}) {
  const [dialogs, setDialogs] = useState<TelegramDialogOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newTitle, setNewTitle] = useState("Relay Storage");
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!item) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSearch("");
    fetch(
      `/api/admin/storage/telegram/${encodeURIComponent(item.id)}/dialogs`,
      { cache: "no-store" }
    )
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as {
          dialogs?: TelegramDialogOption[];
          error?: string;
        } | null;
        if (!res.ok || !data?.dialogs) {
          throw new Error(data?.error || "Unable to list Telegram chats.");
        }
        if (!cancelled) setDialogs(data.dialogs);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed loading chats.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item]);

  const handleCreate = async () => {
    if (!item || !newTitle.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/admin/storage/telegram/${encodeURIComponent(item.id)}/channels`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: newTitle.trim(),
            about: "Relay Server persistent chat & media storage",
            setAsTarget: true,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem | null;
        channel?: TelegramDialogOption;
        error?: string;
      } | null;
      if (!res.ok) {
        setError(data?.error || "Failed creating channel.");
        return;
      }
      if (data?.item) onUpdated(data.item);
      toast.success(`Created "${data?.channel?.title || newTitle}".`);
      onClose();
    } catch {
      setError("Network error creating channel.");
    } finally {
      setBusy(false);
    }
  };

  const handleSelect = async (dialog: TelegramDialogOption) => {
    if (!item) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/admin/storage/telegram/${encodeURIComponent(item.id)}/target`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            peerId: Number(dialog.peerId),
            title: dialog.title,
            kind: dialog.kind,
            username: dialog.username,
            accessHash: dialog.accessHash,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        item?: StorageProviderItem;
        error?: string;
      } | null;
      if (!res.ok || !data?.item) {
        setError(data?.error || "Failed selecting channel.");
        return;
      }
      onUpdated(data.item);
      toast.success(`Target switched to "${dialog.title}".`);
      onClose();
    } catch {
      setError("Network error selecting channel.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      isOpen={Boolean(item)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="relay-glass-deep border border-white/14 bg-[#0a0a0c] sm:max-w-[480px]"
    >
      <DialogHeader>
        <DialogTitle className="text-lg font-bold text-foreground">
          Storage channel
        </DialogTitle>
        <DialogDescription className="text-xs text-muted-foreground">
          Choose which Telegram channel or chat stores uploaded chat media for{" "}
          <span className="text-foreground">{item?.name}</span>.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-2 rounded-2xl bg-white/4 p-3.5 ring-1 ring-white/8">
        <Label htmlFor="tg-manage-new-ch" className="text-xs font-semibold text-foreground">
          Create new private channel
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id="tg-manage-new-ch"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Relay Vault"
            className="border-white/12 bg-[#0a0a0c]"
          />
          <Button
            type="button"
            size="sm"
            isDisabled={busy}
            onPress={() => {
              void handleCreate();
            }}
            className="h-9 shrink-0 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground"
          >
            {busy ? <Spinner className="size-3.5" /> : <PlusIcon weight="bold" className="size-3.5" />}
            Create
          </Button>
        </div>
      </div>

      {error ? (
        <p className="rounded-2xl bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <span className="text-xs font-semibold text-zinc-300">
          Existing chats & channels
        </span>
        {loading ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-10 rounded-2xl bg-white/6" />
            <Skeleton className="h-10 rounded-2xl bg-white/6" />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {dialogs.length > 6 ? (
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter chats and channels…"
                aria-label="Filter Telegram chats and channels"
                className="h-8 border-white/12 bg-[#0a0a0c] text-xs"
              />
            ) : null}
            <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto pe-1">
              {dialogs
                .filter((d) => {
                  const q = search.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    d.title.toLowerCase().includes(q) ||
                    (d.username || "").toLowerCase().includes(q) ||
                    d.kind.toLowerCase().includes(q)
                  );
                })
                .map((d) => {
                  const selected =
                    item?.publicMeta.targetPeerId === d.peerId;
                  return (
                    <button
                      key={d.peerId}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void handleSelect(d);
                      }}
                      className="flex items-center justify-between gap-2 rounded-2xl border border-white/8 bg-white/[0.03] px-3 py-2.5 text-start text-xs transition-colors hover:border-primary/40 hover:bg-white/[0.06]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {selected ? (
                          <CheckIcon weight="bold" className="size-3.5 shrink-0 text-primary" />
                        ) : null}
                        <span className="truncate font-medium text-foreground">
                          {d.title}
                        </span>
                      </div>
                      <span className="shrink-0 capitalize text-[11px] text-muted-foreground">
                        {d.kind}
                      </span>
                    </button>
                  );
                })}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
