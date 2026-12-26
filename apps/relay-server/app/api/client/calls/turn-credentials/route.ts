import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";
import { callInternalApi } from "@/lib/internal-api";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const url = new URL(request.url);
  const deviceId = url.searchParams.get("deviceId")?.trim() || session.sessionId;
  const ttlRaw = url.searchParams.get("ttlSeconds");
  const ttlSeconds = ttlRaw ? Number(ttlRaw) : undefined;

  const res = await callInternalApi<{
    urls: string[];
    username: string | null;
    credential: string | null;
    ttlSeconds: number;
    expiresAt?: string;
    realm?: string | null;
    configured: boolean;
  }>("/internal/calls/turn-credentials", {
    method: "POST",
    body: JSON.stringify({
      userId: session.user.id,
      deviceId,
      ...(ttlSeconds && Number.isFinite(ttlSeconds) ? { ttlSeconds } : {}),
    }),
  });

  if (!res.ok) {
    return corsJson(request, { error: res.error }, res.status);
  }

  return corsJson(request, res.data);
}
