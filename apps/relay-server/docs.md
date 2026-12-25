# `apps/relay-server` Documentation

Self-hosted Relay server combining a Next.js 16 web/auth server (`38490`), a FastAPI Python backend (`38491`), a Dramatiq background worker, an independent DB & Redis health-monitor/auto-recovery daemon, PostgreSQL 17, and Redis 7 orchestrated with Docker Compose for Kiri (`https://docs.runkiri.com/`).

Only Next.js (`38490`) and FastAPI (`38491`) publish ports externally; PostgreSQL (`5432`), Redis (`6379`), the Dramatiq worker, and the health monitor stay strictly internal on the `relay-net` bridge network.

## Files & Purposes

- `package.json`: Next.js 16.5.3 workspace app (`relay-server`) depending on `@workspace/db`, `@workspace/auth`, `@workspace/mail`, and `@workspace/ui`, configured for port `38490` with `dev`, `build`, `start`, `lint`, and `typecheck` scripts. Created with `create-next-app` and extended with workspace deps and port `38490`.
- `next.config.ts`: Enables `output: "standalone"`, `outputFileTracingRoot` pointing to the monorepo root, `transpilePackages` for `@workspace/{db,auth,mail,ui}`, `serverExternalPackages` for `pg`, `@prisma/adapter-pg`, and `nodemailer`, plus existing Turbopack/Cache Components settings.
- `Dockerfile.web`: Multi-stage Dockerfile (built from repo root context `../..`) installing dependencies with `bun install --frozen-lockfile --ignore-scripts`, generating the Prisma 7 client with Node, building `relay-server` with `bun run build --filter=relay-server`, stripping any copied `.env*` files from standalone output, and providing `migrator`, `dev`, and non-root `runner` targets.
- `redis-start.sh`: Self-healing Redis 7 startup wrapper mounted read-only into `relay-server-redis`; validates Redis 7 manifest AOF (and legacy AOF) with `redis-check-aof`, preserves a forensic copy if corrupted, and runs `redis-check-aof --fix` before launching `redis-server`. Created manually.
- `compose.yaml`: Primary Kiri/Docker Compose stack defining `relay-net`, persistent volumes (`relay_postgres_data`, `relay_redis_data`, `relay_backups`), internal-only `postgres` / `redis` / `worker` / `health-monitor`, one-shot `db-push` Prisma schema sync, and externally exposed `api` (`38491`) and `web` (`38490`).
- `compose.dev.yaml`: Development hot-reload overlay (`--dev`) mounting Next.js/workspace source and FastAPI backend source with `uvicorn --reload` (including `health-monitor`).
- `.env.docker.example`: Template copied to `.env.docker` on first run by the launch scripts with CSPRNG-generated hex secrets for `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `BETTER_AUTH_SECRET`, and `OPS_API_TOKEN`, plus health-monitor/backup/auto-repair thresholds.
- `run-relay-server.sh`: One-click Bash launcher for macOS/Linux/WSL/Git Bash with `ERR`/`INT`/`TERM` traps, Kiri detection & auto-start, secret generation (including `OPS_API_TOKEN`), port-conflict checks, Compose validation, health polling, and failure diagnostics.
- `start-relay-server.bat`: One-click Windows batch launcher that invokes `scripts/start-relay-server.ps1` via `pwsh.exe` or `powershell.exe` with clean pause-on-error handling.
- `eslint.config.mjs`: ESLint 10 config using `eslint-config-next/core-web-vitals` and `typescript`.
- `tsconfig.json`: TypeScript configuration for Next.js App Router.
- `AGENTS.md` / `README.md`: Next.js agent rules and starter README.
- Subfolders: `app/` (Next.js routes & API handlers), `backend/` (FastAPI + Dramatiq + health monitor), `scripts/` (Windows PowerShell launcher), `public/` (static SVG assets).
