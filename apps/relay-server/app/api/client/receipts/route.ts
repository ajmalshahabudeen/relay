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

const receiptsSchema = z.object({
  conversationId: z.string().min(1).max(128),
  messageIds: z.array(z.string().min(1).max(128)).min(1).max(200),
  kind: z.enum(["delivered", "read"]),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const parsed = receiptsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return corsJson(request, { error: "Invalid receipt payload." }, 400);
  }

  const { conversationId, messageIds, kind } = parsed.data;
  const member = await assertConversationMember(conversationId, session.user.id);
  if (!member) {
    return corsJson(request, { error: "Forbidden." }, 403);
  }

  const now = new Date();
  const respectsReadPrivacy = kind === "read" ? session.user.privacyReadReceipts : true;

  const targetMessages = await prisma.message.findMany({
    where: {
      id: { in: messageIds },
      conversationId,
      senderId: { not: session.user.id },
    },
    select: { id: true, seq: true },
  });

  if (targetMessages.length === 0) {
    return corsJson(request, { ok: true, count: 0 });
  }

  const maxSeq = targetMessages.reduce(
    (max, m) => (m.seq > max ? m.seq : max),
    member.lastReadSeq
  );

  await prisma.$transaction(async (tx) => {
    if (kind === "read" && maxSeq > member.lastReadSeq) {
      await tx.conversationMember.update({
        where: {
          conversationId_userId: { conversationId, userId: session.user.id },
        },
        data: { lastReadSeq: maxSeq },
      });
    }
    if (!respectsReadPrivacy) return;

    for (const m of targetMessages) {
      await tx.messageReceipt.upsert({
        where: {
          messageId_userId: { messageId: m.id, userId: session.user.id },
        },
        update: {
          deliveredAt: now,
          ...(kind === "read" ? { readAt: now } : {}),
        },
        create: {
          id: `rcp_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
          messageId: m.id,
          userId: session.user.id,
          deliveredAt: now,
          readAt: kind === "read" ? now : null,
        },
      });
    }
  });

  if (respectsReadPrivacy) {
    const memberIds = await getConversationMemberIds(conversationId);
    await publishToUsers(memberIds, "chat.event", {
      type: "receipt.updated",
      conversationId,
      userId: session.user.id,
      kind,
      messageIds: targetMessages.map((m) => m.id),
      at: now.toISOString(),
    });
  }

  return corsJson(request, {
    ok: true,
    count: targetMessages.length,
    suppressedByPrivacy: !respectsReadPrivacy,
  });
}
