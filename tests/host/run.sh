#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
kit="$(python3 "$root/scripts/firmware.py" path kit_console)"
out="$(mktemp -d "${TMPDIR:-/tmp}/iot-host.XXXXXXXX")"
trap 'rm -f "$out/ota-image-test" "$out/face-service-test" "$out/face-store-test"; rmdir "$out"' EXIT

flags=(
  -std=c++17 -Wall -Wextra -Werror "-fsanitize=address,undefined"
  -fno-omit-frame-pointer -fno-sanitize-recover=all -I "$kit/core"
)
"${CXX:-c++}" "${flags[@]}" \
  "$root/tests/host/ota_image_test.cpp" -o "$out/ota-image-test"
"$out/ota-image-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/face_service_test.cpp" \
  "$kit/core/face_service.cpp" -o "$out/face-service-test"
"$out/face-service-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/face_store_test.cpp" \
  "$kit/core/face_store.cpp" "$kit/core/face_service.cpp" -o "$out/face-store-test"
"$out/face-store-test"
