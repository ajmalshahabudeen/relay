import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { ImageResponse } from "next/og"
import { SITE } from "@/lib/site"

export const alt = `${SITE.name} — ${SITE.tagline}`
export const size = {
  width: 1200,
  height: 630,
}
export const contentType = "image/png"

const logoData = await readFile(join(process.cwd(), "public/logo.png"), "base64")
const logoSrc = `data:image/png;base64,${logoData}`

export default async function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          background: "#000000",
          padding: 28,
          fontFamily: "sans-serif",
        }}
      >
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            background: "#09090b",
            borderRadius: 48,
            border: "1px solid rgba(255,255,255,0.12)",
            padding: 64,
            position: "relative",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              position: "absolute",
              right: -20,
              bottom: -64,
              fontSize: 280,
              fontWeight: 800,
              letterSpacing: -14,
              color: "rgba(255,255,255,0.05)",
              lineHeight: 0.8,
            }}
          >
            RELAY
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
            <img
              src={logoSrc}
              width={64}
              height={64}
              style={{ borderRadius: 18 }}
              alt=""
            />
            <span
              style={{
                fontSize: 36,
                fontWeight: 800,
                color: "#fafafa",
                letterSpacing: -1,
              }}
            >
              {SITE.name}
            </span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div
              style={{
                fontSize: 78,
                fontWeight: 800,
                color: "#fafafa",
                letterSpacing: -3,
                lineHeight: 0.94,
                maxWidth: 820,
              }}
            >
              {SITE.tagline}
            </div>
            <div
              style={{
                fontSize: 28,
                color: "#a1a1aa",
                letterSpacing: -0.5,
              }}
            >
              Self-hosted · LAN, Tailscale & Cloud · MIT Open Source
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                background: "#a5fb2a",
                color: "#0e0f13",
                fontSize: 22,
                fontWeight: 700,
                borderRadius: 999,
                padding: "12px 26px",
              }}
            >
              Coming soon · Free forever
            </div>
            <span style={{ fontSize: 22, color: "#71717a" }}>
              relay-messaging.vercel.app
            </span>
          </div>
        </div>
      </div>
    ),
    { ...size }
  )
}
