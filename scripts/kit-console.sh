#!/usr/bin/env bash
# Chỉ chạy host test hoặc build.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "${1:-build}" in
  test-core)
    KIT="$(python3 "$ROOT/scripts/firmware.py" path kit_console)"
    OUTPUT="$(python3 "$ROOT/scripts/firmware.py" path kit_console --output)"
    mkdir -p "$OUTPUT"
    c++ -std=c++17 -Wall -Wextra -Werror -fsanitize=undefined -fno-sanitize-recover=all -I "$KIT/core" "$KIT/test/state_test.cpp" -o "$OUTPUT/state-test"
    "$OUTPUT/state-test" | tee "$OUTPUT/core-test.log"
    c++ -std=c++17 -Wall -Wextra -Werror -fsanitize=undefined -fno-sanitize-recover=all -I "$KIT/core" "$KIT/test/ota_image_test.cpp" "$KIT/core/mqtt_protocol.cpp" -o "$OUTPUT/ota-image-test"
    "$OUTPUT/ota-image-test" | tee "$OUTPUT/ota-image-test.log"
    ;;
  build|verify) exec python3 "$ROOT/scripts/firmware.py" "${1:-build}" kit_console ;;
  *) echo 'Cách dùng: bash scripts/kit-console.sh [build|verify|test-core]' >&2; exit 2 ;;
esac
