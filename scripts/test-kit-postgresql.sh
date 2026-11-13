#!/usr/bin/env bash
# A new private cluster for synthetic test data; never reuse an existing database.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGBIN="$(pg_config --bindir)"
SESSION="$(mktemp -d /private/tmp/kit-console-pg.XXXXXX)"
chmod 700 "$SESSION"
"$PGBIN/initdb" -D "$SESSION/data" --auth-local=trust --auth-host=reject --no-locale -E UTF8 > "$SESSION/initdb.log"
"$PGBIN/pg_ctl" -D "$SESSION/data" -l "$SESSION/postgres.log" -o "-k $SESSION -p 55439 -c listen_addresses='' -c fsync=on" -w start
trap '"$PGBIN/pg_ctl" -D "$SESSION/data" -m fast -w stop; echo "Log/cụm test được giữ tại: $SESSION"' EXIT
"$PGBIN/psql" -h "$SESSION" -p 55439 -d postgres -X -v ON_ERROR_STOP=1 -f "$ROOT/database/bootstrap_roles.sql"
"$PGBIN/createdb" -h "$SESSION" -p 55439 -O door_owner door_schema_test
"$PGBIN/psql" -h "$SESSION" -p 55439 -d door_schema_test -X -v ON_ERROR_STOP=1 -c 'SET ROLE door_owner' -f "$ROOT/database/migrations/001_initial.sql" -f "$ROOT/database/migrations/002_server_devices.sql" -f "$ROOT/database/grants.sql" > "$SESSION/schema-setup.log"
"$PGBIN/psql" -h "$SESSION" -p 55439 -d door_schema_test -X -v ON_ERROR_STOP=1 -f "$ROOT/database/tests/schema.sql" -f "$ROOT/database/tests/server.sql" > "$SESSION/schema-test.log"
KIT_TEST_PGHOST="$SESSION" KIT_TEST_PGUSER="$(id -un)" npm test --prefix "$ROOT/tools/kit-console" 2>&1 | tee "$SESSION/test.log"
