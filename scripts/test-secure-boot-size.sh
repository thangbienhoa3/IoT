#!/usr/bin/env bash
# N2-01 build riêng với khóa thử tạm, không dùng khóa thật hay cổng serial.
set -eo pipefail
umask 077
cd "$(dirname "$0")/.."
kit="$(python3 scripts/firmware.py path kit_console)"
# shellcheck source=scripts/idf-env.sh
source scripts/idf-env.sh
set -u
mkdir -p .local
out="$(mktemp -d "$PWD/.local/n2-boot.XXXXXXXX")"
tmp="$(mktemp -d /tmp/kit-n2.XXXXXXXX)"
trap 'rm -f "$tmp/sign.pem"; rmdir "$tmp"' EXIT
openssl genrsa -out "$tmp/sign.pem" 3072
cat >"$out/security.defaults" <<CONFIG
CONFIG_KIT_FACE_STORE_V2=y
CONFIG_BOOTLOADER_LOG_LEVEL_NONE=y
CONFIG_SECURE_BOOT=y
CONFIG_SECURE_BOOT_V2_ENABLED=y
CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES=y
CONFIG_SECURE_BOOT_SIGNING_KEY="$tmp/sign.pem"
CONFIG_SECURE_FLASH_ENC_ENABLED=y
CONFIG_SECURE_FLASH_ENCRYPTION_AES256=y
CONFIG_SECURE_FLASH_ENCRYPTION_MODE_RELEASE=y
CONFIG_SECURE_ENABLE_SECURE_ROM_DL_MODE=y
CONFIG
idf.py -C "$kit" -B "$out/build" -D "SDKCONFIG=$out/sdkconfig" \
  -D "SDKCONFIG_DEFAULTS=$kit/sdkconfig.defaults;$kit/sdkconfig.mqtt.defaults;$kit/sdkconfig.face.defaults;$out/security.defaults" bootloader
while read -r setting; do
  grep -Fxq "$setting" "$out/sdkconfig" || { echo "Sai cấu hình $setting" >&2; exit 1; }
done <"$out/security.defaults"
bytes="$(wc -c <"$out/build/bootloader/bootloader.bin")"
echo "N2-01 bootloader ký thử $bytes B / 32768 B"
(( bytes > 0 && bytes <= 0x8000 ))
python -m espsecure verify_signature --version 2 --keyfile "$tmp/sign.pem" "$out/build/bootloader/bootloader.bin"
idf.py -C "$kit" -B "$out/build" build
image="$(python -c 'import json,sys; print(json.load(open(sys.argv[1]))["app_bin"])' "$out/build/project_description.json")"
verify=(python -m espsecure verify_signature --version 2 --keyfile "$tmp/sign.pem")
"${verify[@]}" "$out/build/$image"
python - "$out/build/$image" "$out" <<'PY'
from pathlib import Path
import sys
data = bytearray(Path(sys.argv[1]).read_bytes())
out = Path(sys.argv[2])
assert 4096 < len(data) <= 0x3f0000 and len(data) % 4096 == 0
assert data[-4096] == 0xe7
(out / "unsigned.test").write_bytes(data[:-4096])
data[1024] ^= 1
(out / "tampered.test").write_bytes(data)
PY
for invalid in unsigned tampered; do
  if "${verify[@]}" "$out/$invalid.test" >"$out/$invalid.log" 2>&1; then
    echo "Lỗi: ảnh $invalid vẫn qua kiểm tra chữ ký" >&2
    exit 1
  fi
done
grep -F 'Signature could not be verified with the provided key' "$out/unsigned.log"
grep -F 'Signature block image digest does not match' "$out/tampered.log"
