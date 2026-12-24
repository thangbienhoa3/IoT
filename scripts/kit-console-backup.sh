#!/usr/bin/env bash
# Bản dự phòng Kit Console cho máy Mac thứ hai.
#   pack   trên máy chính: đóng gói mã nguồn, database, cấu hình MQTT và khóa tunnel (không dừng server)
#   setup  trên laptop, trong thư mục đã giải nén: cài thư viện, nạp database (không bật server)
# Gói chứa bí mật: chỉ chuyển bằng AirDrop hoặc USB mã hóa. Không chứa KIT_TOTP_KEY.
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MDBIN="${MARIADB_BIN:-/opt/homebrew/opt/mariadb@10.6/bin}"
LOCAL_DIR="$ROOT/.local/kit-console"
SOCKET="$LOCAL_DIR/mariadb/server.sock"
CF_DIR="$LOCAL_DIR/cloudflared"
DB_NAME=door_mqtt_local
DB_USER=kit_mqtt_local

pack() {
  local out="$ROOT/.local/kit-du-phong.tar.gz" stage cred
  stage="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$stage'" EXIT
  rsync -a --exclude .local --exclude .git --exclude node_modules --exclude 'build*' \
    --exclude managed_components "$ROOT/" "$stage/IoT/"
  mkdir -p "$stage/IoT/.local/kit-console/cloudflared"
  "$MDBIN/mariadb-dump" --no-defaults --socket="$SOCKET" -u root --single-transaction \
    --routines --triggers --events --hex-blob --add-drop-database --databases "$DB_NAME" \
    >"$stage/IoT/.local/kit-console/du-phong.sql"
  cp "$LOCAL_DIR/mqtt-backend.env" "$stage/IoT/.local/kit-console/"
  cred="$(sed -n 's/^credentials-file: *//p' "$CF_DIR/config.yml")"
  cp "$cred" "$stage/IoT/.local/kit-console/cloudflared/cred.json"
  cp "$CF_DIR/config.yml" "$stage/IoT/.local/kit-console/cloudflared/"
  if [[ -d "$ROOT/.local/ota-releases" ]]; then
    cp -R "$ROOT/.local/ota-releases" "$stage/IoT/.local/"
  fi
  tar -czf "$out" -C "$stage" IoT
  echo "Đã tạo $out"
}

setup() {
  [[ -f "$LOCAL_DIR/du-phong.sql" ]] || { echo "Chỉ chạy setup trong thư mục giải nén từ gói dự phòng." >&2; exit 1; }
  sed -i.bak "s|^credentials-file:.*|credentials-file: $CF_DIR/cred.json|" "$CF_DIR/config.yml"
  npm ci --prefix "$ROOT/tools/kit-console"
  npm run build --prefix "$ROOT/tools/kit-console"
  bash "$ROOT/scripts/kit-console-local.sh" database
  local sql=("$MDBIN/mariadb" --no-defaults --socket="$SOCKET" -u root)
  "${sql[@]}" -e "CREATE DATABASE IF NOT EXISTS $DB_NAME; CREATE USER IF NOT EXISTS '$DB_USER'@'localhost'"
  bash "$ROOT/scripts/kit-console-sync.sh" import "$LOCAL_DIR/du-phong.sql"
  KIT_DB_SOCKET="$SOCKET" KIT_DB_NAME="$DB_NAME" KIT_DB_USER=root KIT_DB_APP_USER="$DB_USER" \
    npm run db:grant-local --prefix "$ROOT/tools/kit-console"
  echo "Xong. Khi cần dùng: đặt KIT_TOTP_KEY rồi chạy bash scripts/kit-console-tunnel.sh start"
}

case "${1:-}" in
  pack) pack ;;
  setup) setup ;;
  *) echo "Cách dùng: $0 pack|setup" >&2; exit 1 ;;
esac
