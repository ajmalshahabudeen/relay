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

const voteSchema = z.object({
  optionId: z.string().min(1).max(64),
});

type PollPayload = {
  question: string;
  allowMultiple?: boolean;
  options: { id: string; text: string; votes: string[] }[];
};

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/client/messages/[id]/poll-vote">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { id: messageId } = await ctx.params;
  const msg = await prisma.message.findUnique({ where: { id: messageId } });
  if (!msg || msg.kind !== "poll" || !msg.pollJson) {
    return corsJson(request, { error: "Poll message not found." }, 404);
  }
  if (msg.deletedForEveryoneAt) {
    return corsJson(request, { error: "Cannot vote on a deleted poll." }, 400);
  }
  const member = await assertConversationMember(msg.conversationId, session.user.id);
  if (!member) {
    return corsJson(request, { error: "Forbidden." }, 403);
  }

  const parsed = voteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return corsJson(request, { error: "optionId required." }, 400);
  }

  let poll: PollPayload;
  try {
    poll = JSON.parse(msg.pollJson) as PollPayload;
  } catch {
    return corsJson(request, { error: "Malformed poll payload." }, 400);
  }

  if (!poll.options.some((o) => o.id === parsed.data.optionId)) {
    return corsJson(request, { error: "Unknown poll option." }, 400);
  }

  const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
  const res = await prisma.$transaction(async (tx) => {
    // Atomic normalized PollVote rows prevent lost updates under concurrent voting.
    const existingVote = await tx.pollVote.findUnique({
      where: {
        messageId_optionId_userId: {
          messageId,
          optionId: parsed.data.optionId,
          userId: session.user.id,
        },
      },
    });

    if (existingVote) {
      await tx.pollVote.delete({ where: { id: existingVote.id } });
    } else {
      if (!poll.allowMultiple) {
        await tx.pollVote.deleteMany({
          where: { messageId, userId: session.user.id },
        });
      }
      await tx.pollVote.create({
        data: {
          id: `pv_${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`,
          messageId,
          optionId: parsed.data.optionId,
          userId: session.user.id,
        },
      });
    }

    const allVotes = await tx.pollVote.findMany({
      where: { messageId },
      select: { optionId: true, userId: true },
    });
    const votesByOption = new Map<string, string[]>();
    for (const v of allVotes) {
      const list = votesByOption.get(v.optionId) ?? [];
      list.push(v.userId);
      votesByOption.set(v.optionId, list);
    }

    const updatedPollJson = JSON.stringify({
      ...poll,
      options: poll.options.map((opt) => ({
        ...opt,
        votes: votesByOption.get(opt.id) ?? [],
      })),
    });

    await tx.message.update({
      where: { id: messageId },
      data: { pollJson: updatedPollJson, version: { increment: 1 } },
    });
    const ev = await tx.messageEvent.create({
      data: {
        eventId,
        schemaVersion: 1,
        conversationId: msg.conversationId,
        messageId,
        actorId: session.user.id,
        type: "poll.voted",
        payloadJson: JSON.stringify({
          messageId,
          conversationId: msg.conversationId,
          pollJson: updatedPollJson,
        }),
      },
    });
    return { updatedPollJson, eventSeq: ev.seq.toString() };
  });

  const memberIds = await getConversationMemberIds(msg.conversationId);
  await publishToUsers(memberIds, "chat.event", {
    eventId,
    eventSeq: res.eventSeq,
    type: "poll.voted",
    conversationId: msg.conversationId,
    messageId,
    pollJson: res.updatedPollJson,
  });

  return corsJson(request, {
    ok: true,
    pollJson: res.updatedPollJson,
    eventId,
    eventSeq: res.eventSeq,
  });
}
