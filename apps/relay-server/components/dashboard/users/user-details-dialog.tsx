"use client";

import { useEffect, useState } from "react";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@workspace/ui/components/avatar";
import { Badge } from "@workspace/ui/components/badge";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Separator } from "@workspace/ui/components/separator";
import { Skeleton } from "@workspace/ui/components/skeleton";

type DetailedUser = {
  id: string;
  name: string;
  email: string;
  emailIsSynthetic: boolean;
  emailVerified: boolean;
  image: string | null;
  username: string | null;
  displayUsername: string | null;
  role: "admin" | "user";
  banned: boolean;
  banReason: string | null;
  twoFactorEnabled: boolean;
  passkeyCount: number;
  authProviders: string[];
  activeSessions: {
    id: string;
    ipAddress: string | null;
    userAgent: string | null;
    createdAt: string;
    expiresAt: string;
  }[];
  createdAt: string;
  updatedAt: string;
};

export function UserDetailsDialog({
  userId,
  onClose,
}: {
  userId: string | null;
  onClose: () => void;
}) {
  const [user, setUser] = useState<DetailedUser | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);

  useEffect(() => {
    if (!userId) {
      setUser(null);
      setError(null);
      setPhotoOpen(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
      cache: "no-store",
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as {
          user?: DetailedUser;
          error?: string;
        } | null;
        if (!res.ok || !data?.user) {
          throw new Error(data?.error || "Unable to load user details.");
        }
        if (!cancelled) setUser(data.user);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load user.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  return (
    <Dialog
      isOpen={Boolean(userId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="relay-glass-deep border border-white/14 bg-[#0a0a0c] sm:max-w-[520px]"
    >
      <DialogHeader>
        <div className="flex items-center gap-3.5">
          {user ? (
            <button
              type="button"
              disabled={!user.image}
              onClick={() => {
                if (user.image) setPhotoOpen((v) => !v);
              }}
              aria-label={user.image ? "Toggle full profile photo" : undefined}
              className={user.image ? "cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60" : "rounded-full"}
            >
              <Avatar className="size-12 ring-1 ring-white/15">
                {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
                <AvatarFallback className="bg-white/8 text-sm font-bold text-foreground">
                  {(user.name || user.username || "U")
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((p) => p[0] ?? "")
                    .join("")
                    .toUpperCase()}
                </AvatarFallback>
              </Avatar>
            </button>
          ) : null}
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-lg font-bold text-foreground">
              {user?.name || "User details"}
            </DialogTitle>
            <DialogDescription className="truncate text-xs text-muted-foreground">
              {user?.username ? `@${user.username}` : user?.emailIsSynthetic ? "Username only" : user?.email}
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      {photoOpen && user?.image ? (
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-black/60">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={user.image}
            alt={`${user.name} profile photo`}
            className="max-h-72 w-full object-contain"
          />
        </div>
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-3 py-2">
          <Skeleton className="h-16 rounded-2xl bg-white/6" />
          <Skeleton className="h-24 rounded-2xl bg-white/6" />
        </div>
      ) : error ? (
        <p className="rounded-2xl bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </p>
      ) : user ? (
        <div className="flex flex-col gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={user.role === "admin" ? "default" : "secondary"}>
              {user.role === "admin" ? "Admin" : "User"}
            </Badge>
            <Badge variant={user.banned ? "destructive" : "outline"}>
              {user.banned ? user.banReason || "Banned" : "Active"}
            </Badge>
            {user.emailIsSynthetic ? (
              <Badge variant="outline">Username only</Badge>
            ) : null}
            {user.twoFactorEnabled ? (
              <Badge variant="outline">2FA enabled</Badge>
            ) : null}
          </div>

          <dl className="grid grid-cols-2 gap-3 rounded-2xl bg-white/4 p-4 ring-1 ring-white/8">
            <div className="flex flex-col gap-0.5">
              <dt className="text-[11px] text-muted-foreground">User ID</dt>
              <dd className="truncate font-mono text-foreground">{user.id}</dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-[11px] text-muted-foreground">Username</dt>
              <dd className="text-foreground">
                {user.username ? `@${user.username}` : "—"}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-[11px] text-muted-foreground">Email</dt>
              <dd className="truncate text-foreground">
                {user.emailIsSynthetic ? "None (username-only)" : user.email}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-[11px] text-muted-foreground">Providers</dt>
              <dd className="capitalize text-foreground">
                {user.authProviders.length > 0
                  ? user.authProviders.join(", ")
                  : "—"}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-[11px] text-muted-foreground">Passkeys</dt>
              <dd className="tabular-nums text-foreground">{user.passkeyCount}</dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-[11px] text-muted-foreground">Created</dt>
              <dd className="text-foreground">
                {new Date(user.createdAt).toLocaleString()}
              </dd>
            </div>
          </dl>

          <Separator className="bg-white/10" />

          <div className="flex flex-col gap-2">
            <span className="font-semibold text-foreground">
              Active sessions ({user.activeSessions.length})
            </span>
            {user.activeSessions.length === 0 ? (
              <p className="text-muted-foreground">No active sessions.</p>
            ) : (
              <div className="flex max-h-40 flex-col gap-2 overflow-y-auto pe-1">
                {user.activeSessions.map((sess) => (
                  <div
                    key={sess.id}
                    className="flex flex-col gap-0.5 rounded-2xl bg-white/4 px-3 py-2 ring-1 ring-white/8"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-foreground">
                        {sess.ipAddress || "Unknown IP"}
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        Exp {new Date(sess.expiresAt).toLocaleDateString()}
                      </span>
                    </div>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {sess.userAgent || "Unknown client"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
