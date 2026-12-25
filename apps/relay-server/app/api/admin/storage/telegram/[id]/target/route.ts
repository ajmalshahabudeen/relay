import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import type { StorageProviderItem } from "@/lib/storage-types";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/admin/storage/telegram/[id]/target">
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

  const res = await callInternalApi<StorageProviderItem>(
    `/internal/storage/telegram/${encodeURIComponent(id)}/target`,
    {
      method: "POST",
      body: JSON.stringify(body),
    }
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson({ item: res.data });
}
