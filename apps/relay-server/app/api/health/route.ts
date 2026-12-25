import { connection, NextResponse } from "next/server";

export async function GET() {
  await connection();

  return NextResponse.json(
    {
      status: "ok",
      service: "relay-server-web",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
