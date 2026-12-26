import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { assertConversationMember } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";
import { callInternalApi } from "@/lib/internal-api";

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

export async function POST(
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
        deleteReason: file.deleteReason,
      },
      410
    );
  }

  const res = await callInternalApi<{
    ticket: string;
    expiresInSeconds: number;
  }>("/internal/media/ticket", {
    method: "POST",
    body: JSON.stringify({
      userId: session.user.id,
      action: "download",
      fileId: file.id,
      conversationId: file.conversationId,
      sessionId: session.sessionId,
    }),
  });

  if (!res.ok) {
    return corsJson(request, { error: res.error }, res.status);
  }

  const { fastApiBase, webBase } = resolveUrls(request);
  const queryTicket = encodeURIComponent(res.data.ticket);
  const encodedId = encodeURIComponent(file.id);

  return corsJson(request, {
    ticket: res.data.ticket,
    expiresInSeconds: res.data.expiresInSeconds,
    fileId: file.id,
    status: file.status,
    sizeBytes: file.sizeBytes.toString(),
    ciphertextSha256: file.ciphertextSha256,
    expiresAt: file.expiresAt.toISOString(),
    downloadUrl: `${fastApiBase}/api/media/${encodedId}/download?ticket=${queryTicket}`,
    statusUrl: `${fastApiBase}/api/media/${encodedId}/status?ticket=${queryTicket}`,
    fallbackDownloadUrl: `${webBase}/api/client/media/${encodedId}/download`,
  });
}
