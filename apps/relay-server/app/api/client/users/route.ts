import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { serializeUserSummary } from "@/lib/client-realtime";
import { corsJson, corsPreflight } from "@/lib/cors";

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const url = new URL(request.url);
  const query = url.searchParams.get("q")?.trim().toLowerCase() ?? "";

  const [users, blocks] = await Promise.all([
    prisma.user.findMany({
      where: {
        OR: [{ banned: false }, { banned: null }],
        ...(query
          ? {
              AND: [
                {
                  OR: [
                    { name: { contains: query, mode: "insensitive" } },
                    { username: { contains: query, mode: "insensitive" } },
                    { displayUsername: { contains: query, mode: "insensitive" } },
                  ],
                },
              ],
            }
          : {}),
      },
      orderBy: [{ name: "asc" }],
      select: {
        id: true,
        name: true,
        username: true,
        displayUsername: true,
        image: true,
        age: true,
        bio: true,
        lastSeenAt: true,
        privacyLastSeen: true,
        role: true,
        banned: true,
      },
    }),
    prisma.userBlock.findMany({
      where: { blockerId: session.user.id },
      select: { blockedId: true },
    }),
  ]);

  const blockedSet = new Set(blocks.map((b) => b.blockedId));

  return corsJson(request, {
    users: users.map((u) => ({
      ...serializeUserSummary(u),
      isSelf: u.id === session.user.id,
      isBlocked: blockedSet.has(u.id),
    })),
  });
}
