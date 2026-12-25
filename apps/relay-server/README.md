# Relay Server

Self-hosted backend for Relay combining:

- **Next.js web & auth server** (default port `38490`)
- **FastAPI realtime & background API** (default port `38491`, WebSocket at `/ws`)
- **PostgreSQL 17**, **Redis 7**, **Dramatiq worker**, and an **independent health monitor** (internal-only on the Docker network)

## Getting Started

Run the full stack with Docker/Kiri:

```bash
# Windows
apps\relay-server\start-relay-server.bat

# macOS / Linux / WSL / Git Bash
./apps/relay-server/run-relay-server.sh
```

For local Next.js development inside this workspace:

```bash
bun run dev --filter=relay-server
```

## Tailscale Serve (HTTPS + WebSocket)

Because Next.js (`38490`) does not proxy WebSocket upgrades, **both** the web path and the `/ws` path must be proxied to their respective ports when exposing Relay Server over HTTPS with Tailscale Serve.

### Option 1: Subpath hosting (e.g. `https://<host>.ts.net/relay`)

```bash
tailscale serve --bg --set-path=/relay http://127.0.0.1:38490
tailscale serve --bg --set-path=/relay/ws http://127.0.0.1:38491/ws
```

### Option 2: Root hosting (e.g. `https://<host>.ts.net`)

```bash
tailscale serve --bg --set-path=/ http://127.0.0.1:38490
tailscale serve --bg --set-path=/ws http://127.0.0.1:38491/ws
```

### Verify & manage routes

```bash
# Check active routes
tailscale serve status

# Verify Next.js health (expect HTTP 200 JSON)
curl -i https://<host>.ts.net/relay/api/health

# Verify FastAPI WebSocket routing (expect HTTP 403 on an invalid ticket, not a hang/timeout)
curl -i -m 5 \
  -H "Connection: Upgrade" \
  -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" \
  -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
  "https://<host>.ts.net/relay/ws?ticket=invalid"

# Disable individual routes
tailscale serve --set-path=/relay/ws off
tailscale serve --set-path=/relay off
```

> If you also use Relay in a **web browser** over Tailscale (or another public domain), add `ALLOWED_ORIGINS=https://<host>.ts.net` to `apps/relay-server/.env.docker` and restart the stack so Better Auth accepts requests from that exact origin.
> In the Relay mobile app, enter `https://<host>.ts.net/relay` (or `https://<host>.ts.net`) with no port number.
