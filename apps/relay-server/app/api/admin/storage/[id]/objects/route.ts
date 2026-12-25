import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import type { BucketObjectItem } from "@/lib/storage-types";

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/admin/storage/[id]/objects">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const { id } = await ctx.params;
  const url = new URL(request.url);
  const prefix = url.searchParams.get("prefix") || "";
  const limit = url.searchParams.get("limit") || "25";

  const res = await callInternalApi<{ objects: BucketObjectItem[] }>(
    `/internal/storage/${encodeURIComponent(id)}/objects?prefix=${encodeURIComponent(prefix)}&limit=${encodeURIComponent(limit)}`
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data);
}
