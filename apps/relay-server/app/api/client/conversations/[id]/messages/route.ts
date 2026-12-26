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

const attachmentMetaSchema = z
  .object({
    remoteFileId: z.string().trim().min(4).max(128).optional(),
    fileId: z.string().trim().min(4).max(128).optional(),
    ciphertextSha256: z.string().trim().max(128).optional(),
    fileName: z.string().max(256).optional(),
    mimeType: z.string().max(128).optional(),
    sizeBytes: z.number().nonnegative().optional(),
    width: z.number().int().positive().max(20000).optional(),
    height: z.number().int().positive().max(20000).optional(),
    durationMs: z.number().nonnegative().optional(),
    waveform: z.array(z.number().min(0).max(1)).max(200).optional(),
    uri: z.string().max(2048).optional(),
    localUri: z.string().max(2048).optional(),
    downloadState: z.string().max(32).optional(),
    thumbnailUri: z.string().max(2048).optional(),
    progress: z.number().min(0).max(100).optional(),
    encryptionMode: z.string().max(32).optional(),
    contactName: z.string().max(160).optional(),
    contactUsername: z.string().max(120).optional(),
    contactUserId: z.string().max(128).optional(),
  })
  .passthrough();

const sendMessageSchema = z.object({
  id: z.string().trim().min(4).max(128).optional(),
  clientMessageId: z.string().trim().min(4).max(128).optional(),
  senderDeviceId: z.string().trim().min(1).max(128).optional(),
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

function parseSafeBigInt(raw: string | null): bigint | null | "invalid" {
  if (!raw) return null;
  if (!/^\d+$/.test(raw.trim())) return "invalid";
  try {
    return BigInt(raw.trim());
  } catch {
    return "invalid";
  }
}

function serializeMessage(m: {
  id: string;
  seq: bigint;
  conversationId: string;
  senderId: string;
  senderDeviceId?: string | null;
  clientMessageId?: string | null;
  version?: number;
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
  receipts?: { userId: string; deliveredAt: Date | null; readAt: Date | null; playedAt?: Date | null }[];
}) {
  return {
    id: m.id,
    seq: m.seq.toString(),
    conversationId: m.conversationId,
    senderId: m.senderId,
    senderDeviceId: m.senderDeviceId ?? null,
    clientMessageId: m.clientMessageId ?? null,
    version: m.version ?? 1,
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
      playedAt: r.playedAt ? r.playedAt.toISOString() : null,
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
  const beforeSeq = parseSafeBigInt(url.searchParams.get("beforeSeq"));
  const afterSeq = parseSafeBigInt(url.searchParams.get("afterSeq"));
  if (beforeSeq === "invalid" || afterSeq === "invalid") {
    return corsJson(request, { error: "Invalid sequence cursor parameter." }, 400);
  }

  const where: {
    conversationId: string;
    seq?: { lt?: bigint; gt?: bigint; gte?: bigint };
    OR?: ({ expiresAt: null } | { expiresAt: { gt: Date } })[];
  } = {
    conversationId: id,
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
  };
  if (beforeSeq !== null) {
    where.seq = { lt: beforeSeq, gte: member.historyVisibleFromSeq };
  } else if (afterSeq !== null) {
    where.seq = {
      gt: afterSeq > member.historyVisibleFromSeq ? afterSeq : member.historyVisibleFromSeq - BigInt(1),
    };
  } else if (member.historyVisibleFromSeq > BigInt(0)) {
    where.seq = { gte: member.historyVisibleFromSeq };
  }

  const rows = await prisma.message.findMany({
    where,
    orderBy: { seq: afterSeq !== null ? "asc" : "desc" },
    take: limit,
    include: {
      reactions: { select: { userId: true, emoji: true } },
      receipts: { select: { userId: true, deliveredAt: true, readAt: true, playedAt: true } },
    },
  });

  const ordered = afterSeq !== null ? rows : [...rows].reverse();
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
  const clientMessageId = input.clientMessageId || input.id || null;
  const senderDeviceId = input.senderDeviceId || session.sessionId;
  const messageId =
    input.id || `msg_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

  // Idempotent deduplication by senderDeviceId + clientMessageId, with ownership check!
  if (clientMessageId) {
    const byKey = await prisma.message.findFirst({
      where: {
        OR: [
          { senderId: session.user.id, senderDeviceId, clientMessageId },
          { id: messageId },
        ],
      },
      include: {
        reactions: { select: { userId: true, emoji: true } },
        receipts: { select: { userId: true, deliveredAt: true, readAt: true, playedAt: true } },
      },
    });
    if (byKey) {
      if (byKey.conversationId !== conversationId || byKey.senderId !== session.user.id) {
        return corsJson(
          request,
          { error: "Message ID conflicts with an existing record." },
          409
        );
      }
      return corsJson(request, {
        message: safeJsonBigInt(serializeMessage(byKey)),
        deduplicated: true,
      });
    }
  }

  // Validate replyToId / forwardedFromId accessibility so private messages cannot be probed.
  if (input.replyToId) {
    const replyTarget = await prisma.message.findUnique({
      where: { id: input.replyToId },
      select: { conversationId: true },
    });
    if (!replyTarget || replyTarget.conversationId !== conversationId) {
      return corsJson(request, { error: "Invalid replyToId for this conversation." }, 400);
    }
  }
  if (input.forwardedFromId) {
    const fwdTarget = await prisma.message.findUnique({
      where: { id: input.forwardedFromId },
      select: { conversationId: true },
    });
    if (fwdTarget) {
      const fwdMember = await assertConversationMember(fwdTarget.conversationId, session.user.id);
      if (!fwdMember) {
        return corsJson(request, { error: "Invalid forwardedFromId reference." }, 403);
      }
    }
  }

  // Validate attachmentJson strictly and verify RelayFile authorization when remoteFileId is present.
  let referencedFileId: string | null = null;
  let normalizedAttachmentJson: string | null = input.attachmentJson || null;
  if (input.attachmentJson) {
    let rawAtt: unknown;
    try {
      rawAtt = JSON.parse(input.attachmentJson);
    } catch {
      return corsJson(request, { error: "attachmentJson must be valid JSON." }, 400);
    }
    const parsedAtt = attachmentMetaSchema.safeParse(rawAtt);
    if (!parsedAtt.success) {
      return corsJson(
        request,
        { error: parsedAtt.error.issues[0]?.message || "Invalid attachment metadata." },
        400
      );
    }
    const att = parsedAtt.data;
    const remoteFileId = att.remoteFileId || att.fileId || null;
    if (remoteFileId) {
      const relayFile = await prisma.relayFile.findUnique({
        where: { id: remoteFileId },
        include: { recipients: { where: { recipientId: session.user.id }, take: 1 } },
      });
      if (!relayFile) {
        return corsJson(request, { error: "Referenced media file was not found." }, 400);
      }
      const allowedFile =
        relayFile.senderId === session.user.id ||
        relayFile.recipientId === session.user.id ||
        relayFile.recipients.length > 0 ||
        relayFile.conversationId === conversationId;
      if (!allowedFile) {
        return corsJson(request, { error: "Not authorized to reference this media file." }, 403);
      }
      if (relayFile.status === "deleted" || relayFile.status === "aborted") {
        return corsJson(request, { error: "Referenced media file is no longer available." }, 400);
      }
      referencedFileId = relayFile.id;
      normalizedAttachmentJson = JSON.stringify({
        ...att,
        remoteFileId: relayFile.id,
        ciphertextSha256: att.ciphertextSha256 || relayFile.ciphertextSha256,
        sizeBytes: att.sizeBytes ?? Number(relayFile.sizeBytes),
      });
    } else if (
      ["image", "video", "audio", "voice", "document"].includes(input.kind) &&
      att.uri &&
      /^(file|content|ph):\/\//i.test(att.uri) &&
      att.downloadState === "local"
    ) {
      // Allow legacy clients without blocking? Strip sender-only local URI notice?
      // Keep backward compat for older APKs while marking downloadState clearly as pending/local_only.
      normalizedAttachmentJson = JSON.stringify({
        ...att,
        remoteMissing: true,
      });
    } else {
      normalizedAttachmentJson = JSON.stringify(att);
    }
  }

  // Block check for direct conversations.
  const memberIds = await getConversationMemberIds(conversationId);
  if (member.conversation.kind === "direct") {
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

  const recipients = memberIds.filter((uid) => uid !== session.user.id);
  const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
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

  const created = await prisma.$transaction(async (tx) => {
    const msg = await tx.message.create({
      data: {
        id: messageId,
        conversationId,
        senderId: session.user.id,
        senderDeviceId,
        clientMessageId: clientMessageId || messageId,
        version: 1,
        kind: input.kind,
        body: input.body,
        replyToId: input.replyToId || null,
        forwardedFromId: input.forwardedFromId || null,
        attachmentJson: normalizedAttachmentJson,
        pollJson: input.pollJson || null,
        viewOnce: Boolean(input.viewOnce),
        expiresAt,
      },
      include: {
        reactions: { select: { userId: true, emoji: true } },
        receipts: { select: { userId: true, deliveredAt: true, readAt: true, playedAt: true } },
      },
    });

    if (referencedFileId) {
      await tx.relayFile.update({
        where: { id: referencedFileId },
        data: { conversationId, messageId: msg.id },
      });
      for (const uid of recipients) {
        await tx.relayFileRecipient.upsert({
          where: {
            fileId_recipientId_deviceId: {
              fileId: referencedFileId,
              recipientId: uid,
              deviceId: "",
            },
          },
          update: {},
          create: {
            id: `frc_${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`,
            fileId: referencedFileId,
            recipientId: uid,
            deviceId: "",
            receiptStatus: "pending",
          },
        });
      }
    }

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
        eventId,
        schemaVersion: 1,
        conversationId,
        messageId: msg.id,
        actorId: session.user.id,
        type: "message.created",
        payloadJson: JSON.stringify(safeJsonBigInt(serializeMessage(msg))),
      },
    });

    // Transactional outbox record committed atomically with message + event.
    let outboxJobId: string | null = null;
    if (recipients.length > 0 && member.conversation.kind !== "self") {
      outboxJobId = `obx_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
      await tx.outboxJob.create({
        data: {
          id: outboxJobId,
          kind: "push.message",
          aggregateId: msg.id,
          payloadJson: JSON.stringify({
            kind: "message",
            notificationId: msg.id,
            senderId: session.user.id,
            conversationId,
            messageId: msg.id,
            eventId,
            targetUserIds: recipients,
            title: senderTitle,
            body: previewBody,
          }),
          state: "queued",
        },
      });
    }

    return { msg, eventSeq: event.seq.toString(), outboxJobId };
  });

  const serialized = safeJsonBigInt(serializeMessage(created.msg));
  await publishToUsers(memberIds, "chat.message", {
    eventId,
    eventSeq: created.eventSeq,
    conversationId,
    message: serialized,
  });

  if (created.outboxJobId && recipients.length > 0 && member.conversation.kind !== "self") {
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
    })
      .then((res) => {
        if (res.ok && created.outboxJobId) {
          void prisma.outboxJob
            .update({
              where: { id: created.outboxJobId },
              data: { state: "done" },
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }

  return corsJson(
    request,
    { message: serialized, eventId, eventSeq: created.eventSeq },
    201
  );
}
