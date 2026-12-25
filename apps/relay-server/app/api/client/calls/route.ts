import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { serializeUserSummary } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

const logCallSchema = z.object({
  id: z.string().min(4).max(128).optional(),
  conversationId: z.string().max(128).nullable().optional(),
  calleeId: z.string().min(1).max(128),
  kind: z.enum(["voice", "video"]).default("voice"),
  status: z
    .enum(["ringing", "answered", "missed", "declined", "busy", "timeout"])
    .default("missed"),
  durationSec: z.number().int().min(0).max(86400).default(0),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const rows = await prisma.callRecord.findMany({
    where: {
      OR: [{ callerId: session.user.id }, { calleeId: session.user.id }],
    },
    orderBy: { startedAt: "desc" },
    take: 100,
    include: {
      caller: {
        select: {
          id: true,
          name: true,
          username: true,
          displayUsername: true,
          image: true,
          privacyLastSeen: true,
          lastSeenAt: true,
          role: true,
          banned: true,
        },
      },
      callee: {
        select: {
          id: true,
          name: true,
          username: true,
          displayUsername: true,
          image: true,
          privacyLastSeen: true,
          lastSeenAt: true,
          role: true,
          banned: true,
        },
      },
    },
  });

  return corsJson(request, {
    calls: rows.map((r) => ({
      id: r.id,
      conversationId: r.conversationId,
      callerId: r.callerId,
      calleeId: r.calleeId,
      direction: r.callerId === session.user.id ? "outgoing" : "incoming",
      peer: serializeUserSummary(
        r.callerId === session.user.id ? r.callee : r.caller
      ),
      kind: r.kind,
      status: r.status,
      durationSec: r.durationSec,
      startedAt: r.startedAt.toISOString(),
      endedAt: r.endedAt ? r.endedAt.toISOString() : null,
    })),
  });
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const parsed = logCallSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return corsJson(request, { error: "Invalid call payload." }, 400);
  }

  const id = parsed.data.id || `cal_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const endedAt = parsed.data.status === "ringing" ? null : new Date();
  const row = await prisma.callRecord.upsert({
    where: { id },
    update: {
      status: parsed.data.status,
      durationSec: parsed.data.durationSec,
      endedAt,
    },
    create: {
      id,
      conversationId: parsed.data.conversationId || null,
      callerId: session.user.id,
      calleeId: parsed.data.calleeId,
      kind: parsed.data.kind,
      status: parsed.data.status,
      durationSec: parsed.data.durationSec,
      endedAt,
    },
  });

  return corsJson(request, {
    ok: true,
    call: {
      id: row.id,
      status: row.status,
      durationSec: row.durationSec,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    },
  });
}
