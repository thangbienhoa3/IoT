#!/usr/bin/env bash
# L1–L4. Không kết nối kit hay dùng DB của ứng dụng.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
(( $# == 0 )) || { echo "Cách dùng: bash scripts/test-access-notice.sh" >&2; exit 2; }
unset KIT_DATABASE_URL KIT_MIGRATION_DATABASE_URL KIT_TEST_DB_SOCKET KIT_MQTT_ENABLED
mkdir -p .local
logs="$(mktemp -d "$PWD/.local/access-notice.XXXXXXXX")"
echo "Log kiểm thử: $logs"
shellcheck --severity=warning scripts/test-{access-notice,secure-boot-size,kit-mariadb}.sh tests/host/run.sh
kit="$(python3 scripts/firmware.py path kit_console)"
python3 - "$kit/test/mqtt_face_test.cpp" <<'PY'
import re, sys
from pathlib import Path
src = Path("tools/kit-console/src/auto-unlock.ts").read_text()
server = set(re.findall(r'"([A-Z_]+)"', src.split("export type DenyReason =")[1].split(";")[0]))
test = Path(sys.argv[1]).read_text().split("auto deny =")[1].split("deny(std::string")[0]
host = set(re.findall(r'"([A-Z_]+)"', test)) - {"FOO"}
if len(server) != 14 or server != host:
    raise SystemExit(f"DenyReason không khớp: {server ^ host}, tổng {len(server)}")
PY
bash tests/host/run.sh | tee "$logs/host.log"
grep -q 'MH-H01..09 .* PASS' "$logs/host.log"
npm run build --prefix tools/kit-console
npm run test:ui --prefix tools/kit-console | tee "$logs/ui.log"
(( $(awk '/^# pass / {print $3}' "$logs/ui.log") >= 12 ))
bash scripts/test-kit-mariadb.sh | tee "$logs/maria.log"
grep -Eq '^# pass [0-9]+$' "$logs/maria.log"
for status in fail cancelled skipped todo; do
  grep -Fxq "# $status 0" "$logs/maria.log"
  grep -Fxq "# $status 0" "$logs/ui.log"
done
(( $(awk '/^# pass / {print $3}' "$logs/maria.log") >= 225 ))
grep -q '^# TB-E01 p50=.*p95=' "$logs/maria.log"
python3 scripts/firmware.py build kit_console --profile face >"$logs/face.log" 2>&1
bash scripts/test-secure-boot-size.sh >"$logs/n2.log" 2>&1
grep '^N2-01 ' "$logs/n2.log"
echo "L1–L4 đạt. Chưa kiểm thử trên bo."
