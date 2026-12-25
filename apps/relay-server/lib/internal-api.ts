import { NextResponse } from "next/server";

export function getInternalApiUrl(): string {
  const configured = process.env.INTERNAL_API_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const port = process.env.FASTAPI_PORT?.trim() || "38491";
  return `http://127.0.0.1:${port}`;
}

export function getOpsToken(): string {
  return process.env.OPS_API_TOKEN?.trim() || "";
}

export async function callInternalApi<T = unknown>(
  path: string,
  init: RequestInit = {}
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: string }> {
  const token = getOpsToken();
  if (!token) {
    return {
      ok: false,
      status: 503,
      error: "Server OPS_API_TOKEN is not configured.",
    };
  }

  const url = `${getInternalApiUrl()}${path.startsWith("/") ? path : `/${path}`}`;
  const headers = new Headers(init.headers);
  headers.set("X-Ops-Token", token);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  try {
    const response = await fetch(url, {
      ...init,
      headers,
      cache: "no-store",
    });

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const detail =
        typeof parsed === "object" && parsed !== null
          ? String(
              (parsed as { detail?: unknown; error?: unknown }).detail ||
                (parsed as { detail?: unknown; error?: unknown }).error ||
                response.statusText
            )
          : String(parsed || response.statusText);
      return {
        ok: false,
        status: response.status,
        error: detail,
      };
    }

    return {
      ok: true,
      status: response.status,
      data: parsed as T,
    };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: err instanceof Error ? err.message : "Backend API is unreachable.",
    };
  }
}

export function noStoreJson(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
