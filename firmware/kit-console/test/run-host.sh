#!/usr/bin/env bash
set -euo pipefail
kit_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/kit-console-tests.XXXXXXXX")"
trap 'rm -f "$out/state-test" "$out/mqtt-test"; rmdir "$out"' EXIT
flags=(-std=c++17 -Wall -Wextra -Werror -fsanitize=undefined -fno-sanitize-recover=all)
"${CXX:-c++}" "${flags[@]}" -I "$kit_dir/core" "$kit_dir/test/state_test.cpp" -o "$out/state-test"
"$out/state-test"
"${CXX:-c++}" "${flags[@]}" -I "$kit_dir/core" "$kit_dir/test/mqtt_test.cpp" \
    "$kit_dir/core/mqtt_protocol.cpp" -o "$out/mqtt-test"
"$out/mqtt-test"
# Dùng cùng bộ ASan/UBSan và cấu hình libcrypto với CI.
bash "$kit_dir/../../tests/host/run.sh"
node "$kit_dir/test/portal_test.mjs"
node --test "$kit_dir/../../tools/mqtt-d22/measure-board.test.mjs"
