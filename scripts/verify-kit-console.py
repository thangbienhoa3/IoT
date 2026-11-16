#!/usr/bin/env python3
"""Verify local build artifacts without opening a serial port."""
import hashlib
import json
import subprocess
from build_context import ROOT, OUTPUT_ROOT, idf_python, build_context

root = ROOT
output = OUTPUT_ROOT / 'kit-console'
build = output / 'build'
python = idf_python()
image = build / 'kit_console.bin'
result = subprocess.run([str(python), '-m', 'esptool', '--chip', 'esp32s3', 'image_info', '--version', '2', str(image)], check=True, capture_output=True, text=True)
(output / 'image-info.txt').write_text(result.stdout)
if not ('Checksum:' in result.stdout and 'Validation hash:' in result.stdout
        and result.stdout.count('(valid)') >= 2 and 'Chip ID: 9 (ESP32-S3)' in result.stdout):
    raise SystemExit('Image header/checksum không hợp lệ')
if not 0 < image.stat().st_size <= 0x3f0000:
    raise SystemExit('App vượt phân vùng hoặc rỗng')
partition = build / 'partition_table/partition-table.bin'
for filename in (image, partition, build / 'bootloader/bootloader.bin'):
    if not filename.is_file() or filename.stat().st_size == 0:
        raise SystemExit('Thiếu artifact: ' + filename.name)
text = (root / 'firmware/kit-console/main/portal.html').read_text()
if not ('__TOKEN__' in text and '<script src=' not in text and '<link ' not in text):
    raise SystemExit('Portal phải tự chứa và có placeholder token')
# A build can prove static size/format, never runtime heap or physical LCD.
manifest = {
    'chip': 'esp32s3', 'sdk': '5.4.3',
    'build_context': build_context(build),
    'files': {str(p.relative_to(build)): {'bytes': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in (image, partition, build / 'bootloader/bootloader.bin')},
    'app_partition_bytes': 0x3f0000,
    'app_free_bytes': 0x3f0000 - image.stat().st_size,
    'portal_source_bytes': len(text.encode()),
    'physical_device_tested': False,
    'runtime_heap_measured': False,
}
(output / 'verification.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(json.dumps(manifest, indent=2))
