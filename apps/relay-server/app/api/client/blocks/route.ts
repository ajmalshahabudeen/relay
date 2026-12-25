import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";

const blockSchema = z.object({
  userId: z.string().min(1).max(128),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const blocks = await prisma.userBlock.findMany({
    where: { blockerId: session.user.id },
    include: {
      blocked: {
        select: { id: true, name: true, username: true, displayUsername: true, image: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  return corsJson(request, {
    blocks: blocks.map((b) => ({
      id: b.id,
      userId: b.blockedId,
      createdAt: b.createdAt.toISOString(),
      user: b.blocked,
    })),
  });
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const body = await request.json().catch(() => null);
  const parsed = blockSchema.safeParse(body);
  if (!parsed.success) {
    return corsJson(request, { error: "Valid userId required." }, 400);
  }
  if (parsed.data.userId === session.user.id) {
    return corsJson(request, { error: "You cannot block yourself." }, 400);
  }

  await prisma.userBlock.upsert({
    where: {
      blockerId_blockedId: {
        blockerId: session.user.id,
        blockedId: parsed.data.userId,
      },
    },
    update: {},
    create: {
      id: `blk_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      blockerId: session.user.id,
      blockedId: parsed.data.userId,
    },
  });

  return corsJson(request, { ok: true, userId: parsed.data.userId }, 201);
}
