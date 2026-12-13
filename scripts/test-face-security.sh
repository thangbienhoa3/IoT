#!/usr/bin/env bash
# Chạy riêng hồi quy xác thực mặt trên MariaDB tạm, không kết nối kit.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if (( $# )); then
  echo "Cách dùng: bash scripts/test-face-security.sh" >&2
  exit 2
fi
unset KIT_DATABASE_URL KIT_MIGRATION_DATABASE_URL KIT_TEST_DB_SOCKET KIT_MQTT_ENABLED
exec bash "$ROOT/scripts/test-kit-mariadb.sh" --face-security
