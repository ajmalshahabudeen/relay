#!/bin/sh
set -eu

# Self-healing Redis 7 startup wrapper.
# Checks AOF integrity (both Redis 7 manifest AOF and legacy single-file AOF).
# If corruption is detected, preserves a forensic copy before running `redis-check-aof --fix`.

DATA_DIR="/data"
AOF_MANIFEST="${DATA_DIR}/appendonlydir/appendonly.aof.manifest"
LEGACY_AOF="${DATA_DIR}/appendonly.aof"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

if [ -f "$AOF_MANIFEST" ]; then
  if ! redis-check-aof "$AOF_MANIFEST" >/dev/null 2>&1; then
    echo "[redis-self-heal] Corrupt Redis 7 AOF detected at ${AOF_MANIFEST}; backing up before repair..." >&2
    cp -a "${DATA_DIR}/appendonlydir" "${DATA_DIR}/corrupt-aof-${TIMESTAMP}" || true
    printf 'y\n' | redis-check-aof --fix "$AOF_MANIFEST" || {
      echo "[redis-self-heal] AOF repair failed; verify backups in /backups/redis." >&2
    }
  fi
elif [ -f "$LEGACY_AOF" ]; then
  if ! redis-check-aof "$LEGACY_AOF" >/dev/null 2>&1; then
    echo "[redis-self-heal] Corrupt legacy AOF detected at ${LEGACY_AOF}; backing up before repair..." >&2
    cp -a "$LEGACY_AOF" "${DATA_DIR}/corrupt-appendonly-${TIMESTAMP}.aof" || true
    printf 'y\n' | redis-check-aof --fix "$LEGACY_AOF" || {
      echo "[redis-self-heal] Legacy AOF repair failed; verify backups in /backups/redis." >&2
    }
  fi
fi

exec redis-server --appendonly yes --save 60 1 --requirepass "$REDIS_PASSWORD"
