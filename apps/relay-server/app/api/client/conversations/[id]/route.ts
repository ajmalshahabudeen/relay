import crypto from "node:crypto";
import { prisma } from "@workspace/db";
import { z } from "zod";
import { getClientSession } from "@/lib/client-session";
import {
  assertConversationMember,
  getConversationMemberIds,
  publishToUsers,
} from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

const permissionsSchema = z
  .object({
    onlyAdminsEditInfo: z.boolean().optional(),
    onlyAdminsSend: z.boolean().optional(),
    onlyAdminsInvite: z.boolean().optional(),
  })
  .strict();

const patchConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  disappearingSeconds: z.number().int().min(0).max(60 * 60 * 24 * 365).nullable().optional(),
  permissionsJson: z.string().max(1000).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  mutedUntil: z.string().datetime().nullable().optional(),
});

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function PATCH(
  request: Request,
  ctx: RouteContext<"/api/client/conversations/[id]">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id } = await ctx.params;
  const member = await assertConversationMember(id, session.user.id);
  if (!member) {
    return corsJson(request, { error: "Not a member of this conversation." }, 403);
  }

  const body = await request.json().catch(() => null);
  const parsed = patchConversationSchema.safeParse(body);
  if (!parsed.success) {
    return corsJson(request, { error: "Invalid update payload." }, 400);
  }
  const input = parsed.data;

  // Per-member settings (pin, archive, mute).
  if (
    input.pinned !== undefined ||
    input.archived !== undefined ||
    input.mutedUntil !== undefined
  ) {
    await prisma.conversationMember.update({
      where: {
        conversationId_userId: { conversationId: id, userId: session.user.id },
      },
      data: {
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        ...(input.archived !== undefined ? { archived: input.archived } : {}),
        ...(input.mutedUntil !== undefined
          ? { mutedUntil: input.mutedUntil ? new Date(input.mutedUntil) : null }
          : {}),
      },
    });
  }

  // Shared conversation metadata (group info, disappearing timer, permissions).
  const wantsConvUpdate =
    input.title !== undefined ||
    input.description !== undefined ||
    input.disappearingSeconds !== undefined ||
    input.permissionsJson !== undefined;

  if (wantsConvUpdate) {
    if (member.conversation.kind === "group" && member.role !== "admin") {
      let onlyAdminsEdit = false;
      try {
        const perms = member.conversation.permissionsJson
          ? (JSON.parse(member.conversation.permissionsJson) as {
              onlyAdminsEditInfo?: boolean;
            })
          : {};
        onlyAdminsEdit = Boolean(perms.onlyAdminsEditInfo);
      } catch {
        onlyAdminsEdit = false;
      }
      if (onlyAdminsEdit || input.permissionsJson !== undefined) {
        return corsJson(request, { error: "Group admin permission required." }, 403);
      }
    }

    let validatedPermissionsJson: string | undefined;
    if (input.permissionsJson !== undefined) {
      let rawPerms: unknown;
      try {
        rawPerms = JSON.parse(input.permissionsJson);
      } catch {
        return corsJson(request, { error: "permissionsJson must be valid JSON." }, 400);
      }
      const parsedPerms = permissionsSchema.safeParse(rawPerms);
      if (!parsedPerms.success) {
        return corsJson(request, { error: "Invalid group permissions object." }, 400);
      }
      validatedPermissionsJson = JSON.stringify(parsedPerms.data);
    }

    const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
    const updated = await prisma.$transaction(async (tx) => {
      const conv = await tx.conversation.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.disappearingSeconds !== undefined
            ? {
                disappearingSeconds:
                  input.disappearingSeconds && input.disappearingSeconds > 0
                    ? input.disappearingSeconds
                    : null,
              }
            : {}),
          ...(validatedPermissionsJson !== undefined
            ? { permissionsJson: validatedPermissionsJson }
            : {}),
        },
      });
      const ev = await tx.messageEvent.create({
        data: {
          eventId,
          schemaVersion: 1,
          conversationId: id,
          actorId: session.user.id,
          type: "conversation.updated",
          payloadJson: JSON.stringify({
            conversationId: id,
            title: conv.title,
            description: conv.description,
            disappearingSeconds: conv.disappearingSeconds,
            permissionsJson: conv.permissionsJson,
          }),
        },
      });
      return { eventSeq: ev.seq.toString() };
    });

    const memberIds = await getConversationMemberIds(id);
    await publishToUsers(memberIds, "chat.conversation", {
      eventId,
      eventSeq: updated.eventSeq,
      op: "UPDATED",
      conversationId: id,
    });
  }

  return corsJson(request, { ok: true, id });
}
