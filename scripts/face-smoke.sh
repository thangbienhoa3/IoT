#!/bin/bash
# Chi build/kiem tra file; khong co thao tac nap firmware.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCAL_ROOT="${IOT_OUTPUT_ROOT:-$REPO_ROOT/.local}/face-smoke-session"

case "${1:-build}" in
    verify)
        exec /usr/bin/python3 "$REPO_ROOT/scripts/verify-face-smoke.py"
        ;;
    build)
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
        ;;
    build-b2)
        source "$REPO_ROOT/scripts/idf-env.sh"
        mkdir -p "$LOCAL_ROOT"
        B2_DEFAULTS="$LOCAL_ROOT/sdkconfig.b2.defaults"
        cat > "$B2_DEFAULTS" <<'EOF'
CONFIG_ESPTOOLPY_FLASHMODE_DIO=y
CONFIG_FACE_SMOKE_CAMERA_B2=y
CONFIG_OV3660_SUPPORT=y
CONFIG_OV2640_SUPPORT=y
CONFIG_OV7725_SUPPORT=n
CONFIG_OV5640_SUPPORT=n
CONFIG_GC2145_SUPPORT=n
CONFIG_GC032A_SUPPORT=n
CONFIG_GC0308_SUPPORT=y
CONFIG_BF3005_SUPPORT=n
CONFIG_BF20A6_SUPPORT=n
CONFIG_SC030IOT_SUPPORT=n
CONFIG_SC031GS_SUPPORT=n
CONFIG_SCCB_HARDWARE_I2C_PORT0=y
EOF
        python "$IDF_PATH/tools/idf.py" -G Ninja \
            -C "$REPO_ROOT/firmware/face-smoke" \
            -B "$LOCAL_ROOT/build-b2" \
            -D "SDKCONFIG=$LOCAL_ROOT/sdkconfig-b2" \
            -D "SDKCONFIG_DEFAULTS=$REPO_ROOT/firmware/face-smoke/sdkconfig.defaults;$B2_DEFAULTS" \
            -D CMAKE_EXPORT_COMPILE_COMMANDS=ON \
            -D CMAKE_POLICY_VERSION_MINIMUM=3.5 \
            build 2>&1 | tee "$LOCAL_ROOT/build-b2.log"
        BIN="$LOCAL_ROOT/build-b2/face_model_smoke.bin"
        SIZE="$(wc -c < "$BIN" | tr -d '[:space:]')"
        echo "B2 image: $BIN ($SIZE bytes, ota_0 limit 4128768 bytes)"
        python -m esptool --chip esp32s3 image_info --version 2 "$BIN"
        shasum -a 256 "$BIN"
        ;;
    *)
        printf '%s\n' 'Cach dung: bash scripts/face-smoke.sh [build|build-b2|verify]' >&2
        exit 2
        ;;
esac
