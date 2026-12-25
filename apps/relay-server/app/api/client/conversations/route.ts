import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import {
  publishToUsers,
  safeJsonBigInt,
  serializeUserSummary,
} from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

const createConversationSchema = z.object({
  kind: z.enum(["direct", "group", "self"]).default("direct"),
  title: z.string().trim().max(120).optional(),
  description: z.string().trim().max(300).optional(),
  peerUserId: z.string().min(1).max(128).optional(),
  memberIds: z.array(z.string().min(1).max(128)).max(128).optional(),
  inviteCode: z.string().trim().max(32).optional(),
  disappearingSeconds: z.number().int().min(0).max(60 * 60 * 24 * 365).nullable().optional(),
});

function generateInviteCode(): string {
  return crypto.randomBytes(4).toString("hex").toUpperCase();
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const memberships = await prisma.conversationMember.findMany({
    where: { userId: session.user.id },
    include: {
      conversation: {
        include: {
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  name: true,
                  username: true,
                  displayUsername: true,
                  image: true,
                  age: true,
                  bio: true,
                  lastSeenAt: true,
                  privacyLastSeen: true,
                  role: true,
                  banned: true,
                },
              },
            },
          },
          messages: {
            orderBy: { seq: "desc" },
            take: 1,
            include: {
              reactions: true,
              receipts: true,
            },
          },
        },
      },
    },
    orderBy: {
      conversation: {
        updatedAt: "desc",
      },
    },
  });

  const conversations = await Promise.all(
    memberships.map(async (m) => {
      const conv = m.conversation;
      const unreadCount = await prisma.message.count({
        where: {
          conversationId: conv.id,
          senderId: { not: session.user.id },
          seq: { gt: m.lastReadSeq },
          deletedForEveryoneAt: null,
        },
      });
      const last = conv.messages[0] ?? null;
      return {
        id: conv.id,
        kind: conv.kind,
        title: conv.title,
        description: conv.description,
        avatar: conv.avatar,
        inviteCode: conv.inviteCode,
        disappearingSeconds: conv.disappearingSeconds,
        permissionsJson: conv.permissionsJson,
        createdById: conv.createdById,
        createdAt: conv.createdAt.toISOString(),
        updatedAt: conv.updatedAt.toISOString(),
        myRole: m.role,
        pinned: m.pinned,
        archived: m.archived,
        mutedUntil: m.mutedUntil ? m.mutedUntil.toISOString() : null,
        lastReadSeq: m.lastReadSeq.toString(),
        unreadCount,
        members: conv.members.map((cm) => ({
          userId: cm.userId,
          role: cm.role,
          joinedAt: cm.joinedAt.toISOString(),
          user: serializeUserSummary(cm.user),
        })),
        lastMessage: last
          ? {
              id: last.id,
              seq: last.seq.toString(),
              conversationId: last.conversationId,
              senderId: last.senderId,
              kind: last.kind,
              body: last.deletedForEveryoneAt ? "" : last.body,
              replyToId: last.replyToId,
              forwardedFromId: last.forwardedFromId,
              attachmentJson: last.deletedForEveryoneAt ? null : last.attachmentJson,
              pollJson: last.deletedForEveryoneAt ? null : last.pollJson,
              viewOnce: last.viewOnce,
              pinned: last.pinned,
              expiresAt: last.expiresAt ? last.expiresAt.toISOString() : null,
              editedAt: last.editedAt ? last.editedAt.toISOString() : null,
              deletedForEveryoneAt: last.deletedForEveryoneAt
                ? last.deletedForEveryoneAt.toISOString()
                : null,
              createdAt: last.createdAt.toISOString(),
            }
          : null,
      };
    })
  );

  return corsJson(request, { conversations: safeJsonBigInt(conversations) });
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const body = await request.json().catch(() => null);
  const parsed = createConversationSchema.safeParse(body);
  if (!parsed.success) {
    return corsJson(
      request,
      { error: parsed.error.issues[0]?.message || "Invalid conversation payload." },
      400
    );
  }

  const input = parsed.data;

  // Join existing group via invite code.
  if (input.inviteCode) {
    const group = await prisma.conversation.findUnique({
      where: { inviteCode: input.inviteCode.toUpperCase() },
      include: { members: true },
    });
    if (!group || group.kind !== "group") {
      return corsJson(request, { error: "Group invite code not found." }, 404);
    }
    await prisma.conversationMember.upsert({
      where: {
        conversationId_userId: {
          conversationId: group.id,
          userId: session.user.id,
        },
      },
      update: {},
      create: {
        id: `mem_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        conversationId: group.id,
        userId: session.user.id,
        role: "member",
      },
    });
    const allMemberIds = [
      ...new Set([...group.members.map((m) => m.userId), session.user.id]),
    ];
    await publishToUsers(allMemberIds, "chat.conversation", {
      op: "MEMBER_JOINED",
      conversationId: group.id,
      userId: session.user.id,
    });
    return corsJson(request, { conversationId: group.id, joined: true });
  }

  // Self chat (Saved Notes).
  if (input.kind === "self") {
    const existing = await prisma.conversation.findFirst({
      where: {
        kind: "self",
        members: { some: { userId: session.user.id } },
      },
    });
    if (existing) {
      return corsJson(request, { conversationId: existing.id, existing: true });
    }
    const id = `cnv_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await prisma.conversation.create({
      data: {
        id,
        kind: "self",
        title: "Saved Notes",
        description: "Private notes synced only to your devices",
        createdById: session.user.id,
        members: {
          create: {
            id: `mem_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
            userId: session.user.id,
            role: "admin",
          },
        },
      },
    });
    return corsJson(request, { conversationId: id }, 201);
  }

  // Direct 1:1 chat.
  if (input.kind === "direct") {
    const peerId = input.peerUserId;
    if (!peerId) {
      return corsJson(request, { error: "peerUserId is required." }, 400);
    }
    if (peerId === session.user.id) {
      return corsJson(request, { error: "Use kind='self' for Saved Notes." }, 400);
    }
    const peer = await prisma.user.findUnique({
      where: { id: peerId },
      select: { id: true, banned: true },
    });
    if (!peer || peer.banned) {
      return corsJson(request, { error: "User not found or inactive." }, 404);
    }
    const existingDirect = await prisma.conversation.findFirst({
      where: {
        kind: "direct",
        AND: [
          { members: { some: { userId: session.user.id } } },
          { members: { some: { userId: peerId } } },
        ],
      },
    });
    if (existingDirect) {
      return corsJson(request, { conversationId: existingDirect.id, existing: true });
    }

    const id = `cnv_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await prisma.conversation.create({
      data: {
        id,
        kind: "direct",
        disappearingSeconds: input.disappearingSeconds || null,
        createdById: session.user.id,
        members: {
          create: [
            {
              id: `mem_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
              userId: session.user.id,
              role: "member",
            },
            {
              id: `mem_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
              userId: peerId,
              role: "member",
            },
          ],
        },
      },
    });
    await publishToUsers([session.user.id, peerId], "chat.conversation", {
      op: "CREATED",
      conversationId: id,
    });
    return corsJson(request, { conversationId: id }, 201);
  }

  // Group chat.
  const title = input.title?.trim() || "New Group";
  const uniqueMembers = [
    ...new Set([session.user.id, ...(input.memberIds || [])]),
  ];
  const validUsers = await prisma.user.findMany({
    where: {
      id: { in: uniqueMembers },
      OR: [{ banned: false }, { banned: null }],
    },
    select: { id: true },
  });
  const validIds = validUsers.map((u) => u.id);
  const id = `cnv_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

  await prisma.conversation.create({
    data: {
      id,
      kind: "group",
      title,
      description: input.description?.trim() || null,
      inviteCode: generateInviteCode(),
      disappearingSeconds: input.disappearingSeconds || null,
      permissionsJson: JSON.stringify({
        onlyAdminsEditInfo: false,
        onlyAdminsSend: false,
        onlyAdminsInvite: false,
      }),
      createdById: session.user.id,
      members: {
        create: validIds.map((uid) => ({
          id: `mem_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
          userId: uid,
          role: uid === session.user.id ? "admin" : "member",
        })),
      },
    },
  });

  await publishToUsers(validIds, "chat.conversation", {
    op: "CREATED",
    conversationId: id,
  });

  return corsJson(request, { conversationId: id }, 201);
}
