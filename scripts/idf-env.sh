#!/usr/bin/env bash
# Được source bởi các script build; không mở serial hoặc ghi flash.
IOT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
settings="$(python3 "$IOT_ROOT/scripts/firmware.py" sdk-env)" || return 1
IFS=$'\n' read -r -d '' IOT_SDK_ROOT IDF_PATH IDF_TOOLS_PATH IDF_TARGET IOT_EXPECTED_IDF <<< "$settings" || [[ -n "$IOT_EXPECTED_IDF" ]] || return 1
export IDF_PATH IDF_TOOLS_PATH
export IOT_OUTPUT_ROOT="${IOT_OUTPUT_ROOT:-$IOT_ROOT/.local}"
if [[ ! -f "$IDF_PATH/export.sh" ]]; then
  echo "Thiếu $IOT_EXPECTED_IDF tại $IDF_PATH. Xem docs/how-to/build-va-ci.md." >&2
  return 1
fi
# export.sh tự chọn môi trường Python theo bản IDF.
source "$IDF_PATH/export.sh" || return 1
export IDF_TARGET
export IDF_COMPONENT_CACHE_PATH="${IDF_COMPONENT_CACHE_PATH:-$IOT_SDK_ROOT/component-cache}"
export PIP_CACHE_DIR="${PIP_CACHE_DIR:-$IOT_SDK_ROOT/pip-cache}"
IOT_IDF_VERSION="$(python "$IDF_PATH/tools/idf.py" --version)" || return 1
if [[ "$IOT_IDF_VERSION" != "$IOT_EXPECTED_IDF" ]]; then
  echo "Cần $IOT_EXPECTED_IDF. Đang dùng $IOT_IDF_VERSION." >&2
  return 1
fi
printf '%s\n' "$IOT_IDF_VERSION"
cmake --version
ninja --version
