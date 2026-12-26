import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { assertConversationMember } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";
import { callInternalApi } from "@/lib/internal-api";

const ackSchema = z.object({
  sha256: z.string().trim().max(128).optional(),
  ciphertextSha256: z.string().trim().max(128).optional(),
  deviceId: z.string().trim().max(128).optional(),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ fileId: string }> }
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { fileId } = await ctx.params;

  const parsed = ackSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return corsJson(request, { error: "Invalid ACK payload." }, 400);
  }

  const file = await prisma.relayFile.findUnique({
    where: { id: fileId },
    include: { recipients: true },
  });
  if (!file) {
    return corsJson(request, { error: "File not found." }, 404);
  }

  let authorized =
    file.recipientId === session.user.id ||
    file.recipients.some((r) => r.recipientId === session.user.id);
  if (!authorized && file.conversationId) {
    const member = await assertConversationMember(file.conversationId, session.user.id);
    // Senders do not trigger receiver-confirmed deletion on their own upload.
    authorized = Boolean(member) && file.senderId !== session.user.id;
  }
  if (!authorized) {
    return corsJson(request, { error: "Not authorized to acknowledge this file." }, 403);
  }

  const providedSha = (parsed.data.ciphertextSha256 || parsed.data.sha256 || "").trim().toLowerCase();
  if (providedSha && providedSha !== file.ciphertextSha256.toLowerCase()) {
    return corsJson(
      request,
      { error: "Ciphertext SHA-256 verification failed; cloud copy retained." },
      400
    );
  }

  if (file.status === "deleted") {
    return corsJson(request, { ok: true, alreadyDeleted: true, fileId });
  }

  const deviceId = parsed.data.deviceId || "";
  const now = new Date();
  await prisma.relayFileRecipient.upsert({
    where: {
      fileId_recipientId_deviceId: {
        fileId: file.id,
        recipientId: session.user.id,
        deviceId,
      },
    },
    update: {
      receiptStatus: "confirmed",
      ackedAt: now,
    },
    create: {
      id: `frc_${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`,
      fileId: file.id,
      recipientId: session.user.id,
      deviceId,
      receiptStatus: "confirmed",
      ackedAt: now,
    },
  });

  const stats = await prisma.relayFileRecipient.findMany({
    where: { fileId: file.id },
    select: { receiptStatus: true },
  });
  const hasExplicitMultiRecipients = stats.length > 1;
  const allAcked = stats.length > 0 && stats.every((r) => r.receiptStatus === "confirmed");
  const shouldDeleteCloud = !hasExplicitMultiRecipients || allAcked;

  if (shouldDeleteCloud) {
    const res = await callInternalApi<{
      ok: boolean;
      queuedDelete?: boolean;
      deletedSync?: boolean;
      touchedPending?: number;
    }>(`/internal/media/${encodeURIComponent(file.id)}/ack`, {
      method: "POST",
      body: JSON.stringify({
        recipientId: file.recipientId === session.user.id ? session.user.id : file.recipientId,
        ciphertextSha256: providedSha || file.ciphertextSha256,
      }),
    });
    if (!res.ok) {
      return corsJson(request, { error: res.error }, res.status);
    }
    return corsJson(request, {
      ok: true,
      fileId: file.id,
      allRecipientsAcked: allAcked,
      deleteScheduled: true,
    });
  }

  // Still awaiting other group recipients; touch this recipient's 60-day clock only.
  await callInternalApi(
    `/internal/media/recipient/${encodeURIComponent(session.user.id)}/heartbeat`,
    { method: "POST" }
  ).catch(() => {});

  return corsJson(request, {
    ok: true,
    fileId: file.id,
    allRecipientsAcked: false,
    remainingCount: stats.filter((r) => r.receiptStatus !== "confirmed").length,
    deleteScheduled: false,
  });
}
