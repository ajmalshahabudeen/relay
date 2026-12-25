import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import {
  assertConversationMember,
  getConversationMemberIds,
  publishToUsers,
} from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

const editMessageSchema = z.object({
  body: z.string().max(8000).optional(),
  pinned: z.boolean().optional(),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function PATCH(
  request: Request,
  ctx: RouteContext<"/api/client/messages/[id]">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id } = await ctx.params;
  const msg = await prisma.message.findUnique({ where: { id } });
  if (!msg) {
    return corsJson(request, { error: "Message not found." }, 404);
  }
  const member = await assertConversationMember(msg.conversationId, session.user.id);
  if (!member) {
    return corsJson(request, { error: "Forbidden." }, 403);
  }

  const parsed = editMessageSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return corsJson(request, { error: "Invalid edit payload." }, 400);
  }

  if (parsed.data.body !== undefined) {
    if (msg.senderId !== session.user.id) {
      return corsJson(request, { error: "Only the sender can edit a message." }, 403);
    }
    if (msg.deletedForEveryoneAt) {
      return corsJson(request, { error: "Deleted message cannot be edited." }, 400);
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.message.update({
      where: { id },
      data: {
        ...(parsed.data.body !== undefined
          ? { body: parsed.data.body, editedAt: new Date() }
          : {}),
        ...(parsed.data.pinned !== undefined ? { pinned: parsed.data.pinned } : {}),
      },
    });
    const ev = await tx.messageEvent.create({
      data: {
        conversationId: msg.conversationId,
        messageId: msg.id,
        actorId: session.user.id,
        type: parsed.data.pinned !== undefined && parsed.data.body === undefined
          ? "message.pinned"
          : "message.edited",
        payloadJson: JSON.stringify({
          id: row.id,
          conversationId: row.conversationId,
          body: row.body,
          pinned: row.pinned,
          editedAt: row.editedAt ? row.editedAt.toISOString() : null,
        }),
      },
    });
    return { row, eventSeq: ev.seq.toString() };
  });

  const memberIds = await getConversationMemberIds(msg.conversationId);
  await publishToUsers(memberIds, "chat.event", {
    eventSeq: updated.eventSeq,
    type: parsed.data.pinned !== undefined && parsed.data.body === undefined
      ? "message.pinned"
      : "message.edited",
    conversationId: msg.conversationId,
    messageId: id,
    body: updated.row.body,
    pinned: updated.row.pinned,
    editedAt: updated.row.editedAt ? updated.row.editedAt.toISOString() : null,
  });

  return corsJson(request, {
    ok: true,
    id,
    body: updated.row.body,
    pinned: updated.row.pinned,
    editedAt: updated.row.editedAt ? updated.row.editedAt.toISOString() : null,
    eventSeq: updated.eventSeq,
  });
}

export async function DELETE(
  request: Request,
  ctx: RouteContext<"/api/client/messages/[id]">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id } = await ctx.params;
  const msg = await prisma.message.findUnique({ where: { id } });
  if (!msg) {
    return corsJson(request, { error: "Message not found." }, 404);
  }
  const member = await assertConversationMember(msg.conversationId, session.user.id);
  if (!member) {
    return corsJson(request, { error: "Forbidden." }, 403);
  }
  if (msg.senderId !== session.user.id && member.role !== "admin") {
    return corsJson(
      request,
      { error: "Only the sender or group admin can delete for everyone." },
      403
    );
  }

  const deletedAt = new Date();
  const res = await prisma.$transaction(async (tx) => {
    await tx.message.update({
      where: { id },
      data: {
        body: "",
        attachmentJson: null,
        pollJson: null,
        pinned: false,
        deletedForEveryoneAt: deletedAt,
      },
    });
    const ev = await tx.messageEvent.create({
      data: {
        conversationId: msg.conversationId,
        messageId: msg.id,
        actorId: session.user.id,
        type: "message.deleted",
        payloadJson: JSON.stringify({
          id: msg.id,
          conversationId: msg.conversationId,
          deletedForEveryoneAt: deletedAt.toISOString(),
        }),
      },
    });
    return { eventSeq: ev.seq.toString() };
  });

  const memberIds = await getConversationMemberIds(msg.conversationId);
  await publishToUsers(memberIds, "chat.event", {
    eventSeq: res.eventSeq,
    type: "message.deleted",
    conversationId: msg.conversationId,
    messageId: id,
    deletedForEveryoneAt: deletedAt.toISOString(),
  });

  return corsJson(request, {
    ok: true,
    id,
    deletedForEveryoneAt: deletedAt.toISOString(),
    eventSeq: res.eventSeq,
  });
}
