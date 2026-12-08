#!/usr/bin/env bash
# MariaDB local riêng, chỉ Unix socket trong thư mục 0700.
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MDBIN="${MARIADB_BIN:-/opt/homebrew/opt/mariadb@10.6/bin}"
LOCAL_ROOT="$ROOT/.local/kit-console/mariadb"
LOCAL_DATA="$LOCAL_ROOT/data"
LOCAL_SOCKET="$LOCAL_ROOT/server.sock"
unset KIT_DATABASE_URL KIT_MIGRATION_DATABASE_URL
export KIT_DB_SOCKET="$LOCAL_SOCKET" KIT_DB_NAME=door_local KIT_DB_USER=kit_console_local
unset KIT_DB_PASSWORD
export KIT_DB_TLS=0
admin() { "$MDBIN/mariadb" --no-defaults --socket="$LOCAL_SOCKET" -u root "$@"; }
start_database() {
 mkdir -p "$LOCAL_ROOT"
 chmod 700 "$LOCAL_ROOT"
 local fresh=false
 if [ ! -d "$LOCAL_DATA/mysql" ]; then
  if [ -d "$LOCAL_DATA" ]; then echo 'Data đã có nhưng chưa hợp lệ; cần kiểm tra thủ công.' >&2; exit 1; fi
  "$MDBIN/../scripts/mariadb-install-db" --no-defaults --datadir="$LOCAL_DATA" --auth-root-authentication-method=normal --skip-test-db > "$LOCAL_ROOT/init.log" 2>&1
  fresh=true
 fi
 if ! "$MDBIN/mariadb-admin" --no-defaults --socket="$LOCAL_SOCKET" -u root ping >/dev/null 2>&1; then
  nohup "$MDBIN/mariadbd" --no-defaults --datadir="$LOCAL_DATA" --socket="$LOCAL_SOCKET" --pid-file="$LOCAL_ROOT/server.pid" --skip-networking --innodb-buffer-pool-size=64M --log-error="$LOCAL_ROOT/server.log" > "$LOCAL_ROOT/launcher.log" 2>&1 < /dev/null &
  for _attempt in {1..100}; do
   if "$MDBIN/mariadb-admin" --no-defaults --socket="$LOCAL_SOCKET" -u root ping >/dev/null 2>&1; then break; fi
   sleep 0.1
  done
 fi
 if [ "$fresh" = true ]; then
  admin -e "CREATE DATABASE door_local CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE USER 'kit_console_local'@'localhost';"
  KIT_DB_USER=root npm run db:migrate --prefix "$ROOT/tools/kit-console"
  KIT_DB_USER=root KIT_DB_APP_USER=kit_console_local npm run db:grant-local --prefix "$ROOT/tools/kit-console"
 fi
 local versions
 versions="$(admin door_local -Nse 'SELECT GROUP_CONCAT(version ORDER BY version) FROM schema_migrations')"
 if [[ "$versions" != '1' && "$versions" != '1,2' && "$versions" != '1,2,3' && "$versions" != '1,2,3,4' && "$versions" != '1,2,3,4,5' && "$versions" != '1,2,3,4,5,6' && "$versions" != '1,2,3,4,5,6,7' ]]; then echo 'MariaDB local chưa có schema phiên bản 1 đến 7 hợp lệ.' >&2; exit 1; fi
}
case "${1:-start}" in
 database) start_database ;;
 start) start_database; cd "$ROOT"; exec npm start --prefix tools/kit-console ;;
 status) "$MDBIN/mariadb-admin" --no-defaults --socket="$LOCAL_SOCKET" -u root ping ;;
 *) echo 'Cách dùng: bash scripts/kit-console-local.sh [database|start|status]' >&2; exit 1 ;;
esac
