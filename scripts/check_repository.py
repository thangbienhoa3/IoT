#!/usr/bin/env python3
"""Kiểm tra cấu hình firmware và tham chiếu trong các file đang sử dụng."""

import re
import subprocess
import sys

from firmware_registry import FirmwareRegistry, ROOT

ACTIVE = ("scripts", "config", ".agents", "AGENTS.md", "firmware")
HISTORICAL = ("docs/benchmarks/", "docs/plans/", "docs/tests/")
FLASH_GUARD = "scripts/flash-kit-app-only.sh"
LOCAL_HOME = re.compile(r"/(?:Users|home)/")
LEGACY_PATH = re.compile(r"firmware/" + r"face-smoke(?![\w.-])")
HARDCODED_APP = re.compile(r"\b(?:face_model_smoke|face_ai|kit_console)\.bin\b")


def scan_files():
    paths = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=ROOT
    ).decode("utf-8").split("\0")
    for name in sorted(set(paths) - {""}):
        if name.startswith(HISTORICAL):
            continue
        path = ROOT / name
        if not path.is_file():
            continue
        raw = path.read_bytes()
        if b"\0" in raw:
            continue
        for number, line in enumerate(raw.decode("utf-8", errors="replace").splitlines(), 1):
            address = f"{name}:{number}"
            if any(name == scope or name.startswith(scope + "/") for scope in ACTIVE) and LOCAL_HOME.search(line):
                yield f"{address}: đường dẫn tuyệt đối của máy cá nhân"
            if LEGACY_PATH.search(line):
                yield f"{address}: tham chiếu đường dẫn firmware cũ"
            if not name.startswith("scripts/") or path.name.startswith("test_"):
                continue
            if name == FLASH_GUARD and line.startswith("  bash scripts/flash-kit-app-only.sh --port /dev/cu.<cong> --image "):
                # Ví dụ cách gọi của script bảo vệ được giữ nguyên.
                line = line.replace("<duong-dan/" + "kit_console" + ".bin>", "")
            if HARDCODED_APP.search(line):
                yield f"{address}: tên app binary gắn cứng"


def check_flash_guard(registry):
    text = (ROOT / FLASH_GUARD).read_text(encoding="utf-8")
    constants = {
        "APP_OFFSET": '"0x20000"',
        "PROTECTED_SIZE": '"0x20000"',
        "APP_MAX_BYTES": "$((0x3f0000))",
    }
    for name, expected in constants.items():
        if re.findall(rf"^\s*{name}=(.*)$", text, re.MULTILINE) != [expected]:
            yield f"{FLASH_GUARD}: hằng số bảo vệ {name} đã thay đổi"
    if int(registry.sdk["ota_app_offset"], 16) != 0x20000:
        yield "sdk.ota_app_offset khác offset cố định của script bảo vệ"
    if int(registry.sdk["ota_app_max_bytes"], 16) != 0x3f0000:
        yield "sdk.ota_app_max_bytes khác giới hạn cố định của script bảo vệ"


def main():
    registry = FirmwareRegistry()
    registry.validate()
    issues = [*scan_files(), *check_flash_guard(registry)]
    if issues:
        sys.exit("\n".join(issues))
    print("PASS: registry firmware, tham chiếu trong repository và hằng số bảo vệ flash")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(str(error))
