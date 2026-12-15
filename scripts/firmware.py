#!/usr/bin/env python3
"""Build và kiểm tra firmware bằng Logical ID, chỉ thao tác trên file."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys

try:
    from firmware_registry import FirmwareRegistry, ROOT, read_json, relative_path
except ModuleNotFoundError:
    from scripts.firmware_registry import FirmwareRegistry, ROOT, read_json, relative_path


PROFILES = {"face_recognition": ("b2", "b3", "b4"), "kit_console": ("mqtt", "face", "secure")}
PUBLIC_COMMANDS = ("build", "verify", "info", "path")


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


def config_inputs(project, defaults):
    return [Path(path) for path in defaults] + sorted(
        path for path in project.glob("main/Kconfig*") if path.is_file()
    )


def needs_reconfigure(project, build_dir, defaults, stamp=None):
    header = build_dir / "config" / "sdkconfig.h"
    if not header.is_file():
        return False
    configured_at = header.stat().st_mtime_ns
    if stamp is not None and stamp.is_file():
        configured_at = max(configured_at, stamp.stat().st_mtime_ns)
    return any(path.is_file() and path.stat().st_mtime_ns > configured_at
               for path in config_inputs(project, defaults))


def build(registry, logical_id, profile):
    project = registry.firmware_path(logical_id)
    output = registry.output_path(logical_id)
    suffix = f"-{profile}" if profile else ""
    build_dir = output / f"build{suffix}"
    cache = build_dir / "CMakeCache.txt"
    has_cache = cache.is_file()
    if has_cache:
        source_prefix = "CMAKE_HOME_DIRECTORY:INTERNAL="
        for line in cache.read_text().splitlines():
            if line.startswith(source_prefix) and Path(line[len(source_prefix):]).resolve() != project.resolve():
                raise ValueError(f"Cache CMake ở {build_dir} thuộc thư mục firmware khác. "
                                 "Đặt IOT_OUTPUT_ROOT tới thư mục output mới.")
    sdkconfig = output / f"sdkconfig{suffix}"
    defaults = [str(project / "sdkconfig.defaults")]
    if logical_id == "kit_console" and profile in ("face", "secure"):
        defaults.append(str(project / "sdkconfig.mqtt.defaults"))
    if profile == "secure":
        defaults.append(str(project / "sdkconfig.face.defaults"))
    if profile:
        defaults.append(str(project / f"sdkconfig.{profile}.defaults"))
    output.mkdir(parents=True, exist_ok=True)
    stamp = sdkconfig.with_suffix(".defaults.sha256")
    inputs = [(path.relative_to(project).as_posix(),
               hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None)
              for path in config_inputs(project, defaults)]
    fingerprint = hashlib.sha256(json.dumps(inputs).encode()).hexdigest()
    previous = stamp.read_text().strip() if stamp.is_file() else None
    refresh = previous != fingerprint or needs_reconfigure(project, build_dir, defaults, stamp)
    has_sdkconfig = sdkconfig.is_file()
    reconfigure = (refresh and (has_sdkconfig or has_cache)) or (has_cache and not has_sdkconfig)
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
reconfigure="$7"
fingerprint="$8"
shift 8
idf=("$IDF_PATH/tools/idf.py" -G Ninja -C "$project" -B "$build_dir")
if [[ "$build_dir" == */build-secure ]]; then
    idf+=(-D "KIT_NVS_MIGRATION_SHA256=${KIT_NVS_MIGRATION_SHA256:-}")
fi
actions=(build)
if [[ -n "$reconfigure" ]]; then
    rm -f -- "$sdkconfig.defaults.sha256" "$sdkconfig"
    actions=(reconfigure build)
fi
python "${idf[@]}" -D "SDKCONFIG=$sdkconfig" -D "SDKCONFIG_DEFAULTS=$defaults" \
    -D CMAKE_EXPORT_COMPILE_COMMANDS=ON -D CMAKE_POLICY_VERSION_MINIMUM=3.5 "${actions[@]}" 2>&1 | tee "$log"
printf '%s\n' "$fingerprint" > "$sdkconfig.defaults.sha256"
if [[ -n "$size_log" ]]; then
    python "${idf[@]}" size 2>&1 | tee "$size_log"
fi
python "$@"
''', "firmware-build", str(ROOT / "scripts/idf-env.sh"), str(output / log_name),
         str(output / f"firmware-size{suffix}.log") if logical_id == "kit_console" else "",
         str(project), str(build_dir), str(sdkconfig), ";".join(defaults), "1" if reconfigure else "", fingerprint,
         *verifier_args(logical_id, profile)],
        check=True,
    )


DATABASE = {
    "start": ("kit-console-local.sh", "database"),
    "status": ("kit-console-local.sh", "status"),
    "admin": ("kit-console-db-admin.sh", "start"),
}
TESTS = {
    "local": ("auto-test.sh",),
    "host": ("auto-test.sh", "--mode", "host"),
    "mqtt-cloud": ("test-mqtt-cloud.sh",),
    "database": ("test-kit-mariadb.sh",),
    "face-security": ("test-kit-mariadb.sh", "--face-security"),
    "access-notice": ("auto-test.sh", "--mode", "access-notice"),
    "secure-boot": ("test-secure-boot-size.sh",),
    "live": ("auto-test.sh", "--mode", "live"),
    "d7-full": ("auto-test.sh", "--mode", "d7-full"),
}


def build_parser():
    prog = os.environ.pop("IOT_CLI_PROG", None)
    cli = prog or "python3 scripts/firmware.py"
    profile_hint = (
        "Profile hợp lệ: kit_console (mqtt, face, secure); face_recognition (b2, b3, b4). "
        "Đặt IOT_OUTPUT_ROOT để dùng thư mục đầu ra riêng."
    )
    parser = argparse.ArgumentParser(
        prog=prog,
        description="Build firmware, kiểm thử và vận hành Kit Console." if prog else __doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "Ví dụ:\n"
            f"  {cli} build kit_console --profile face\n"
            f"  {cli} verify kit_console --profile face\n"
            f"  {cli} build face_recognition --profile b4\n"
            f"  {cli} info kit_console\n"
            f"  {cli} path kit_console --output"
        ),
    )
    commands = parser.add_subparsers(
        dest="command",
        required=True,
        metavar="{" + ",".join(PUBLIC_COMMANDS + (("test", "server", "db") if prog else ())) + "}",
    )
    command_specs = {
        "build": (
            "Build bằng ESP-IDF/CMake/Ninja, ghi log và tự kiểm tra artifact",
            f"{profile_hint}\n\nVí dụ:\n"
            f"  {cli} build kit_console\n"
            f"  {cli} build kit_console --profile face\n"
            f"  {cli} build face_recognition --profile b4",
        ),
        "verify": (
            "Kiểm tra artifact đã có của đúng firmware và profile",
            f"{profile_hint}\n"
            "Dùng cùng Logical ID, --profile và IOT_OUTPUT_ROOT như lúc build.\n\nVí dụ:\n"
            f"  {cli} verify kit_console --profile face\n"
            f"  {cli} verify face_recognition --profile b4",
        ),
        "info": (
            "In JSON cấu hình firmware, thư mục đầu ra và SDK",
            f"Ví dụ:\n  {cli} info kit_console\n  {cli} info face_recognition",
        ),
        "path": (
            "In đường dẫn tuyệt đối thư mục mã nguồn hoặc đầu ra (--output)",
            f"Ví dụ:\n  {cli} path kit_console\n  {cli} path kit_console --output",
        ),
    }
    for command in PUBLIC_COMMANDS:
        summary, epilog = command_specs[command]
        subparser = commands.add_parser(
            command,
            help=summary,
            description=summary,
            formatter_class=argparse.RawDescriptionHelpFormatter,
            epilog=epilog,
        )
        subparser.add_argument(
            "logical_id",
            help="Logical ID khai báo trong config/firmware.json (ví dụ: kit_console, face_recognition)",
        )
        if command == "path":
            subparser.add_argument(
                "--output",
                action="store_true",
                help="Trả thư mục đầu ra thay vì thư mục mã nguồn",
            )
        if command in ("build", "verify"):
            subparser.add_argument(
                "--profile",
                help="Cấu hình build/verify (kit_console: mqtt, face, secure; face_recognition: b2, b3, b4)",
            )
    if prog:
        server = commands.add_parser("server", help="Quản lý Kit Console và Cloudflare Tunnel")
        server.add_argument("action", choices=("start", "stop", "restart", "status", "logs"))
        server.add_argument("--all", action="store_true", help="Dùng với stop để dừng cả MariaDB local")
        db = commands.add_parser("db", help="Quản lý MariaDB local và phpMyAdmin")
        db.add_argument("action", choices=DATABASE)
        test = commands.add_parser("test", help="Chạy kiểm thử", description=(
            "Mặc định chạy local với MariaDB tạm. mqtt-cloud kiểm tra ACL trên broker thật. "
            "live và d7-full gửi lệnh đến hệ thống thật."
        ))
        test.add_argument("suite", choices=TESTS, nargs="?", default="local")
        test.add_argument("--skip-mariadb", action="store_true", help="Bỏ qua MariaDB khi chạy local")
        test.add_argument("options", nargs=argparse.REMAINDER, help="Tham số verify cho live và d7-full")
    commands.add_parser("sdk-env", description="Xuất thiết lập cho idf-env.sh")
    return parser


def main():
    parser = build_parser()
    args = parser.parse_args()
    if args.command == "server":
        if args.all and args.action != "stop":
            parser.error("--all chỉ dùng với server stop")
        script = ("kit-console-tunnel.sh", args.action) + (("--all",) if args.all else ())
    elif args.command == "db":
        script = DATABASE[args.action]
    elif args.command == "test":
        script = TESTS[args.suite]
        if args.suite == "local" and args.options == ["--skip-mariadb"]:
            args.skip_mariadb = True
            args.options = []
        if args.skip_mariadb and args.suite != "local":
            parser.error("--skip-mariadb chỉ dùng với test local")
        if args.skip_mariadb:
            script += ("--skip-mariadb",)
        if args.options:
            if args.suite not in ("live", "d7-full") or "--mode" in args.options:
                parser.error("Tham số kiểm thử không hợp lệ")
            script += tuple(args.options)
    else:
        script = None
    if script:
        os.execvp("bash", ["bash", str(ROOT / "scripts" / script[0]), *script[1:]])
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
