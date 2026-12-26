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

const memberActionSchema = z.object({
  userId: z.string().min(1).max(128),
  role: z.enum(["admin", "member"]).optional(),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/client/conversations/[id]/members">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id } = await ctx.params;
  const actor = await assertConversationMember(id, session.user.id);
  if (!actor || actor.conversation.kind !== "group") {
    return corsJson(request, { error: "Group not found or access denied." }, 403);
  }
  if (actor.role !== "admin") {
    return corsJson(request, { error: "Admin role required to manage members." }, 403);
  }

  const body = await request.json().catch(() => null);
  const parsed = memberActionSchema.safeParse(body);
  if (!parsed.success) {
    return corsJson(request, { error: "Invalid member payload." }, 400);
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: parsed.data.userId },
    select: { id: true, banned: true },
  });
  if (!targetUser || targetUser.banned) {
    return corsJson(request, { error: "User not found or inactive." }, 404);
  }

  const latestMsg = await prisma.message.findFirst({
    where: { conversationId: id },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  const historyVisibleFromSeq = latestMsg ? latestMsg.seq + BigInt(1) : BigInt(0);
  const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;

  await prisma.$transaction(async (tx) => {
    await tx.conversationMember.upsert({
      where: {
        conversationId_userId: { conversationId: id, userId: parsed.data.userId },
      },
      update: {
        ...(parsed.data.role ? { role: parsed.data.role } : {}),
      },
      create: {
        id: `mem_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        conversationId: id,
        userId: parsed.data.userId,
        role: parsed.data.role || "member",
        historyVisibleFromSeq,
      },
    });
    await tx.messageEvent.create({
      data: {
        eventId,
        schemaVersion: 1,
        conversationId: id,
        actorId: session.user.id,
        type: "conversation.member_updated",
        payloadJson: JSON.stringify({
          conversationId: id,
          userId: parsed.data.userId,
          role: parsed.data.role ?? null,
        }),
      },
    });
  });

  const memberIds = await getConversationMemberIds(id);
  await publishToUsers(memberIds, "chat.conversation", {
    eventId,
    op: "MEMBER_UPDATED",
    conversationId: id,
    userId: parsed.data.userId,
  });

  return corsJson(request, { ok: true });
}

export async function DELETE(
  request: Request,
  ctx: RouteContext<"/api/client/conversations/[id]/members">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id } = await ctx.params;
  const actor = await assertConversationMember(id, session.user.id);
  if (!actor || actor.conversation.kind !== "group") {
    return corsJson(request, { error: "Group not found or access denied." }, 403);
  }

  const url = new URL(request.url);
  const targetUserId = url.searchParams.get("userId") || session.user.id;
  if (targetUserId !== session.user.id && actor.role !== "admin") {
    return corsJson(request, { error: "Only admins can remove other members." }, 403);
  }

  const currentMembers = await prisma.conversationMember.findMany({
    where: { conversationId: id },
    select: { userId: true, role: true },
  });
  const targetMember = currentMembers.find((m) => m.userId === targetUserId);
  if (!targetMember) {
    return corsJson(request, { error: "Member not found in this group." }, 404);
  }

  // Guard against removing/leaving as the last admin while other members remain.
  const adminCount = currentMembers.filter((m) => m.role === "admin").length;
  if (targetMember.role === "admin" && adminCount <= 1 && currentMembers.length > 1) {
    return corsJson(
      request,
      { error: "Promote another member to admin before removing the last admin." },
      409
    );
  }

  const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
  await prisma.$transaction(async (tx) => {
    await tx.conversationMember.deleteMany({
      where: { conversationId: id, userId: targetUserId },
    });
    await tx.messageEvent.create({
      data: {
        eventId,
        schemaVersion: 1,
        conversationId: id,
        actorId: session.user.id,
        type: "conversation.member_removed",
        payloadJson: JSON.stringify({
          conversationId: id,
          userId: targetUserId,
        }),
      },
    });
  });

  await publishToUsers(
    currentMembers.map((m) => m.userId),
    "chat.conversation",
    {
      eventId,
      op: "MEMBER_REMOVED",
      conversationId: id,
      userId: targetUserId,
    }
  );

  return corsJson(request, { ok: true });
}
