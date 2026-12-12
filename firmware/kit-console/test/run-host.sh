#!/usr/bin/env bash
set -euo pipefail
kit_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/kit-console-tests.XXXXXXXX")"
trap 'rm -f "$out/state-test"; rmdir "$out"' EXIT
flags=(-std=c++17 -Wall -Wextra -Werror -fsanitize=undefined -fno-sanitize-recover=all)
"${CXX:-c++}" "${flags[@]}" -I "$kit_dir/core" "$kit_dir/test/state_test.cpp" -o "$out/state-test"
"$out/state-test"
# Dùng cùng bộ ASan/UBSan và cấu hình libcrypto với CI.
bash "$kit_dir/../../tests/host/run.sh"
node "$kit_dir/test/portal_test.mjs"
node --test "$kit_dir/../../tools/mqtt-d22/measure-board.test.mjs"
