#!/bin/bash
# Chi build/kiem tra file; khong co thao tac nap firmware.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCAL_ROOT="$REPO_ROOT/.local/face-smoke-session"
export IDF_TOOLS_PATH="$LOCAL_ROOT/idf-tools"
export IDF_PYTHON_ENV_PATH="$IDF_TOOLS_PATH/python_env/idf5.4_py3.9_env"
export PIP_CACHE_DIR="$LOCAL_ROOT/pip-cache"
export IDF_COMPONENT_CACHE_PATH="$LOCAL_ROOT/component-cache"
export IDF_TARGET=esp32s3

case "${1:-build}" in
    verify)
        exec /usr/bin/python3 "$REPO_ROOT/scripts/verify-face-smoke.py"
        ;;
    build) ;;
    *) printf '%s\n' 'Cach dung: bash scripts/face-smoke.sh [build|verify]' >&2; exit 2 ;;
esac

if [[ ! -f "$LOCAL_ROOT/esp-idf/export.sh" || ! -x "$IDF_PYTHON_ENV_PATH/bin/python" ]]; then
    printf '%s\n' 'Thieu SDK/toolchain cuc bo. Xem firmware/face-smoke/README.md.' >&2
    exit 1
fi
export PATH="$IDF_PYTHON_ENV_PATH/bin:$PATH"
source "$LOCAL_ROOT/esp-idf/export.sh"

python "$LOCAL_ROOT/esp-idf/tools/idf.py" \
    -C "$REPO_ROOT/firmware/face-smoke" \
    -B "$LOCAL_ROOT/build" \
    -D "SDKCONFIG=$LOCAL_ROOT/sdkconfig" \
    -D "SDKCONFIG_DEFAULTS=$REPO_ROOT/firmware/face-smoke/sdkconfig.defaults" \
    -D CMAKE_POLICY_VERSION_MINIMUM=3.5 \
    build 2>&1 | tee "$LOCAL_ROOT/build-current.log"
/usr/bin/python3 "$REPO_ROOT/scripts/verify-face-smoke.py"
