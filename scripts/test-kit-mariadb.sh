#!/usr/bin/env bash
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
(( $# <= 1 )) || { echo "Chỉ nhận một lựa chọn kiểm thử." >&2; exit 2; }
unset KIT_DATABASE_URL KIT_MIGRATION_DATABASE_URL KIT_TEST_DB_SOCKET KIT_MQTT_ENABLED
cd "$ROOT/tools/kit-console"
case "${1:-}" in
  "")
    if ! command -v espsecure.py >/dev/null; then
      # shellcheck source=/dev/null
      source "$ROOT/scripts/idf-env.sh" >/dev/null
    fi
    runner=(npm test)
    # MariaDB Homebrew 10.6 và 10.11 từng dừng với signal 11 khi chạy nhiều tệp cùng lúc.
    if [[ "$OSTYPE" == darwin* ]]; then
      runner=(node --import tsx --test --test-concurrency=1 test/*.test.ts)
    fi
    ;;
  --access-notice) runner=(node --import tsx --test --test-reporter=tap --test-name-pattern="TB-|MH-|FS06" test/face-security.test.ts test/mqtt.test.ts) ;;
  --face-security)
    runner=(node --import tsx --test --test-reporter=tap
      test/auto-unlock.test.ts test/access.test.ts test/face-security.test.ts)
    ;;
  *) echo "Cách dùng: bash scripts/test-kit-mariadb.sh [--face-security|--access-notice]" >&2; exit 2 ;;
esac
MDBIN="${MARIADB_BIN:-/opt/homebrew/opt/mariadb@10.6/bin}"
INSTALL_DB="$MDBIN/mariadb-install-db"
if [[ ! -x "$INSTALL_DB" ]]; then
  INSTALL_DB="$MDBIN/../scripts/mariadb-install-db"
fi
MARIADBD="$MDBIN/mariadbd"
if [[ ! -x "$MARIADBD" && -x "$MDBIN/../sbin/mariadbd" ]]; then
  MARIADBD="$MDBIN/../sbin/mariadbd"
elif [[ ! -x "$MARIADBD" ]] && command -v mariadbd >/dev/null 2>&1; then
  MARIADBD="$(command -v mariadbd)"
fi
SESSION="$(mktemp -d "/tmp/kit-console-maria.XXXXXX")"
"$INSTALL_DB" --no-defaults --datadir="$SESSION/data" --auth-root-authentication-method=normal --skip-test-db > "$SESSION/init.log" 2>&1
"$MARIADBD" --no-defaults --datadir="$SESSION/data" --socket="$SESSION/server.sock" --pid-file="$SESSION/server.pid" --skip-networking --log-error="$SESSION/server.log" --innodb-buffer-pool-size=64M &
DBPID=$!
trap '"$MDBIN/mariadb-admin" --no-defaults --socket="$SESSION/server.sock" -u root shutdown >/dev/null 2>&1 || true; wait "$DBPID" || true; echo "Log/data test giữ tại: $SESSION"' EXIT
for _attempt in {1..100}; do
  if "$MDBIN/mariadb-admin" --no-defaults --socket="$SESSION/server.sock" -u root ping >/dev/null 2>&1; then break; fi
  kill -0 "$DBPID"
  sleep 0.1
done
"$MDBIN/mariadb" --no-defaults --socket="$SESSION/server.sock" -u root -e "CREATE USER 'kit_test_app'@'localhost'; CREATE USER 'kit_test_reader'@'localhost';"
KIT_TEST_DB_SOCKET="$SESSION/server.sock" KIT_TEST_MARIADB_INSTALL_DB="$INSTALL_DB" \
  KIT_TEST_MARIADBD="$MARIADBD" "${runner[@]}" 2>&1 | tee "$SESSION/test.log"
if grep -Eq 'SENTINEL-MQTT-PW-7f3a|mqtts://[^/@[:space:]]+:[^/@[:space:]]+@' "$SESSION/test.log"; then
  echo "MQTT-29 phát hiện thông tin xác thực trong log" >&2
  exit 1
fi
