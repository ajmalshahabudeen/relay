import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import type { StorageProviderItem } from "@/lib/storage-types";

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return noStoreJson({ error: "Invalid JSON request body." }, 400);
  }

  const res = await callInternalApi<{ phase: string; item: StorageProviderItem }>(
    "/internal/storage/telegram/start",
    {
      method: "POST",
      body: JSON.stringify({
        ...body,
        createdById: session.user.id,
      }),
    }
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data, res.status);
}
