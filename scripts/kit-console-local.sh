#!/usr/bin/env bash
# PostgreSQL local riêng, Unix socket trong thư mục 0700; không dùng DB hệ thống.
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGBIN="$(pg_config --bindir)"
LOCAL_ROOT="$ROOT/.local/kit-console/postgresql"
LOCAL_DATA="$LOCAL_ROOT/data"
LOCAL_SOCKET="$LOCAL_ROOT/socket"
LOCAL_ADMIN="$(id -un)"
LOCAL_DB=door_local
LOCAL_APP=kit_console_local
unset KIT_DATABASE_URL KIT_IMPORT_DATABASE_URL PGSERVICE PGOPTIONS PGPASSWORD
export PGHOST="$LOCAL_SOCKET" PGPORT=55440 PGDATABASE="$LOCAL_DB" PGUSER="$LOCAL_APP" PGSSLMODE=disable
admin() { "$PGBIN/psql" -h "$LOCAL_SOCKET" -p "$PGPORT" -U "$LOCAL_ADMIN" -X -v ON_ERROR_STOP=1 "$@"; }
start_database() {
  mkdir -p "$LOCAL_ROOT" "$LOCAL_SOCKET"
  chmod 700 "$LOCAL_ROOT" "$LOCAL_SOCKET"
  local fresh=false
  if [ ! -f "$LOCAL_DATA/PG_VERSION" ]; then
    if [ -d "$LOCAL_DATA" ]; then
      echo 'Thư mục data đã có nhưng chưa có PG_VERSION; cần kiểm tra thủ công.' >&2
      exit 1
    fi
    "$PGBIN/initdb" -D "$LOCAL_DATA" --username="$LOCAL_ADMIN" --auth-local=trust --auth-host=reject --no-locale -E UTF8 > "$LOCAL_ROOT/initdb.log"
    fresh=true
  fi
  if ! "$PGBIN/pg_ctl" -D "$LOCAL_DATA" status >/dev/null 2>&1; then
    "$PGBIN/pg_ctl" -D "$LOCAL_DATA" -l "$LOCAL_ROOT/postgres.log" -o "-k $LOCAL_SOCKET -p $PGPORT -c listen_addresses='' -c fsync=on -c unix_socket_permissions=0700" -w start
  fi
  if [ "$fresh" = true ]; then
    admin -d postgres -f "$ROOT/database/bootstrap_roles.sql" > "$LOCAL_ROOT/bootstrap.log"
    admin -d postgres -c "CREATE ROLE $LOCAL_APP LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION; GRANT door_backend TO $LOCAL_APP;" >> "$LOCAL_ROOT/bootstrap.log"
    "$PGBIN/createdb" -h "$LOCAL_SOCKET" -p "$PGPORT" -U "$LOCAL_ADMIN" -O door_owner "$LOCAL_DB"
    admin -d "$LOCAL_DB" -c 'SET ROLE door_owner' -f "$ROOT/database/migrations/001_initial.sql" -f "$ROOT/database/migrations/002_server_devices.sql" -f "$ROOT/database/grants.sql" > "$LOCAL_ROOT/migrations.log"
    admin -d "$LOCAL_DB" -c 'REVOKE CREATE ON SCHEMA public FROM PUBLIC;' >> "$LOCAL_ROOT/migrations.log"
  fi
  if [ "$(admin -d "$LOCAL_DB" -Atc "SELECT string_agg(version::text, ',' ORDER BY version) FROM door.schema_migrations")" != '1,2'  ]; then
    echo 'Database local chưa có đúng migration 1,2; cần kiểm tra trước khi chạy.' >&2
    exit 1
  fi
}
case "${1:-start}" in
  database) start_database ;;
  start)
    start_database
    cd "$ROOT"
    exec npm start --prefix tools/kit-console ;;
  import)
    if [ "$#" -ne 2 ]; then echo 'Cần đường dẫn SQLite đã sao lưu.' >&2; exit 1; fi
    start_database
    export PGUSER="$LOCAL_ADMIN"
    cd "$ROOT"
    exec npm run import:sqlite --prefix tools/kit-console -- "$2" ;;
  status) "$PGBIN/pg_ctl" -D "$LOCAL_DATA" status ;;
  *) echo 'Cách dùng: bash scripts/kit-console-local.sh [database|start|import <nguồn.sqlite>|status]' >&2; exit 1 ;;
esac
