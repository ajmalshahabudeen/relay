import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";

const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  age: z.number().int().min(13).max(120).nullable().optional(),
  bio: z.string().trim().max(240).nullable().optional(),
  image: z.string().trim().max(2048).nullable().optional(),
  privacyLastSeen: z.enum(["everyone", "contacts", "nobody"]).optional(),
  privacyReadReceipts: z.boolean().optional(),
  privacyTyping: z.boolean().optional(),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  return corsJson(request, { user: session.user, sessionId: session.sessionId });
}

export async function PATCH(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return corsJson(request, { error: "Invalid JSON body." }, 400);
  }

  const parsed = updateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return corsJson(
      request,
      { error: parsed.error.issues[0]?.message || "Invalid profile update." },
      400
    );
  }

  const updated = await prisma.user.update({
    where: { id: session.user.id },
    data: {
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.age !== undefined ? { age: parsed.data.age } : {}),
      ...(parsed.data.bio !== undefined ? { bio: parsed.data.bio } : {}),
      ...(parsed.data.image !== undefined ? { image: parsed.data.image } : {}),
      ...(parsed.data.privacyLastSeen !== undefined
        ? { privacyLastSeen: parsed.data.privacyLastSeen }
        : {}),
      ...(parsed.data.privacyReadReceipts !== undefined
        ? { privacyReadReceipts: parsed.data.privacyReadReceipts }
        : {}),
      ...(parsed.data.privacyTyping !== undefined
        ? { privacyTyping: parsed.data.privacyTyping }
        : {}),
    },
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

  return corsJson(request, {
    user: {
      ...updated,
      role: updated.role === "admin" ? "admin" : "user",
      banned: Boolean(updated.banned),
      lastSeenAt: updated.lastSeenAt ? updated.lastSeenAt.toISOString() : null,
      createdAt: updated.createdAt.toISOString(),
    },
  });
}
