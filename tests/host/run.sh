#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
kit="$(python3 "$root/scripts/firmware.py" path kit_console)"
logs="$(python3 "$root/scripts/firmware.py" path kit_console --output)"
mkdir -p "$logs"
out="$(mktemp -d "${TMPDIR:-/tmp}/iot-host.XXXXXXXX")"
trap 'rm -f "$out/state-test" "$out/kit-ota-image-test" "$out/door-lock-test" "$out/ota-image-test" "$out/face-service-test" "$out/face-store-test" "$out/mqtt-test" "$out/mqtt-face-test" "$out/face-runtime-state-test" "$out/face-labels-test" "$out/memory-guard-test" "$out/face-pose-test" "$out/ulaw-test"; rmdir "$out"' EXIT

flags=(
  -std=c++17 -Wall -Wextra -Werror "-fsanitize=address,undefined"
  -fno-omit-frame-pointer -fno-sanitize-recover=all -I "$kit/core"
)
"${CXX:-c++}" "${flags[@]}" "$kit/test/state_test.cpp" -o "$out/state-test"
"$out/state-test" | tee "$logs/core-test.log"
"${CXX:-c++}" "${flags[@]}" "$kit/test/ota_image_test.cpp" "$kit/core/mqtt_protocol.cpp" -o "$out/kit-ota-image-test"
"$out/kit-ota-image-test" | tee "$logs/ota-image-test.log"

crypto=(-lcrypto)
if crypto_flags="$(pkg-config --cflags --libs libcrypto 2>/dev/null)"; then
  read -ra crypto <<< "$crypto_flags"
fi

"${CXX:-c++}" "${flags[@]}" \
  "$root/tests/host/ota_image_test.cpp" -o "$out/ota-image-test"
"$out/ota-image-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/face_service_test.cpp" \
  "$kit/core/face_service.cpp" -o "$out/face-service-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/face_pose_test.cpp" \
  "$kit/core/"{face_pose,face_service}.cpp -o "$out/face-pose-test"
"$out/face-pose-test"
"$out/face-service-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions -DKIT_FACE_LEGACY_HARNESS "$kit/test/face_store_test.cpp" \
  "$kit/core/"{face_store,face_cipher,face_service,face_mac,face_event_outbox,mqtt_protocol}.cpp \
  "${crypto[@]}" -lz -o "$out/face-store-test"
"$out/face-store-test" "$root/tests/fixtures/face-store-v1-golden.hex"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/mqtt_test.cpp" \
  "$kit/core/mqtt_protocol.cpp" -o "$out/mqtt-test"
"$out/mqtt-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/mqtt_face_test.cpp" \
  "$kit/core/mqtt_protocol.cpp" "$kit/core/face_labels.cpp" -o "$out/mqtt-face-test"
"$out/mqtt-face-test" "$root/tests/fixtures/mqtt-face-v1.json" \
  "$root/tests/fixtures/mqtt-face-v2.json"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/face_runtime_state_test.cpp" \
  -o "$out/face-runtime-state-test"
"$out/face-runtime-state-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/face_labels_test.cpp" \
  "$kit/core/face_labels.cpp" -o "$out/face-labels-test"
"$out/face-labels-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/memory_guard_test.cpp" \
  -o "$out/memory-guard-test"
"$out/memory-guard-test"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/door_lock_test.cpp" \
  "$kit/core/mqtt_protocol.cpp" -o "$out/door-lock-test"
"$out/door-lock-test" "$root/tests/fixtures/mqtt-door-v1.json" "$root/tests/fixtures/mqtt-invalid.hex"
"${CXX:-c++}" "${flags[@]}" -fno-exceptions "$kit/test/ulaw_test.cpp" -o "$out/ulaw-test"
"$out/ulaw-test"

python3 "$root/tests/host/mqtt_security.py" "$kit"
