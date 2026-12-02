#!/usr/bin/env python3
"""Verify local build artifacts without opening a serial port."""
import hashlib
import json
import subprocess
from build_context import build_artifact, build_context, idf_python
from firmware_registry import FirmwareRegistry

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
    partition = build / 'partition_table/partition-table.bin'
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
        'physical_device_tested': False,
        'runtime_heap_measured': False,
    }
    (output / 'verification.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as error:
        raise SystemExit(str(error)) from error
