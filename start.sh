#!/usr/bin/env bash
# SkyGuard Risk Monitor - One-Click Installer & Launcher (macOS / Linux)
# License-compatible notice: This script only invokes official package managers
# (Homebrew, npm) after explicit user confirmation and downloads nothing else.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CACHE_DIR="$ROOT_DIR/.setup-cache"
LOGS_DIR="$ROOT_DIR/logs"
PID_FILE="$CACHE_DIR/launcher.pids"
HASH_FILE="$CACHE_DIR/lockfiles.sha256"
ENV_FILE="$ROOT_DIR/.env"
ENV_EXAMPLE="$ROOT_DIR/.env.example"

SHARE=0
STOP_ONLY=0
NO_BROWSER=0

for arg in "$@"; do
  case "$arg" in
    --share|-Share) SHARE=1 ;;
    --stop|-Stop) STOP_ONLY=1 ;;
    --no-browser|-NoBrowser) NO_BROWSER=1 ;;
    *)
      echo "Unknown option: $arg"
      echo "Usage: ./start.sh [--share] [--stop]"
      exit 1
      ;;
  esac
done

CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
GRAY='\033[0;90m'
NC='\033[0m'

step() { printf "\n${CYAN}[%s]${NC} %s\n" "$1" "$2"; }
ok()   { printf "  ${GREEN}[OK]${NC} %s\n" "$1"; }
info() { printf "  ${GRAY}[INFO]${NC} %s\n" "$1"; }
warn() { printf "  ${YELLOW}[WARN]${NC} %s\n" "$1"; }
err()  { printf "  ${RED}[ERROR]${NC} %s\n" "$1"; }

confirm_yn() {
  local prompt="$1"
  local default="${2:-N}"
  local suffix="[y/N]"
  if [ "$default" = "Y" ]; then suffix="[Y/n]"; fi
  while true; do
    read -r -p "  $prompt $suffix " ans || true
    ans="${ans:-$default}"
    case "$ans" in
      [Yy]|[Yy][Ee][Ss]) return 0 ;;
      [Nn]|[Nn][Oo]) return 1 ;;
      *) warn "Please enter Y or N." ;;
    esac
  done
}

CHILD_PIDS=()

stop_tracked_pids() {
  for pid in "${CHILD_PIDS[@]:-}"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  if [ -f "$PID_FILE" ]; then
    while IFS= read -r pid; do
      if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
      fi
    done < "$PID_FILE"
    rm -f "$PID_FILE"
  fi
}

cleanup() {
  echo ""
  info "Shutting down SkyGuard child processes..."
  stop_tracked_pids
  ok "All child processes stopped."
}

if [ "$STOP_ONLY" -eq 1 ]; then
  step "STOP" "Stopping any running SkyGuard background processes..."
  if [ -f "$PID_FILE" ]; then
    stop_tracked_pids
    ok "Stopped tracked SkyGuard processes."
  else
    info "No tracked SkyGuard processes found."
  fi
  exit 0
fi

trap cleanup EXIT INT TERM

sha256_file() {
  if [ ! -f "$1" ]; then
    echo "missing"
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

get_lockfiles_hash() {
  local combined
  combined="$(sha256_file "$ROOT_DIR/package-lock.json")|$(sha256_file "$ROOT_DIR/backend/package-lock.json")|$(sha256_file "$ROOT_DIR/frontend/package-lock.json")"
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$combined" | sha256sum | awk '{print $1}'
  else
    printf '%s' "$combined" | shasum -a 256 | awk '{print $1}'
  fi
}

is_port_free() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    ! lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
  elif command -v nc >/dev/null 2>&1; then
    ! nc -z 127.0.0.1 "$port" >/dev/null 2>&1
  else
    return 0
  fi
}

find_free_port() {
  local p="$1"
  local end=$((p + 30))
  while [ "$p" -lt "$end" ]; do
    if is_port_free "$p"; then
      echo "$p"
      return 0
    fi
    p=$((p + 1))
  done
  err "No free port found."
  exit 1
}

set_env_kv() {
  local key="$1"
  local val="$2"
  node -e '
    const fs = require("node:fs");
    const [file, key, val] = process.argv.slice(1);
    let content = fs.readFileSync(file, "utf8");
    const re = new RegExp(`^${key}=.*$`, "m");
    content = re.test(content)
      ? content.replace(re, `${key}=${val}`)
      : content.replace(/\s*$/, `\n${key}=${val}\n`);
    fs.writeFileSync(file, content, "utf8");
  ' "$ENV_FILE" "$key" "$val"
}

echo "============================================================"
echo "  SkyGuard Risk Monitor - One-Click Installer & Launcher"
echo "============================================================"

# [1/5] Check prerequisites
step "1/5" "Checking prerequisites (Node.js LTS, optional git)..."

if ! command -v node >/dev/null 2>&1; then
  warn "Node.js LTS was not found on PATH."
  if [ "$(uname -s)" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
    if confirm_yn "Install Node.js LTS via Homebrew (brew install node)?" "Y"; then
      brew install node
    else
      info "Installation declined."
      echo "  Download Node.js LTS from: https://nodejs.org/en/download"
      exit 0
    fi
  else
    echo "  Download Node.js LTS from: https://nodejs.org/en/download"
    exit 1
  fi
fi

ok "Node.js $(node -v) detected."

if command -v git >/dev/null 2>&1; then
  ok "git detected (optional)."
else
  info "git not found (optional)."
fi

# [2/5] Install dependencies & build
step "2/5" "Checking dependencies and build artifacts..."
mkdir -p "$CACHE_DIR"

CURRENT_HASH="$(get_lockfiles_hash)"
CACHED_HASH=""
if [ -f "$HASH_FILE" ]; then
  CACHED_HASH="$(tr -d '[:space:]' < "$HASH_FILE")"
fi

DEPS_CHANGED=0
if [ -d "$ROOT_DIR/node_modules" ] && [ -d "$ROOT_DIR/backend/node_modules" ] && [ -d "$ROOT_DIR/frontend/node_modules" ] && [ "$CURRENT_HASH" = "$CACHED_HASH" ]; then
  ok "Dependencies unchanged (lockfile cache hit) — skipping npm ci."
else
  DEPS_CHANGED=1
  info "Installing dependencies with npm ci..."
  (cd "$ROOT_DIR" && npm ci && npm --prefix backend ci && npm --prefix frontend ci)
  printf '%s' "$CURRENT_HASH" > "$HASH_FILE"
  ok "Dependencies installed and cached."
fi

if [ "$DEPS_CHANGED" -eq 1 ] || [ ! -f "$ROOT_DIR/backend/dist/index.js" ] || [ ! -f "$ROOT_DIR/frontend/dist/index.html" ]; then
  info "Building backend and frontend production bundles..."
  (cd "$ROOT_DIR" && npm run build)
  ok "Production build complete."
else
  ok "Production build artifacts ready."
fi

# [3/5] Configuration (.env)
step "3/5" "Checking configuration (.env)..."
if [ -f "$ENV_FILE" ]; then
  ok "Existing .env found — keeping your configuration untouched."
elif [ -f "$ENV_EXAMPLE" ]; then
  cp "$ENV_EXAMPLE" "$ENV_FILE"
  info "Created .env from .env.example."
  echo ""
  echo "  Choose how to configure OpenSky Network:"
  echo "    [1] Enter OpenSky client ID & secret now (hidden input, saved only to .env)"
  echo "    [2] Skip — run in anonymous/degraded mode (adsb.lol/adsb.fi + 400 OpenSky credits/day)"
  echo "    [3] Use bring-your-own-key mode in the UI later"
  read -r -p "  Select option [1/2/3] (default 2): " env_choice || true
  env_choice="${env_choice:-2}"

  if [ "$env_choice" = "1" ]; then
    read -r -s -p "  Enter OPENSKY_CLIENT_ID (input hidden): " client_id || true
    echo ""
    read -r -s -p "  Enter OPENSKY_CLIENT_SECRET (input hidden): " client_secret || true
    echo ""
    if [ -n "$client_id" ] && [ -n "$client_secret" ]; then
      set_env_kv "OPENSKY_CLIENT_ID" "$client_id"
      set_env_kv "OPENSKY_CLIENT_SECRET" "$client_secret"
      ok "Credentials saved securely to .env (never logged or printed)."
    else
      warn "Empty client ID or secret entered — continuing in anonymous/degraded mode."
    fi
    unset client_id client_secret
  elif [ "$env_choice" = "3" ]; then
    ok "Bring-your-own-key mode selected — configure credentials via the UI Guide tab."
  else
    ok "Anonymous/degraded mode selected."
  fi
fi

# [4/5] Start backend on free port
step "4/5" "Starting SkyGuard server..."
mkdir -p "$LOGS_DIR"
stop_tracked_pids

PREFERRED_PORT=3001
if [ -f "$ENV_FILE" ]; then
  env_port="$(grep -E '^[[:space:]]*PORT=' "$ENV_FILE" | tail -n1 | cut -d= -f2 | tr -d '[:space:]' || true)"
  if [[ "$env_port" =~ ^[0-9]+$ ]]; then
    PREFERRED_PORT="$env_port"
  fi
fi

SELECTED_PORT="$(find_free_port "$PREFERRED_PORT")"
if [ "$SELECTED_PORT" != "$PREFERRED_PORT" ]; then
  warn "Port $PREFERRED_PORT is busy; using free port $SELECTED_PORT."
fi

APP_URL="http://localhost:$SELECTED_PORT"
HEALTH_URL="$APP_URL/api/health"
BACKEND_LOG="$LOGS_DIR/backend.log"

PORT="$SELECTED_PORT" node "$ROOT_DIR/backend/dist/index.js" >"$BACKEND_LOG" 2>&1 &
BACKEND_PID=$!
CHILD_PIDS+=("$BACKEND_PID")
printf '%s\n' "$BACKEND_PID" > "$PID_FILE"
info "Backend PID $BACKEND_PID started on port $SELECTED_PORT (logs: logs/backend.log)."

# [5/5] Poll health endpoint & open browser
step "5/5" "Waiting for SkyGuard health check (up to 60s)..."
READY=0
for _ in $(seq 1 60); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    err "Backend exited unexpectedly. Check logs at: $BACKEND_LOG"
    exit 1
  fi
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done

if [ "$READY" -ne 1 ]; then
  err "Timed out after 60s waiting for $HEALTH_URL. Check logs at: $BACKEND_LOG"
  exit 1
fi

ok "SkyGuard is healthy at $APP_URL"

if [ "$NO_BROWSER" -eq 0 ]; then
  if command -v open >/dev/null 2>&1; then
    open "$APP_URL" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$APP_URL" >/dev/null 2>&1 || true
  fi
fi

PUBLIC_URL=""
if [ "$SHARE" -eq 1 ]; then
  if ! command -v cloudflared >/dev/null 2>&1; then
    warn "cloudflared was not found on PATH."
    if [ "$(uname -s)" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
      if confirm_yn "Install cloudflared via Homebrew (brew install cloudflared)?" "Y"; then
        brew install cloudflared
      fi
    else
      info "Install cloudflared from: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
    fi
  fi

  if command -v cloudflared >/dev/null 2>&1; then
    CF_LOG="$LOGS_DIR/cloudflared.log"
    cloudflared tunnel --url "$APP_URL" >"$CF_LOG" 2>&1 &
    CF_PID=$!
    CHILD_PIDS+=("$CF_PID")
    printf '%s\n' "$CF_PID" >> "$PID_FILE"
    info "Starting Cloudflare Quick Tunnel..."
    for _ in $(seq 1 40); do
      PUBLIC_URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$CF_LOG" | head -n1 || true)"
      if [ -n "$PUBLIC_URL" ]; then break; fi
      sleep 0.5
    done
  fi
fi

echo ""
echo "============================================================"
printf "  ${GREEN}SkyGuard Risk Monitor is running!${NC}\n"
echo "  Local URL : $APP_URL"
if [ -n "$PUBLIC_URL" ]; then
  printf "  Public URL: ${CYAN}%s${NC}\n" "$PUBLIC_URL"
  printf "  ${YELLOW}WARNING   : This public link exposes the app and shares your API credit budget.${NC}\n"
fi
echo "  Logs      : logs/backend.log"
echo "  Press Ctrl+C to stop all servers cleanly."
echo "============================================================"

wait "$BACKEND_PID"
