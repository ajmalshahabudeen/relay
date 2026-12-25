import { prisma } from "@workspace/db";
import { corsJson, corsPreflight } from "@/lib/cors";

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

/**
 * Private-network registration helper checking whether a username or email is free.
 * Returns only boolean availability flags — never exposes account details.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawUsername = url.searchParams.get("username")?.trim().toLowerCase() ?? "";
  const rawEmail = url.searchParams.get("email")?.trim().toLowerCase() ?? "";

  if (!rawUsername && !rawEmail) {
    return corsJson(request, { error: "Provide username or email to check." }, 400);
  }

  const result: { usernameAvailable?: boolean; emailAvailable?: boolean } = {};

  if (rawUsername) {
    if (!USERNAME_RE.test(rawUsername)) {
      return corsJson(request, { error: "Invalid username format." }, 400);
    }
    const syntheticEmail = `${rawUsername}@username.relay.local`;
    const [byUsername, bySyntheticEmail] = await Promise.all([
      prisma.user.findUnique({ where: { username: rawUsername }, select: { id: true } }),
      prisma.user.findUnique({ where: { email: syntheticEmail }, select: { id: true } }),
    ]);
    result.usernameAvailable = !byUsername && !bySyntheticEmail;
  }

  if (rawEmail) {
    if (!EMAIL_RE.test(rawEmail)) {
      return corsJson(request, { error: "Invalid email format." }, 400);
    }
    const existing = await prisma.user.findUnique({
      where: { email: rawEmail },
      select: { id: true },
    });
    result.emailAvailable = !existing;
  }

  return corsJson(request, result);
}
