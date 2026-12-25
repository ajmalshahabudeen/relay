import { headers } from "next/headers";
import { connection } from "next/server";
import { auth } from "@workspace/auth/auth";
import { prisma } from "@workspace/db";

export type ClientSessionUser = {
  id: string;
  name: string;
  email: string;
  username: string | null;
  displayUsername: string | null;
  image: string | null;
  role: string;
  banned: boolean;
  age: number | null;
  bio: string | null;
  lastSeenAt: string | null;
  privacyLastSeen: string;
  privacyReadReceipts: boolean;
  privacyTyping: boolean;
  createdAt: string;
};

export type ClientSession = {
  sessionId: string;
  expiresAt: string;
  user: ClientSessionUser;
};

function serializeClientUser(dbUser: {
  id: string;
  name: string;
  email: string;
  username: string | null;
  displayUsername: string | null;
  image: string | null;
  role: string | null;
  banned: boolean | null;
  age: number | null;
  bio: string | null;
  lastSeenAt: Date | null;
  privacyLastSeen: string;
  privacyReadReceipts: boolean;
  privacyTyping: boolean;
  createdAt: Date;
}): ClientSessionUser {
  return {
    id: dbUser.id,
    name: dbUser.name,
    email: dbUser.email,
    username: dbUser.username,
    displayUsername: dbUser.displayUsername,
    image: dbUser.image,
    role: dbUser.role === "admin" ? "admin" : "user",
    banned: Boolean(dbUser.banned),
    age: dbUser.age,
    bio: dbUser.bio,
    lastSeenAt: dbUser.lastSeenAt ? dbUser.lastSeenAt.toISOString() : null,
    privacyLastSeen: dbUser.privacyLastSeen,
    privacyReadReceipts: dbUser.privacyReadReceipts,
    privacyTyping: dbUser.privacyTyping,
    createdAt: dbUser.createdAt.toISOString(),
  };
}

export async function getClientSession(
  request?: Request
): Promise<ClientSession | null> {
  await connection();
  const reqHeaders = request ? new Headers(request.headers) : new Headers(await headers());

  let session = await auth.api.getSession({ headers: reqHeaders }).catch(() => null);

  // Support Authorization: Bearer <session-token> from native mobile SecureStore.
  if (!session?.user) {
    const authHeader = reqHeaders.get("authorization")?.trim() ?? "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (bearer) {
      const dbSession = await prisma.session.findUnique({
        where: { token: bearer },
        include: { user: true },
      });
      if (dbSession && dbSession.expiresAt > new Date() && !dbSession.user.banned) {
        return {
          sessionId: dbSession.id,
          expiresAt: dbSession.expiresAt.toISOString(),
          user: serializeClientUser(dbSession.user),
        };
      }
      return null;
    }
    return null;
  }

  const dbUser = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      name: true,
      email: true,
      username: true,
      displayUsername: true,
      image: true,
      role: true,
      banned: true,
      age: true,
      bio: true,
      lastSeenAt: true,
      privacyLastSeen: true,
      privacyReadReceipts: true,
      privacyTyping: true,
      createdAt: true,
    },
  });

  if (!dbUser || dbUser.banned) {
    return null;
  }

  // Best-effort update of lastSeenAt without blocking hot reads.
  void prisma.user
    .update({
      where: { id: dbUser.id },
      data: { lastSeenAt: new Date() },
    })
    .catch(() => {});

  return {
    sessionId: session.session.id,
    expiresAt:
      session.session.expiresAt instanceof Date
        ? session.session.expiresAt.toISOString()
        : String(session.session.expiresAt),
    user: serializeClientUser(dbUser),
  };
}
