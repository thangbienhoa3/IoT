#!/usr/bin/env python3
"""Kiểm tra artifact build cục bộ của Kit Console."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
from build_context import build_artifact, build_context, idf_python
from face_model_verify import verify_embedded_models, verify_embedding_schema
from firmware import PROFILES, face_store_partition_artifact
from firmware_registry import FirmwareRegistry, relative_path


def verify_production_isolation(build, description, config):
    if any(line.startswith(("CONFIG_FACE_B4_FAULT_INJECTION=", "CONFIG_FACE_SMOKE_"))
           for line in config):
        raise ValueError("Kit Console chứa cấu hình dành riêng harness B4")
    elf = (build / relative_path(description["app_elf"], "app_elf")).resolve()
    if build.resolve() not in elf.parents or not elf.is_file():
        raise ValueError("Thiếu ELF trong thư mục build Kit Console")
    compiler = Path(description["c_compiler"])
    nm = compiler.with_name(compiler.name.removesuffix("-gcc") + "-nm")
    symbols = subprocess.check_output([str(nm), "--defined-only", "--demangle", str(elf)], text=True)
    if re.search(r"face_b[34]|bill1_jpg|fault_injection|inject_(?:corrupt_slot|model_mismatch|partial_wipe|uncommitted_slot)",
                 symbols, re.IGNORECASE):
        raise ValueError("Kit Console chứa symbol ảnh mẫu, harness hoặc tiêm lỗi")
    if re.search(r"\besp_vfs_spiffs_register\b", symbols):
        raise ValueError("Kit Console chứa chức năng mount SPIFFS có thể ghi đè assets")
    return symbols


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=PROFILES["kit_console"])
    profile = parser.parse_args().profile
    registry = FirmwareRegistry()
    build, description, image = build_artifact(registry, "kit_console", profile)
    output = build.parent
    suffix = f"-{profile}" if profile else ""
    config = set(Path(description["config_file"]).read_text().splitlines())
    firmware = image.read_bytes()
    python = idf_python(registry)
    limit = int(registry.sdk["ota_app_max_bytes"], 16)
    result = subprocess.run([str(python), '-m', 'esptool', '--chip', registry.sdk['target'], 'image_info', '--version', '2', str(image)], check=True, capture_output=True, text=True)
    (output / f"image-info{suffix}.txt").write_text(result.stdout)
    if not ('Checksum:' in result.stdout and 'Validation hash:' in result.stdout
            and result.stdout.count('(valid)') >= 2 and 'Chip ID: 9 (ESP32-S3)' in result.stdout
            and 'Flash mode: DIO' in result.stdout.splitlines()):
        raise SystemExit('Header, checksum hoặc chế độ flash DIO của ảnh không hợp lệ')
    if not 0 < len(firmware) <= limit:
        raise SystemExit('App vượt phân vùng hoặc rỗng')
    partition = face_store_partition_artifact(build)
    symbols = verify_production_isolation(build, description, config)
    if profile and "CONFIG_KIT_TRANSPORT_MQTT=y" not in config:
        raise ValueError(f"Profile {profile} yêu cầu bật MQTT")
    face_report = {}
    if profile == "face":
        for option in ("CONFIG_KIT_FACE_AI=y", "CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC=y"):
            if option not in config:
                raise ValueError(f"Cấu hình face thiếu {option}")
        for symbol in ("cam::init(", "HumanFaceDetect::HumanFaceDetect(",
                       "HumanFaceFeat::HumanFaceFeat(", "kit::FaceService::FaceService(",
                       "kit::FaceStore::inspect_slots("):
            if symbol not in symbols:
                raise ValueError(f"Không tìm thấy symbol Face AI: {symbol}")
        revision, pinned_models, checks = verify_embedded_models(registry, build, firmware)
        verify_embedding_schema(firmware, pinned_models)
        checks.append({"check": "embedding_schema_sha256", "status": "PASS"})
        face_report = {"esp_dl_commit": revision, "checks": checks}
    elif ("CONFIG_KIT_FACE_AI=y" in config or b"PDL3" in firmware or b"EDL2" in firmware
          or re.search(r"human_face_.*espdl|HumanFace(?:Detect|Feat)::", symbols)):
        raise ValueError("Bản Kit Console không Face chứa cấu hình hoặc model ESP-DL")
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
        'app_bytes': len(firmware),
        'app_partition_bytes': limit,
        'app_free_bytes': limit - len(firmware),
        **face_report,
        'portal_source_bytes': len(text.encode()),
        'face_store_partition_and_production_isolation': 'PASS',
        'physical_device_tested': False,
        'runtime_heap_measured': False,
    }
    (output / f"verification{suffix}.json").write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
