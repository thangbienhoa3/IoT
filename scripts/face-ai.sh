#!/usr/bin/env bash
# Điểm vào tương thích cho lệnh build và verify của harness.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "${1:-build}" in
  build) exec python3 "$ROOT/scripts/firmware.py" build face_recognition ;;
  build-b2) exec python3 "$ROOT/scripts/firmware.py" build face_recognition --profile b2 ;;
  verify) exec python3 "$ROOT/scripts/firmware.py" verify face_recognition ;;
  *) echo 'Cách dùng: bash scripts/face-ai.sh [build|build-b2|verify]' >&2; exit 2 ;;
esac
