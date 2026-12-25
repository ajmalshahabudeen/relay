import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";

export async function GET() {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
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
    return noStoreJson({ error: result.error }, result.status);
  }

  return noStoreJson({
    ticket: result.data.ticket,
    expiresInSeconds: result.data.expiresInSeconds,
    wsPort: Number(
      process.env.NEXT_PUBLIC_FASTAPI_PORT || process.env.FASTAPI_PORT || "38491"
    ),
    wsUrlOverride: process.env.NEXT_PUBLIC_WS_URL?.trim() || null,
  });
}
