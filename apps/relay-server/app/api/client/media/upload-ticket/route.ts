import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { assertConversationMember, getConversationMemberIds } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";
import { callInternalApi } from "@/lib/internal-api";

const uploadTicketSchema = z.object({
  conversationId: z.string().min(1).max(128).optional(),
  recipientId: z.string().min(1).max(128).optional(),
  recipientIds: z.array(z.string().min(1).max(128)).max(500).optional(),
  sizeBytes: z.number().int().positive().max(4 * 1024 * 1024 * 1024).optional(),
  deviceId: z.string().min(1).max(128).optional(),
});

function resolveUrls(request: Request): { fastApiBase: string; webBase: string } {
  const reqUrl = new URL(request.url);
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    reqUrl.protocol.replace(":", "");
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim() ||
    reqUrl.host;
  const webPort = process.env.PORT?.trim() || "38490";
  const apiPort =
    process.env.NEXT_PUBLIC_FASTAPI_PORT?.trim() ||
    process.env.FASTAPI_PORT?.trim() ||
    "38491";

  const webBase = `${proto}://${host}`;
  const explicitFastApi = process.env.NEXT_PUBLIC_FASTAPI_URL?.trim();
  if (explicitFastApi) {
    return { fastApiBase: explicitFastApi.replace(/\/+$/, ""), webBase };
  }

  // Dual-port LAN setup: swap Next.js port (38490) -> FastAPI port (38491).
  try {
    const parsed = new URL(webBase);
    if (parsed.port === webPort || parsed.port === "38490") {
      parsed.port = apiPort;
      return { fastApiBase: parsed.origin, webBase };
    }
    return { fastApiBase: parsed.origin, webBase };
  } catch {
    return { fastApiBase: webBase, webBase };
  }
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const parsed = uploadTicketSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return corsJson(
      request,
      { error: parsed.error.issues[0]?.message || "Invalid upload ticket request." },
      400
    );
  }

  const input = parsed.data;
  let recipientIds = [...new Set((input.recipientIds ?? []).filter(Boolean))];
  if (input.recipientId) {
    recipientIds = [...new Set([...recipientIds, input.recipientId])];
  }

  if (input.conversationId) {
    const member = await assertConversationMember(input.conversationId, session.user.id);
    if (!member) {
      return corsJson(request, { error: "Not a member of this conversation." }, 403);
    }
    if (member.conversation.kind === "group" && member.role !== "admin") {
      try {
        const perms = member.conversation.permissionsJson
          ? (JSON.parse(member.conversation.permissionsJson) as { onlyAdminsSend?: boolean })
          : {};
        if (perms.onlyAdminsSend) {
          return corsJson(request, { error: "Only admins can send media here." }, 403);
        }
      } catch {
        // Ignore malformed permissions JSON.
      }
    }
    const members = await getConversationMemberIds(input.conversationId);
    if (recipientIds.length === 0) {
      recipientIds = members.filter((uid) => uid !== session.user.id);
    } else {
      const memberSet = new Set(members);
      recipientIds = recipientIds.filter((uid) => memberSet.has(uid));
    }
    if (recipientIds.length === 0) {
      recipientIds = [session.user.id];
    }
  } else if (recipientIds.length === 0) {
    recipientIds = [session.user.id];
  }

  // Enforce per-user active upload quota (default 5 GiB).
  const quotaBytes = BigInt(process.env.MEDIA_PER_USER_QUOTA_BYTES || String(5 * 1024 * 1024 * 1024));
  const usedAgg = await prisma.relayFile.aggregate({
    where: {
      senderId: session.user.id,
      status: { in: ["uploading_chunks", "staged", "uploading", "stored", "failed"] },
    },
    _sum: { sizeBytes: true },
  });
  const usedBytes = usedAgg._sum.sizeBytes ?? BigInt(0);
  const requestedBytes = BigInt(input.sizeBytes ?? 0);
  if (usedBytes + requestedBytes > quotaBytes) {
    return corsJson(
      request,
      {
        error: "Storage quota exceeded for pending uploads.",
        usedBytes: usedBytes.toString(),
        quotaBytes: quotaBytes.toString(),
      },
      413
    );
  }

  const res = await callInternalApi<{
    ticket: string;
    expiresInSeconds: number;
    fileId?: string;
    uploadId?: string;
  }>("/internal/media/ticket", {
    method: "POST",
    body: JSON.stringify({
      userId: session.user.id,
      action: "upload",
      conversationId: input.conversationId ?? null,
      recipientIds,
      sessionId: session.sessionId,
      deviceId: input.deviceId ?? null,
      maxBytes: input.sizeBytes ?? null,
    }),
  });

  if (!res.ok) {
    return corsJson(request, { error: res.error }, res.status);
  }

  const { fastApiBase, webBase } = resolveUrls(request);
  const queryTicket = encodeURIComponent(res.data.ticket);
  const apiPort = Number(
    process.env.NEXT_PUBLIC_FASTAPI_PORT || process.env.FASTAPI_PORT || "38491"
  );

  return corsJson(request, {
    ticket: res.data.ticket,
    expiresInSeconds: res.data.expiresInSeconds,
    fileId: res.data.fileId ?? null,
    uploadId: res.data.uploadId ?? null,
    recipientIds,
    apiPort,
    uploadUrl: `${fastApiBase}/api/media/upload?ticket=${queryTicket}`,
    initUrl: `${fastApiBase}/api/media/uploads/init?ticket=${queryTicket}`,
    chunkUrlTemplate: `${fastApiBase}/api/media/uploads/{uploadId}/chunks/{chunkIndex}?ticket=${queryTicket}`,
    completeUrlTemplate: `${fastApiBase}/api/media/uploads/{uploadId}/complete?ticket=${queryTicket}`,
    abortUrlTemplate: `${fastApiBase}/api/media/uploads/{uploadId}?ticket=${queryTicket}`,
    fallbackUploadUrl: `${webBase}/api/client/media/upload`,
    chunkSizeBytes: Number(process.env.MEDIA_CHUNK_SIZE_BYTES || 1024 * 1024),
  });
}
