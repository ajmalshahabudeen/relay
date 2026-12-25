import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";

export async function POST(
  _request: Request,
  ctx: RouteContext<"/api/admin/storage/files/[id]/retry">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }
  const { id } = await ctx.params;
  const res = await callInternalApi(
    `/internal/media/${encodeURIComponent(id)}/retry`,
    { method: "POST" }
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data, res.status);
}
