import { prisma } from "@workspace/db";
import { connection, NextResponse } from "next/server";

type CheckResult = {
  ok: boolean;
  latencyMs: number;
  error?: string;
};

async function checkDatabase(): Promise<CheckResult> {
  const started = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : "Database check failed",
    };
  }
}

async function checkApi(): Promise<CheckResult> {
  const started = Date.now();
  const baseUrl = (
    process.env.INTERNAL_API_URL || "http://api:38491"
  ).replace(/\/+$/, "");

  try {
    const response = await fetch(`${baseUrl}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: `HTTP ${response.status}`,
      };
    }
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : "API check failed",
    };
  }
}

export async function GET() {
  await connection();

  const [database, api] = await Promise.all([checkDatabase(), checkApi()]);
  const ok = database.ok && api.ok;

  return NextResponse.json(
    {
      status: ok ? "ready" : "degraded",
      service: "relay-server-web",
      timestamp: new Date().toISOString(),
      checks: {
        database,
        api,
      },
    },
    {
      status: ok ? 200 : 503,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
