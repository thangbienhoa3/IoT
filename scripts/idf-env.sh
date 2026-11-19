#!/usr/bin/env bash
# Được source bởi các script build; không mở serial hoặc ghi flash.
IOT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IOT_SDK_ROOT="$IOT_ROOT/.local/face-smoke-session"
export IOT_OUTPUT_ROOT="${IOT_OUTPUT_ROOT:-$IOT_ROOT/.local}"
if [[ -z "${IDF_PATH:-}" ]]; then
  export IDF_PATH="$IOT_SDK_ROOT/esp-idf"
  export IDF_TOOLS_PATH="${IDF_TOOLS_PATH:-$IOT_SDK_ROOT/idf-tools}"
fi
if [[ ! -f "$IDF_PATH/export.sh" ]]; then
  echo 'Thiếu ESP-IDF 5.4.3; xem docs/how-to/build-va-ci.md.' >&2
  return 1
fi
# export.sh tự chọn môi trường Python theo bản IDF, không cố định Python 3.9.
source "$IDF_PATH/export.sh"
export IDF_TARGET=esp32s3
export IDF_COMPONENT_CACHE_PATH="${IDF_COMPONENT_CACHE_PATH:-$IOT_SDK_ROOT/component-cache}"
export PIP_CACHE_DIR="${PIP_CACHE_DIR:-$IOT_SDK_ROOT/pip-cache}"
IOT_IDF_VERSION="$(python "$IDF_PATH/tools/idf.py" --version)"
if [[ "$IOT_IDF_VERSION" != 'ESP-IDF v5.4.3' ]]; then
  echo "Cần ESP-IDF v5.4.3; nhận được: $IOT_IDF_VERSION" >&2
  return 1
fi
printf 'ESP-IDF: %s\n' "$IOT_IDF_VERSION"
cmake --version
ninja --version
