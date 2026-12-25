import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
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
  const hidePreview = url.searchParams.get("hidePreview") === "1";
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 40)));

  let afterSeq = BigInt(0);
  try {
    afterSeq = BigInt(afterSeqRaw);
  } catch {
    afterSeq = BigInt(0);
  }

  const now = new Date();
  const [memberships, blocks] = await Promise.all([
    prisma.conversationMember.findMany({
      where: {
        userId: session.user.id,
        OR: [{ mutedUntil: null }, { mutedUntil: { lte: now } }],
      },
      include: {
        conversation: {
          select: { id: true, kind: true, title: true },
        },
      },
    }),
    prisma.userBlock.findMany({
      where: {
        OR: [{ blockerId: session.user.id }, { blockedId: session.user.id }],
      },
      select: { blockerId: true, blockedId: true },
    }),
  ]);

  const blockedIds = new Set<string>();
  for (const b of blocks) {
    blockedIds.add(b.blockerId === session.user.id ? b.blockedId : b.blockerId);
  }

  const convMap = new Map(
    memberships
      .filter((m) => m.conversation.kind !== "self")
      .map((m) => [m.conversationId, m.conversation])
  );
  const convIds = [...convMap.keys()];
  if (convIds.length === 0) {
    return corsJson(request, { notifications: [], nextCursor: afterSeq.toString() });
  }

  const events = await prisma.messageEvent.findMany({
    where: {
      conversationId: { in: convIds },
      type: "message.created",
      seq: { gt: afterSeq },
      actorId: { not: session.user.id },
    },
    orderBy: { seq: "asc" },
    take: limit,
  });

  const actorIds = [...new Set(events.map((e) => e.actorId).filter((id): id is string => Boolean(id)))];
  const actors = actorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, name: true },
      })
    : [];
  const actorNameMap = new Map(actors.map((a) => [a.id, a.name]));

  const notifications = events
    .filter((e) => !e.actorId || !blockedIds.has(e.actorId))
    .map((e) => {
      let msg: { kind?: string; body?: string; id?: string } = {};
      try {
        msg = JSON.parse(e.payloadJson) as typeof msg;
      } catch {
        msg = {};
      }
      const conv = convMap.get(e.conversationId);
      const actorName = (e.actorId && actorNameMap.get(e.actorId)) || "Relay";
      const title = hidePreview
        ? "Relay"
        : conv?.kind === "group" && conv.title
          ? `${actorName} · ${conv.title}`
          : actorName;
      const body = hidePreview
        ? "New message"
        : msg.kind && msg.kind !== "text"
          ? `New ${msg.kind}`
          : (msg.body || "New message").slice(0, 180);

      return {
        seq: e.seq.toString(),
        notificationId: msg.id || e.messageId || `seq_${e.seq.toString()}`,
        kind: "message",
        conversationId: e.conversationId,
        messageId: msg.id || e.messageId,
        title,
        body,
        url: `relay://chat/${e.conversationId}`,
        createdAt: e.createdAt.toISOString(),
      };
    });

  const last = events[events.length - 1];
  return corsJson(request, {
    notifications,
    nextCursor: last ? last.seq.toString() : afterSeq.toString(),
  });
}
