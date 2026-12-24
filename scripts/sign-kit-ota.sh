#!/usr/bin/env bash
# Ký offline ảnh OTA kit_console bằng Secure Boot v2 (RSA-3072, không bật Secure Boot).
# Không lưu khóa riêng trong repository hay .local/; không in nội dung khóa ra terminal.
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
Cách dùng:
  scripts/sign-kit-ota.sh --key <duong-dan-khoa-rsa3072.pem> --image <anh-trong-thu-muc-build.bin> [--output <anh-da-ky.bin>]

Ràng buộc an toàn:
  - Khóa riêng phải nằm ngoài repository và ngoài thư mục .local/.
  - Ảnh đầu vào phải nằm trong thư mục build của kit_console theo config/firmware.json.
  - Script không nạp flash và không in nội dung khóa.
EOF
}

key_path=""
image_path=""
output_path=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --key)
      [[ $# -ge 2 ]] || { echo "Thiếu giá trị cho --key" >&2; exit 2; }
      key_path="$2"
      shift 2
      ;;
    --image)
      [[ $# -ge 2 ]] || { echo "Thiếu giá trị cho --image" >&2; exit 2; }
      image_path="$2"
      shift 2
      ;;
    --output)
      [[ $# -ge 2 ]] || { echo "Thiếu giá trị cho --output" >&2; exit 2; }
      output_path="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Tham số không hợp lệ: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [[ -z "$key_path" || -z "$image_path" ]]; then
  echo "Cần truyền đủ --key và --image." >&2
  usage
  exit 2
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
build_output="$(python3 "$root/scripts/firmware.py" path kit_console --output)"
max_bytes="$(python3 -c '
import json, pathlib, sys
cfg = json.loads(pathlib.Path(sys.argv[1]).read_text())
print(int(cfg["sdk"]["ota_app_max_bytes"], 16))
' "$root/config/firmware.json")"

validated="$(python3 -c '
import os, pathlib, sys

root = pathlib.Path(os.path.realpath(sys.argv[1]))
root_abs = pathlib.Path(os.path.abspath(sys.argv[1]))
local_dir = pathlib.Path(os.path.realpath(root / ".local"))
local_abs = pathlib.Path(os.path.abspath(root_abs / ".local"))
build_out = pathlib.Path(os.path.realpath(sys.argv[2]))
build_abs = pathlib.Path(os.path.abspath(sys.argv[2]))
key_abs = pathlib.Path(os.path.abspath(sys.argv[3]))
key = pathlib.Path(os.path.realpath(sys.argv[3]))
image_abs = pathlib.Path(os.path.abspath(sys.argv[4]))
image = pathlib.Path(os.path.realpath(sys.argv[4]))
output_arg = sys.argv[5]

def inside(path, parent):
    return path == parent or parent in path.parents

if not key.is_file():
    raise SystemExit("Không tìm thấy tệp khóa riêng.")
if (inside(key, root) or inside(key, local_dir) or inside(key, build_out)
        or inside(key_abs, root_abs) or inside(key_abs, local_abs) or inside(key_abs, build_abs)):
    raise SystemExit("Từ chối: khóa ký không được nằm trong repository hoặc thư mục .local/.")
if not image.is_file():
    raise SystemExit("Không tìm thấy tệp ảnh đầu vào.")
if not inside(image, build_out) or not inside(image_abs, build_abs):
    raise SystemExit("Từ chối: ảnh đầu vào phải nằm trong thư mục build của kit_console.")
if output_arg:
    output = pathlib.Path(os.path.realpath(output_arg))
else:
    output = image.with_name(f"{image.stem}-signed{image.suffix}")
if output == key or output == image or output == key_abs or output == image_abs:
    raise SystemExit("Từ chối: đường dẫn đầu ra không được trùng khóa hoặc ảnh gốc.")
if not output.parent.is_dir():
    raise SystemExit("Thư mục chứa tệp đầu ra không tồn tại.")

print(key)
print(image)
print(output)
' "$root" "$build_output" "$key_path" "$image_path" "$output_path")"

IFS=$'\n' read -r -d '' key_real image_real output_real <<< "$validated" || [[ -n "$output_real" ]]

if ! python3 -c '
import os, stat, sys
mode = os.stat(sys.argv[1]).st_mode
sys.exit(0 if (mode & (stat.S_IRWXG | stat.S_IRWXO)) == 0 else 1)
' "$key_real"; then
  echo "Cảnh báo: tệp khóa riêng đang cho phép group/others truy cập (nên đặt chmod 600)." >&2
fi

# shellcheck source=scripts/idf-env.sh
source "$root/scripts/idf-env.sh" >/dev/null

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/kit-ota-sign.XXXXXXXX")"
signed_tmp=""
cleanup() {
  rm -rf -- "$tmp_dir"
  if [[ -n "$signed_tmp" && -f "$signed_tmp" ]]; then
    rm -f -- "$signed_tmp"
  fi
}
trap cleanup EXIT

signed_tmp="$(mktemp "$output_real.tmp.XXXXXXXX")"
digest_file="$tmp_dir/pubkey.digest"
pub_file="$tmp_dir/pubkey.pem"

python -m espsecure sign_data --version 2 --keyfile "$key_real" --output "$signed_tmp" "$image_real" >/dev/null
python -m espsecure extract_public_key --version 2 --keyfile "$key_real" "$pub_file" >/dev/null
python -m espsecure verify_signature --version 2 --keyfile "$pub_file" "$signed_tmp" >/dev/null
python -m espsecure digest_sbv2_public_key --keyfile "$pub_file" --output "$digest_file" >/dev/null

result="$(python -c '
import hashlib, pathlib, sys
signed_path = pathlib.Path(sys.argv[1])
digest_path = pathlib.Path(sys.argv[2])
max_bytes = int(sys.argv[3])
data = signed_path.read_bytes()
size = len(data)
if size == 0 or size % 4096 != 0:
    raise SystemExit("Kích thước ảnh đã ký không hợp lệ (không phải bội số 4096 B).")
if size > max_bytes:
    raise SystemExit(f"Ảnh đã ký vượt giới hạn phân vùng OTA ({size} > {max_bytes} B).")
sha256 = hashlib.sha256(data).hexdigest()
key_digest = digest_path.read_bytes().hex()
print(size)
print(sha256)
print(key_digest)
' "$signed_tmp" "$digest_file" "$max_bytes")"

IFS=$'\n' read -r -d '' signed_size signed_sha256 key_digest <<< "$result" || [[ -n "$key_digest" ]]
chmod 0644 "$signed_tmp"
mv -f -- "$signed_tmp" "$output_real"
signed_tmp=""

printf 'signed_image=%s\n' "$output_real"
printf 'signed_bytes=%s\n' "$signed_size"
printf 'ota_app_max_bytes=%s\n' "$max_bytes"
printf 'ota_app_free_bytes=%s\n' "$((max_bytes - signed_size))"
printf 'signed_sha256=%s\n' "$signed_sha256"
printf 'signer_digest=%s\n' "$key_digest"
