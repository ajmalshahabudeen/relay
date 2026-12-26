import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { safeJsonBigInt } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const url = new URL(request.url);
  const afterSeqRaw =
    url.searchParams.get("afterSeq") || url.searchParams.get("after") || "0";
  const deviceKey = url.searchParams.get("deviceId")?.trim() || "";
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 100)));

  if (!/^\d+$/.test(afterSeqRaw.trim())) {
    return corsJson(request, { error: "Invalid afterSeq cursor." }, 400);
  }
  const afterSeq = BigInt(afterSeqRaw.trim());

  const memberships = await prisma.conversationMember.findMany({
    where: { userId: session.user.id },
    select: { conversationId: true },
  });
  const convIds = memberships.map((m) => m.conversationId);

  const highWaterRow = await prisma.messageEvent.findFirst({
    where: convIds.length > 0 ? { conversationId: { in: convIds } } : undefined,
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  const highWaterSeq = highWaterRow ? highWaterRow.seq : BigInt(0);

  if (convIds.length === 0) {
    return corsJson(request, {
      events: [],
      nextCursor: afterSeq.toString(),
      highWaterSeq: highWaterSeq.toString(),
      cursorExpired: false,
      hasMore: false,
    });
  }

  // Detect expired cursor when event log retention pruned sequences behind the client's cursor.
  const minRetainedRow = await prisma.messageEvent.findFirst({
    where: { conversationId: { in: convIds } },
    orderBy: { seq: "asc" },
    select: { seq: true },
  });
  const cursorExpired =
    afterSeq > BigInt(0) &&
    minRetainedRow !== null &&
    afterSeq < minRetainedRow.seq - BigInt(1);

  const events = await prisma.messageEvent.findMany({
    where: {
      conversationId: { in: convIds },
      seq: { gt: afterSeq },
    },
    orderBy: { seq: "asc" },
    take: limit,
  });

  const last = events[events.length - 1];
  const nextCursor = last ? last.seq : afterSeq > highWaterSeq ? afterSeq : highWaterSeq > BigInt(0) && cursorExpired ? highWaterSeq : afterSeq;

  // Persist durable per-device sync cursor when deviceId is provided.
  if (deviceKey && last) {
    void prisma.device
      .upsert({
        where: {
          userId_deviceKey: {
            userId: session.user.id,
            deviceKey,
          },
        },
        update: {
          sessionId: session.sessionId,
          lastSyncSeq: last.seq,
          lastSeenAt: new Date(),
        },
        create: {
          id: `dev_${session.user.id.slice(0, 8)}_${deviceKey.slice(0, 24)}`.replace(/[^A-Za-z0-9_-]/g, "_"),
          userId: session.user.id,
          sessionId: session.sessionId,
          deviceKey,
          name: "Relay Device",
          platform: "unknown",
          lastSyncSeq: last.seq,
          lastSeenAt: new Date(),
        },
      })
      .catch(() => {});
  }

  return corsJson(request, {
    events: safeJsonBigInt(
      events.map((e) => {
        let payload: unknown = {};
        try {
          payload = JSON.parse(e.payloadJson);
        } catch {
          payload = {};
        }
        return {
          seq: e.seq.toString(),
          eventId: e.eventId ?? `seq_${e.seq.toString()}`,
          schemaVersion: e.schemaVersion,
          conversationId: e.conversationId,
          messageId: e.messageId,
          actorId: e.actorId,
          type: e.type,
          payload,
          createdAt: e.createdAt.toISOString(),
        };
      })
    ),
    nextCursor: nextCursor.toString(),
    highWaterSeq: highWaterSeq.toString(),
    cursorExpired,
    hasMore: events.length === limit,
  });
}
