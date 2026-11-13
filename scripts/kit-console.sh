#!/usr/bin/env bash
# Host checks/build only: deliberately no flash, erase or serial operation.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK="$ROOT/.local/face-smoke-session"
OUTPUT="$ROOT/.local/kit-console"
mkdir -p "$OUTPUT"
case "${1:-build}" in
  test-core)
    c++ -std=c++17 -Wall -Wextra -Werror -fsanitize=undefined -fno-sanitize-recover=all -I "$ROOT/firmware/kit-console/core" "$ROOT/firmware/kit-console/test/state_test.cpp" -o "$OUTPUT/state-test"
    "$OUTPUT/state-test" | tee "$OUTPUT/core-test.log"
    exit ;;
  build) ;;
  *) echo 'Cach dung: bash scripts/kit-console.sh [build|test-core]' >&2; exit 2 ;;
esac
export IDF_TOOLS_PATH="$SDK/idf-tools"
export IDF_PYTHON_ENV_PATH="$IDF_TOOLS_PATH/python_env/idf5.4_py3.9_env"
export IDF_COMPONENT_CACHE_PATH="$SDK/component-cache"
export PIP_CACHE_DIR="$SDK/pip-cache"
export IDF_TARGET=esp32s3
export PATH="$IDF_PYTHON_ENV_PATH/bin:$PATH"
source "$SDK/esp-idf/export.sh"
python "$SDK/esp-idf/tools/idf.py" -C "$ROOT/firmware/kit-console" -B "$OUTPUT/build" -D "SDKCONFIG=$OUTPUT/sdkconfig" -D "SDKCONFIG_DEFAULTS=$ROOT/firmware/kit-console/sdkconfig.defaults" -D CMAKE_POLICY_VERSION_MINIMUM=3.5 build 2>&1 | tee "$OUTPUT/firmware-build.log"
python "$SDK/esp-idf/tools/idf.py" -C "$ROOT/firmware/kit-console" -B "$OUTPUT/build" size 2>&1 | tee "$OUTPUT/firmware-size.log"
