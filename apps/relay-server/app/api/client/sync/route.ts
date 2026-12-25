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
  const afterSeqRaw = url.searchParams.get("afterSeq") || "0";
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 100)));
  let afterSeq = BigInt(0);
  try {
    afterSeq = BigInt(afterSeqRaw);
  } catch {
    afterSeq = BigInt(0);
  }

  const memberships = await prisma.conversationMember.findMany({
    where: { userId: session.user.id },
    select: { conversationId: true },
  });
  const convIds = memberships.map((m) => m.conversationId);
  if (convIds.length === 0) {
    return corsJson(request, { events: [], nextCursor: afterSeq.toString(), hasMore: false });
  }

  const events = await prisma.messageEvent.findMany({
    where: {
      conversationId: { in: convIds },
      seq: { gt: afterSeq },
    },
    orderBy: { seq: "asc" },
    take: limit,
  });

  const last = events[events.length - 1];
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
          conversationId: e.conversationId,
          messageId: e.messageId,
          actorId: e.actorId,
          type: e.type,
          payload,
          createdAt: e.createdAt.toISOString(),
        };
      })
    ),
    nextCursor: last ? last.seq.toString() : afterSeq.toString(),
    hasMore: events.length === limit,
  });
}
