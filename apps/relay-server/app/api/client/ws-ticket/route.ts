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

  const result = await callInternalApi<{
    ticket: string;
    expiresInSeconds: number;
  }>("/internal/ws/ticket", {
    method: "POST",
    body: JSON.stringify({
      userId: session.user.id,
      email: session.user.email,
      name: session.user.name,
      role: session.user.role,
    }),
  });

  if (!result.ok) {
    return corsJson(request, { error: result.error }, result.status);
  }

  return corsJson(request, {
    ticket: result.data.ticket,
    expiresInSeconds: result.data.expiresInSeconds,
    wsPort: Number(
      process.env.NEXT_PUBLIC_FASTAPI_PORT || process.env.FASTAPI_PORT || "38491"
    ),
    wsUrlOverride: process.env.NEXT_PUBLIC_WS_URL?.trim() || null,
  });
}
