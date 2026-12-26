import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { publishToUsers, serializeUserSummary } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

const CALL_STATUSES = [
  "created",
  "ringing",
  "connecting",
  "active",
  "answered",
  "ended",
  "declined",
  "busy",
  "missed",
  "timeout",
  "failed",
] as const;

const TERMINAL_STATUSES = new Set<string>([
  "ended",
  "declined",
  "busy",
  "missed",
  "timeout",
  "failed",
]);

const logCallSchema = z.object({
  id: z.string().trim().min(4).max(128).optional(),
  conversationId: z.string().max(128).nullable().optional(),
  calleeId: z.string().min(1).max(128),
  kind: z.enum(["voice", "video"]).default("voice"),
  status: z.enum(CALL_STATUSES).default("missed"),
  durationSec: z.number().int().min(0).max(86400).default(0),
  deviceId: z.string().trim().max(128).optional(),
  endReason: z.string().trim().max(64).optional(),
});

function serializeCall(r: {
  id: string;
  conversationId: string | null;
  callerId: string;
  calleeId: string;
  kind: string;
  status: string;
  stateVersion: number;
  acceptedByUserId: string | null;
  acceptedByDeviceId: string | null;
  ringExpiresAt: Date | null;
  answeredAt: Date | null;
  endReason: string | null;
  durationSec: number;
  startedAt: Date;
  endedAt: Date | null;
}) {
  return {
    id: r.id,
    conversationId: r.conversationId,
    callerId: r.callerId,
    calleeId: r.calleeId,
    kind: r.kind,
    status: r.status,
    stateVersion: r.stateVersion,
    acceptedByUserId: r.acceptedByUserId,
    acceptedByDeviceId: r.acceptedByDeviceId,
    ringExpiresAt: r.ringExpiresAt ? r.ringExpiresAt.toISOString() : null,
    answeredAt: r.answeredAt ? r.answeredAt.toISOString() : null,
    endReason: r.endReason,
    durationSec: r.durationSec,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt ? r.endedAt.toISOString() : null,
  };
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const rows = await prisma.callRecord.findMany({
    where: {
      OR: [{ callerId: session.user.id }, { calleeId: session.user.id }],
    },
    orderBy: { startedAt: "desc" },
    take: 100,
    include: {
      caller: {
        select: {
          id: true,
          name: true,
          username: true,
          displayUsername: true,
          image: true,
          privacyLastSeen: true,
          lastSeenAt: true,
          role: true,
          banned: true,
        },
      },
      callee: {
        select: {
          id: true,
          name: true,
          username: true,
          displayUsername: true,
          image: true,
          privacyLastSeen: true,
          lastSeenAt: true,
          role: true,
          banned: true,
        },
      },
    },
  });

  return corsJson(request, {
    calls: rows.map((r) => ({
      ...serializeCall(r),
      direction: r.callerId === session.user.id ? "outgoing" : "incoming",
      peer: serializeUserSummary(r.callerId === session.user.id ? r.callee : r.caller),
    })),
  });
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const parsed = logCallSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return corsJson(request, { error: "Invalid call payload." }, 400);
  }

  const input = parsed.data;
  const id = input.id || `cal_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const ringTimeoutSec = Math.max(15, Number(process.env.CALL_RING_TIMEOUT_SECONDS || 45));
  const now = new Date();

  const existing = await prisma.callRecord.findUnique({ where: { id } });

  if (!existing) {
    if (input.calleeId === session.user.id) {
      return corsJson(request, { error: "Cannot call yourself." }, 400);
    }
    const callee = await prisma.user.findUnique({
      where: { id: input.calleeId },
      select: { id: true, banned: true },
    });
    if (!callee || callee.banned) {
      return corsJson(request, { error: "Callee not found or inactive." }, 404);
    }
    const block = await prisma.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: session.user.id, blockedId: input.calleeId },
          { blockerId: input.calleeId, blockedId: session.user.id },
        ],
      },
      select: { id: true },
    });
    if (block) {
      return corsJson(request, { error: "Call blocked between users." }, 403);
    }

    const isTerminal = TERMINAL_STATUSES.has(input.status);
    const created = await prisma.callRecord.create({
      data: {
        id,
        conversationId: input.conversationId || null,
        callerId: session.user.id,
        calleeId: input.calleeId,
        kind: input.kind,
        status: input.status,
        durationSec: input.durationSec,
        stateVersion: 1,
        ringExpiresAt:
          input.status === "created" || input.status === "ringing"
            ? new Date(now.getTime() + ringTimeoutSec * 1000)
            : null,
        answeredAt: input.status === "active" || input.status === "answered" ? now : null,
        endReason: isTerminal ? input.endReason || input.status : null,
        endedAt: isTerminal ? now : null,
      },
    });
    return corsJson(request, { ok: true, call: serializeCall(created) }, 201);
  }

  // Strictly enforce participant ownership on updates.
  if (existing.callerId !== session.user.id && existing.calleeId !== session.user.id) {
    return corsJson(request, { error: "Not authorized to update this call." }, 403);
  }

  // Idempotent terminal state handling.
  if (TERMINAL_STATUSES.has(existing.status)) {
    return corsJson(request, {
      ok: true,
      idempotent: true,
      call: serializeCall(existing),
    });
  }

  // Atomic first-accept across devices when transitioning to connecting/active/answered.
  if (
    input.status === "connecting" ||
    input.status === "active" ||
    input.status === "answered"
  ) {
    const actorDevice = input.deviceId || session.sessionId;
    const claim = await prisma.callRecord.updateMany({
      where: {
        id,
        status: { in: ["created", "ringing"] },
      },
      data: {
        status: input.status,
        acceptedByUserId: session.user.id,
        acceptedByDeviceId: actorDevice,
        answeredAt: existing.answeredAt ?? now,
        stateVersion: { increment: 1 },
      },
    });
    const fresh = await prisma.callRecord.findUnique({ where: { id } });
    if (!fresh) {
      return corsJson(request, { error: "Call not found." }, 404);
    }
    if (claim.count === 0) {
      if (fresh.acceptedByDeviceId && fresh.acceptedByDeviceId !== actorDevice) {
        return corsJson(
          request,
          {
            ok: false,
            error: "Call already answered on another device.",
            winnerDeviceId: fresh.acceptedByDeviceId,
            call: serializeCall(fresh),
          },
          409
        );
      }
      // Same device promoting connecting -> active/answered is allowed.
      const promoted = await prisma.callRecord.update({
        where: { id },
        data: {
          status: input.status,
          answeredAt: fresh.answeredAt ?? now,
          stateVersion: { increment: 1 },
        },
      });
      return corsJson(request, { ok: true, call: serializeCall(promoted) });
    }

    await publishToUsers([fresh.callerId, fresh.calleeId], "call.state", {
      callId: fresh.id,
      status: fresh.status,
      acceptedByUserId: fresh.acceptedByUserId,
      acceptedByDeviceId: fresh.acceptedByDeviceId,
      stateVersion: fresh.stateVersion,
    });
    return corsJson(request, { ok: true, call: serializeCall(fresh) });
  }

  const isTerminal = TERMINAL_STATUSES.has(input.status);
  const updated = await prisma.callRecord.update({
    where: { id },
    data: {
      status: input.status,
      durationSec: Math.max(existing.durationSec, input.durationSec),
      endReason: isTerminal ? input.endReason || input.status : existing.endReason,
      endedAt: isTerminal ? now : null,
      stateVersion: { increment: 1 },
    },
  });

  await publishToUsers([updated.callerId, updated.calleeId], "call.state", {
    callId: updated.id,
    status: updated.status,
    endReason: updated.endReason,
    durationSec: updated.durationSec,
    stateVersion: updated.stateVersion,
  });

  return corsJson(request, { ok: true, call: serializeCall(updated) });
}
