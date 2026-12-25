import { headers } from "next/headers";
import { auth } from "@workspace/auth/auth";
import { prisma } from "@workspace/db";
import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import {
  createUserSchema,
  isSyntheticUsernameEmail,
  SYNTHETIC_EMAIL_SUFFIX,
  type AdminUserRecord,
} from "@/lib/user-types";

function mapUserRow(row: {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  username: string | null;
  displayUsername: string | null;
  image: string | null;
  role: string | null;
  banned: boolean | null;
  banReason: string | null;
  banExpires: Date | null;
  twoFactorEnabled: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  accounts: { providerId: string }[];
  _count: { sessions: number; passkeys: number };
}): AdminUserRecord {
  const emailIsSynthetic = isSyntheticUsernameEmail(row.email);
  const providers = [...new Set(row.accounts.map((a) => a.providerId))];
  if (row.username && providers.includes("credential")) {
    // Keep explicit marker when username sign-in is available alongside password credentials.
    providers.push("username");
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailIsSynthetic,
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
}

export async function GET() {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  try {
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
            sessions: {
              where: { expiresAt: { gt: now } },
            },
          },
        },
      },
    });

    const users = rows.map(mapUserRow);
    const summary = {
      total: users.length,
      admins: users.filter((u) => u.role === "admin").length,
      users: users.filter((u) => u.role === "user").length,
      usernameOnly: users.filter((u) => u.emailIsSynthetic && Boolean(u.username)).length,
      banned: users.filter((u) => u.banned).length,
    };

    return noStoreJson({ users, summary });
  } catch (err) {
    console.error("[api/admin/users] Failed listing users:", err);
    return noStoreJson({ error: "Unable to load users." }, 500);
  }
}

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return noStoreJson({ error: "Invalid JSON request body." }, 400);
  }

  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return noStoreJson(
      { error: firstIssue?.message || "Invalid user payload." },
      400
    );
  }

  const input = parsed.data;
  const normalizedUsername = input.username?.trim().toLowerCase() || null;
  const email =
    input.authMode === "email"
      ? (input.email ?? "").trim().toLowerCase()
      : `${normalizedUsername}${SYNTHETIC_EMAIL_SUFFIX}`;

  try {
    if (normalizedUsername) {
      const existingUsername = await prisma.user.findUnique({
        where: { username: normalizedUsername },
        select: { id: true },
      });
      if (existingUsername) {
        return noStoreJson({ error: "That username is already taken." }, 409);
      }
    }

    const existingEmail = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existingEmail) {
      return noStoreJson({ error: "An account with that email already exists." }, 409);
    }

    const reqHeaders = await headers();
    const created = await auth.api.createUser({
      headers: reqHeaders,
      body: {
        email,
        password: input.password,
        name: input.name,
        role: input.role,
        data: {
          ...(normalizedUsername
            ? {
                username: normalizedUsername,
                displayUsername: input.username?.trim() || normalizedUsername,
              }
            : {}),
          emailVerified:
            input.authMode === "email" ? Boolean(input.emailVerified) : false,
        },
      },
    });

    if (!created?.user?.id) {
      return noStoreJson({ error: "User creation did not return a user ID." }, 500);
    }

    // Best-effort instant broadcast (Postgres LISTEN/NOTIFY trigger also emits this).
    void callInternalApi("/internal/events/publish", {
      method: "POST",
      body: JSON.stringify({
        type: "users.changed",
        data: { op: "INSERT", id: created.user.id, role: input.role },
      }),
    });

    const row = await prisma.user.findUnique({
      where: { id: created.user.id },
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

    return noStoreJson({ user: row ? mapUserRow(row) : created.user }, 201);
  } catch (err) {
    console.error("[api/admin/users] Failed creating user:", err);
    const msg =
      err instanceof Error ? err.message : "Unable to create user.";
    return noStoreJson({ error: msg }, 400);
  }
}
