import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { assertConversationMember, getConversationMemberIds } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";
import { getInternalApiUrl, getOpsToken } from "@/lib/internal-api";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

/**
 * Streaming fallback upload proxy for clients behind reverse proxies that only
 * expose port 38490 (Next.js) and not port 38491 (FastAPI). Never exposes OPS_API_TOKEN.
 */
export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const opsToken = getOpsToken();
  if (!opsToken) {
    return corsJson(request, { error: "Media storage backend is not configured." }, 503);
  }

  const url = new URL(request.url);
  const conversationId = url.searchParams.get("conversationId")?.trim() || "";
  const explicitRecipientId = url.searchParams.get("recipientId")?.trim() || "";
  const expectedSha256 =
    url.searchParams.get("expectedSha256")?.trim() ||
    url.searchParams.get("expected_sha256")?.trim() ||
    request.headers.get("x-expected-sha256")?.trim() ||
    "";

  let primaryRecipientId = explicitRecipientId || session.user.id;
  let extraRecipientIds: string[] = [];

  if (conversationId) {
    const member = await assertConversationMember(conversationId, session.user.id);
    if (!member) {
      return corsJson(request, { error: "Not a member of this conversation." }, 403);
    }
    const members = await getConversationMemberIds(conversationId);
    const others = members.filter((uid) => uid !== session.user.id);
    if (others.length > 0) {
      primaryRecipientId = others[0]!;
      extraRecipientIds = others;
    } else {
      primaryRecipientId = session.user.id;
      extraRecipientIds = [session.user.id];
    }
  } else if (explicitRecipientId) {
    extraRecipientIds = [explicitRecipientId];
  }

  if (!request.body) {
    return corsJson(request, { error: "Missing upload stream body." }, 400);
  }

  const params = new URLSearchParams({
    recipient_id: primaryRecipientId,
    sender_id: session.user.id,
  });
  if (expectedSha256) {
    params.set("expected_sha256", expectedSha256);
  }

  let upstream: Response;
  try {
    const reqInit: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: {
        "X-Ops-Token": opsToken,
        "Content-Type": request.headers.get("content-type") || "application/octet-stream",
        ...(request.headers.get("content-length")
          ? { "Content-Length": request.headers.get("content-length")! }
          : {}),
      },
      body: request.body,
      duplex: "half",
      cache: "no-store",
    };
    upstream = await fetch(
      `${getInternalApiUrl()}/internal/media/upload?${params.toString()}`,
      reqInit
    );
  } catch {
    return corsJson(request, { error: "Media storage backend is unreachable." }, 503);
  }

  const payload = (await upstream.json().catch(() => null)) as {
    file?: { id?: string; ciphertextSha256?: string; sizeBytes?: string; status?: string; expiresAt?: string };
    queued?: boolean;
    detail?: string;
    error?: string;
  } | null;

  if (!upstream.ok || !payload?.file?.id) {
    return corsJson(
      request,
      { error: payload?.detail || payload?.error || "Media upload failed." },
      upstream.status >= 400 ? upstream.status : 502
    );
  }

  const fileId = payload.file.id;
  if (conversationId || extraRecipientIds.length > 0) {
    await prisma.$transaction(async (tx) => {
      if (conversationId) {
        await tx.relayFile.update({
          where: { id: fileId },
          data: { conversationId },
        });
      }
      for (const uid of new Set(extraRecipientIds)) {
        await tx.relayFileRecipient.upsert({
          where: {
            fileId_recipientId_deviceId: { fileId, recipientId: uid, deviceId: "" },
          },
          update: {},
          create: {
            id: `frc_${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`,
            fileId,
            recipientId: uid,
            deviceId: "",
            receiptStatus: "pending",
          },
        });
      }
    }).catch(() => {});
  }

  return corsJson(
    request,
    {
      fileId,
      sha256: payload.file.ciphertextSha256 ?? null,
      sizeBytes: payload.file.sizeBytes ?? null,
      status: payload.file.status ?? "staged",
      expiresAt: payload.file.expiresAt ?? null,
      queued: Boolean(payload.queued),
      file: payload.file,
    },
    upstream.status === 202 ? 202 : 200
  );
}
