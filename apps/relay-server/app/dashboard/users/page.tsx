import { Suspense } from "react";
import type { Metadata } from "next";
import { prisma } from "@workspace/db";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { UsersView } from "@/components/dashboard/users/users-view";
import { requireAdminSession } from "@/lib/auth-session";
import { isSyntheticUsernameEmail, type AdminUserRecord } from "@/lib/user-types";

export const metadata: Metadata = {
  title: "Users",
  description: "Manage Relay admins and client users.",
};

async function UsersContent() {
  const session = await requireAdminSession();
  const now = new Date();

  const rows = await prisma.user.findMany({
    orderBy: [{ createdAt: "desc" }],
    select: {
      id: true,
      name: true,
      email: true,
      emailVerified: true,
      username: true,
      displayUsername: true,
      image: true,
      role: true,
      banned: true,
      banReason: true,
      banExpires: true,
      twoFactorEnabled: true,
      createdAt: true,
      updatedAt: true,
      accounts: {
        select: { providerId: true },
      },
      _count: {
        select: {
          passkeys: true,
          sessions: { where: { expiresAt: { gt: now } } },
        },
      },
    },
  });

  const initialUsers: AdminUserRecord[] = rows.map((row) => {
    const providers = [...new Set(row.accounts.map((a) => a.providerId))];
    if (row.username && providers.includes("credential")) {
      providers.push("username");
    }
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      emailIsSynthetic: isSyntheticUsernameEmail(row.email),
      emailVerified: row.emailVerified,
      username: row.username,
      displayUsername: row.displayUsername,
      image: row.image,
      role: row.role === "admin" ? "admin" : "user",
      banned: Boolean(row.banned),
      banReason: row.banReason,
      banExpires: row.banExpires ? row.banExpires.toISOString() : null,
      twoFactorEnabled: Boolean(row.twoFactorEnabled),
      activeSessionCount: row._count.sessions,
      passkeyCount: row._count.passkeys,
      authProviders: providers,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });

  return (
    <UsersView initialUsers={initialUsers} currentAdminId={session.user.id} />
  );
}

export default function UsersPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-6">
          <Skeleton className="h-10 w-48 rounded-2xl bg-white/8" />
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-14 rounded-2xl bg-white/6" />
            ))}
          </div>
          <Skeleton className="h-96 rounded-3xl bg-white/6" />
        </div>
      }
    >
      <UsersContent />
    </Suspense>
  );
}
