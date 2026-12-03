#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
kit="$(python3 "$root/scripts/firmware.py" path kit_console)"
out="$(mktemp -d "${TMPDIR:-/tmp}/iot-host.XXXXXXXX")"
trap 'rm -f "$out/ota-image-test"; rmdir "$out"' EXIT

"${CXX:-c++}" -std=c++17 -Wall -Wextra -Werror -fsanitize=address,undefined \
  -fno-omit-frame-pointer -fno-sanitize-recover=all -I "$kit/core" \
  "$root/tests/host/ota_image_test.cpp" -o "$out/ota-image-test"
"$out/ota-image-test"
