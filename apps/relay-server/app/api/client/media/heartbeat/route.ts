import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";
import { callInternalApi } from "@/lib/internal-api";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const res = await callInternalApi<{
    ok: boolean;
    recipientId: string;
    touchedFiles: number;
  }>(`/internal/media/recipient/${encodeURIComponent(session.user.id)}/heartbeat`, {
    method: "POST",
  });
  if (!res.ok) {
    return corsJson(request, { error: res.error }, res.status);
  }
  return corsJson(request, res.data);
}
