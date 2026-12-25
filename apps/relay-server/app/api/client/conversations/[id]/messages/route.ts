import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import {
  assertConversationMember,
  getConversationMemberIds,
  publishToUsers,
  safeJsonBigInt,
} from "@/lib/client-realtime";
import { callInternalApi } from "@/lib/internal-api";
import { corsJson, corsPreflight } from "@/lib/cors";

const sendMessageSchema = z.object({
  id: z.string().trim().min(4).max(128).optional(),
  kind: z
    .enum([
      "text",
      "image",
      "video",
      "audio",
      "voice",
      "document",
      "contact",
      "sticker",
      "gif",
      "poll",
      "system",
    ])
    .default("text"),
  body: z.string().max(8000).default(""),
  replyToId: z.string().max(128).nullable().optional(),
  forwardedFromId: z.string().max(128).nullable().optional(),
  attachmentJson: z.string().max(16000).nullable().optional(),
  pollJson: z.string().max(8000).nullable().optional(),
  viewOnce: z.boolean().optional(),
});

function serializeMessage(m: {
  id: string;
  seq: bigint;
  conversationId: string;
  senderId: string;
  kind: string;
  body: string;
  replyToId: string | null;
  forwardedFromId: string | null;
  attachmentJson: string | null;
  pollJson: string | null;
  viewOnce: boolean;
  pinned: boolean;
  expiresAt: Date | null;
  editedAt: Date | null;
  deletedForEveryoneAt: Date | null;
  createdAt: Date;
  reactions?: { userId: string; emoji: string }[];
  receipts?: { userId: string; deliveredAt: Date | null; readAt: Date | null }[];
}) {
  return {
    id: m.id,
    seq: m.seq.toString(),
    conversationId: m.conversationId,
    senderId: m.senderId,
    kind: m.kind,
    body: m.deletedForEveryoneAt ? "" : m.body,
    replyToId: m.replyToId,
    forwardedFromId: m.forwardedFromId,
    attachmentJson: m.deletedForEveryoneAt ? null : m.attachmentJson,
    pollJson: m.deletedForEveryoneAt ? null : m.pollJson,
    viewOnce: m.viewOnce,
    pinned: m.pinned,
    expiresAt: m.expiresAt ? m.expiresAt.toISOString() : null,
    editedAt: m.editedAt ? m.editedAt.toISOString() : null,
    deletedForEveryoneAt: m.deletedForEveryoneAt
      ? m.deletedForEveryoneAt.toISOString()
      : null,
    createdAt: m.createdAt.toISOString(),
    reactions: m.reactions ?? [],
    receipts: (m.receipts ?? []).map((r) => ({
      userId: r.userId,
      deliveredAt: r.deliveredAt ? r.deliveredAt.toISOString() : null,
      readAt: r.readAt ? r.readAt.toISOString() : null,
    })),
  };
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/client/conversations/[id]/messages">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id } = await ctx.params;
  const member = await assertConversationMember(id, session.user.id);
  if (!member) {
    return corsJson(request, { error: "Not a member of this conversation." }, 403);
  }

  const url = new URL(request.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50)));
  const beforeSeqRaw = url.searchParams.get("beforeSeq");
  const afterSeqRaw = url.searchParams.get("afterSeq");

  const where: {
    conversationId: string;
    seq?: { lt?: bigint; gt?: bigint };
    OR?: ({ expiresAt: null } | { expiresAt: { gt: Date } })[];
  } = {
    conversationId: id,
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
  };
  if (beforeSeqRaw) {
    where.seq = { lt: BigInt(beforeSeqRaw) };
  } else if (afterSeqRaw) {
    where.seq = { gt: BigInt(afterSeqRaw) };
  }

  const rows = await prisma.message.findMany({
    where,
    orderBy: { seq: afterSeqRaw ? "asc" : "desc" },
    take: limit,
    include: {
      reactions: { select: { userId: true, emoji: true } },
      receipts: { select: { userId: true, deliveredAt: true, readAt: true } },
    },
  });

  const ordered = afterSeqRaw ? rows : [...rows].reverse();
  return corsJson(request, {
    messages: safeJsonBigInt(ordered.map(serializeMessage)),
    hasMore: rows.length === limit,
  });
}

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/client/conversations/[id]/messages">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id: conversationId } = await ctx.params;
  const member = await assertConversationMember(conversationId, session.user.id);
  if (!member) {
    return corsJson(request, { error: "Not a member of this conversation." }, 403);
  }

  // Enforce group send permissions.
  if (member.conversation.kind === "group" && member.role !== "admin") {
    try {
      const perms = member.conversation.permissionsJson
        ? (JSON.parse(member.conversation.permissionsJson) as {
            onlyAdminsSend?: boolean;
          })
        : {};
      if (perms.onlyAdminsSend) {
        return corsJson(request, { error: "Only admins can send messages here." }, 403);
      }
    } catch {
      // Ignore malformed permissions JSON.
    }
  }

  const body = await request.json().catch(() => null);
  const parsed = sendMessageSchema.safeParse(body);
  if (!parsed.success) {
    return corsJson(
      request,
      { error: parsed.error.issues[0]?.message || "Invalid message payload." },
      400
    );
  }

  const input = parsed.data;
  const messageId =
    input.id || `msg_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

  // Idempotent deduplication by client-generated message ID.
  const existing = await prisma.message.findUnique({
    where: { id: messageId },
    include: {
      reactions: { select: { userId: true, emoji: true } },
      receipts: { select: { userId: true, deliveredAt: true, readAt: true } },
    },
  });
  if (existing) {
    return corsJson(request, {
      message: safeJsonBigInt(serializeMessage(existing)),
      deduplicated: true,
    });
  }

  // Block check for direct conversations.
  if (member.conversation.kind === "direct") {
    const memberIds = await getConversationMemberIds(conversationId);
    const peerId = memberIds.find((uid) => uid !== session.user.id);
    if (peerId) {
      const block = await prisma.userBlock.findFirst({
        where: {
          OR: [
            { blockerId: session.user.id, blockedId: peerId },
            { blockerId: peerId, blockedId: session.user.id },
          ],
        },
      });
      if (block) {
        return corsJson(request, { error: "Message blocked between users." }, 403);
      }
    }
  }

  const disappearingSec = member.conversation.disappearingSeconds;
  const expiresAt =
    disappearingSec && disappearingSec > 0
      ? new Date(Date.now() + disappearingSec * 1000)
      : null;

  const created = await prisma.$transaction(async (tx) => {
    const msg = await tx.message.create({
      data: {
        id: messageId,
        conversationId,
        senderId: session.user.id,
        kind: input.kind,
        body: input.body,
        replyToId: input.replyToId || null,
        forwardedFromId: input.forwardedFromId || null,
        attachmentJson: input.attachmentJson || null,
        pollJson: input.pollJson || null,
        viewOnce: Boolean(input.viewOnce),
        expiresAt,
      },
      include: {
        reactions: { select: { userId: true, emoji: true } },
        receipts: { select: { userId: true, deliveredAt: true, readAt: true } },
      },
    });

    await tx.conversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });

    await tx.conversationMember.update({
      where: {
        conversationId_userId: { conversationId, userId: session.user.id },
      },
      data: { lastReadSeq: msg.seq },
    });

    const event = await tx.messageEvent.create({
      data: {
        conversationId,
        messageId: msg.id,
        actorId: session.user.id,
        type: "message.created",
        payloadJson: JSON.stringify(safeJsonBigInt(serializeMessage(msg))),
      },
    });

    return { msg, eventSeq: event.seq.toString() };
  });

  const serialized = safeJsonBigInt(serializeMessage(created.msg));
  const memberIds = await getConversationMemberIds(conversationId);
  await publishToUsers(memberIds, "chat.message", {
    eventSeq: created.eventSeq,
    conversationId,
    message: serialized,
  });

  // Trigger background push notifications for other conversation members (zero Firebase required).
  const recipients = memberIds.filter((uid) => uid !== session.user.id);
  if (recipients.length > 0 && member.conversation.kind !== "self") {
    const senderTitle =
      member.conversation.kind === "group" && member.conversation.title
        ? `${session.user.name} · ${member.conversation.title}`
        : session.user.name || "Relay";
    const previewBody =
      input.kind === "text"
        ? input.body.slice(0, 180)
        : input.kind === "voice"
          ? "Voice message"
          : input.kind === "poll"
            ? "New poll"
            : input.kind === "image"
              ? "Photo"
              : input.kind === "video"
                ? "Video"
                : input.kind === "document"
                  ? "Document"
                  : input.kind === "audio"
                    ? "Audio"
                    : "New message";
    void callInternalApi("/internal/push/dispatch", {
      method: "POST",
      body: JSON.stringify({
        kind: "message",
        notificationId: created.msg.id,
        senderId: session.user.id,
        conversationId,
        messageId: created.msg.id,
        targetUserIds: recipients,
        title: senderTitle,
        body: previewBody,
      }),
    }).catch(() => {});
  }

  return corsJson(
    request,
    { message: serialized, eventSeq: created.eventSeq },
    201
  );
}
