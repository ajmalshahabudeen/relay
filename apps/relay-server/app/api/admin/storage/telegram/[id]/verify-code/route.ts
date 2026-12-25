import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import type { StorageProviderItem } from "@/lib/storage-types";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/admin/storage/telegram/[id]/verify-code">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const { id } = await ctx.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return noStoreJson({ error: "Invalid JSON request body." }, 400);
  }

  const res = await callInternalApi<{
    phase: string;
    hint?: string | null;
    item: StorageProviderItem;
  }>(`/internal/storage/telegram/${encodeURIComponent(id)}/verify-code`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data);
}
