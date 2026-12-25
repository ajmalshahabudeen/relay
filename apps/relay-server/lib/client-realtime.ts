import { prisma } from "@workspace/db";
import { callInternalApi } from "@/lib/internal-api";

export function safeJsonBigInt<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v))
  ) as T;
}

export async function publishToUsers(
  userIds: string[],
  type: string,
  data: Record<string, unknown>
): Promise<void> {
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (uniqueIds.length === 0) return;

  await callInternalApi("/internal/events/publish", {
    method: "POST",
    body: JSON.stringify({
      type,
      targetUserIds: uniqueIds,
      data: safeJsonBigInt(data),
    }),
  }).catch(() => {});
}

export async function getConversationMemberIds(
  conversationId: string
): Promise<string[]> {
  const members = await prisma.conversationMember.findMany({
    where: { conversationId },
    select: { userId: true },
  });
  return members.map((m) => m.userId);
}

export async function assertConversationMember(
  conversationId: string,
  userId: string
) {
  return prisma.conversationMember.findUnique({
    where: {
      conversationId_userId: {
        conversationId,
        userId,
      },
    },
    include: {
      conversation: true,
    },
  });
}

export function serializeUserSummary(u: {
  id: string;
  name: string;
  username: string | null;
  displayUsername: string | null;
  image: string | null;
  age?: number | null;
  bio?: string | null;
  lastSeenAt?: Date | null;
  privacyLastSeen?: string;
  role?: string | null;
  banned?: boolean | null;
}) {
  const showLastSeen = u.privacyLastSeen !== "nobody";
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    displayUsername: u.displayUsername || u.username || u.name,
    image: u.image,
    age: u.age ?? null,
    bio: u.bio ?? null,
    lastSeenAt: showLastSeen && u.lastSeenAt ? u.lastSeenAt.toISOString() : null,
    role: u.role === "admin" ? "admin" : "user",
    banned: Boolean(u.banned),
  };
}
