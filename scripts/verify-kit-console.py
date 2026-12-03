#!/usr/bin/env python3
"""Verify local build artifacts without opening a serial port."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
from build_context import build_artifact, build_context, idf_python
from firmware import face_store_partition_artifact
from firmware_registry import FirmwareRegistry, relative_path


def verify_production_isolation(build, description):
    config = Path(description["config_file"]).read_text().splitlines()
    if any(line.startswith(("CONFIG_FACE_B4_FAULT_INJECTION=", "CONFIG_FACE_SMOKE_B4="))
           for line in config):
        raise ValueError("Kit Console chứa cấu hình dành riêng harness B4")
    elf = (build / relative_path(description["app_elf"], "app_elf")).resolve()
    if build.resolve() not in elf.parents or not elf.is_file():
        raise ValueError("Thiếu ELF trong thư mục build Kit Console")
    compiler = Path(description["c_compiler"])
    nm = compiler.with_name(compiler.name.removesuffix("-gcc") + "-nm")
    symbols = subprocess.check_output([str(nm), "--defined-only", "--demangle", str(elf)], text=True)
    if re.search(r"face_b4|fault_injection|inject_(?:corrupt_slot|model_mismatch|partial_wipe|uncommitted_slot)",
                 symbols, re.IGNORECASE):
        raise ValueError("Kit Console chứa symbol harness hoặc tiêm lỗi B4")
    if re.search(r"\besp_vfs_spiffs_register\b", symbols):
        raise ValueError("Kit Console chứa chức năng mount SPIFFS có thể ghi đè assets")


def main():
    registry = FirmwareRegistry()
    build, description, image = build_artifact(registry, "kit_console")
    output = build.parent
    python = idf_python(registry)
    limit = int(registry.sdk["ota_app_max_bytes"], 16)
    result = subprocess.run([str(python), '-m', 'esptool', '--chip', registry.sdk['target'], 'image_info', '--version', '2', str(image)], check=True, capture_output=True, text=True)
    (output / 'image-info.txt').write_text(result.stdout)
    if not ('Checksum:' in result.stdout and 'Validation hash:' in result.stdout
            and result.stdout.count('(valid)') >= 2 and 'Chip ID: 9 (ESP32-S3)' in result.stdout):
        raise SystemExit('Image header/checksum không hợp lệ')
    if not 0 < image.stat().st_size <= limit:
        raise SystemExit('App vượt phân vùng hoặc rỗng')
    partition = face_store_partition_artifact(build)
    verify_production_isolation(build, description)
    for filename in (image, partition, build / 'bootloader/bootloader.bin'):
        if not filename.is_file() or filename.stat().st_size == 0:
            raise SystemExit('Thiếu artifact: ' + filename.name)
    text = registry.portal_path("kit_console").read_text()
    if not ('__TOKEN__' in text and '<script src=' not in text and '<link ' not in text):
        raise SystemExit('Portal phải tự chứa và có placeholder token')
    # A build can prove static size/format, never runtime heap or physical LCD.
    manifest = {
        'chip': registry.sdk['target'], 'sdk': registry.sdk['idf_version'][1:],
        'build_context': build_context(registry, build, description),
        'files': {str(p.relative_to(build)): {'bytes': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in (image, partition, build / 'bootloader/bootloader.bin')},
        'app_partition_bytes': limit,
        'app_free_bytes': limit - image.stat().st_size,
        'portal_source_bytes': len(text.encode()),
        'face_store_partition_and_production_isolation': 'PASS',
        'physical_device_tested': False,
        'runtime_heap_measured': False,
    }
    (output / 'verification.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
