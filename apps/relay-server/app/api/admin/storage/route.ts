import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import type { StorageListResponse, StorageProviderItem } from "@/lib/storage-types";

export async function GET() {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const res = await callInternalApi<StorageListResponse>("/internal/storage");
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data);
}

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

  const provider = String(body.provider || "").trim().toLowerCase();
  if (provider !== "s3" && provider !== "r2" && provider !== "gdrive") {
    return noStoreJson({ error: "Unsupported storage provider." }, 400);
  }

  const res = await callInternalApi<StorageProviderItem>(
    `/internal/storage/${provider}`,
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
  return noStoreJson({ item: res.data }, res.status);
}
