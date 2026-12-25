import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";

export async function GET(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }
  const url = new URL(request.url);
  const sizeBytes = url.searchParams.get("sizeBytes") || String(10 * 1024 * 1024);
  const res = await callInternalApi(
    `/internal/storage/routing?size_bytes=${encodeURIComponent(sizeBytes)}`
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data);
}
