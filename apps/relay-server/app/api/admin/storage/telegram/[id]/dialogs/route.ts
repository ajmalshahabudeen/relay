import { getAdminSession } from "@/lib/auth-session";
import { callInternalApi, noStoreJson } from "@/lib/internal-api";
import type { TelegramDialogOption } from "@/lib/storage-types";

export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/admin/storage/telegram/[id]/dialogs">
) {
  const session = await getAdminSession();
  if (!session) {
    return noStoreJson({ error: "Administrator access required." }, 401);
  }

  const { id } = await ctx.params;
  const res = await callInternalApi<{ dialogs: TelegramDialogOption[] }>(
    `/internal/storage/telegram/${encodeURIComponent(id)}/dialogs`
  );
  if (!res.ok) {
    return noStoreJson({ error: res.error }, res.status);
  }
  return noStoreJson(res.data);
}
