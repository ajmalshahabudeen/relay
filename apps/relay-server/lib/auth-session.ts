import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { auth } from "@workspace/auth/auth";
import { prisma } from "@workspace/db";

export type AdminSessionUser = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  role: string;
  banned: boolean;
  twoFactorEnabled: boolean;
  createdAt: string;
};

export type AdminSession = {
  sessionId: string;
  expiresAt: string;
  user: AdminSessionUser;
};

export type RegistrationStatus = {
  isFirstRun: boolean;
  googleOAuthEnabled: boolean;
  setupTokenRequired: boolean;
  dbUnavailable?: boolean;
};

export function isGoogleOAuthEnabled(): boolean {
  return (
    Boolean(process.env.GOOGLE_CLIENT_ID?.trim()) &&
    Boolean(process.env.GOOGLE_CLIENT_SECRET?.trim())
  );
}

export function isSetupTokenRequired(): boolean {
  return Boolean(process.env.ADMIN_SETUP_TOKEN?.trim());
}

export async function getServerSession() {
  await connection();
  const reqHeaders = await headers();
  return auth.api.getSession({ headers: reqHeaders });
}

export async function getAdminSession(): Promise<AdminSession | null> {
  const session = await getServerSession();
  if (!session?.user || !session.session) {
    return null;
  }

  const dbUser = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      name: true,
      email: true,
      emailVerified: true,
      image: true,
      role: true,
      banned: true,
      twoFactorEnabled: true,
      createdAt: true,
    },
  });

  if (!dbUser || dbUser.banned || dbUser.role !== "admin") {
    return null;
  }

  return {
    sessionId: session.session.id,
    expiresAt:
      session.session.expiresAt instanceof Date
        ? session.session.expiresAt.toISOString()
        : String(session.session.expiresAt),
    user: {
      id: dbUser.id,
      name: dbUser.name,
      email: dbUser.email,
      emailVerified: dbUser.emailVerified,
      image: dbUser.image,
      role: dbUser.role,
      banned: Boolean(dbUser.banned),
      twoFactorEnabled: Boolean(dbUser.twoFactorEnabled),
      createdAt: dbUser.createdAt.toISOString(),
    },
  };
}

export async function requireAdminSession(): Promise<AdminSession> {
  const session = await getServerSession();
  if (!session?.user || !session.session) {
    redirect("/login");
  }

  const dbUser = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      name: true,
      email: true,
      emailVerified: true,
      image: true,
      role: true,
      banned: true,
      twoFactorEnabled: true,
      createdAt: true,
    },
  });

  if (!dbUser) {
    redirect("/login");
  }

  if (dbUser.banned) {
    redirect("/login?error=pending_approval");
  }

  if (dbUser.role !== "admin") {
    redirect("/login?error=admin_required");
  }

  return {
    sessionId: session.session.id,
    expiresAt:
      session.session.expiresAt instanceof Date
        ? session.session.expiresAt.toISOString()
        : String(session.session.expiresAt),
    user: {
      id: dbUser.id,
      name: dbUser.name,
      email: dbUser.email,
      emailVerified: dbUser.emailVerified,
      image: dbUser.image,
      role: dbUser.role,
      banned: Boolean(dbUser.banned),
      twoFactorEnabled: Boolean(dbUser.twoFactorEnabled),
      createdAt: dbUser.createdAt.toISOString(),
    },
  };
}

export async function getRegistrationStatus(): Promise<RegistrationStatus> {
  await connection();
  const googleOAuthEnabled = isGoogleOAuthEnabled();
  const setupTokenRequired = isSetupTokenRequired();

  try {
    const count = await prisma.user.count();
    return {
      isFirstRun: count === 0,
      googleOAuthEnabled,
      setupTokenRequired,
    };
  } catch (err) {
    console.error("[auth-session] Failed to check user count:", err);
    return {
      isFirstRun: false,
      googleOAuthEnabled,
      setupTokenRequired,
      dbUnavailable: true,
    };
  }
}
