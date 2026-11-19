#!/bin/bash
# Chi build/kiem tra file; khong co thao tac nap firmware.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCAL_ROOT="${IOT_OUTPUT_ROOT:-$REPO_ROOT/.local}/face-smoke-session"

case "${1:-build}" in
    verify)
        exec /usr/bin/python3 "$REPO_ROOT/scripts/verify-face-smoke.py"
        ;;
    build) ;;
    *) printf '%s\n' 'Cach dung: bash scripts/face-smoke.sh [build|verify]' >&2; exit 2 ;;
esac

source "$REPO_ROOT/scripts/idf-env.sh"
mkdir -p "$LOCAL_ROOT"

python "$IDF_PATH/tools/idf.py" -G Ninja \
    -C "$REPO_ROOT/firmware/face-smoke" \
    -B "$LOCAL_ROOT/build" \
    -D "SDKCONFIG=$LOCAL_ROOT/sdkconfig" \
    -D "SDKCONFIG_DEFAULTS=$REPO_ROOT/firmware/face-smoke/sdkconfig.defaults" \
    -D CMAKE_EXPORT_COMPILE_COMMANDS=ON \
    -D CMAKE_POLICY_VERSION_MINIMUM=3.5 \
    build 2>&1 | tee "$LOCAL_ROOT/build-current.log"
python "$REPO_ROOT/scripts/verify-face-smoke.py"
