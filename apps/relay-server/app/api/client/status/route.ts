import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { serializeUserSummary } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

const createStatusSchema = z.object({
  kind: z.enum(["text", "image"]).default("text"),
  text: z.string().trim().min(1).max(700),
  bgColor: z.string().trim().max(24).default("#0E0F13"),
  audience: z.enum(["contacts", "selected", "except"]).default("contacts"),
  hoursToLive: z.number().int().min(1).max(168).default(24),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const now = new Date();
  const rows = await prisma.statusUpdate.findMany({
    where: { expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      author: {
        select: {
          id: true,
          name: true,
          username: true,
          displayUsername: true,
          image: true,
          lastSeenAt: true,
          privacyLastSeen: true,
          role: true,
          banned: true,
        },
      },
    },
  });

  return corsJson(request, {
    statuses: rows.map((s) => ({
      id: s.id,
      authorId: s.authorId,
      author: serializeUserSummary(s.author),
      kind: s.kind,
      text: s.text,
      bgColor: s.bgColor,
      audience: s.audience,
      expiresAt: s.expiresAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const parsed = createStatusSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return corsJson(
      request,
      { error: parsed.error.issues[0]?.message || "Invalid status update." },
      400
    );
  }

  const id = `sts_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const expiresAt = new Date(Date.now() + parsed.data.hoursToLive * 3600 * 1000);
  const created = await prisma.statusUpdate.create({
    data: {
      id,
      authorId: session.user.id,
      kind: parsed.data.kind,
      text: parsed.data.text,
      bgColor: parsed.data.bgColor,
      audience: parsed.data.audience,
      expiresAt,
    },
  });

  return corsJson(
    request,
    {
      status: {
        id: created.id,
        authorId: created.authorId,
        kind: created.kind,
        text: created.text,
        bgColor: created.bgColor,
        audience: created.audience,
        expiresAt: created.expiresAt.toISOString(),
        createdAt: created.createdAt.toISOString(),
      },
    },
    201
  );
}
