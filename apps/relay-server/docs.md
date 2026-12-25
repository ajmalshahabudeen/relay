# `apps/relay-server` Documentation

Self-hosted Relay server combining a Next.js 16 web/auth server (`38490`), a FastAPI Python backend (`38491`), a Dramatiq background worker, an independent DB & Redis health-monitor/auto-recovery daemon, PostgreSQL 17, and Redis 7 orchestrated with Docker Compose for Kiri (`https://docs.runkiri.com/`).

Only Next.js (`38490`) and FastAPI (`38491`) publish ports externally; PostgreSQL (`5432`), Redis (`6379`), the Dramatiq worker, and the health monitor stay strictly internal on the `relay-net` bridge network.

## Files & Purposes

- `package.json`: Next.js 16.5.3 workspace app (`relay-server`) depending on `@workspace/db`, `@workspace/auth`, `@workspace/mail`, `@workspace/ui`, `@phosphor-icons/react`, `motion`, `react-hook-form`, `@hookform/resolvers`, `zod`, `sonner`, and `next-themes`, configured for port `38490` with `dev`, `build`, `start`, `lint`, and `typecheck` scripts and `@workspace/{eslint-config,typescript-config}` + `@tailwindcss/postcss` devDeps. Created with `create-next-app` and aligned with `apps/web` Turborepo config.
- `postcss.config.mjs`: Re-exports `@workspace/ui/postcss.config` for Tailwind CSS v4 processing matching `apps/web`. Created manually.
- `components.json`: shadcn `aria-luma` configuration using `phosphor` icons and `@workspace/ui/*` aliases matching `apps/web`. Created manually.
- `proxy.ts`: Next.js 16 Proxy guarding `/dashboard` and `/dashboard/:path*` via optimistic `getSessionCookie` redirect to `/login?next=...` and applying `Cache-Control: no-store` plus security response headers. Full DB session/role checks run in `app/dashboard/layout.tsx`. Created manually.
- `next.config.ts`: Enables `output: "standalone"`, `outputFileTracingRoot` pointing to the monorepo root, `transpilePackages` for `@workspace/{db,auth,mail,ui}`, `serverExternalPackages` for `pg`, `@prisma/adapter-pg`, and `nodemailer`, plus Cache Components and Partial Prefetching (CSS handled via `postcss.config.mjs`).
- `Dockerfile.web`: Multi-stage Dockerfile (built from repo root context `../..`) installing dependencies with `bun install --frozen-lockfile --ignore-scripts`, generating the Prisma 7 client with Node, building `relay-server` with `bun run build --filter=relay-server`, stripping any copied `.env*` files from standalone output, and providing `migrator`, `dev`, and non-root `runner` targets.
- `redis-start.sh`: Self-healing Redis 7 startup wrapper mounted read-only into `relay-server-redis`; validates Redis 7 manifest AOF (and legacy AOF) with `redis-check-aof`, preserves a forensic copy if corrupted, and runs `redis-check-aof --fix` before launching `redis-server`. Created manually.
- `compose.yaml`: Primary Kiri/Docker Compose stack defining `relay-net`, persistent volumes (`relay_postgres_data`, `relay_redis_data`, `relay_backups`), internal-only `postgres` / `redis` / `worker` / `health-monitor`, one-shot `db-push` Prisma schema sync, and externally exposed `api` (`38491`) and `web` (`38490`, forwarding optional `ADMIN_SETUP_TOKEN`).
- `compose.dev.yaml`: Development hot-reload overlay (`--dev`) mounting Next.js/workspace source (including `app`, `components`, `lib`, `proxy.ts`, `postcss.config.mjs`, `components.json`) and FastAPI backend source with `uvicorn --reload` (including `health-monitor`).
- `.env.docker.example`: Template copied to `.env.docker` on first run by the launch scripts with CSPRNG-generated hex secrets for `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `BETTER_AUTH_SECRET`, and `OPS_API_TOKEN`, optional `ADMIN_SETUP_TOKEN`, plus health-monitor/backup/auto-repair thresholds.
- `run-relay-server.sh`: One-click Bash launcher for macOS/Linux/WSL/Git Bash with `ERR`/`INT`/`TERM` traps, Kiri detection & auto-start, secret generation (including `OPS_API_TOKEN`), port-conflict checks, Compose validation, health polling, and failure diagnostics.
- `start-relay-server.bat`: One-click Windows batch launcher that invokes `scripts/start-relay-server.ps1` via `pwsh.exe` or `powershell.exe` with clean pause-on-error handling.
- `eslint.config.mjs`: ESLint 10 config importing `nextJsConfig` from `@workspace/eslint-config/next-js` (matching `apps/web`).
- `tsconfig.json`: TypeScript configuration extending `@workspace/typescript-config/nextjs.json` with `@/*` and `@workspace/ui/*` path aliases (matching `apps/web`).
- `AGENTS.md` / `README.md`: Next.js agent rules and starter README.
- Subfolders: `app/` (Next.js routes, auth pages, protected dashboard, API handlers), `components/` (providers, auth forms, dashboard shell), `lib/` (Zod schemas, error/redirect helpers, server session DAL), `backend/` (FastAPI + Dramatiq + health monitor), `scripts/` (Windows PowerShell launcher), `public/` (Relay logo & icon assets).
