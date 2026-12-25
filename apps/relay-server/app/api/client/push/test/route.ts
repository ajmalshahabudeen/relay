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

  const result = await callInternalApi<{
    ok: boolean;
    deliveredWs?: number;
    remoteAttempted?: number;
    remoteSucceeded?: number;
    results?: {
      deviceId: string;
      transport: string;
      ok: boolean;
      error?: string | null;
      deactivated?: boolean;
    }[];
  }>("/internal/push/dispatch", {
    method: "POST",
    body: JSON.stringify({
      kind: "test",
      notificationId: `test_${Date.now()}`,
      targetUserIds: [session.user.id],
      title: "Relay notification test",
      body: "Notifications are connected and ready on this device.",
      ignoreMute: true,
      syncMode: true,
    }),
  });

  if (!result.ok) {
    return corsJson(request, { error: result.error }, result.status);
  }

  return corsJson(request, {
    ok: true,
    deliveredLive: (result.data.deliveredWs ?? 0) > 0,
    remoteAttempted: result.data.remoteAttempted ?? 0,
    remoteSucceeded: result.data.remoteSucceeded ?? 0,
    results: result.data.results ?? [],
  });
}
