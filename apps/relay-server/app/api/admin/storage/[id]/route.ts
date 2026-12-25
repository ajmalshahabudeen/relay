import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import type { StorageProviderItem } from "@/lib/storage-types";

export async function PATCH(
  request: Request,
  ctx: RouteContext<"/api/admin/storage/[id]">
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
    `/internal/storage/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    }
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson({ item: res.data });
}

export async function DELETE(
  request: Request,
  ctx: RouteContext<"/api/admin/storage/[id]">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const { id } = await ctx.params;
  const url = new URL(request.url);
  const logoutTelegram = url.searchParams.get("logoutTelegram") === "true";

  const res = await callInternalApi<{ ok: boolean; id: string }>(
    `/internal/storage/${encodeURIComponent(id)}?logout_telegram=${logoutTelegram ? "true" : "false"}`,
    { method: "DELETE" }
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data);
}
