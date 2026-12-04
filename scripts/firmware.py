#!/usr/bin/env python3
"""Build và kiểm tra firmware bằng Logical ID, chỉ thao tác trên file."""

import argparse
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys

from firmware_registry import FirmwareRegistry, ROOT, read_json, relative_path


PROFILES = {"face_recognition": ("b2", "b3", "b4"), "kit_console": ("mqtt", "face")}


def face_store_partition_table(*, legacy=False):
    """Bảng chuẩn B4.0 theo định dạng binary ESP-IDF, kể cả phần đệm và checksum."""
    entries = [
        (1, 0x02, 0x9000, 0x4000, b"nvs"),
        (1, 0x00, 0xD000, 0x2000, b"otadata"),
        (1, 0x01, 0xF000, 0x1000, b"phy_init"),
        (0, 0x10, 0x20000, 0x3F0000, b"ota_0"),
        (0, 0x11, 0x410000, 0x3F0000, b"ota_1"),
        (1, 0x82, 0x800000, 0x800000 if legacy else 0x7C0000, b"assets"),
    ]
    if not legacy:
        entries.append((1, 0x40, 0xFC0000, 0x40000, b"face_store"))
    table = b"".join(struct.pack("<HBBII16sI", 0x50AA, *entry, 0) for entry in entries)
    checksum = bytes.fromhex("ebeb") + b"\xff" * 14 + hashlib.md5(table, usedforsecurity=False).digest()
    return (table + checksum).ljust(0xC00, b"\xff")


def face_store_partition_artifact(build):
    build = build.resolve()
    flasher = read_json(build / "flasher_args.json")
    entry = flasher["partition-table"]
    relative = relative_path(entry["file"], "partition-table.file")
    artifact = (build / relative).resolve()
    if (entry["offset"] != "0x8000" or entry["encrypted"] != "false"
            or flasher["flash_files"].get("0x8000") != entry["file"]
            or build not in artifact.parents):
        raise ValueError("Metadata bảng phân vùng B4.0 không khớp")
    if artifact.read_bytes() != face_store_partition_table():
        raise ValueError("Artifact bảng phân vùng B4.0 không khớp layout được phép")
    return artifact


def verifier_args(logical_id, profile):
    script = {
        "face_recognition": "verify-face-ai.py",
        "kit_console": "verify-kit-console.py",
    }[logical_id]
    args = [str(ROOT / "scripts" / script)]
    if profile:
        args.extend(["--profile", profile])
    return args


def build(registry, logical_id, profile):
    project = registry.firmware_path(logical_id)
    output = registry.output_path(logical_id)
    suffix = f"-{profile}" if profile else ""
    build_dir = output / f"build{suffix}"
    cache = build_dir / "CMakeCache.txt"
    if cache.is_file():
        source_prefix = "CMAKE_HOME_DIRECTORY:INTERNAL="
        for line in cache.read_text().splitlines():
            if line.startswith(source_prefix) and Path(line[len(source_prefix):]).resolve() != project.resolve():
                raise ValueError(f"Cache CMake ở {build_dir} thuộc thư mục firmware khác. "
                                 "Đặt IOT_OUTPUT_ROOT tới thư mục output mới.")
    sdkconfig = output / f"sdkconfig{suffix}"
    defaults = [str(project / "sdkconfig.defaults")]
    if logical_id == "kit_console" and profile == "face":
        defaults.append(str(project / "sdkconfig.mqtt.defaults"))
    if profile:
        defaults.append(str(project / f"sdkconfig.{profile}.defaults"))
    output.mkdir(parents=True, exist_ok=True)
    log_name = (f"firmware-build{suffix}.log" if logical_id == "kit_console"
                else f"build-{profile or 'current'}.log")
    subprocess.run(
        ["bash", "-e", "-o", "pipefail", "-c", '''
source "$1"
shift
log="$1"
size_log="$2"
project="$3"
build_dir="$4"
sdkconfig="$5"
defaults="$6"
shift 6
idf=("$IDF_PATH/tools/idf.py" -G Ninja -C "$project" -B "$build_dir")
python "${idf[@]}" -D "SDKCONFIG=$sdkconfig" -D "SDKCONFIG_DEFAULTS=$defaults" \
    -D CMAKE_EXPORT_COMPILE_COMMANDS=ON -D CMAKE_POLICY_VERSION_MINIMUM=3.5 build 2>&1 | tee "$log"
if [[ -n "$size_log" ]]; then
    python "${idf[@]}" size 2>&1 | tee "$size_log"
fi
python "$@"
''', "firmware-build", str(ROOT / "scripts/idf-env.sh"), str(output / log_name),
         str(output / f"firmware-size{suffix}.log") if logical_id == "kit_console" else "",
         str(project), str(build_dir), str(sdkconfig), ";".join(defaults),
         *verifier_args(logical_id, profile)],
        check=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("info", "path", "build", "verify"):
        subparser = commands.add_parser(command)
        subparser.add_argument("logical_id")
        if command == "path":
            subparser.add_argument("--output", action="store_true")
        if command in ("build", "verify"):
            subparser.add_argument("--profile")
    commands.add_parser("sdk-env", help="Xuất thiết lập cho idf-env.sh")
    args = parser.parse_args()
    registry = FirmwareRegistry()
    if args.command == "sdk-env":
        print(registry.sdk_root, registry.idf_path, registry.idf_tools_path,
              registry.sdk["target"], f"ESP-IDF {registry.sdk['idf_version']}", sep="\n")
        return
    logical_id = args.logical_id
    project = registry.firmware_path(logical_id)
    if args.command == "path":
        print(registry.output_path(logical_id) if args.output else project)
    elif args.command == "info":
        print(json.dumps({"logical_id": logical_id, "path": str(project),
                          "output": str(registry.output_path(logical_id)), "sdk": registry.sdk,
                          "sdk_root": str(registry.sdk_root), "idf_path": str(registry.idf_path)},
                         ensure_ascii=False, indent=2))
    else:
        if args.profile is not None and args.profile not in PROFILES.get(logical_id, ()):
            allowed = ", ".join(PROFILES.get(logical_id, ()))
            parser.error(f"--profile không hợp lệ cho {logical_id}. Giá trị hỗ trợ: {allowed}")
        if args.command == "build":
            build(registry, logical_id, args.profile)
        else:
            subprocess.run([sys.executable, *verifier_args(logical_id, args.profile)], check=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError) as error:
        sys.exit(str(error))
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode or 1)
