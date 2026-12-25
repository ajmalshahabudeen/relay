import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";
import { callInternalApi } from "@/lib/internal-api";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

function maskEndpoint(endpoint: string | null): string | null {
  if (!endpoint) return null;
  try {
    const parsed = new URL(endpoint);
    const tail = parsed.pathname.split("/").filter(Boolean).pop() ?? "";
    const maskedTail =
      tail.length > 6 ? `${tail.slice(0, 3)}…${tail.slice(-3)}` : tail ? "•••" : "";
    return `${parsed.origin}${maskedTail ? `/${maskedTail}` : ""}`;
  } catch {
    return "Configured endpoint";
  }
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const [rows, backendStatus] = await Promise.all([
    prisma.pushDevice.findMany({
      where: { userId: session.user.id, isActive: true },
      orderBy: { lastSeenAt: "desc" },
      select: {
        id: true,
        deviceKey: true,
        sessionId: true,
        platform: true,
        transport: true,
        token: true,
        endpoint: true,
        deviceName: true,
        appVersion: true,
        hidePreview: true,
        isActive: true,
        lastSuccessAt: true,
        lastError: true,
        lastSeenAt: true,
      },
    }),
    callInternalApi<{
      capabilities?: Record<string, unknown>;
      activeDevices?: number;
      byTransport?: Record<string, number>;
    }>("/internal/push/status"),
  ]);

  return corsJson(request, {
    capabilities: backendStatus.ok
      ? backendStatus.data.capabilities
      : {
          enabled: true,
          firebaseRequired: false,
          transports: {
            relay_ws: { enabled: true, configured: true, requiresFirebase: false },
            unifiedpush: { enabled: true, configured: true, requiresFirebase: false },
            expo: { enabled: true, configured: true, requiresFirebase: false },
            fcm: { enabled: false, configured: false, requiresFirebase: true },
            apns: { enabled: false, configured: false, requiresFirebase: false },
          },
        },
    devices: rows.map((d) => ({
      id: d.id,
      deviceKey: d.deviceKey,
      isCurrent: d.sessionId === session.sessionId,
      platform: d.platform,
      transport: d.transport,
      hasToken: Boolean(d.token),
      endpointMasked: maskEndpoint(d.endpoint),
      deviceName: d.deviceName,
      appVersion: d.appVersion,
      hidePreview: d.hidePreview,
      isActive: d.isActive,
      lastSuccessAt: d.lastSuccessAt ? d.lastSuccessAt.toISOString() : null,
      lastError: d.lastError,
      lastSeenAt: d.lastSeenAt.toISOString(),
    })),
  });
}
