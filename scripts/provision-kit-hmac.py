"""Cấp đúng một khóa HMAC_UP KEY0. Mặc định chỉ thử với eFuse ảo."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import struct
import subprocess
import sys
import tempfile
import zlib

from build_context import build_artifact
from firmware import face_store_partition_table
from firmware_registry import FirmwareRegistry, ROOT


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def run(module, args):
    result = subprocess.run([sys.executable, "-m", module, "--chip", "esp32s3", *args],
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
    require(result.returncode == 0, f"{module} lỗi. Dừng và kiểm tra trạng thái trước khi tiếp tục.")
    return result.stdout


def inspect(options, mac, locked=False):
    raw = run("espefuse", options + ["summary", "--format", "json", "MAC", "KEY_PURPOSE_0",
                                     "BLOCK_KEY0", "SECURE_BOOT_EN", "SPI_BOOT_CRYPT_CNT"])
    fields, _ = json.JSONDecoder().raw_decode(raw[raw.index(b"{"):].decode())
    require(fields["MAC"]["value"].lower() == mac + " (ok)", "Sai bo hoặc MAC lỗi")
    for name in ("SECURE_BOOT_EN", "SPI_BOOT_CRYPT_CNT"):
        require(int(fields[name]["raw_value"], 0) == 0, "Bo không thuộc Nấc 1")
    block, purpose = fields["BLOCK_KEY0"], fields["KEY_PURPOSE_0"]
    if locked:
        require(purpose["value"] == "HMAC_UP" and not purpose["writeable"]
                and not block["readable"] and not block["writeable"], "Chưa khóa đủ KEY0")
    else:
        require(purpose["value"] == "USER" and purpose["writeable"] and block["readable"]
                and block["writeable"] and int(block["raw_value"], 0) == 0, "KEY0 không trống")


def provision(options, mac):
    inspect(options, mac)
    with tempfile.NamedTemporaryFile(dir=ROOT / ".local") as key:
        key.write(secrets.token_bytes(32))
        key.flush()
        run("espefuse", options + ["--do-not-confirm", "burn_key", "BLOCK_KEY0", key.name, "HMAC_UP"])
    inspect(options, mac, locked=True)
    print("HMAC_UP KEY0 đã khóa đọc/ghi và khóa mục đích")


def backup(port):
    folder = Path(tempfile.mkdtemp(prefix="n1-", dir=ROOT / ".local"))
    print("Backup", folder, flush=True)
    files = []
    for i in range(2):
        path = folder / f"protected-{i}.bin"
        run("esptool", ["--port", port, "--baud", "460800", "--before", "no_reset" if i else "default_reset",
                       "--after", "hard_reset" if i else "no_reset", "read_flash", "0x0", "0x20000", str(path)])
        require(path.stat().st_mode & 0o777 == 0o600 and path.stat().st_size == 0x20000, "Backup lỗi")
        files.append(path.read_bytes())
    sha = hashlib.sha256(files[0]).hexdigest()
    require(sha == hashlib.sha256(files[1]).hexdigest(), "Hai backup khác nhau")
    data = files[0]
    require(data[0x8000:0x8c00] == face_store_partition_table(), "Sai layout")
    seqs = []
    for addr in (0xd000, 0xe000):
        seq, state, crc = struct.unpack_from("<I20xII", data, addr)
        require(0 < seq < 0xffffffff and state == 2 and
                crc == zlib.crc32(data[addr:addr + 4], 0xffffffff), "otadata không valid")
        seqs.append(seq)
    require(seqs[0] > seqs[1] and seqs[0] % 2 == 1 and seqs[1] % 2 == 0, "Không phải ota_0")
    (folder / "sha256").write_text(sha + "\n")
    print("Backup SHA-256 khớp, layout B4.0, ota_0 valid", seqs)
    return hashlib.sha256(data[0x9000:0xd000]).hexdigest()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port")
    parser.add_argument("--mac")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--confirm-key0", action="store_true")
    args = parser.parse_args()
    if not args.dry_run and not args.confirm_key0:
        require(not args.port and not args.mac, "Thiếu --dry-run")
        with tempfile.TemporaryDirectory(dir=ROOT / ".local") as tmp:
            options = ["--virt", "--path-efuse-file", str(Path(tmp) / "virtual.bin")]
            mac = "00:00:00:00:00:00"
            provision(options, mac)
            try:
                inspect(options, mac)
            except SystemExit as error:
                require(str(error) == "KEY0 không trống", "Sai lỗi")
                print("PASS eFuse ảo, từ chối ghi lần hai")
                return
            raise SystemExit("Không chặn lần ghi thứ hai")
    require(args.port and args.port.startswith("/dev/cu.usb") and args.mac, "Cần cổng USB và MAC")
    options = ["--port", args.port]
    inspect(options, args.mac)
    digest = backup(args.port)
    if args.dry_run:
        print("KIT_NVS_MIGRATION_SHA256=" + digest)
        return
    subprocess.run([sys.executable, str(ROOT / "scripts/firmware.py"), "verify", "kit_console",
                    "--profile", "secure"], check=True, stdout=subprocess.DEVNULL)
    build, _, image = build_artifact(FirmwareRegistry(), "kit_console", "secure")
    require(digest.encode() in image.read_bytes() and
            f"KIT_NVS_MIGRATION_SHA256:UNINITIALIZED={digest}" in (build / "CMakeCache.txt").read_text().splitlines(),
            "Ảnh chuyển đổi không khớp NVS hiện tại")
    provision(options, args.mac)


if __name__ == "__main__":
    main()
