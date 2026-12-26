# `apps/relay-server/scripts` Documentation

Platform helper scripts invoked by the one-click Relay Server launchers.

## Files & Purposes

- `start-relay-server.ps1`: PowerShell launcher (compatible with PowerShell 7 and Windows PowerShell 5.1) invoked by `../start-relay-server.bat`. Uses `Set-StrictMode -Version Latest` and `try`/`catch`/`finally` error handling to detect/start Kiri, generate CSPRNG secrets in `.env.docker` (including `OPS_API_TOKEN`, `STORAGE_ENCRYPTION_KEY`, and 32-byte hex `TURN_SECRET` when missing or placeholder), verify required files (`redis-start.sh`, Compose files, Dockerfiles), check port conflicts (`38490`/`38491`), validate Compose config, build and start containers (including `health-monitor`), verify health/readiness endpoints, and dump diagnostics on failure. Updated on 2026-12-26.
