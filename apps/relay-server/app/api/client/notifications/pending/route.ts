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
  const deviceKey = url.searchParams.get("deviceKey")?.trim() || "";
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 40)));

  let afterSeq = BigInt(0);
  if (/^\d+$/.test(afterSeqRaw.trim())) {
    afterSeq = BigInt(afterSeqRaw.trim());
  }

  const now = new Date();
  const [memberships, blocks, pushDevices, recentCalls] = await Promise.all([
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
    prisma.pushDevice.findMany({
      where: {
        userId: session.user.id,
        isActive: true,
        ...(deviceKey ? { deviceKey } : {}),
      },
      select: { hidePreview: true, sessionId: true },
    }),
    prisma.callRecord.findMany({
      where: {
        calleeId: session.user.id,
        status: { in: ["ringing", "missed"] },
        startedAt: { gt: new Date(Date.now() - 24 * 3600 * 1000) },
      },
      orderBy: { startedAt: "desc" },
      take: 20,
      include: {
        caller: { select: { id: true, name: true } },
      },
    }),
  ]);

  // Enforce server-side PushDevice.hidePreview (defaulting to true — privacy first!).
  const matchingDevice =
    pushDevices.find((d) => d.sessionId === session.sessionId) ?? pushDevices[0];
  const hidePreview =
    matchingDevice !== undefined
      ? matchingDevice.hidePreview
      : url.searchParams.get("hidePreview") !== "0";

  const blockedIds = new Set<string>();
  for (const b of blocks) {
    blockedIds.add(b.blockerId === session.user.id ? b.blockedId : b.blockerId);
  }

  const convMap = new Map(
    memberships
      .filter((m) => m.conversation.kind !== "self")
      .map((m) => [m.conversationId, { ...m.conversation, lastReadSeq: m.lastReadSeq }])
  );
  const convIds = [...convMap.keys()];

  const events = convIds.length
    ? await prisma.messageEvent.findMany({
        where: {
          conversationId: { in: convIds },
          type: "message.created",
          seq: { gt: afterSeq },
          actorId: { not: session.user.id },
        },
        orderBy: { seq: "asc" },
        take: limit,
      })
    : [];

  const actorIds = [
    ...new Set(events.map((e) => e.actorId).filter((id): id is string => Boolean(id))),
  ];
  const actors = actorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, name: true },
      })
    : [];
  const actorNameMap = new Map(actors.map((a) => [a.id, a.name]));

  const messageNotifications = events
    .filter((e) => {
      if (e.actorId && blockedIds.has(e.actorId)) return false;
      const conv = convMap.get(e.conversationId);
      if (!conv) return false;
      // Filter out messages already read on this or another device.
      let msgSeq = e.seq;
      try {
        const parsed = JSON.parse(e.payloadJson) as { seq?: string };
        if (parsed.seq && /^\d+$/.test(parsed.seq)) {
          msgSeq = BigInt(parsed.seq);
        }
      } catch {
        // Fallback to event seq.
      }
      return msgSeq > conv.lastReadSeq;
    })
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
        kind: "message" as const,
        conversationId: e.conversationId,
        messageId: msg.id || e.messageId,
        title,
        body,
        url: `relay://chat/${e.conversationId}`,
        createdAt: e.createdAt.toISOString(),
      };
    });

  const callNotifications = recentCalls
    .filter((c) => !blockedIds.has(c.callerId))
    .map((c) => {
      const isRinging =
        c.status === "ringing" && (!c.ringExpiresAt || c.ringExpiresAt > now);
      return {
        seq: "0",
        notificationId: `call_${c.id}`,
        kind: "call" as const,
        callId: c.id,
        callStatus: isRinging ? "ringing" : "missed",
        conversationId: c.conversationId,
        title: hidePreview ? "Relay" : c.caller.name || "Relay",
        body: isRinging
          ? hidePreview
            ? "Incoming call"
            : `Incoming ${c.kind} call`
          : hidePreview
            ? "Missed call"
            : `Missed ${c.kind} call`,
        url: `relay://call/${c.id}`,
        expiresAt: c.ringExpiresAt ? c.ringExpiresAt.toISOString() : null,
        createdAt: c.startedAt.toISOString(),
      };
    });

  const last = events[events.length - 1];
  return corsJson(request, {
    notifications: [...callNotifications, ...messageNotifications],
    nextCursor: last ? last.seq.toString() : afterSeq.toString(),
    hidePreview,
  });
}
