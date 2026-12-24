#!/usr/bin/env bash
# Chuyển database Kit Console giữa hai máy (chỉ một máy chạy server tại một thời điểm).
#   export <file.sql>  trên máy đang giữ dữ liệu mới nhất
#   import <file.sql>  trên máy sắp dùng; database cũ được sao lưu trước khi thay
# shortcut: đồng bộ thủ công, một chiều mỗi lượt; cần hai máy cùng ghi thì chuyển sang một server luôn bật (VPS).
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MDBIN="${MARIADB_BIN:-/opt/homebrew/opt/mariadb@10.6/bin}"
LOCAL_DIR="$ROOT/.local/kit-console"
SOCKET="${KIT_SYNC_SOCKET:-$LOCAL_DIR/mariadb/server.sock}"
BACKUP_DIR="${KIT_SYNC_BACKUP_DIR:-$LOCAL_DIR/sao-luu}"
DB_NAME="${KIT_DB_NAME:-door_mqtt_local}"
BACKEND_URL="http://127.0.0.1:${KIT_PORT:-8080}/"

die() { echo "$*" >&2; exit 1; }

dump_to() {
  "$MDBIN/mariadb-dump" --no-defaults --socket="$SOCKET" -u root --single-transaction \
    --routines --triggers --events --hex-blob --add-drop-database --databases "$DB_NAME" >"$1.tmp"
  mv "$1.tmp" "$1"
}

[[ $# -eq 2 ]] || die "Cách dùng: $0 export|import <file.sql>"
"$MDBIN/mariadb-admin" --no-defaults --socket="$SOCKET" -u root ping >/dev/null 2>&1 ||
  die "MariaDB chưa chạy; chạy trước: bash scripts/kit-console-local.sh database"
if curl -s -o /dev/null --max-time 3 "$BACKEND_URL"; then
  die "Backend đang chạy; dừng trước: bash scripts/kit-console-tunnel.sh stop"
fi

case "$1" in
  export)
    dump_to "$2"
    echo "Đã xuất $DB_NAME vào $2"
    ;;
  import)
    # File cụt mà vẫn nạp thì mất dữ liệu, nên kiểm tra dòng kết thúc và tên database trước.
    tail -n 1 "$2" | grep -q '^-- Dump completed' || die "File không trọn vẹn: $2"
    grep -q "^USE \`$DB_NAME\`;" "$2" || die "File không phải bản xuất của $DB_NAME"
    mkdir -p "$BACKUP_DIR"
    backup="$BACKUP_DIR/truoc-khi-nap-$(date +%Y%m%d-%H%M%S).sql"
    dump_to "$backup"
    "$MDBIN/mariadb" --no-defaults --socket="$SOCKET" -u root <"$2"
    echo "Đã nạp $2. Bản cũ được lưu tại $backup"
    ;;
  *) die "Cách dùng: $0 export|import <file.sql>" ;;
esac
