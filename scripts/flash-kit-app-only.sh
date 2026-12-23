#!/usr/bin/env bash
# Nap chi phan vung app ota_0 (0x20000) cho ESP32-S3, bao toan tuyet doi vung 0x00000-0x1FFFF.
# Khong bao gio xoa flash, ghi bootloader/partition table/NVS/otadata hoac sua efuse.
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_OFFSET="0x20000"
APP_MAX_BYTES=$((0x3f0000))
PROTECTED_SIZE="0x20000"
BAUD="460800"
PORT=""
IMAGE=""
CONFIRM="0"
REQUIRE_MQTT="0"

usage() {
  cat <<'EOF' >&2
Cach dung:
  bash scripts/flash-kit-app-only.sh --port /dev/cu.<cong> --image <duong-dan/kit_console.bin> --confirm-app-only [--require-mqtt] [--baud 460800]

Quy tac an toan co dinh:
  - Chi nap app vao ota_0 (0x20000), kich thuoc <= 0x3f0000 (4.128.768 byte).
  - Tu dong sao luu va doi chieu SHA-256 vung bao ve 0x00000-0x1FFFF truoc va sau nap.
  - Tu choi anh chua ky hoac chu ky hong neu firmware bat kiem chu ky.
  - Khong cho phep doi offset, xoa flash hay ghi vao bootloader/partition/NVS/otadata.
EOF
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)
      PORT="${2:-}"
      shift 2
      ;;
    --image)
      IMAGE="${2:-}"
      shift 2
      ;;
    --baud)
      BAUD="${2:-}"
      shift 2
      ;;
    --confirm-app-only)
      CONFIRM="1"
      shift
      ;;
    --require-mqtt)
      REQUIRE_MQTT="1"
      shift
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "Loi: tham so khong duoc ho tro: $1" >&2
      usage
      ;;
  esac
done

if [[ "$CONFIRM" != "1" || -z "$PORT" || -z "$IMAGE" ]]; then
  echo "Loi: thieu --port, --image hoac --confirm-app-only." >&2
  usage
fi

if [[ ! "$PORT" =~ ^/dev/(cu|tty)\.[A-Za-z0-9._-]+$ && ! "$PORT" =~ ^/dev/tty(USB|ACM)[0-9]+$ ]]; then
  echo "Loi: cong serial khong hop le: $PORT" >&2
  exit 2
fi

if [[ ! -e "$PORT" ]]; then
  echo "Loi: khong tim thay cong serial: $PORT" >&2
  exit 2
fi

if [[ ! "$BAUD" =~ ^[0-9]+$ ]]; then
  echo "Loi: baud rate khong hop le: $BAUD" >&2
  exit 2
fi

if [[ ! -f "$IMAGE" ]]; then
  echo "Loi: khong tim thay file anh app: $IMAGE" >&2
  exit 2
fi

IMAGE_BYTES="$(wc -c < "$IMAGE" | tr -d '[:space:]')"
if (( IMAGE_BYTES <= 0 || IMAGE_BYTES > APP_MAX_BYTES )); then
  echo "Loi: kich thuoc anh app ($IMAGE_BYTES byte) rong hoac vuot gioi han ota_0 ($APP_MAX_BYTES byte)." >&2
  exit 1
fi

if [[ "$REQUIRE_MQTT" == "1" ]]; then
  BUILD_DIR="$(dirname "$IMAGE")"
  SDKCONFIG_CANDIDATE="$BUILD_DIR/../sdkconfig"
  if [[ -f "$BUILD_DIR/project_description.json" ]]; then
    META_SDKCONFIG="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get("config_file", ""))' "$BUILD_DIR/project_description.json" 2>/dev/null || true)"
    if [[ -n "$META_SDKCONFIG" ]]; then
      SDKCONFIG_CANDIDATE="$META_SDKCONFIG"
    fi
  fi
  if [[ ! -f "$SDKCONFIG_CANDIDATE" ]] || ! grep -q '^CONFIG_KIT_TRANSPORT_MQTT=y$' "$SDKCONFIG_CANDIDATE"; then
    echo "Loi: khong xac nhan duoc CONFIG_KIT_TRANSPORT_MQTT=y trong $SDKCONFIG_CANDIDATE" >&2
    exit 1
  fi
fi

source "$ROOT/scripts/idf-env.sh"

# 1. Kiem tra tinh hop le cua file anh ESP32-S3 truoc khi cham vao bo.
IMAGE_INFO="$(python -m esptool --chip esp32s3 image_info --version 2 "$IMAGE")"
if ! grep -q 'Chip ID: 9 (ESP32-S3)' <<< "$IMAGE_INFO" \
   || ! grep -q 'Checksum:.*(valid)' <<< "$IMAGE_INFO" \
   || ! grep -q 'Validation hash:.*(valid)' <<< "$IMAGE_INFO"; then
  echo "Loi: anh app khong hop le cho ESP32-S3 hoac checksum/hash loi." >&2
  exit 1
fi
python "$ROOT/scripts/check_signed_image.py" "$IMAGE"

mkdir -p "${IOT_OUTPUT_ROOT:-$ROOT/.local}/kit-console"
GUARD_DIR="$(mktemp -d "${IOT_OUTPUT_ROOT:-$ROOT/.local}/kit-console/flash-guard-XXXXXXXX")"
BEFORE_BIN="$GUARD_DIR/protected-0x00000-0x1ffff-before.bin"
AFTER_BIN="$GUARD_DIR/protected-0x00000-0x1ffff-after.bin"
APP_SHA="$(shasum -a 256 "$IMAGE" | awk '{print $1}')"

echo "=== Bat dau nap app-only an toan vao ota_0 ($APP_OFFSET) ==="
echo "Cong: $PORT | Baud: $BAUD"
echo "Anh app: $IMAGE ($IMAGE_BYTES byte, SHA-256: $APP_SHA)"
echo "Thu muc sao luu vung bao ve (ngoai Git): $GUARD_DIR"

# 2. Doc va sao luu vung bao ve 0x00000-0x1FFFF truoc khi nap (giu bo o flasher stub).
python -m esptool --chip esp32s3 --port "$PORT" --baud "$BAUD" \
  --before default_reset --after no_reset \
  read_flash 0x0 "$PROTECTED_SIZE" "$BEFORE_BIN"

SHA_BEFORE="$(shasum -a 256 "$BEFORE_BIN" | awk '{print $1}')"
echo "SHA-256 vung bao ve 0x00000-0x1FFFF TRUOC nap: $SHA_BEFORE"

# 3. Nap CHI app vao 0x20000, giu nguyen flash_size va khong reset som.
python -m esptool --chip esp32s3 --port "$PORT" --baud "$BAUD" \
  --before no_reset --after no_reset \
  write_flash -z --flash_mode dio --flash_size keep "$APP_OFFSET" "$IMAGE"

# 4. Doi chieu digest phan vung app vua nap.
python -m esptool --chip esp32s3 --port "$PORT" --baud "$BAUD" \
  --before no_reset --after no_reset \
  verify_flash "$APP_OFFSET" "$IMAGE"

# 5. Doc lai vung bao ve 0x00000-0x1FFFF truoc khi hard_reset de khoi dong app moi.
python -m esptool --chip esp32s3 --port "$PORT" --baud "$BAUD" \
  --before no_reset --after hard_reset \
  read_flash 0x0 "$PROTECTED_SIZE" "$AFTER_BIN"

SHA_AFTER="$(shasum -a 256 "$AFTER_BIN" | awk '{print $1}')"
echo "SHA-256 vung bao ve 0x00000-0x1FFFF SAU nap:   $SHA_AFTER"

if [[ "$SHA_BEFORE" != "$SHA_AFTER" ]]; then
  echo "CANH BAO NGHIEM TRONG: SHA-256 vung bao ve 0x00000-0x1FFFF thay doi!" >&2
  echo "Giu nguyen ban sao luu tai: $BEFORE_BIN" >&2
  exit 1
fi

rm -f "$AFTER_BIN"
echo "THANH CONG: App ota_0 da nap/verify va vung bao ve 0x00000-0x1FFFF giu nguyen 100%."
