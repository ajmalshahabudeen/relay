import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import { serializeUserSummary } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

const createStatusSchema = z.object({
  kind: z.enum(["text", "image"]).default("text"),
  text: z.string().trim().max(700).default(""),
  bgColor: z.string().trim().max(24).default("#0E0F13"),
  mediaRef: z.string().trim().max(512).nullable().optional(),
  audience: z.enum(["contacts", "selected", "except"]).default("contacts"),
  hoursToLive: z.number().int().min(1).max(168).default(24),
  viewStatusId: z.string().trim().min(1).max(128).optional(),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const now = new Date();
  const [blocks, sharedMemberships, rows] = await Promise.all([
    prisma.userBlock.findMany({
      where: {
        OR: [{ blockerId: session.user.id }, { blockedId: session.user.id }],
      },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.conversationMember.findMany({
      where: {
        conversation: {
          members: { some: { userId: session.user.id } },
        },
      },
      select: { userId: true },
      distinct: ["userId"],
    }),
    prisma.statusUpdate.findMany({
      where: { expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        author: {
          select: {
            id: true,
            name: true,
            username: true,
            displayUsername: true,
            image: true,
            lastSeenAt: true,
            privacyLastSeen: true,
            role: true,
            banned: true,
          },
        },
        views: {
          where: { viewerId: session.user.id },
          select: { viewedAt: true },
          take: 1,
        },
      },
    }),
  ]);

  const blockedIds = new Set<string>();
  for (const b of blocks) {
    blockedIds.add(b.blockerId === session.user.id ? b.blockedId : b.blockerId);
  }
  const contactIds = new Set(sharedMemberships.map((m) => m.userId));

  const visible = rows.filter((s) => {
    if (s.authorId === session.user.id) return true;
    if (blockedIds.has(s.authorId)) return false;
    if (s.author.banned) return false;
    // Contacts audience: users sharing at least one conversation; selected/except restricted until explicit allow/deny list is added.
    if (s.audience === "contacts") return contactIds.has(s.authorId);
    return false;
  });

  return corsJson(request, {
    statuses: visible.map((s) => ({
      id: s.id,
      authorId: s.authorId,
      author: serializeUserSummary(s.author),
      kind: s.kind,
      text: s.text,
      bgColor: s.bgColor,
      mediaRef: s.mediaRef,
      audience: s.audience,
      viewed: s.views.length > 0,
      viewedAt: s.views[0]?.viewedAt ? s.views[0].viewedAt.toISOString() : null,
      expiresAt: s.expiresAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const parsed = createStatusSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return corsJson(
      request,
      { error: parsed.error.issues[0]?.message || "Invalid status update." },
      400
    );
  }

  // Backward-compatible StatusView recording via POST { viewStatusId }.
  if (parsed.data.viewStatusId) {
    const status = await prisma.statusUpdate.findUnique({
      where: { id: parsed.data.viewStatusId },
      select: { id: true },
    });
    if (!status) {
      return corsJson(request, { error: "Status update not found." }, 404);
    }
    await prisma.statusView.upsert({
      where: {
        statusId_viewerId: {
          statusId: parsed.data.viewStatusId,
          viewerId: session.user.id,
        },
      },
      update: { viewedAt: new Date() },
      create: {
        id: `stv_${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`,
        statusId: parsed.data.viewStatusId,
        viewerId: session.user.id,
      },
    });
    return corsJson(request, { ok: true, viewed: true, statusId: parsed.data.viewStatusId });
  }

  if (parsed.data.kind === "text" && !parsed.data.text) {
    return corsJson(request, { error: "Status text is required." }, 400);
  }
  if (parsed.data.kind === "image" && !parsed.data.mediaRef && !parsed.data.text) {
    return corsJson(request, { error: "Image mediaRef is required for image status." }, 400);
  }

  const id = `sts_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const expiresAt = new Date(Date.now() + parsed.data.hoursToLive * 3600 * 1000);
  const created = await prisma.statusUpdate.create({
    data: {
      id,
      authorId: session.user.id,
      kind: parsed.data.kind,
      text: parsed.data.text,
      bgColor: parsed.data.bgColor,
      mediaRef: parsed.data.mediaRef ?? null,
      audience: parsed.data.audience,
      expiresAt,
    },
  });

  return corsJson(
    request,
    {
      status: {
        id: created.id,
        authorId: created.authorId,
        kind: created.kind,
        text: created.text,
        bgColor: created.bgColor,
        mediaRef: created.mediaRef,
        audience: created.audience,
        expiresAt: created.expiresAt.toISOString(),
        createdAt: created.createdAt.toISOString(),
      },
    },
    201
  );
}
