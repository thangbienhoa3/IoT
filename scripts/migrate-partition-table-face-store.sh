#!/usr/bin/env bash
# Migration B4.0 có chủ đích: chỉ thay bảng phân vùng ESP32-S3 tại 0x8000.
set -euo pipefail
umask 077

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
port=""
backup=""
backup_sha=""
confirmed=0

usage() {
  cat <<'EOF'
Cách dùng:
  bash scripts/migrate-partition-table-face-store.sh \
    --port <cổng ESP32-S3> --backup <bản sao toàn flash 16 MiB> \
    --backup-sha256 <SHA-256 đã xác minh> --confirm-face-store-migration

Trước khi chạy, build firmware kit_console bằng scripts/firmware.py.
Chỉ thực hiện khi được phép migrate bo thật và có nguồn ổn định.
EOF
}

fail() { printf 'Lỗi: %s\n' "$1" >&2; exit 1; }

while (( $# )); do
  case "$1" in
    --port|--backup|--backup-sha256)
      if (( $# < 2 )) || [[ -z "$2" || "$2" == --* ]]; then
        fail "Thiếu giá trị cho $1"
      fi
      case "$1" in
        --port) port="$2" ;;
        --backup) backup="$2" ;;
        --backup-sha256) backup_sha="$2" ;;
      esac
      shift 2 ;;
    --confirm-face-store-migration) confirmed=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) fail "Tham số không được hỗ trợ: $1" ;;
  esac
done
if [[ "$confirmed" != 1 || -z "$backup" || ! "$backup_sha" =~ ^[0-9a-f]{64}$ ]]; then
  usage >&2
  fail "Cần bản sao, SHA-256 và xác nhận migration."
fi
if [[ ! "$port" =~ ^/dev/(cu|tty)\.[A-Za-z0-9._-]+$ &&
      ! "$port" =~ ^/dev/tty(USB|ACM)[0-9]+$ ]] || [[ ! -c "$port" ]]; then
  fail "Cổng serial ESP32-S3 không hợp lệ hoặc không tồn tại."
fi

[[ ! -L "$root/.local" ]] || fail ".local phải là thư mục cục bộ của repository."
mkdir -p "$root/.local"
guard="$(mktemp -d "$root/.local/face-store-migration.XXXXXXXX")"
printf 'Thư mục bản sao lưu được bảo vệ: %s\n' "$guard"
partition="$guard/table-image"
# Xác thực toàn bộ bản sao và đóng băng artifact trước lần truy cập cổng đầu tiên.
python3 - "$root/scripts" "$backup" "$backup_sha" "$guard" "$partition" <<'PY'
import hashlib
import os
from pathlib import Path
import stat
import sys

sys.path.insert(0, sys.argv[1])
from build_context import build_artifact
from firmware import face_store_partition_artifact, face_store_partition_table
from firmware_registry import FirmwareRegistry

backup, digest, directory, partition = sys.argv[2:]
try:
    with os.fdopen(os.open(backup, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        info = os.fstat(source.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o077 or info.st_size != 0x1000000):
            raise ValueError("Bản sao phải là file riêng của người chạy, đúng 16 MiB.")
        contents = source.read(0x1000001)
    if len(contents) != 0x1000000 or hashlib.sha256(contents).hexdigest() != digest:
        raise ValueError("SHA-256 hoặc kích thước bản sao toàn flash không khớp.")
    legacy = face_store_partition_table(legacy=True).ljust(0x1000, b"\xff")
    if contents[0x8000:0x9000] != legacy:
        raise ValueError("Bảng phân vùng cũ trong bản sao khác layout B4.0 hỗ trợ.")
    if contents[0xFC0000:] != b"\xff" * 0x40000:
        raise ValueError("256 KiB cuối của bản sao có dữ liệu.")
    build, _, _ = build_artifact(FirmwareRegistry(), "kit_console")
    image = face_store_partition_artifact(build).read_bytes()
    if image != face_store_partition_table():
        raise ValueError("Artifact bảng phân vùng đã thay đổi trong khi kiểm tra.")
    Path(partition).write_bytes(image)
    Path(directory, "protected-backup").write_bytes(contents[:0x20000])
except (KeyError, OSError, ValueError) as error:
    sys.exit(f"Lỗi chuẩn bị migration: {error}")
PY

# shellcheck source=scripts/idf-env.sh
source "$root/scripts/idf-env.sh"
esptool=(python -m esptool --chip esp32s3 --port "$port" --baud 460800)
"${esptool[@]}" --before default_reset --after no_reset read_flash 0xFC0000 0x40000 "$guard/empty-tail"
"${esptool[@]}" --before no_reset --after no_reset read_flash 0 0x20000 "$guard/protected-before"

python3 - "$guard" <<'PY'
from pathlib import Path
import sys

guard = Path(sys.argv[1])
if (guard / "empty-tail").read_bytes() != b"\xff" * 0x40000:
    sys.exit("Dừng migration: vùng 0xFC0000–0xFFFFFF trên bo chưa trống.")
expected = (guard / "protected-backup").read_bytes()
if (guard / "protected-before").read_bytes() != expected:
    sys.exit("Dừng migration: vùng bảo vệ trên bo không khớp bản sao đã xác minh.")
PY

write_ok=0
if "${esptool[@]}" --before no_reset --after no_reset write_flash --flash_size keep 0x8000 "$partition" &&
   "${esptool[@]}" --before no_reset --after no_reset verify_flash 0x8000 "$partition"; then
  write_ok=1
fi
# Vẫn kiểm tra vùng bảo vệ nếu kết quả ghi/xác minh bảng phân vùng không rõ.
"${esptool[@]}" --before no_reset --after no_reset read_flash 0 0x20000 "$guard/protected-after"
python3 - "$guard" <<'PY'
import hashlib
from pathlib import Path
import sys

guard = Path(sys.argv[1])
before = (guard / "protected-before").read_bytes()
after = (guard / "protected-after").read_bytes()
if len(before) != 0x20000 or len(after) != 0x20000:
    sys.exit("Bản đọc vùng bảo vệ không đủ 128 KiB.")
for start, stop in ((0, 0x8000), (0x8C00, 0x9000), (0x9000, 0x20000)):
    if hashlib.sha256(before[start:stop]).digest() != hashlib.sha256(after[start:stop]).digest():
        sys.exit(f"Cảnh báo: vùng bảo vệ 0x{start:05X}–0x{stop - 1:05X} đã thay đổi.")
PY
[[ "$write_ok" == 1 ]] || fail "Chưa xác nhận ghi thành công. Giữ nguyên bản sao và kiểm tra trước khi reset bo."
printf '%s\n' 'Đã xác minh bảng phân vùng mới và SHA-256 các vùng bảo vệ. Reset bo để kiểm tra Kit Console.'
