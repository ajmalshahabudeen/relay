import { NextResponse } from "next/server";

const PRIVATE_LAN_ORIGIN_RE =
  /^(https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|[a-z0-9-]+\.local)|https:\/\/([a-z0-9-]+\.)*ts\.net)(:\d{1,5})?$/i;

export function resolveAllowedCorsOrigin(request: Request): string | null {
  const origin = request.headers.get("origin")?.trim();
  if (!origin) return null;
  if (
    origin.startsWith("relay://") ||
    origin.startsWith("exp://") ||
    origin.startsWith("exps://") ||
    PRIVATE_LAN_ORIGIN_RE.test(origin)
  ) {
    return origin;
  }
  // Allow same-origin requests behind any public reverse proxy (Tailscale, Caddy, Nginx, etc.).
  const reqHost = (
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    ""
  )
    .split(",")[0]
    ?.trim()
    .toLowerCase();
  if (reqHost) {
    try {
      if (new URL(origin).host.toLowerCase() === reqHost) {
        return origin;
      }
    } catch {
      // Ignore malformed Origin header.
    }
  }
  const configured = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (configured.includes(origin)) {
    return origin;
  }
  return null;
}

export function applyCorsHeaders(
  headers: Headers,
  request: Request
): Headers {
  const allowedOrigin = resolveAllowedCorsOrigin(request);
  if (allowedOrigin) {
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Vary", "Origin");
  }
  headers.set(
    "Access-Control-Allow-Methods",
    "GET, POST, PATCH, PUT, DELETE, OPTIONS"
  );
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Relay-Client, Expo-Origin, X-Requested-With, X-Relay-Media-Ticket, X-Media-Ticket, X-Relay-Chunk-Sha256, X-Relay-Ciphertext-Sha256, X-Expected-Sha256, Range"
  );
  headers.set(
    "Access-Control-Expose-Headers",
    "X-Relay-Ciphertext-Sha256, X-Relay-File-Id, X-Relay-Upload-Offset, Content-Length, Content-Disposition, Accept-Ranges, Content-Range"
  );
  headers.set("Cache-Control", "no-store, max-age=0");
  return headers;
}

export function corsJson(
  request: Request,
  data: unknown,
  status = 200
): NextResponse {
  const headers = applyCorsHeaders(new Headers(), request);
  return NextResponse.json(data, { status, headers });
}

export function corsPreflight(request: Request): NextResponse {
  const headers = applyCorsHeaders(new Headers(), request);
  return new NextResponse(null, { status: 204, headers });
}
