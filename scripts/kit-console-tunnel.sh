#!/usr/bin/env bash
# Khởi động/dừng trọn bộ MariaDB local + Backend MQTT/TLS + Cloudflare Named Tunnel.
# Không lưu bí mật trong script; nạp biến EMQX từ .local/kit-console/mqtt-backend.env.
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MDBIN="${MARIADB_BIN:-/opt/homebrew/opt/mariadb@10.6/bin}"
LOCAL_DIR="$ROOT/.local/kit-console"
RUN_DIR="$LOCAL_DIR/tunnel-runtime"
DB_SOCKET="$LOCAL_DIR/mariadb/server.sock"
ENV_FILE="${KIT_MQTT_ENV_FILE:-$LOCAL_DIR/mqtt-backend.env}"
CF_CONFIG="${KIT_CF_CONFIG:-$LOCAL_DIR/cloudflared/config.yml}"
TUNNEL_NAME="${KIT_TUNNEL_NAME:-kit-console-iot}"
PUBLIC_ORIGIN="${KIT_PUBLIC_ORIGIN:-https://iot.vuquangthang.xyz}"
HOST="${KIT_HOST:-127.0.0.1}"
PORT="${KIT_PORT:-8080}"
DB_NAME="${KIT_DB_NAME:-door_mqtt_local}"
DB_USER="${KIT_DB_USER:-kit_mqtt_local}"

BACKEND_PID="$RUN_DIR/backend.pid"
CF_PID="$RUN_DIR/cloudflared.pid"
BACKEND_LOG="$RUN_DIR/backend.log"
CF_LOG="$RUN_DIR/cloudflared.log"

pid_alive() {
  local pid_file="$1"
  [[ -f "$pid_file" ]] || return 1
  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

http_code() {
  local code
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 "$1" 2>/dev/null || true)"
  echo "${code:-000}"
}

stop_pid_file() {
  local name="$1" pid_file="$2"
  if ! pid_alive "$pid_file"; then
    rm -f "$pid_file"
    return 0
  fi
  local pid
  pid="$(cat "$pid_file")"
  kill -TERM "$pid" 2>/dev/null || true
  for _ in {1..50}; do
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 0.1
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$pid_file"
  echo "Đã dừng $name (PID $pid)."
}

ensure_prereqs() {
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "Thiếu file cấu hình MQTT ngoài Git: $ENV_FILE" >&2
    exit 1
  fi
  if [[ ! -f "$CF_CONFIG" ]]; then
    echo "Thiếu cấu hình Cloudflare Tunnel: $CF_CONFIG" >&2
    exit 1
  fi
  if ! command -v cloudflared >/dev/null 2>&1; then
    echo "Chưa cài cloudflared trong PATH." >&2
    exit 1
  fi
  if [[ ! -d "$ROOT/tools/kit-console/dist" ]]; then
    echo "Chưa có bản build web; chạy trước: npm run build --prefix tools/kit-console" >&2
    exit 1
  fi
}

start_all() {
  ensure_prereqs
  mkdir -p "$RUN_DIR"
  chmod 700 "$RUN_DIR"

  echo "1/3 Khởi động MariaDB local..."
  bash "$ROOT/scripts/kit-console-local.sh" database

  echo "2/3 Khởi động Backend Kit Console ($HOST:$PORT)..."
  if pid_alive "$BACKEND_PID"; then
    echo "    Backend đã đang chạy (PID $(cat "$BACKEND_PID"))."
  elif [[ "$(http_code "http://$HOST:$PORT/")" == "200" ]]; then
    echo "    Cổng $HOST:$PORT đã có dịch vụ phản hồi 200; bỏ qua khởi động trùng."
  else
    (
      set -a
      # shellcheck disable=SC1090
      source "$ENV_FILE"
      set +a
      export KIT_DB_SOCKET="$DB_SOCKET"
      export KIT_DB_NAME="$DB_NAME"
      export KIT_DB_USER="$DB_USER"
      export KIT_DB_TLS=0
      export KIT_HOST="$HOST"
      export KIT_PORT="$PORT"
      export KIT_WEB_ORIGIN="$PUBLIC_ORIGIN"
      export KIT_OTA_ORIGIN="$PUBLIC_ORIGIN"
      export KIT_TRUST_PROXY=1
      cd "$ROOT/tools/kit-console"
      node -e '
        const fs = require("node:fs");
        const { spawn } = require("node:child_process");
        const out = fs.openSync(process.argv[1], "w", 0o600);
        const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
          detached: true,
          stdio: ["ignore", out, out],
          env: process.env,
        });
        fs.writeFileSync(process.argv[2], String(child.pid) + "\n", { mode: 0o600 });
        child.unref();
      ' "$BACKEND_LOG" "$BACKEND_PID"
    )
    local ready=0
    for _ in {1..50}; do
      if [[ "$(http_code "http://$HOST:$PORT/")" == "200" ]]; then
        ready=1
        break
      fi
      if ! pid_alive "$BACKEND_PID"; then
        echo "Backend dừng bất thường. Xem log: $BACKEND_LOG" >&2
        tail -n 20 "$BACKEND_LOG" >&2 || true
        exit 1
      fi
      sleep 0.2
    done
    if [[ "$ready" -ne 1 ]]; then
      echo "Backend chưa sẵn sàng sau 10 giây. Xem log: $BACKEND_LOG" >&2
      exit 1
    fi
    echo "    Backend sẵn sàng (PID $(cat "$BACKEND_PID"))."
  fi

  echo "3/3 Khởi động Cloudflare Named Tunnel ($TUNNEL_NAME)..."
  if pid_alive "$CF_PID"; then
    echo "    cloudflared đã đang chạy (PID $(cat "$CF_PID"))."
  elif pgrep -f "cloudflared tunnel .*run $TUNNEL_NAME" >/dev/null 2>&1; then
    echo "    Phát hiện tiến trình cloudflared cho $TUNNEL_NAME đang chạy sẵn; bỏ qua."
  else
    nohup cloudflared tunnel --config "$CF_CONFIG" run "$TUNNEL_NAME" >"$CF_LOG" 2>&1 </dev/null &
    echo $! >"$CF_PID"
    local cf_ready=0
    for _ in {1..60}; do
      if [[ "$(http_code "$PUBLIC_ORIGIN/")" == "200" ]]; then
        cf_ready=1
        break
      fi
      if ! pid_alive "$CF_PID"; then
        echo "cloudflared dừng bất thường. Xem log: $CF_LOG" >&2
        tail -n 20 "$CF_LOG" >&2 || true
        exit 1
      fi
      sleep 0.25
    done
    if [[ "$cf_ready" -eq 1 ]]; then
      echo "    Tunnel sẵn sàng (PID $(cat "$CF_PID"))."
    else
      echo "    Tunnel đã khởi chạy (PID $(cat "$CF_PID")), đang chờ Cloudflare Edge kết nối..."
    fi
  fi

  echo ""
  echo "Sẵn sàng: $PUBLIC_ORIGIN"
  echo "Kiểm tra : bash scripts/kit-console-tunnel.sh status"
  echo "Dừng     : bash scripts/kit-console-tunnel.sh stop"
}

stop_all() {
  stop_pid_file "cloudflared" "$CF_PID"
  stop_pid_file "Backend Kit Console" "$BACKEND_PID"
  if [[ "${1:-}" == "--all" ]]; then
    if "$MDBIN/mariadb-admin" --no-defaults --socket="$DB_SOCKET" -u root ping >/dev/null 2>&1; then
      "$MDBIN/mariadb-admin" --no-defaults --socket="$DB_SOCKET" -u root shutdown
      echo "Đã dừng MariaDB local."
    fi
  fi
}

show_status() {
  if "$MDBIN/mariadb-admin" --no-defaults --socket="$DB_SOCKET" -u root ping >/dev/null 2>&1; then
    echo "MariaDB     : RUNNING (Unix socket)"
  else
    echo "MariaDB     : STOPPED"
  fi

  local local_code
  local_code="$(http_code "http://$HOST:$PORT/")"
  if pid_alive "$BACKEND_PID"; then
    echo "Backend     : RUNNING (PID $(cat "$BACKEND_PID"), HTTP $local_code)"
  elif [[ "$local_code" == "200" ]]; then
    echo "Backend     : RUNNING (tiến trình ngoài script, HTTP $local_code)"
  else
    echo "Backend     : STOPPED (HTTP $local_code)"
  fi
  local health_code
  health_code="$(http_code "http://$HOST:$PORT/api/health")"
  case "$health_code" in
    200) echo "DB backend  : SẴN SÀNG (HTTP 200)" ;;
    503) echo "DB backend  : KHÔNG SẴN SÀNG (HTTP 503 STORAGE_UNAVAILABLE)" ;;
    000) echo "DB backend  : CHƯA XÁC ĐỊNH (không nhận được phản hồi /api/health)" ;;
    *) echo "DB backend  : CHƯA XÁC ĐỊNH (/api/health trả HTTP $health_code)" ;;
  esac

  local public_code
  public_code="$(http_code "$PUBLIC_ORIGIN/")"
  if pid_alive "$CF_PID"; then
    echo "Tunnel      : RUNNING (PID $(cat "$CF_PID"), $PUBLIC_ORIGIN -> HTTP $public_code)"
  elif pgrep -f "cloudflared tunnel .*run $TUNNEL_NAME" >/dev/null 2>&1; then
    echo "Tunnel      : RUNNING (tiến trình ngoài script, $PUBLIC_ORIGIN -> HTTP $public_code)"
  else
    echo "Tunnel      : STOPPED ($PUBLIC_ORIGIN -> HTTP $public_code)"
  fi
}

show_logs() {
  echo "=== Backend ($BACKEND_LOG) ==="
  [[ -f "$BACKEND_LOG" ]] && tail -n 30 "$BACKEND_LOG" || echo "(chưa có log)"
  echo ""
  echo "=== Cloudflare Tunnel ($CF_LOG) ==="
  [[ -f "$CF_LOG" ]] && tail -n 30 "$CF_LOG" || echo "(chưa có log)"
}

case "${1:-start}" in
  start) start_all ;;
  stop) stop_all "${2:-}" ;;
  restart) stop_all; start_all ;;
  status) show_status ;;
  logs) show_logs ;;
  *)
    echo "Cách dùng: bash scripts/kit-console-tunnel.sh [start|stop [--all]|restart|status|logs]" >&2
    exit 1
    ;;
esac
