import { prisma } from "@workspace/db";
import { getClientSession } from "@/lib/client-session";
import { corsJson, corsPreflight } from "@/lib/cors";
import { getInternalApiUrl, getOpsToken } from "@/lib/internal-api";

const MAX_AVATAR_BYTES = 8 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function serializeUpdatedUser(u: {
  id: string;
  name: string;
  email: string;
  username: string | null;
  displayUsername: string | null;
  image: string | null;
  role: string | null;
  banned: boolean | null;
  age: number | null;
  bio: string | null;
  lastSeenAt: Date | null;
  privacyLastSeen: string;
  privacyReadReceipts: boolean;
  privacyTyping: boolean;
  createdAt: Date;
}) {
  return {
    ...u,
    role: u.role === "admin" ? "admin" : "user",
    banned: Boolean(u.banned),
    lastSeenAt: u.lastSeenAt ? u.lastSeenAt.toISOString() : null,
    createdAt: u.createdAt.toISOString(),
  };
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const opsToken = getOpsToken();
  if (!opsToken) {
    return corsJson(request, { error: "Avatar storage is not configured on the server." }, 503);
  }

  let bytes: ArrayBuffer;
  let contentType = (request.headers.get("content-type") || "").split(";")[0]?.trim().toLowerCase() ?? "";

  try {
    if (contentType === "multipart/form-data") {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return corsJson(request, { error: "Missing image file field." }, 400);
      }
      contentType = (file.type || "image/jpeg").toLowerCase();
      if (file.size > MAX_AVATAR_BYTES) {
        return corsJson(request, { error: "Profile photo must be 8 MB or smaller." }, 413);
      }
      bytes = await file.arrayBuffer();
    } else {
      if (contentType && !ALLOWED_MIME_TYPES.has(contentType)) {
        return corsJson(
          request,
          { error: "Unsupported image format. Choose JPEG, PNG, WebP, or GIF." },
          400
        );
      }
      bytes = await request.arrayBuffer();
    }
  } catch {
    return corsJson(request, { error: "Failed reading uploaded image." }, 400);
  }

  if (bytes.byteLength < 16) {
    return corsJson(request, { error: "Uploaded image is empty or invalid." }, 400);
  }
  if (bytes.byteLength > MAX_AVATAR_BYTES) {
    return corsJson(request, { error: "Profile photo must be 8 MB or smaller." }, 413);
  }

  let uploadRes: Response;
  try {
    uploadRes = await fetch(
      `${getInternalApiUrl()}/internal/avatars/${encodeURIComponent(session.user.id)}`,
      {
        method: "POST",
        headers: {
          "X-Ops-Token": opsToken,
          "Content-Type": contentType || "application/octet-stream",
        },
        body: bytes,
        cache: "no-store",
      }
    );
  } catch {
    return corsJson(request, { error: "Avatar storage backend is unreachable." }, 503);
  }

  const payload = (await uploadRes.json().catch(() => null)) as {
    ok?: boolean;
    filename?: string;
    detail?: string;
    error?: string;
  } | null;

  if (!uploadRes.ok || !payload?.filename) {
    return corsJson(
      request,
      { error: payload?.detail || payload?.error || "Unable to store profile photo." },
      uploadRes.status >= 400 ? uploadRes.status : 500
    );
  }

  const imagePath = `/api/avatars/${encodeURIComponent(payload.filename)}`;
  const updated = await prisma.user.update({
    where: { id: session.user.id },
    data: { image: imagePath },
    select: {
      id: true,
      name: true,
      email: true,
      username: true,
      displayUsername: true,
      image: true,
      role: true,
      banned: true,
      age: true,
      bio: true,
      lastSeenAt: true,
      privacyLastSeen: true,
      privacyReadReceipts: true,
      privacyTyping: true,
      createdAt: true,
    },
  });

  return corsJson(request, {
    ok: true,
    image: imagePath,
    user: serializeUpdatedUser(updated),
  });
}

export async function DELETE(request: Request) {
  const session = await getClientSession(request);
  if (!session) {
    return corsJson(request, { error: "Authentication required." }, 401);
  }

  const opsToken = getOpsToken();
  if (opsToken) {
    await fetch(
      `${getInternalApiUrl()}/internal/avatars/${encodeURIComponent(session.user.id)}`,
      {
        method: "DELETE",
        headers: { "X-Ops-Token": opsToken },
        cache: "no-store",
      }
    ).catch(() => {});
  }

  const updated = await prisma.user.update({
    where: { id: session.user.id },
    data: { image: null },
    select: {
      id: true,
      name: true,
      email: true,
      username: true,
      displayUsername: true,
      image: true,
      role: true,
      banned: true,
      age: true,
      bio: true,
      lastSeenAt: true,
      privacyLastSeen: true,
      privacyReadReceipts: true,
      privacyTyping: true,
      createdAt: true,
    },
  });

  return corsJson(request, {
    ok: true,
    image: null,
    user: serializeUpdatedUser(updated),
  });
}
