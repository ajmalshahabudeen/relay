import { NextResponse } from "next/server";
import { applyCorsHeaders, corsPreflight } from "@/lib/cors";
import { getInternalApiUrl, getOpsToken } from "@/lib/internal-api";

const SAFE_AVATAR_FILENAME_RE = /^[A-Za-z0-9_-]{1,160}\.(jpg|png|webp|gif)$/;

export async function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/avatars/[filename]">
) {
  const { filename } = await ctx.params;
  if (!SAFE_AVATAR_FILENAME_RE.test(filename)) {
    const headers = applyCorsHeaders(new Headers(), request);
    return NextResponse.json({ error: "Invalid avatar filename." }, { status: 400, headers });
  }

  const opsToken = getOpsToken();
  if (!opsToken) {
    const headers = applyCorsHeaders(new Headers(), request);
    return NextResponse.json({ error: "Avatar storage unavailable." }, { status: 503, headers });
  }

  let upstream: Response;
  try {
    upstream = await fetch(
      `${getInternalApiUrl()}/internal/avatars/${encodeURIComponent(filename)}`,
      {
        headers: { "X-Ops-Token": opsToken },
        cache: "no-store",
      }
    );
  } catch {
    const headers = applyCorsHeaders(new Headers(), request);
    return NextResponse.json({ error: "Avatar storage unreachable." }, { status: 503, headers });
  }

  if (!upstream.ok || !upstream.body) {
    const headers = applyCorsHeaders(new Headers(), request);
    return NextResponse.json(
      { error: "Profile photo not found." },
      { status: upstream.status === 404 ? 404 : 502, headers }
    );
  }

  const headers = applyCorsHeaders(new Headers(), request);
  headers.set(
    "Content-Type",
    upstream.headers.get("content-type") || "application/octet-stream"
  );
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("X-Content-Type-Options", "nosniff");

  return new NextResponse(upstream.body, {
    status: 200,
    headers,
  });
}
