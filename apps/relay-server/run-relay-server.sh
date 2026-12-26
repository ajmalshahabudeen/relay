#!/usr/bin/env bash
set -Eeuo pipefail

# Relay Server one-click Docker launcher (Kiri-first, Docker-compatible).
# Supports: --dev, --rebuild, --no-build, --down, --logs, --status, --help

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
COMPOSE_FILE="${SCRIPT_DIR}/compose.yaml"
COMPOSE_DEV_FILE="${SCRIPT_DIR}/compose.dev.yaml"
ENV_FILE="${SCRIPT_DIR}/.env.docker"
ENV_EXAMPLE="${SCRIPT_DIR}/.env.docker.example"
PROJECT_NAME="relay-server"

MODE="prod"
ACTION="up"
REBUILD=0
NO_BUILD=0
DOCKER_CONTEXT=""
STACK_STARTED=0

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET='\033[0m'
  C_INFO='\033[36m'
  C_OK='\033[32m'
  C_WARN='\033[33m'
  C_ERR='\033[31m'
  C_BOLD='\033[1m'
else
  C_RESET=''
  C_INFO=''
  C_OK=''
  C_WARN=''
  C_ERR=''
  C_BOLD=''
fi

log_info() { printf "%b[INFO]%b %s\n" "$C_INFO" "$C_RESET" "$*"; }
log_ok()   { printf "%b[OK]%b   %s\n" "$C_OK" "$C_RESET" "$*"; }
log_warn() { printf "%b[WARN]%b %s\n" "$C_WARN" "$C_RESET" "$*" >&2; }
log_err()  { printf "%b[ERR]%b  %s\n" "$C_ERR" "$C_RESET" "$*" >&2; }

show_help() {
  cat <<'EOF'
Relay Server Docker Launcher (Kiri / Docker Compose)

Usage:
  ./run-relay-server.sh [options]

Options:
  --dev        Run with compose.dev.yaml hot-reload overrides
  --rebuild    Rebuild Docker images with --no-cache before starting
  --no-build   Skip building images (faster restart)
  --down       Stop and remove Relay Server containers (keeps volumes/data)
  --logs       Follow logs for running Relay Server services
  --status     Show container status, exposed ports, and health endpoints
  -h, --help   Show this help message

External ports (only Next.js and FastAPI are exposed):
  Next.js Web:  http://localhost:38490  (NEXTJS_PORT)
  FastAPI API:  http://localhost:38491  (FASTAPI_PORT)
Internal-only services on relay-net: postgres, redis, worker, health-monitor
EOF
}

dc() {
  local -a cmd=("docker")
  if [ -n "$DOCKER_CONTEXT" ]; then
    cmd+=("--context" "$DOCKER_CONTEXT")
  fi
  cmd+=("compose" "--project-name" "$PROJECT_NAME" "--env-file" "$ENV_FILE" "-f" "$COMPOSE_FILE")
  if [ "$MODE" = "dev" ]; then
    cmd+=("-f" "$COMPOSE_DEV_FILE")
  fi
  "${cmd[@]}" "$@"
}

dump_diagnostics() {
  if [ -z "${DOCKER_CONTEXT:-}" ] && ! command -v docker >/dev/null 2>&1; then
    return 0
  fi
  if [ ! -f "$ENV_FILE" ] || [ ! -f "$COMPOSE_FILE" ]; then
    return 0
  fi
  log_warn "Collecting Relay Server container diagnostics..."
  dc ps -a || true
  for svc in db-push postgres redis api worker health-monitor web; do
    local cid=""
    cid="$(dc ps -a -q "$svc" 2>/dev/null || true)"
    if [ -n "$cid" ]; then
      local state=""
      state="$(docker ${DOCKER_CONTEXT:+--context "$DOCKER_CONTEXT"} inspect -f '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.State.ExitCode}}' "$cid" 2>/dev/null || true)"
      if [[ "$state" != "running|healthy|0" && "$state" != "exited|none|0" ]]; then
        log_warn "Recent logs for service '${svc}' (state=${state}):"
        dc logs --no-color --tail=40 "$svc" || true
      fi
    fi
  done
}

on_error() {
  local exit_code=$?
  local line_no=${1:-unknown}
  local failed_cmd=${BASH_COMMAND:-unknown}
  log_err "Command failed (exit ${exit_code}) at line ${line_no}: ${failed_cmd}"
  if [ "$ACTION" = "up" ] && [ "$STACK_STARTED" -eq 1 ]; then
    dump_diagnostics
  fi
  log_err "Tip: Run './run-relay-server.sh --logs' or 'kiri doctor' for deeper troubleshooting."
  exit "$exit_code"
}

on_interrupt() {
  log_warn "Interrupted by user."
  exit 130
}

trap 'on_error "$LINENO"' ERR
trap on_interrupt INT TERM

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dev) MODE="dev" ;;
      --rebuild) REBUILD=1 ;;
      --no-build) NO_BUILD=1 ;;
      --down) ACTION="down" ;;
      --logs) ACTION="logs" ;;
      --status) ACTION="status" ;;
      -h|--help) show_help; exit 0 ;;
      *)
        log_err "Unknown option: $1"
        show_help
        exit 2
        ;;
    esac
    shift
  done

  if [ "$REBUILD" -eq 1 ] && [ "$NO_BUILD" -eq 1 ]; then
    log_err "Cannot use --rebuild and --no-build together."
    exit 2
  fi
}

generate_hex_secret() {
  local bytes="${1:-24}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import secrets; print(secrets.token_hex(${bytes}))"
  elif command -v python >/dev/null 2>&1; then
    python -c "import secrets; print(secrets.token_hex(${bytes}))"
  elif [ -r /dev/urandom ]; then
    od -An -tx1 -N"$bytes" /dev/urandom | tr -d ' \n'
    echo
  else
    log_err "Unable to generate random secret: install openssl or python3."
    exit 1
  fi
}

get_env_value() {
  local key="$1"
  local default_val="${2:-}"
  local line=""
  if [ -f "$ENV_FILE" ]; then
    line="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 || true)"
  fi
  if [ -n "$line" ]; then
    local val="${line#*=}"
    val="${val%$'\r'}"
    val="${val#\"}"
    val="${val%\"}"
    printf '%s' "$val"
  else
    printf '%s' "$default_val"
  fi
}

replace_env_value() {
  local key="$1"
  local new_val="$2"
  local tmp_file="${ENV_FILE}.tmp.$$"
  awk -v k="$key" -v v="$new_val" '
    BEGIN { found = 0 }
    index($0, k "=") == 1 { print k "=" v; found = 1; next }
    { print }
    END { if (!found) print k "=" v }
  ' "$ENV_FILE" > "$tmp_file"
  mv "$tmp_file" "$ENV_FILE"
}

ensure_env_file() {
  if [ ! -f "$ENV_EXAMPLE" ]; then
    log_err "Missing template file: ${ENV_EXAMPLE}"
    exit 1
  fi

  if [ ! -f "$ENV_FILE" ]; then
    log_info "Creating .env.docker from .env.docker.example with generated random secrets..."
    cp "$ENV_EXAMPLE" "$ENV_FILE"
    chmod 600 "$ENV_FILE" 2>/dev/null || true
  fi

  local updated=0
  local pg_pw redis_pw auth_secret ops_token

  pg_pw="$(get_env_value "POSTGRES_PASSWORD" "")"
  if [ -z "$pg_pw" ] || [[ "$pg_pw" == replace-with-* ]] || [[ "$pg_pw" == change-me-* ]]; then
    replace_env_value "POSTGRES_PASSWORD" "$(generate_hex_secret 24)"
    updated=1
  fi

  redis_pw="$(get_env_value "REDIS_PASSWORD" "")"
  if [ -z "$redis_pw" ] || [[ "$redis_pw" == replace-with-* ]] || [[ "$redis_pw" == change-me-* ]]; then
    replace_env_value "REDIS_PASSWORD" "$(generate_hex_secret 24)"
    updated=1
  fi

  auth_secret="$(get_env_value "BETTER_AUTH_SECRET" "")"
  if [ -z "$auth_secret" ] || [[ "$auth_secret" == replace-with-* ]] || [[ "$auth_secret" == change-me-* ]]; then
    replace_env_value "BETTER_AUTH_SECRET" "$(generate_hex_secret 32)"
    updated=1
  fi

  ops_token="$(get_env_value "OPS_API_TOKEN" "")"
  if [ -z "$ops_token" ] || [[ "$ops_token" == replace-with-* ]] || [[ "$ops_token" == change-me-* ]]; then
    replace_env_value "OPS_API_TOKEN" "$(generate_hex_secret 32)"
    updated=1
  fi

  storage_key="$(get_env_value "STORAGE_ENCRYPTION_KEY" "")"
  if [ -z "$storage_key" ] || [[ "$storage_key" == replace-with-* ]] || [[ "$storage_key" == change-me-* ]]; then
    replace_env_value "STORAGE_ENCRYPTION_KEY" "$(generate_hex_secret 32)"
    updated=1
  fi

  turn_secret="$(get_env_value "TURN_SECRET" "")"
  if [ -z "$turn_secret" ] || [[ "$turn_secret" == replace-with-* ]] || [[ "$turn_secret" == change-me-* ]]; then
    replace_env_value "TURN_SECRET" "$(generate_hex_secret 32)"
    updated=1
  fi

  if [ "$updated" -eq 1 ]; then
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    log_ok "Generated strong random secrets in ${ENV_FILE}"
  else
    log_ok "Using existing ${ENV_FILE}"
  fi
}

check_required_files() {
  local -a required=(
    "$COMPOSE_FILE"
    "${SCRIPT_DIR}/Dockerfile.web"
    "${SCRIPT_DIR}/backend/Dockerfile"
    "${SCRIPT_DIR}/redis-start.sh"
    "$ENV_EXAMPLE"
  )
  if [ "$MODE" = "dev" ]; then
    required+=("$COMPOSE_DEV_FILE")
  fi
  for file in "${required[@]}"; do
    if [ ! -f "$file" ]; then
      log_err "Required file missing: ${file}"
      exit 1
    fi
  done
}

detect_docker_and_kiri() {
  case "$(uname -s 2>/dev/null || echo unknown)" in
    MINGW*|MSYS*|CYGWIN*)
      export COMPOSE_CONVERT_WINDOWS_PATHS=1
      ;;
  esac

  if ! command -v docker >/dev/null 2>&1; then
    log_err "Docker CLI ('docker') was not found on PATH."
    log_err "Install Kiri (https://docs.runkiri.com/) so Kiri's Docker CLI and context are available."
    exit 1
  fi

  if docker context inspect kiri >/dev/null 2>&1; then
    DOCKER_CONTEXT="kiri"
    log_info "Detected Kiri Docker context ('kiri')."
  else
    log_warn "Kiri context ('kiri') not found; using default Docker context."
    DOCKER_CONTEXT=""
  fi

  local -a dcmd=("docker")
  if [ -n "$DOCKER_CONTEXT" ]; then
    dcmd+=("--context" "$DOCKER_CONTEXT")
  fi

  if ! "${dcmd[@]}" info >/dev/null 2>&1; then
    if [ "$DOCKER_CONTEXT" = "kiri" ] && command -v kiri >/dev/null 2>&1; then
      log_warn "Kiri engine is not responding; attempting 'kiri start'..."
      kiri start || kiri engine start || true
      local attempt=0
      until "${dcmd[@]}" info >/dev/null 2>&1; do
        attempt=$((attempt + 1))
        if [ "$attempt" -ge 30 ]; then
          log_err "Kiri engine did not become ready within 60 seconds."
          log_err "Run 'kiri doctor' to diagnose."
          exit 1
        fi
        sleep 2
      done
      log_ok "Kiri engine is ready."
    else
      log_err "Docker daemon is not running or unreachable."
      if [ "$DOCKER_CONTEXT" = "kiri" ]; then
        log_err "Start Kiri desktop app or run 'kiri start' and retry."
      fi
      exit 1
    fi
  fi

  if ! "${dcmd[@]}" compose version >/dev/null 2>&1; then
    log_err "Docker Compose v2 plugin is unavailable on context '${DOCKER_CONTEXT:-default}'."
    exit 1
  fi

  local server_ver=""
  server_ver="$("${dcmd[@]}" version --format '{{.Server.Version}}' 2>/dev/null || echo unknown)"
  log_ok "Connected to container engine (context='${DOCKER_CONTEXT:-default}', version='${server_ver}')."
}

is_port_in_use_by_other() {
  local port="$1"
  local expected_container="$2"

  # Check if our own container already holds this port.
  local -a dcmd=("docker")
  if [ -n "$DOCKER_CONTEXT" ]; then
    dcmd+=("--context" "$DOCKER_CONTEXT")
  fi
  local own_port=""
  own_port="$("${dcmd[@]}" port "$expected_container" 2>/dev/null | grep -E ":${port}$" || true)"
  if [ -n "$own_port" ]; then
    return 1
  fi

  if command -v python3 >/dev/null 2>&1; then
    python3 -c "import socket, sys; s=socket.socket(); s.settimeout(0.5); res=s.connect_ex(('127.0.0.1', int(sys.argv[1]))); s.close(); sys.exit(0 if res == 0 else 1)" "$port"
    return $?
  elif command -v python >/dev/null 2>&1; then
    python -c "import socket, sys; s=socket.socket(); s.settimeout(0.5); res=s.connect_ex(('127.0.0.1', int(sys.argv[1]))); s.close(); sys.exit(0 if res == 0 else 1)" "$port"
    return $?
  elif command -v lsof >/dev/null 2>&1; then
    lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
    return $?
  elif command -v ss >/dev/null 2>&1; then
    ss -ltn | awk '{print $4}' | grep -qE "[:.]${port}$"
    return $?
  fi
  return 1
}

check_port_conflicts() {
  local next_port="$1"
  local api_port="$2"

  if [ "$next_port" = "$api_port" ]; then
    log_err "NEXTJS_PORT and FASTAPI_PORT cannot be the same (${next_port})."
    exit 1
  fi

  if is_port_in_use_by_other "$next_port" "relay-server-web"; then
    log_err "Port ${next_port} (Next.js) is already in use by another process or container."
    log_err "Stop the conflicting service or update NEXTJS_PORT in ${ENV_FILE}."
    exit 1
  fi

  if is_port_in_use_by_other "$api_port" "relay-server-api"; then
    log_err "Port ${api_port} (FastAPI) is already in use by another process or container."
    log_err "Stop the conflicting service or update FASTAPI_PORT in ${ENV_FILE}."
    exit 1
  fi
}

wait_for_http() {
  local label="$1"
  local url="$2"
  local timeout_secs="${3:-90}"
  local elapsed=0

  log_info "Waiting for ${label} at ${url} ..."
  while [ "$elapsed" -lt "$timeout_secs" ]; do
    if command -v curl >/dev/null 2>&1; then
      if curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then
        log_ok "${label} is responding."
        return 0
      fi
    elif command -v python3 >/dev/null 2>&1; then
      if python3 -c "import sys, urllib.request; urllib.request.urlopen(sys.argv[1], timeout=3).read()" "$url" >/dev/null 2>&1; then
        log_ok "${label} is responding."
        return 0
      fi
    elif command -v python >/dev/null 2>&1; then
      if python -c "import sys, urllib.request; urllib.request.urlopen(sys.argv[1], timeout=3).read()" "$url" >/dev/null 2>&1; then
        log_ok "${label} is responding."
        return 0
      fi
    else
      log_warn "Neither curl nor python is available; skipping HTTP probe for ${url}."
      return 0
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done

  log_err "${label} failed to respond at ${url} within ${timeout_secs}s."
  return 1
}

main() {
  parse_args "$@"
  check_required_files
  detect_docker_and_kiri
  ensure_env_file

  local next_port api_port
  next_port="$(get_env_value "NEXTJS_PORT" "38490")"
  api_port="$(get_env_value "FASTAPI_PORT" "38491")"

  case "$ACTION" in
    down)
      log_info "Stopping Relay Server stack (volumes preserved)..."
      dc down --remove-orphans
      log_ok "Relay Server stopped."
      return 0
      ;;
    logs)
      log_info "Streaming Relay Server logs (Ctrl+C to exit)..."
      dc logs -f --tail=100
      return 0
      ;;
    status)
      dc ps -a
      printf "\n"
      wait_for_http "Next.js Health" "http://127.0.0.1:${next_port}/api/health" 5 || true
      wait_for_http "FastAPI Health" "http://127.0.0.1:${api_port}/health" 5 || true
      wait_for_http "FastAPI Ready"  "http://127.0.0.1:${api_port}/ready" 5 || true
      return 0
      ;;
  esac

  check_port_conflicts "$next_port" "$api_port"

  log_info "Validating Compose configuration (${MODE} mode)..."
  dc config -q
  log_ok "Compose configuration is valid."

  if [ "$NO_BUILD" -eq 0 ]; then
    local -a build_args=()
    if [ "$REBUILD" -eq 1 ]; then
      build_args+=("--no-cache")
    fi
    log_info "Building Relay Server Docker images..."
    dc build "${build_args[@]}"
    log_ok "Docker images built successfully."
  else
    log_info "Skipping Docker image build (--no-build)."
  fi

  STACK_STARTED=1
  log_info "Starting Relay Server services (postgres, redis, db-push, api, worker, health-monitor, web)..."
  dc up -d --remove-orphans

  wait_for_http "FastAPI Health" "http://127.0.0.1:${api_port}/health" 90
  wait_for_http "FastAPI Ready"  "http://127.0.0.1:${api_port}/ready" 60
  wait_for_http "Next.js Health" "http://127.0.0.1:${next_port}/api/health" 90
  wait_for_http "Next.js Ready"  "http://127.0.0.1:${next_port}/api/ready" 60

  printf "\n%b============================================================%b\n" "$C_BOLD" "$C_RESET"
  printf "%b  Relay Server is running (%s mode)%b\n" "$C_OK$C_BOLD" "$MODE" "$C_RESET"
  printf "%b============================================================%b\n" "$C_BOLD" "$C_RESET"
  printf "  Next.js Web:   http://localhost:%s\n" "$next_port"
  printf "  Web Health:    http://localhost:%s/api/health\n" "$next_port"
  printf "  Web Ready:     http://localhost:%s/api/ready\n" "$next_port"
  printf "  FastAPI API:   http://localhost:%s\n" "$api_port"
  printf "  API Docs:      http://localhost:%s/docs\n" "$api_port"
  printf "  API Ready:     http://localhost:%s/ready\n" "$api_port"
  printf "  Internal-only: postgres:5432, redis:6379, worker, health-monitor (relay-net)\n"
  printf "%b============================================================%b\n" "$C_BOLD" "$C_RESET"
}

main "$@"
