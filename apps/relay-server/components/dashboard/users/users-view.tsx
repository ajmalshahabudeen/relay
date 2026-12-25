"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createColumnHelper,
  useTable,
  type ColumnVisibilityState,
  type RowSelectionState,
  type SortingState,
} from "@tanstack/react-table";
import {
  ArrowClockwiseIcon,
  ArrowsDownUpIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckCircleIcon,
  ColumnsIcon,
  DotsThreeIcon,
  EyeIcon,
  KeyIcon,
  MagnifyingGlassIcon,
  ProhibitIcon,
  ShieldCheckIcon,
  TrashIcon,
  UserIcon,
  UserPlusIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@workspace/ui/components/avatar";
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
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Separator } from "@workspace/ui/components/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { cn } from "@workspace/ui/lib/utils";
import type { AdminUserRecord } from "@/lib/user-types";
import { useRealtime } from "../realtime-provider";
import { CreateUserDialog } from "./create-user-dialog";
import { UserDetailsDialog } from "./user-details-dialog";
import {
  usersTableFeatures,
  type UsersTableFeatures,
} from "./users-table-features";

const columnHelper = createColumnHelper<UsersTableFeatures, AdminUserRecord>();

function getInitials(user: AdminUserRecord): string {
  const source = (user.name || user.username || user.email || "U").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function UsersView({
  initialUsers,
  currentAdminId,
}: {
  initialUsers: AdminUserRecord[];
  currentAdminId: string;
}) {
  const rt = useRealtime();
  const [users, setUsers] = useState<AdminUserRecord[]>(initialUsers);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "admin" | "user">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "banned">(
    "all"
  );
  const [identityFilter, setIdentityFilter] = useState<
    "all" | "email" | "username_only"
  >("all");

  const [sorting, setSorting] = useState<SortingState>([
    { id: "createdAt", desc: true },
  ]);
  const [columnVisibility, setColumnVisibility] =
    useState<ColumnVisibilityState>({});
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 10 });

  const [createOpen, setCreateOpen] = useState(false);
  const [detailsUserId, setDetailsUserId] = useState<string | null>(null);
  const [previewAvatarUser, setPreviewAvatarUser] = useState<AdminUserRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUserRecord | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchUsers = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const response = await fetch("/api/admin/users", { cache: "no-store" });
      if (!response.ok) {
        if (!silent) toast.error("Failed to refresh users.");
        return;
      }
      const payload = (await response.json()) as { users: AdminUserRecord[] };
      setUsers(payload.users || []);
      setLastSyncedAt(new Date().toISOString());
    } catch {
      if (!silent) toast.error("Network error loading users.");
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, []);

  // Realtime sync on Postgres NOTIFY / Redis Pub/Sub events.
  useEffect(() => {
    const unsubUsers = rt.subscribe("users.changed", () => {
      void fetchUsers(true);
    });
    const unsubSessions = rt.subscribe("sessions.changed", () => {
      void fetchUsers(true);
    });
    return () => {
      unsubUsers();
      unsubSessions();
    };
  }, [fetchUsers, rt]);

  const handlePatchUser = useCallback(
    async (
      target: AdminUserRecord,
      patch: { role?: "admin" | "user"; banned?: boolean; banReason?: string | null },
      successMsg: string
    ) => {
      setBusyId(target.id);
      try {
        const response = await fetch(
          `/api/admin/users/${encodeURIComponent(target.id)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
          }
        );
        const payload = (await response.json().catch(() => null)) as {
          user?: AdminUserRecord;
          error?: string;
        } | null;
        if (!response.ok || !payload?.user) {
          toast.error(payload?.error || "Update failed.");
          return;
        }
        setUsers((prev) =>
          prev.map((u) => (u.id === target.id ? payload.user! : u))
        );
        toast.success(successMsg);
      } catch {
        toast.error("Network error updating user.");
      } finally {
        setBusyId(null);
      }
    },
    []
  );

  const handleDeleteUser = useCallback(async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      const response = await fetch(
        `/api/admin/users/${encodeURIComponent(deleteTarget.id)}`,
        { method: "DELETE" }
      );
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!response.ok) {
        toast.error(payload?.error || "Failed to delete user.");
        return;
      }
      setUsers((prev) => prev.filter((u) => u.id !== deleteTarget.id));
      toast.success(`Deleted ${deleteTarget.name}.`);
      setDeleteTarget(null);
    } catch {
      toast.error("Network error deleting user.");
    } finally {
      setBusyId(null);
    }
  }, [deleteTarget]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== "all" && u.role !== roleFilter) return false;
      if (statusFilter === "active" && u.banned) return false;
      if (statusFilter === "banned" && !u.banned) return false;
      if (identityFilter === "username_only" && !u.emailIsSynthetic) return false;
      if (identityFilter === "email" && u.emailIsSynthetic) return false;
      if (q) {
        const hay = [
          u.name,
          u.username ?? "",
          u.displayUsername ?? "",
          u.emailIsSynthetic ? "" : u.email,
          u.id,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [identityFilter, roleFilter, searchQuery, statusFilter, users]);

  const summary = useMemo(
    () => ({
      total: users.length,
      admins: users.filter((u) => u.role === "admin").length,
      normal: users.filter((u) => u.role === "user").length,
      usernameOnly: users.filter((u) => u.emailIsSynthetic).length,
      banned: users.filter((u) => u.banned).length,
    }),
    [users]
  );

  const columns = useMemo(
    () =>
      columnHelper.columns([
        columnHelper.display({
          id: "select",
          header: () => <Checkbox slot="selection" aria-label="Select all users" />,
          cell: () => <Checkbox slot="selection" aria-label="Select user row" />,
          enableSorting: false,
          enableHiding: false,
        }),
        columnHelper.accessor("name", {
          id: "identity",
          header: "User",
          cell: ({ row }) => {
            const u = row.original;
            return (
              <div className="flex min-w-[200px] items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    if (u.image) setPreviewAvatarUser(u);
                    else setDetailsUserId(u.id);
                  }}
                  aria-label={u.image ? `View ${u.name}'s profile photo` : `View ${u.name}'s details`}
                  className={cn(
                    "shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                    u.image && "cursor-pointer transition-transform hover:scale-105"
                  )}
                >
                  <Avatar size="sm">
                    {u.image ? <AvatarImage src={u.image} alt={u.name} /> : null}
                    <AvatarFallback className="bg-white/8 text-[10px] font-bold text-foreground">
                      {getInitials(u)}
                    </AvatarFallback>
                  </Avatar>
                </button>
                <div className="flex min-w-0 flex-col">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {u.name}
                    </span>
                    {u.id === currentAdminId ? (
                      <span className="text-[10px] font-semibold text-primary">
                        You
                      </span>
                    ) : null}
                  </div>
                  <span className="truncate text-xs text-muted-foreground">
                    {u.emailIsSynthetic
                      ? u.username
                        ? `@${u.username} · username only`
                        : "Username only"
                      : u.username
                        ? `${u.email} · @${u.username}`
                        : u.email}
                  </span>
                </div>
              </div>
            );
          },
          enableHiding: false,
        }),
        columnHelper.accessor("role", {
          id: "role",
          header: "Role",
          cell: ({ row }) => {
            const isAdmin = row.original.role === "admin";
            return (
              <Badge
                variant={isAdmin ? "default" : "secondary"}
                className={cn(
                  "gap-1 font-semibold",
                  isAdmin
                    ? "bg-primary/18 text-primary ring-1 ring-primary/30"
                    : "bg-white/8 text-zinc-300"
                )}
              >
                {isAdmin ? (
                  <ShieldCheckIcon weight="fill" className="size-3" />
                ) : (
                  <UserIcon weight="bold" className="size-3" />
                )}
                {isAdmin ? "Admin" : "User"}
              </Badge>
            );
          },
        }),
        columnHelper.accessor((row) => (row.banned ? "banned" : "active"), {
          id: "status",
          header: "Status",
          cell: ({ row }) => {
            const u = row.original;
            if (u.banned) {
              return (
                <div className="flex flex-col gap-0.5">
                  <Badge variant="destructive" className="w-fit font-semibold">
                    {u.banReason?.toLowerCase().includes("pending")
                      ? "Pending"
                      : "Banned"}
                  </Badge>
                </div>
              );
            }
            return (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <span className="size-1.5 rounded-full bg-primary" />
                Active
              </span>
            );
          },
        }),
        columnHelper.display({
          id: "auth",
          header: "Sign-in",
          cell: ({ row }) => {
            const u = row.original;
            const labels: string[] = [];
            if (u.emailIsSynthetic && u.username) {
              labels.push("Username");
            } else if (u.authProviders.includes("credential")) {
              labels.push("Password");
              if (u.username) labels.push("Username");
            }
            if (u.authProviders.includes("google")) labels.push("Google");
            if (u.passkeyCount > 0) labels.push("Passkey");
            if (labels.length === 0) labels.push("None");
            return (
              <div className="flex flex-wrap items-center gap-1">
                {labels.map((label) => (
                  <span
                    key={label}
                    className="rounded-full bg-white/6 px-2 py-0.5 text-[11px] text-zinc-300"
                  >
                    {label}
                  </span>
                ))}
              </div>
            );
          },
        }),
        columnHelper.accessor("activeSessionCount", {
          id: "sessions",
          header: "Sessions",
          cell: ({ row }) => (
            <span className="tabular-nums text-xs text-zinc-300">
              {row.original.activeSessionCount}
            </span>
          ),
        }),
        columnHelper.accessor((row) => (row.twoFactorEnabled ? 1 : 0), {
          id: "twoFactor",
          header: "2FA",
          cell: ({ row }) =>
            row.original.twoFactorEnabled ? (
              <KeyIcon
                weight="fill"
                className="size-4 text-primary"
                aria-label="Two-factor enabled"
              />
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            ),
        }),
        columnHelper.accessor("createdAt", {
          id: "createdAt",
          header: "Joined",
          cell: ({ row }) => (
            <span className="tabular-nums text-xs text-muted-foreground">
              {new Date(row.original.createdAt).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </span>
          ),
        }),
        columnHelper.display({
          id: "actions",
          header: () => <span className="sr-only">Actions</span>,
          enableSorting: false,
          enableHiding: false,
          cell: ({ row }) => {
            const u = row.original;
            const isSelf = u.id === currentAdminId;
            const busy = busyId === u.id;
            return (
              <div className="flex justify-end">
                <DropdownMenuTrigger>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    isDisabled={busy}
                    aria-label={`Actions for ${u.name}`}
                    className="rounded-full text-muted-foreground hover:bg-white/10 hover:text-foreground"
                  >
                    <DotsThreeIcon weight="bold" className="size-4" />
                  </Button>
                  <DropdownMenu
                    placement="bottom end"
                    className="relay-glass-deep w-48 border border-white/14"
                  >
                    <DropdownMenuLabel>{u.name}</DropdownMenuLabel>
                    <DropdownMenuItem onAction={() => setDetailsUserId(u.id)}>
                      <EyeIcon weight="bold" />
                      View details
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {u.role === "admin" ? (
                      <DropdownMenuItem
                        isDisabled={isSelf}
                        onAction={() => {
                          void handlePatchUser(
                            u,
                            { role: "user" },
                            `${u.name} changed to User.`
                          );
                        }}
                      >
                        <UserIcon weight="bold" />
                        Set as User
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem
                        onAction={() => {
                          void handlePatchUser(
                            u,
                            { role: "admin" },
                            `${u.name} promoted to Admin.`
                          );
                        }}
                      >
                        <ShieldCheckIcon weight="bold" />
                        Promote to Admin
                      </DropdownMenuItem>
                    )}

                    {u.banned ? (
                      <DropdownMenuItem
                        onAction={() => {
                          void handlePatchUser(
                            u,
                            { banned: false, banReason: null },
                            `${u.name} approved and unbanned.`
                          );
                        }}
                      >
                        <CheckCircleIcon weight="bold" />
                        Approve / Unban
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem
                        isDisabled={isSelf}
                        onAction={() => {
                          void handlePatchUser(
                            u,
                            { banned: true, banReason: "Suspended by administrator" },
                            `${u.name} suspended.`
                          );
                        }}
                      >
                        <ProhibitIcon weight="bold" />
                        Suspend user
                      </DropdownMenuItem>
                    )}

                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      isDisabled={isSelf}
                      onAction={() => setDeleteTarget(u)}
                    >
                      <TrashIcon weight="bold" />
                      Delete user
                    </DropdownMenuItem>
                  </DropdownMenu>
                </DropdownMenuTrigger>
              </div>
            );
          },
        }),
      ]),
    [busyId, currentAdminId, handlePatchUser]
  );

  const table = useTable({
    features: usersTableFeatures,
    data: filteredUsers,
    columns,
    getRowId: (row) => row.id,
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    onPaginationChange: setPagination,
    state: {
      sorting,
      columnVisibility,
      rowSelection,
      pagination,
    },
  });

  const selectedCount = table.getFilteredSelectedRowModel().rows.length;
  const totalFiltered = table.getFilteredRowModel().rows.length;
  const pageCount = Math.max(1, table.getPageCount());

  const activeSort = sorting[0];
  const sortDescriptor = activeSort
    ? {
        column: activeSort.id,
        direction: activeSort.desc
          ? ("descending" as const)
          : ("ascending" as const),
      }
    : undefined;

  return (
    <div className="flex flex-col gap-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-balance text-3xl font-extrabold tracking-[-0.04em] text-foreground sm:text-4xl">
            Users
          </h1>
          <p className="text-sm text-muted-foreground">
            Registered admins and client accounts, including username-only logins.
            {lastSyncedAt ? (
              <span className="ms-2 text-xs text-muted-foreground/80">
                Synced {new Date(lastSyncedAt).toLocaleTimeString()}
              </span>
            ) : null}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            isDisabled={refreshing}
            onPress={() => {
              void fetchUsers(false);
            }}
            className="h-9 rounded-full border-white/12 bg-white/4 px-3.5 text-xs font-semibold text-foreground hover:bg-white/10"
          >
            <ArrowsClockwiseIfSpinning spinning={refreshing} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            onPress={() => setCreateOpen(true)}
            className="h-9 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
          >
            <UserPlusIcon weight="bold" className="size-4" />
            Add user
          </Button>
        </div>
      </div>

      {/* Flat hairline summary */}
      <section aria-label="User counts" className="flex flex-col gap-4">
        <Separator className="bg-white/10" />
        <dl className="grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5">
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Total</dt>
            <dd className="text-2xl font-bold tabular-nums text-foreground">
              {summary.total}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Admins</dt>
            <dd className="text-2xl font-bold tabular-nums text-primary">
              {summary.admins}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Normal users</dt>
            <dd className="text-2xl font-bold tabular-nums text-foreground">
              {summary.normal}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Username only</dt>
            <dd className="text-2xl font-bold tabular-nums text-foreground">
              {summary.usernameOnly}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Pending / banned</dt>
            <dd
              className={cn(
                "text-2xl font-bold tabular-nums",
                summary.banned > 0 ? "text-rose-400" : "text-foreground"
              )}
            >
              {summary.banned}
            </dd>
          </div>
        </dl>
        <Separator className="bg-white/10" />
      </section>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <MagnifyingGlassIcon
            weight="bold"
            className="pointer-events-none absolute top-1/2 start-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            placeholder="Search name, @username, email, or ID…"
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setPagination((p) => ({ ...p, pageIndex: 0 }));
            }}
            className="h-9 border-white/12 bg-white/4 ps-9"
          />
        </div>

        <Select
          selectedKey={roleFilter}
          onSelectionChange={(key) => {
            if (key === "all" || key === "admin" || key === "user") {
              setRoleFilter(key);
              setPagination((p) => ({ ...p, pageIndex: 0 }));
            }
          }}
          className="w-[128px]"
        >
          <SelectTrigger className="h-9 border-white/12 bg-white/4 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="relay-glass-deep border border-white/14">
            <SelectItem id="all">All roles</SelectItem>
            <SelectItem id="admin">Admins</SelectItem>
            <SelectItem id="user">Users</SelectItem>
          </SelectContent>
        </Select>

        <Select
          selectedKey={statusFilter}
          onSelectionChange={(key) => {
            if (key === "all" || key === "active" || key === "banned") {
              setStatusFilter(key);
              setPagination((p) => ({ ...p, pageIndex: 0 }));
            }
          }}
          className="w-[138px]"
        >
          <SelectTrigger className="h-9 border-white/12 bg-white/4 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="relay-glass-deep border border-white/14">
            <SelectItem id="all">All statuses</SelectItem>
            <SelectItem id="active">Active</SelectItem>
            <SelectItem id="banned">Pending / banned</SelectItem>
          </SelectContent>
        </Select>

        <Select
          selectedKey={identityFilter}
          onSelectionChange={(key) => {
            if (
              key === "all" ||
              key === "email" ||
              key === "username_only"
            ) {
              setIdentityFilter(key);
              setPagination((p) => ({ ...p, pageIndex: 0 }));
            }
          }}
          className="w-[148px]"
        >
          <SelectTrigger className="h-9 border-white/12 bg-white/4 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="relay-glass-deep border border-white/14">
            <SelectItem id="all">All accounts</SelectItem>
            <SelectItem id="email">With email</SelectItem>
            <SelectItem id="username_only">Username only</SelectItem>
          </SelectContent>
        </Select>

        <div className="ms-auto">
          <DropdownMenuTrigger>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 rounded-full border-white/12 bg-white/4 px-3.5 text-xs font-semibold text-foreground hover:bg-white/10"
            >
              <ColumnsIcon weight="bold" className="size-3.5" />
              Columns
            </Button>
            <DropdownMenu
              placement="bottom end"
              className="relay-glass-deep w-44 border border-white/14"
            >
              <DropdownMenuLabel>Toggle columns</DropdownMenuLabel>
              <DropdownMenuGroup
                selectionMode="multiple"
                selectedKeys={
                  new Set(
                    table
                      .getVisibleFlatColumns()
                      .filter((column) => column.getCanHide())
                      .map((column) => column.id)
                  )
                }
                onSelectionChange={(keys) => {
                  table.setColumnVisibility(
                    Object.fromEntries(
                      table
                        .getAllFlatColumns()
                        .map((c) => [
                          c.id,
                          !c.getCanHide() || keys === "all" || keys.has(c.id),
                        ])
                    )
                  );
                }}
              >
                {table
                  .getAllColumns()
                  .filter((column) => column.getCanHide())
                  .map((column) => (
                    <DropdownMenuItem
                      key={column.id}
                      id={column.id}
                      className="capitalize"
                    >
                      {column.id === "twoFactor"
                        ? "2FA"
                        : column.id === "createdAt"
                          ? "Joined"
                          : column.id}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuGroup>
            </DropdownMenu>
          </DropdownMenuTrigger>
        </div>
      </div>

      {/* Aria Data Table */}
      <div className="overflow-hidden rounded-3xl border border-white/10 bg-[#050507]">
        <Table
          aria-label="Registered Relay users"
          selectionMode="multiple"
          selectedKeys={table.getSelectedRowModel().rows.map((row) => row.id)}
          onSelectionChange={(selection) => {
            if (selection === "all") {
              table.toggleAllRowsSelected();
            } else {
              table.setRowSelection(
                Object.fromEntries([...selection].map((key) => [String(key), true]))
              );
            }
          }}
          sortDescriptor={sortDescriptor}
          onSortChange={(descriptor) => {
            table.setSorting([
              {
                id: String(descriptor.column),
                desc: descriptor.direction === "descending",
              },
            ]);
          }}
        >
          <TableHeader className="border-b border-white/10 bg-white/[0.02]">
            {table.getFlatHeaders().map((header) => {
              const sortable = header.column.getCanSort();
              return (
                <TableHead
                  key={header.id}
                  id={header.id}
                  isRowHeader={header.id === "identity"}
                  allowsSorting={sortable}
                  className={cn(
                    "h-11 px-4 text-xs font-semibold text-muted-foreground",
                    sortable && "cursor-pointer select-none hover:text-foreground"
                  )}
                >
                  {header.isPlaceholder ? null : (
                    <span className="inline-flex items-center gap-1.5">
                      <table.FlexRender header={header} />
                      {sortable ? (
                        <ArrowsDownUpIcon
                          weight="bold"
                          className="size-3 opacity-50"
                        />
                      ) : null}
                    </span>
                  )}
                </TableHead>
              );
            })}
          </TableHeader>

          <TableBody
            renderEmptyState={() => (
              <div className="flex flex-col items-center gap-1 py-12 text-center">
                <p className="text-sm font-medium text-foreground">
                  No matching users
                </p>
                <p className="text-xs text-muted-foreground">
                  Adjust your filters or add a new account.
                </p>
              </div>
            )}
          >
            {table.getRowModel().rows.map((row) => (
              <TableRow
                key={row.id}
                id={row.id}
                className="border-white/8 transition-colors hover:bg-white/[0.03] data-selected:bg-primary/[0.06]"
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id} className="px-4 py-3">
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Pagination & Selection Footer */}
      <div className="flex flex-wrap items-center justify-between gap-4 text-xs text-muted-foreground">
        <div className="tabular-nums">
          {selectedCount} of {totalFiltered} row(s) selected
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <span>Rows per page</span>
            <Select
              selectedKey={String(pagination.pageSize)}
              onSelectionChange={(key) => {
                const size = Number(key);
                if (Number.isFinite(size) && size > 0) {
                  table.setPageSize(size);
                }
              }}
              className="w-[74px]"
            >
              <SelectTrigger size="sm" className="border-white/12 bg-white/4 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent placement="top" className="relay-glass-deep border border-white/14">
                {[10, 20, 50].map((size) => (
                  <SelectItem key={size} id={String(size)}>
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <span className="tabular-nums text-foreground">
            Page {pagination.pageIndex + 1} of {pageCount}
          </span>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              isDisabled={!table.getCanPreviousPage()}
              onPress={() => table.previousPage()}
              aria-label="Previous page"
              className="rounded-full border-white/12 bg-white/4 hover:bg-white/10"
            >
              <CaretLeftIcon weight="bold" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              isDisabled={!table.getCanNextPage()}
              onPress={() => table.nextPage()}
              aria-label="Next page"
              className="rounded-full border-white/12 bg-white/4 hover:bg-white/10"
            >
              <CaretRightIcon weight="bold" />
            </Button>
          </div>
        </div>
      </div>

      {/* Create User Modal */}
      <CreateUserDialog
        isOpen={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(user) => {
          setUsers((prev) =>
            prev.some((u) => u.id === user.id) ? prev : [user, ...prev]
          );
        }}
      />

      {/* User Details Modal */}
      <UserDetailsDialog
        userId={detailsUserId}
        onClose={() => setDetailsUserId(null)}
      />

      {/* Profile Photo Preview Modal */}
      <Dialog
        isOpen={Boolean(previewAvatarUser)}
        onOpenChange={(open) => {
          if (!open) setPreviewAvatarUser(null);
        }}
        className="relay-glass-deep border border-white/14 bg-[#0a0a0c] sm:max-w-[440px]"
      >
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-foreground">
            {previewAvatarUser?.name}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {previewAvatarUser?.username
              ? `@${previewAvatarUser.username}`
              : previewAvatarUser?.emailIsSynthetic
                ? "Username only"
                : previewAvatarUser?.email}
          </DialogDescription>
        </DialogHeader>
        {previewAvatarUser?.image ? (
          <div className="overflow-hidden rounded-2xl border border-white/10 bg-black/60">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewAvatarUser.image}
              alt={`${previewAvatarUser.name} profile photo`}
              className="max-h-[420px] w-full object-contain"
            />
          </div>
        ) : null}
      </Dialog>

      {/* Delete Confirmation Modal */}
      <Dialog
        isOpen={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        className="relay-glass-deep border border-white/14 bg-[#0a0a0c] sm:max-w-[400px]"
      >
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-foreground">
            Delete user?
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            This permanently deletes{" "}
            <span className="font-semibold text-foreground">
              {deleteTarget?.name}
            </span>{" "}
            and all active sessions. This cannot be undone.
          </DialogDescription>
        </DialogHeader>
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
              void handleDeleteUser();
            }}
            className="rounded-full"
          >
            Delete user
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}

function ArrowsClockwiseIfSpinning({ spinning }: { spinning: boolean }) {
  return (
    <ArrowClockwiseIcon
      weight="bold"
      className={cn("size-3.5", spinning && "animate-spin")}
    />
  );
}
