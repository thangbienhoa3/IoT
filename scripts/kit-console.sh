#!/usr/bin/env bash
# Host checks/build only: deliberately no flash, erase or serial operation.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUT="${IOT_OUTPUT_ROOT:-$ROOT/.local}/kit-console"
mkdir -p "$OUTPUT"
case "${1:-build}" in
  test-core)
    c++ -std=c++17 -Wall -Wextra -Werror -fsanitize=undefined -fno-sanitize-recover=all -I "$ROOT/firmware/kit-console/core" "$ROOT/firmware/kit-console/test/state_test.cpp" -o "$OUTPUT/state-test"
    "$OUTPUT/state-test" | tee "$OUTPUT/core-test.log"
    c++ -std=c++17 -Wall -Wextra -Werror -fsanitize=undefined -fno-sanitize-recover=all -I "$ROOT/firmware/kit-console/core" "$ROOT/firmware/kit-console/test/ota_image_test.cpp" "$ROOT/firmware/kit-console/core/mqtt_protocol.cpp" -o "$OUTPUT/ota-image-test"
    "$OUTPUT/ota-image-test" | tee "$OUTPUT/ota-image-test.log"
    exit ;;
  build) ;;
  *) echo 'Cach dung: bash scripts/kit-console.sh [build|test-core]' >&2; exit 2 ;;
esac
source "$ROOT/scripts/idf-env.sh"
python "$IDF_PATH/tools/idf.py" -G Ninja -C "$ROOT/firmware/kit-console" -B "$OUTPUT/build" -D "SDKCONFIG=$OUTPUT/sdkconfig" -D "SDKCONFIG_DEFAULTS=$ROOT/firmware/kit-console/sdkconfig.defaults" -D CMAKE_EXPORT_COMPILE_COMMANDS=ON -D CMAKE_POLICY_VERSION_MINIMUM=3.5 build 2>&1 | tee "$OUTPUT/firmware-build.log"
python "$IDF_PATH/tools/idf.py" -G Ninja -C "$ROOT/firmware/kit-console" -B "$OUTPUT/build" size 2>&1 | tee "$OUTPUT/firmware-size.log"
python "$ROOT/scripts/verify-kit-console.py"
