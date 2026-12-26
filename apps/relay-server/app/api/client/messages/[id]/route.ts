import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import {
  assertConversationMember,
  getConversationMemberIds,
  publishToUsers,
} from "@/lib/client-realtime";
import { callInternalApi } from "@/lib/internal-api";
import { corsJson, corsPreflight } from "@/lib/cors";

const editMessageSchema = z.object({
  body: z.string().max(8000).optional(),
  pinned: z.boolean().optional(),
});

function extractRemoteFileId(attachmentJson: string | null): string | null {
  if (!attachmentJson) return null;
  try {
    const parsed = JSON.parse(attachmentJson) as { remoteFileId?: string; fileId?: string };
    return parsed.remoteFileId || parsed.fileId || null;
  } catch {
    return null;
  }
}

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

  if (parsed.data.pinned !== undefined && member.conversation.kind === "group" && member.role !== "admin") {
    try {
      const perms = member.conversation.permissionsJson
        ? (JSON.parse(member.conversation.permissionsJson) as { onlyAdminsEditInfo?: boolean })
        : {};
      if (perms.onlyAdminsEditInfo) {
        return corsJson(request, { error: "Only group admins can pin or unpin messages." }, 403);
      }
    } catch {
      // Ignore malformed permissions JSON.
    }
  }

  const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
  const eventType =
    parsed.data.pinned !== undefined && parsed.data.body === undefined
      ? "message.pinned"
      : "message.edited";

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.message.update({
      where: { id },
      data: {
        ...(parsed.data.body !== undefined
          ? { body: parsed.data.body, editedAt: new Date(), version: { increment: 1 } }
          : {}),
        ...(parsed.data.pinned !== undefined ? { pinned: parsed.data.pinned } : {}),
      },
    });
    const ev = await tx.messageEvent.create({
      data: {
        eventId,
        schemaVersion: 1,
        conversationId: msg.conversationId,
        messageId: msg.id,
        actorId: session.user.id,
        type: eventType,
        payloadJson: JSON.stringify({
          id: row.id,
          conversationId: row.conversationId,
          body: row.body,
          pinned: row.pinned,
          version: row.version,
          editedAt: row.editedAt ? row.editedAt.toISOString() : null,
        }),
      },
    });
    return { row, eventSeq: ev.seq.toString() };
  });

  const memberIds = await getConversationMemberIds(msg.conversationId);
  await publishToUsers(memberIds, "chat.event", {
    eventId,
    eventSeq: updated.eventSeq,
    type: eventType,
    conversationId: msg.conversationId,
    messageId: id,
    body: updated.row.body,
    pinned: updated.row.pinned,
    version: updated.row.version,
    editedAt: updated.row.editedAt ? updated.row.editedAt.toISOString() : null,
  });

  return corsJson(request, {
    ok: true,
    id,
    body: updated.row.body,
    pinned: updated.row.pinned,
    version: updated.row.version,
    editedAt: updated.row.editedAt ? updated.row.editedAt.toISOString() : null,
    eventId,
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
  const remoteFileId = extractRemoteFileId(msg.attachmentJson);
  const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;

  const res = await prisma.$transaction(async (tx) => {
    await tx.message.update({
      where: { id },
      data: {
        body: "",
        attachmentJson: null,
        pollJson: null,
        pinned: false,
        version: { increment: 1 },
        deletedForEveryoneAt: deletedAt,
      },
    });
    const ev = await tx.messageEvent.create({
      data: {
        eventId,
        schemaVersion: 1,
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
    if (remoteFileId) {
      await tx.outboxJob.create({
        data: {
          id: `obx_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
          kind: "media.delete",
          aggregateId: remoteFileId,
          payloadJson: JSON.stringify({ fileId: remoteFileId, reason: "message_deleted" }),
          state: "queued",
        },
      });
    }
    return { eventSeq: ev.seq.toString() };
  });

  // Best-effort immediate cloud/spool deletion trigger when a RelayFile was referenced.
  if (remoteFileId) {
    const fileRow = await prisma.relayFile.findUnique({
      where: { id: remoteFileId },
      select: { recipientId: true, ciphertextSha256: true, status: true },
    });
    if (fileRow && fileRow.status !== "deleted") {
      void callInternalApi(`/internal/media/${encodeURIComponent(remoteFileId)}/ack`, {
        method: "POST",
        body: JSON.stringify({
          recipientId: fileRow.recipientId,
          ciphertextSha256: fileRow.ciphertextSha256,
        }),
      }).catch(() => {});
    }
  }

  const memberIds = await getConversationMemberIds(msg.conversationId);
  await publishToUsers(memberIds, "chat.event", {
    eventId,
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
    eventId,
    eventSeq: res.eventSeq,
  });
}
