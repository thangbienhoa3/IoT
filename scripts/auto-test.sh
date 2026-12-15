#!/usr/bin/env bash
# Công cụ tự động hóa kiểm thử phần mềm (local) và kiểm thử hệ thống thật (live / D7.1).
# Không flash, không erase NVS/flash, không đụng database đang vận hành.
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="local"
SKIP_MARIADB=0
ONLY_MARIADB=0
PASSTHROUGH=()

usage() {
  cat <<'EOF'
Cách dùng:
  bash scripts/auto-test.sh [--mode local|host|access-notice|live|d7-full] [tùy chọn]

Chế độ:
  local    (mặc định) Chạy trọn bộ tự động trên máy:
           0) Kiểm tra cấu hình firmware và hồi quy đổi tên
           1) Host C++ test firmware (gồm cả OTA và portal)
           2) Unit test simulator MQTT D2.2 + đo RTT
           3) Build TypeScript + Vite
           4) Quét rò rỉ bí mật trong bundle tools/kit-console/dist
           5) Toàn bộ bộ test tích hợp MariaDB tạm + broker TLS giả lập + E2E verify-cli
           Tùy chọn phụ cho local: --skip-mariadb | --only-mariadb
           Xuất báo cáo tổng hợp vào .local/kit-console/auto-test-<time>/summary.md

  host     Chạy C++, portal và đo MQTT giả lập.
  access-notice  Kiểm tra thông báo L1–L4, gồm cả build firmware.

  live     Chạy tool verify-cli lên hệ thống thật (mặc định 5 lệnh smoke + bảo mật + biên).
           Truyền thêm: --url <url> --device <id> --user <user> --soak-count <n> --soak-interval <s> --uart-log <file>

  d7-full  Preset cho D7.1: chạy live với --soak-count 100 --soak-interval 72 (~2 giờ).
EOF
}

run_host() {
  local kit
  kit="$(python3 "$ROOT/scripts/firmware.py" path kit_console)" || return 1
  bash "$ROOT/tests/host/run.sh" || return 1
  node "$kit/test/portal_test.mjs"
}

run_access_notice() {
  local logs kit status
  cd "$ROOT"
  unset KIT_DATABASE_URL KIT_MIGRATION_DATABASE_URL KIT_TEST_DB_SOCKET KIT_MQTT_ENABLED
  mkdir -p .local
  logs="$(mktemp -d "$PWD/.local/access-notice.XXXXXXXX")"
  echo "Log kiểm thử: $logs"
  shellcheck --severity=warning scripts/auto-test.sh scripts/test-{secure-boot-size,kit-mariadb}.sh tests/host/run.sh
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
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="${2:-}"
      shift 2
      ;;
    --skip-mariadb)
      SKIP_MARIADB=1
      shift
      ;;
    --only-mariadb)
      ONLY_MARIADB=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      PASSTHROUGH+=("$1")
      shift
      ;;
  esac
done

case "$MODE" in
  host|access-notice)
    (( ${#PASSTHROUGH[@]} == 0 && ! SKIP_MARIADB && ! ONLY_MARIADB )) || { usage >&2; exit 2; }
    if [[ "$MODE" == host ]]; then
      run_host
      exec node --test "$ROOT/tools/mqtt-d22/measure-board.test.mjs"
    fi
    run_access_notice
    exit 0
    ;;
  live)
    exec npm run verify --prefix "$ROOT/tools/kit-console" -- ${PASSTHROUGH[@]+"${PASSTHROUGH[@]}"}
    ;;
  d7-full)
    exec npm run verify --prefix "$ROOT/tools/kit-console" -- --soak-count 100 --soak-interval 72 ${PASSTHROUGH[@]+"${PASSTHROUGH[@]}"}
    ;;
  local)
    ;;
  *)
    echo "Chế độ không hợp lệ: $MODE" >&2
    usage >&2
    exit 2
    ;;
esac

STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
KIT_OUTPUT="$(python3 "$ROOT/scripts/firmware.py" path kit_console --output)"
OUT_DIR="$KIT_OUTPUT/auto-test-$STAMP"
mkdir -p "$OUT_DIR"

SUMMARY_MD="$OUT_DIR/summary.md"
SUMMARY_JSON="$OUT_DIR/summary.json"
STEPS_NDJSON="$OUT_DIR/steps.ndjson"
: > "$STEPS_NDJSON"

OVERALL_FAIL=0

run_step() {
  local id="$1"
  local title="$2"
  shift 2
  local log_file="$OUT_DIR/${id}.log"
  local start_s end_s dur_s status
  start_s="$(date +%s)"
  echo "==> [$id] $title"
  if "$@" >"$log_file" 2>&1; then
    status="pass"
  else
    status="fail"
    OVERALL_FAIL=1
  fi
  end_s="$(date +%s)"
  dur_s="$((end_s - start_s))"
  if [[ "$status" == "pass" ]]; then
    echo "    [PASS] $id (${dur_s}s) — log: $log_file"
  else
    echo "    [FAIL] $id (${dur_s}s) — log: $log_file"
    tail -n 25 "$log_file" || true
  fi
  STEP_ID="$id" STEP_TITLE="$title" STEP_STATUS="$status" STEP_DUR="$dur_s" STEP_LOG="$log_file" \
    node -e 'console.log(JSON.stringify({id:process.env.STEP_ID,title:process.env.STEP_TITLE,status:process.env.STEP_STATUS,duration_s:Number(process.env.STEP_DUR),log:process.env.STEP_LOG}))' >> "$STEPS_NDJSON"
}

scan_dist_leaks() {
  local dist_dir="$ROOT/tools/kit-console/dist"
  if [[ ! -d "$dist_dir" ]]; then
    echo "Không tìm thấy thư mục build $dist_dir" >&2
    return 1
  fi
  local patterns=(
    "password_hash"
    "token_hash"
    "KIT_MQTT_PASSWORD"
    "MQTT_BACKEND_PASSWORD"
    "localStorage"
  )
  local found=0
  for pat in "${patterns[@]}"; do
    if grep -rn -- "$pat" "$dist_dir"; then
      echo "PHÁT HIỆN mẫu cấm trong bundle: $pat" >&2
      found=1
    fi
  done
  if [[ "$found" -ne 0 ]]; then
    return 1
  fi
  echo "Quét $dist_dir sạch: không phát hiện password_hash, token_hash, credential MQTT hoặc localStorage."
}

if [[ "$ONLY_MARIADB" -eq 0 ]]; then
  run_step "00-repository" "Kiểm tra cấu hình firmware và tham chiếu" \
    python3 "$ROOT/scripts/check_repository.py"
  run_step "00-firmware-registry" "Kiểm tra hồi quy đổi tên firmware" \
    bash -c 'cd "$1" && python3 -m unittest scripts/test_firmware_registry.py -v' _ "$ROOT"

  run_step "01-firmware-core" "Kiểm thử C++ và portal" run_host

  run_step "02-mqtt-d22" "Kiểm thử simulator MQTT D2.2 và đo RTT" \
    npm test --prefix "$ROOT/tools/mqtt-d22"

  run_step "03-web-build" "Typecheck TypeScript và build Vite Web Console" \
    npm run build --prefix "$ROOT/tools/kit-console"

  run_step "04-bundle-scan" "Quét rò rỉ bí mật trong bundle tools/kit-console/dist" \
    scan_dist_leaks
fi

if [[ "$SKIP_MARIADB" -eq 0 ]]; then
  run_step "05-mariadb-suite" "Bộ test tích hợp MariaDB tạm + TLS MQTT + Auth + OTA + E2E verify-cli" \
    bash "$ROOT/scripts/test-kit-mariadb.sh"
fi

OUT_DIR="$OUT_DIR" STEPS_NDJSON="$STEPS_NDJSON" SUMMARY_JSON="$SUMMARY_JSON" SUMMARY_MD="$SUMMARY_MD" STAMP="$STAMP" OVERALL_FAIL="$OVERALL_FAIL" \
  node - <<'EOF'
const fs = require("node:fs");
const steps = fs
  .readFileSync(process.env.STEPS_NDJSON, "utf8")
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const passed = steps.filter((s) => s.status === "pass").length;
const failed = steps.filter((s) => s.status === "fail").length;
const report = {
  mode: "local",
  timestamp_utc: process.env.STAMP,
  overall: failed === 0 ? "pass" : "fail",
  passed,
  failed,
  total: steps.length,
  steps,
};
fs.writeFileSync(process.env.SUMMARY_JSON, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
const md = [
  "# Báo cáo kiểm thử tự động (chế độ local)",
  "",
  `- **Thời điểm (UTC):** ${report.timestamp_utc}`,
  `- **Kết quả tổng:** ${passed}/${steps.length} bước đạt, ${failed} bước lỗi`,
  `- **Thư mục log:** \`${process.env.OUT_DIR}\``,
  "",
  "| Bước | Nội dung | Kết quả | Thời lượng | Log |",
  "| --- | --- | --- | ---: | --- |",
  ...steps.map(
    (s) =>
      `| ${s.id} | ${s.title} | ${s.status === "pass" ? "PASS" : "**FAIL**"} | ${s.duration_s}s | \`${s.log}\` |`,
  ),
  "",
  "> Lưu ý: Đây là bằng chứng kiểm thử phần mềm và mô phỏng trên máy (host C++, simulator, MariaDB tạm, broker TLS giả lập); không thay thế nghiệm thu trên bo ESP32-S3 thật, LCD vật lý và mạng 4G/5G.",
  "",
].join("\n");
fs.writeFileSync(process.env.SUMMARY_MD, md, { mode: 0o600 });
EOF

echo ""
echo "=== TỔNG KẾT AUTO-TEST LOCAL ==="
echo "Báo cáo Markdown : $SUMMARY_MD"
echo "Báo cáo JSON     : $SUMMARY_JSON"
if [[ "$OVERALL_FAIL" -ne 0 ]]; then
  echo "Trạng thái       : CÓ LỖI (xem log từng bước trong $OUT_DIR)"
  exit 1
fi
echo "Trạng thái       : TẤT CẢ ĐẠT"
