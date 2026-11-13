#!/usr/bin/env python3
"""Verify local build artifacts without opening a serial port."""
import hashlib
import json
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
output = root / '.local/kit-console'
build = output / 'build'
python = root / '.local/face-smoke-session/idf-tools/python_env/idf5.4_py3.9_env/bin/python'
image = build / 'kit_console.bin'
result = subprocess.run([str(python), '-m', 'esptool', '--chip', 'esp32s3', 'image_info', str(image)], check=True, capture_output=True, text=True)
(output / 'image-info.txt').write_text(result.stdout)
assert 'Checksum:' in result.stdout and 'valid' in result.stdout
assert image.stat().st_size < 0x3f0000
partition = build / 'partition_table/partition-table.bin'
for filename in (image, partition, build / 'bootloader/bootloader.bin'):
    assert filename.is_file() and filename.stat().st_size > 0
text = (root / 'firmware/kit-console/main/portal.html').read_text()
assert '__TOKEN__' in text and '<script src=' not in text and '<link ' not in text
# A build can prove static size/format, never runtime heap or physical LCD.
manifest = {
    'chip': 'esp32s3', 'sdk': '5.4.3',
    'files': {str(p.relative_to(root)): {'bytes': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in (image, partition, build / 'bootloader/bootloader.bin')},
    'app_partition_bytes': 0x3f0000,
    'app_free_bytes': 0x3f0000 - image.stat().st_size,
    'portal_source_bytes': len(text.encode()),
    'physical_device_tested': False,
    'runtime_heap_measured': False,
}
(output / 'verification.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(json.dumps(manifest, indent=2))
