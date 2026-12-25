import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function DELETE(
  request: Request,
  ctx: RouteContext<"/api/client/blocks/[userId]">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { userId } = await ctx.params;
  await prisma.userBlock.deleteMany({
    where: { blockerId: session.user.id, blockedId: userId },
  });
  return corsJson(request, { ok: true, userId });
}
