import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";
import { callInternalApi } from "@/lib/internal-api";

const registerPushSchema = z.object({
  deviceKey: z.string().trim().min(4).max(128),
  platform: z.enum(["android", "ios", "web"]).default("android"),
  transport: z
    .enum(["relay_local", "unifiedpush", "expo", "fcm", "apns", "webpush"])
    .default("relay_local"),
  token: z.string().trim().max(4096).nullable().optional(),
  voipToken: z.string().trim().max(4096).nullable().optional(),
  endpoint: z.string().trim().max(1024).nullable().optional(),
  p256dh: z.string().trim().max(512).nullable().optional(),
  authKey: z.string().trim().max(512).nullable().optional(),
  deviceName: z.string().trim().max(120).nullable().optional(),
  appVersion: z.string().trim().max(32).nullable().optional(),
  hidePreview: z.boolean().optional(),
  quietHoursStart: z.string().trim().max(8).nullable().optional(),
  quietHoursEnd: z.string().trim().max(8).nullable().optional(),
  timezone: z.string().trim().max(64).nullable().optional(),
  isActive: z.boolean().optional(),
});

const deletePushSchema = z.object({
  deviceKey: z.string().trim().min(4).max(128),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = registerPushSchema.safeParse(rawBody);
  if (!parsed.success) {
    return corsJson(
      request,
      { error: parsed.error.issues[0]?.message || "Invalid push registration payload." },
      400
    );
  }

  const input = parsed.data;
  if (input.transport === "unifiedpush") {
    if (!input.endpoint) {
      return corsJson(
        request,
        { error: "A push endpoint URL is required for UnifiedPush / ntfy." },
        400
      );
    }
    const check = await callInternalApi<{ ok: boolean; error?: string | null }>(
      "/internal/push/validate-endpoint",
      {
        method: "POST",
        body: JSON.stringify({ endpoint: input.endpoint }),
      }
    );
    if (!check.ok) {
      return corsJson(request, { error: check.error }, 503);
    }
    if (!check.data.ok) {
      return corsJson(
        request,
        { error: check.data.error || "Invalid push endpoint URL." },
        400
      );
    }
  } else if (
    (input.transport === "fcm" ||
      input.transport === "apns" ||
      input.transport === "expo") &&
    !input.token
  ) {
    return corsJson(
      request,
      { error: `A device token is required for ${input.transport} notifications.` },
      400
    );
  }

  const now = new Date();
  const id = `pdv_${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`;

  const saved = await prisma.pushDevice.upsert({
    where: {
      userId_deviceKey: {
        userId: session.user.id,
        deviceKey: input.deviceKey,
      },
    },
    update: {
      sessionId: session.sessionId,
      platform: input.platform,
      transport: input.transport,
      token: input.token ?? null,
      ...(input.voipToken !== undefined ? { voipToken: input.voipToken } : {}),
      endpoint: input.endpoint ?? null,
      p256dh: input.p256dh ?? null,
      authKey: input.authKey ?? null,
      deviceName: input.deviceName ?? null,
      appVersion: input.appVersion ?? null,
      ...(input.hidePreview !== undefined ? { hidePreview: input.hidePreview } : {}),
      ...(input.quietHoursStart !== undefined
        ? { quietHoursStart: input.quietHoursStart }
        : {}),
      ...(input.quietHoursEnd !== undefined ? { quietHoursEnd: input.quietHoursEnd } : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      isActive: input.isActive ?? true,
      lastError: null,
      lastSeenAt: now,
    },
    create: {
      id,
      userId: session.user.id,
      deviceKey: input.deviceKey,
      sessionId: session.sessionId,
      platform: input.platform,
      transport: input.transport,
      token: input.token ?? null,
      voipToken: input.voipToken ?? null,
      endpoint: input.endpoint ?? null,
      p256dh: input.p256dh ?? null,
      authKey: input.authKey ?? null,
      deviceName: input.deviceName ?? null,
      appVersion: input.appVersion ?? null,
      hidePreview: input.hidePreview ?? true,
      quietHoursStart: input.quietHoursStart ?? null,
      quietHoursEnd: input.quietHoursEnd ?? null,
      timezone: input.timezone ?? null,
      isActive: input.isActive ?? true,
      lastSeenAt: now,
    },
    select: {
      id: true,
      deviceKey: true,
      platform: true,
      transport: true,
      endpoint: true,
      voipToken: true,
      deviceName: true,
      appVersion: true,
      hidePreview: true,
      quietHoursStart: true,
      quietHoursEnd: true,
      timezone: true,
      isActive: true,
      lastSuccessAt: true,
      lastError: true,
      lastSeenAt: true,
    },
  });

  return corsJson(request, {
    ok: true,
    device: {
      ...saved,
      hasToken: Boolean(input.token),
      hasVoipToken: Boolean(saved.voipToken),
      voipToken: undefined,
      lastSuccessAt: saved.lastSuccessAt ? saved.lastSuccessAt.toISOString() : null,
      lastSeenAt: saved.lastSeenAt.toISOString(),
    },
  });
}

export async function DELETE(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const url = new URL(request.url);
  const queryKey = url.searchParams.get("deviceKey")?.trim();
  const body = queryKey ? { deviceKey: queryKey } : await request.json().catch(() => null);
  const parsed = deletePushSchema.safeParse(body);
  if (!parsed.success) {
    return corsJson(request, { error: "deviceKey is required." }, 400);
  }

  await prisma.pushDevice.updateMany({
    where: {
      userId: session.user.id,
      deviceKey: parsed.data.deviceKey,
    },
    data: {
      isActive: false,
      token: null,
      endpoint: null,
    },
  });

  return corsJson(request, { ok: true });
}
