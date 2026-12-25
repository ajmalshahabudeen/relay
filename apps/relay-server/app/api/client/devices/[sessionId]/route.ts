import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function DELETE(
  request: Request,
  ctx: RouteContext<"/api/client/devices/[sessionId]">
) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }
  const { sessionId } = await ctx.params;
  await prisma.$transaction([
    prisma.pushDevice.updateMany({
      where: { sessionId, userId: session.user.id },
      data: { isActive: false },
    }),
    prisma.session.deleteMany({
      where: { id: sessionId, userId: session.user.id },
    }),
  ]);
  return corsJson(request, { ok: true, id: sessionId });
}
