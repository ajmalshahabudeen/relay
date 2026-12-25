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

  const nextOptions = poll.options.map((opt) => {
    const votes = Array.isArray(opt.votes) ? [...opt.votes] : [];
    const hasVoted = votes.includes(session.user.id);
    if (opt.id === parsed.data.optionId) {
      return {
        ...opt,
        votes: hasVoted
          ? votes.filter((u) => u !== session.user.id)
          : [...votes, session.user.id],
      };
    }
    if (!poll.allowMultiple && hasVoted) {
      return { ...opt, votes: votes.filter((u) => u !== session.user.id) };
    }
    return { ...opt, votes };
  });

  const updatedPollJson = JSON.stringify({ ...poll, options: nextOptions });
  const ev = await prisma.$transaction(async (tx) => {
    await tx.message.update({
      where: { id: messageId },
      data: { pollJson: updatedPollJson },
    });
    return tx.messageEvent.create({
      data: {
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
  });

  const memberIds = await getConversationMemberIds(msg.conversationId);
  await publishToUsers(memberIds, "chat.event", {
    eventSeq: ev.seq.toString(),
    type: "poll.voted",
    conversationId: msg.conversationId,
    messageId,
    pollJson: updatedPollJson,
  });

  return corsJson(request, {
    ok: true,
    pollJson: updatedPollJson,
    eventSeq: ev.seq.toString(),
  });
}
