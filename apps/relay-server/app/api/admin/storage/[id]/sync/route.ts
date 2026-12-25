import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import type { StorageProviderItem } from "@/lib/storage-types";

export async function POST(
  _request: Request,
  ctx: RouteContext<"/api/admin/storage/[id]/sync">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const { id } = await ctx.params;
  const res = await callInternalApi<StorageProviderItem>(
    `/internal/storage/${encodeURIComponent(id)}/sync`,
    { method: "POST" }
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson({ item: res.data });
}
