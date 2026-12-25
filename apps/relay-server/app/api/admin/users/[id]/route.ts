import { prisma } from "@workspace/db";
import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import { isSyntheticUsernameEmail, updateUserSchema } from "@/lib/user-types";

export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/admin/users/[id]">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const { id } = await ctx.params;
  const row = await prisma.user.findUnique({
    where: { id },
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
        select: { providerId: true, createdAt: true },
      },
      sessions: {
        where: { expiresAt: { gt: new Date() } },
        orderBy: { createdAt: "desc" },
        select: { id: true, ipAddress: true, userAgent: true, expiresAt: true, createdAt: true },
      },
      _count: {
        select: { passkeys: true },
      },
    },
  });

  if (!row) {
    return noStoreJson({ error: "User not found." }, 404);
  }

  return noStoreJson({
    user: {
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
      passkeyCount: row._count.passkeys,
      authProviders: [...new Set(row.accounts.map((a) => a.providerId))],
      activeSessions: row.sessions.map((s) => ({
        id: s.id,
        ipAddress: s.ipAddress,
        userAgent: s.userAgent,
        createdAt: s.createdAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
      })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    },
  });
}

export async function PATCH(
  request: Request,
  ctx: RouteContext<"/api/admin/users/[id]">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const { id } = await ctx.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return noStoreJson({ error: "Invalid JSON request body." }, 400);
  }

  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) {
    return noStoreJson(
      { error: parsed.error.issues[0]?.message || "Invalid update payload." },
      400
    );
  }

  const input = parsed.data;
  const target = await prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, banned: true },
  });
  if (!target) {
    return noStoreJson({ error: "User not found." }, 404);
  }

  if (id === session.user.id) {
    if (input.role === "user") {
      return noStoreJson({ error: "You cannot demote your own admin account." }, 400);
    }
    if (input.banned === true) {
      return noStoreJson({ error: "You cannot ban your own account." }, 400);
    }
  }

  const removingActiveAdmin =
    target.role === "admin" &&
    !target.banned &&
    (input.role === "user" || input.banned === true);
  if (removingActiveAdmin) {
    const remainingAdmins = await prisma.user.count({
      where: {
        id: { not: id },
        role: "admin",
        OR: [{ banned: false }, { banned: null }],
      },
    });
    if (remainingAdmins === 0) {
      return noStoreJson(
        { error: "At least one active administrator account is required." },
        400
      );
    }
  }

  const data: {
    role?: string;
    banned?: boolean;
    banReason?: string | null;
    emailVerified?: boolean;
    name?: string;
  } = {};

  if (input.role !== undefined) data.role = input.role;
  if (input.name !== undefined) data.name = input.name;
  if (input.emailVerified !== undefined) data.emailVerified = input.emailVerified;
  if (input.banned !== undefined) {
    data.banned = input.banned;
    data.banReason = input.banned ? input.banReason ?? "Suspended by administrator" : null;
  } else if (input.banReason !== undefined) {
    data.banReason = input.banReason;
  }

  const updated = await prisma.user.update({
    where: { id },
    data,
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
      accounts: { select: { providerId: true } },
      _count: {
        select: {
          passkeys: true,
          sessions: { where: { expiresAt: { gt: new Date() } } },
        },
      },
    },
  });

  if (input.banned === true) {
    await prisma.session.deleteMany({ where: { userId: id } });
  }

  void callInternalApi("/internal/events/publish", {
    method: "POST",
    body: JSON.stringify({
      type: "users.changed",
      data: { op: "UPDATE", id, role: updated.role, banned: Boolean(updated.banned) },
    }),
  });

  return noStoreJson({
    user: {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      emailIsSynthetic: isSyntheticUsernameEmail(updated.email),
      emailVerified: updated.emailVerified,
      username: updated.username,
      displayUsername: updated.displayUsername,
      image: updated.image,
      role: updated.role === "admin" ? "admin" : "user",
      banned: Boolean(updated.banned),
      banReason: updated.banReason,
      banExpires: updated.banExpires ? updated.banExpires.toISOString() : null,
      twoFactorEnabled: Boolean(updated.twoFactorEnabled),
      activeSessionCount: updated._count.sessions,
      passkeyCount: updated._count.passkeys,
      authProviders: [...new Set(updated.accounts.map((a) => a.providerId))],
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    },
  });
}

export async function DELETE(
  _request: Request,
  ctx: RouteContext<"/api/admin/users/[id]">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const { id } = await ctx.params;
  if (id === session.user.id) {
    return noStoreJson({ error: "You cannot delete your own account." }, 400);
  }

  const target = await prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, banned: true },
  });
  if (!target) {
    return noStoreJson({ error: "User not found." }, 404);
  }

  if (target.role === "admin" && !target.banned) {
    const remainingAdmins = await prisma.user.count({
      where: {
        id: { not: id },
        role: "admin",
        OR: [{ banned: false }, { banned: null }],
      },
    });
    if (remainingAdmins === 0) {
      return noStoreJson(
        { error: "Cannot delete the last active administrator account." },
        400
      );
    }
  }

  await prisma.user.delete({ where: { id } });

  void callInternalApi(`/internal/avatars/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

  void callInternalApi("/internal/events/publish", {
    method: "POST",
    body: JSON.stringify({
      type: "users.changed",
      data: { op: "DELETE", id },
    }),
  });

  return noStoreJson({ ok: true, id });
}
