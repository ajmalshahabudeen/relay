import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";

export async function GET(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }
  const url = new URL(request.url);
  const limit = url.searchParams.get("limit") || "40";
  const res = await callInternalApi(
    `/internal/media/files?limit=${encodeURIComponent(limit)}`
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data);
}
