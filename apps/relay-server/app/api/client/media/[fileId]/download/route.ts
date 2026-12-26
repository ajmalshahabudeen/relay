import { NextResponse } from "next/server";
import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { assertConversationMember } from "@/lib/client-realtime";
import { applyCorsHeaders, corsJson, corsPreflight } from "@/lib/cors";
import { getInternalApiUrl, getOpsToken } from "@/lib/internal-api";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(
  request: Request,
  ctx: { params: Promise<{ fileId: string }> }
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { fileId } = await ctx.params;

  const file = await prisma.relayFile.findUnique({
    where: { id: fileId },
    include: {
      recipients: {
        where: { recipientId: session.user.id },
        take: 1,
      },
    },
  });
  if (!file) {
    return corsJson(request, { error: "File not found." }, 404);
  }

  let authorized =
    file.senderId === session.user.id ||
    file.recipientId === session.user.id ||
    file.recipients.length > 0;
  if (!authorized && file.conversationId) {
    const member = await assertConversationMember(file.conversationId, session.user.id);
    authorized = Boolean(member);
  }
  if (!authorized) {
    return corsJson(request, { error: "Not authorized to download this file." }, 403);
  }
  if (file.status === "deleted") {
    return corsJson(
      request,
      {
        error:
          file.deleteReason === "inactivity_60d"
            ? "File expired after 60 days of inactivity."
            : "File is no longer available on the server.",
        status: "deleted",
      },
      410
    );
  }

  const opsToken = getOpsToken();
  if (!opsToken) {
    return corsJson(request, { error: "Media storage backend is not configured." }, 503);
  }

  // Pass primary recipient_id stored on relayFile after Next.js already enforced authorization.
  const qs = new URLSearchParams({ recipient_id: file.recipientId });
  let upstream: Response;
  try {
    upstream = await fetch(
      `${getInternalApiUrl()}/internal/media/${encodeURIComponent(file.id)}/download?${qs.toString()}`,
      {
        headers: {
          "X-Ops-Token": opsToken,
          ...(request.headers.get("range") ? { Range: request.headers.get("range")! } : {}),
        },
        cache: "no-store",
      }
    );
  } catch {
    return corsJson(request, { error: "Media storage backend is unreachable." }, 503);
  }

  if (!upstream.ok || !upstream.body) {
    return corsJson(
      request,
      { error: "Unable to download encrypted file." },
      upstream.status === 404 ? 404 : 502
    );
  }

  const headers = applyCorsHeaders(new Headers(), request);
  headers.set("Content-Type", upstream.headers.get("content-type") || "application/octet-stream");
  headers.set("X-Relay-File-Id", file.id);
  headers.set(
    "X-Relay-Ciphertext-Sha256",
    upstream.headers.get("x-relay-ciphertext-sha256") || file.ciphertextSha256
  );
  const contentLength = upstream.headers.get("content-length");
  if (contentLength) headers.set("Content-Length", contentLength);
  const contentRange = upstream.headers.get("content-range");
  if (contentRange) headers.set("Content-Range", contentRange);
  const acceptRanges = upstream.headers.get("accept-ranges");
  if (acceptRanges) headers.set("Accept-Ranges", acceptRanges);
  headers.set("X-Content-Type-Options", "nosniff");

  return new NextResponse(upstream.body, {
    status: upstream.status,
    headers,
  });
}
