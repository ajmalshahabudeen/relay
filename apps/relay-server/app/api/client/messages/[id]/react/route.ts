import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import {
  assertConversationMember,
  getConversationMemberIds,
  publishToUsers,
} from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

const reactSchema = z.object({
  emoji: z.string().trim().min(1).max(16),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/client/messages/[id]/react">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id: messageId } = await ctx.params;
  const msg = await prisma.message.findUnique({ where: { id: messageId } });
  if (!msg) {
    return corsJson(request, { error: "Message not found." }, 404);
  }
  const member = await assertConversationMember(msg.conversationId, session.user.id);
  if (!member) {
    return corsJson(request, { error: "Forbidden." }, 403);
  }

  const parsed = reactSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return corsJson(request, { error: "Emoji required." }, 400);
  }
  const emoji = parsed.data.emoji;

  const existing = await prisma.messageReaction.findUnique({
    where: {
      messageId_userId_emoji: {
        messageId,
        userId: session.user.id,
        emoji,
      },
    },
  });

  const action = existing ? "removed" : "added";
  const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
  const ev = await prisma.$transaction(async (tx) => {
    if (existing) {
      await tx.messageReaction.delete({ where: { id: existing.id } });
    } else {
      await tx.messageReaction.create({
        data: {
          id: `rxn_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
          messageId,
          userId: session.user.id,
          emoji,
        },
      });
    }
    return tx.messageEvent.create({
      data: {
        eventId,
        schemaVersion: 1,
        conversationId: msg.conversationId,
        messageId,
        actorId: session.user.id,
        type: "reaction.updated",
        payloadJson: JSON.stringify({
          messageId,
          conversationId: msg.conversationId,
          userId: session.user.id,
          emoji,
          action,
        }),
      },
    });
  });

  const memberIds = await getConversationMemberIds(msg.conversationId);
  await publishToUsers(memberIds, "chat.event", {
    eventId,
    eventSeq: ev.seq.toString(),
    type: "reaction.updated",
    conversationId: msg.conversationId,
    messageId,
    userId: session.user.id,
    emoji,
    action,
  });

  return corsJson(request, { ok: true, action, emoji, eventId, eventSeq: ev.seq.toString() });
}
