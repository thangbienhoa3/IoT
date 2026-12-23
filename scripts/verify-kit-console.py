#!/usr/bin/env python3
"""Kiểm tra artifact build cục bộ của Kit Console."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from build_context import build_artifact, build_context, idf_python
from face_model_verify import verify_embedded_models, verify_embedding_schema
from firmware import PROFILES, face_store_partition_artifact
from firmware_registry import FirmwareRegistry, read_json, relative_path


MEMORY_LIMITS = {
    "sram_iram_used_bytes": {"max": 86016},
    "diram_free_bytes": {"min": 195000},
    # Hạ từ 450000 do đệm MMU 64 KiB của ký app SBv2 + dự phòng sector chữ ký 4 KiB; vẫn chặn tràn sang 0x3a0000.
    "app_free_bytes": {"min": 380000},
}


def verify_ota_image(profile, config, firmware, migration):
    required = {"CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT=y",
                "CONFIG_SECURE_SIGNED_APPS_RSA_SCHEME=y",
                "CONFIG_SECURE_SIGNED_ON_UPDATE_NO_SECURE_BOOT=y",
                "# CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES is not set"}
    if required - config:
        raise ValueError(f"Sai cấu hình ký OTA: {sorted(required - config)}")
    descriptor = firmware[288:304]
    magic = b"KITOTA2\0"
    activation = "CONFIG_KIT_OTA_ALLOW_ACTIVATION=y" in config
    if migration:
        if profile != "secure" or descriptor.startswith(magic) or activation:
            raise ValueError("Bản chuyển đổi NVS không được phép OTA")
    else:
        floor = int(next((line.split("=")[1] for line in config
                          if line.startswith("CONFIG_KIT_OTA_SECURITY_FLOOR=")), "0"))
        profile_id = {"mqtt": 1, "face": 2, "secure": 3}[profile]
        if not 1 <= floor <= 255 or descriptor != magic + bytes([profile_id, floor]) + bytes(6):
            raise ValueError("Sai descriptor KITOTA2, profile hoặc security_floor")
    return {"ota_activation": activation, "nvs_migration": migration,
            "app_signed_bytes": ((len(firmware) + 4095) // 4096 + 1) * 4096}


def verify_face_config(build):
    config = read_json(build / "config/sdkconfig.json")
    required = {
        "KIT_TRANSPORT_MQTT": True,
        "KIT_FACE_AI": True,
        "MBEDTLS_EXTERNAL_MEM_ALLOC": True,
        "SPIRAM_TRY_ALLOCATE_WIFI_LWIP": True,
        "ESP_WIFI_IRAM_OPT": False,
        "ESP_WIFI_RX_IRAM_OPT": False,
        "LWIP_TCPIP_TASK_AFFINITY_CPU0": True,
        "MQTT_TASK_CORE_SELECTION_ENABLED": True,
        "SPIRAM_MALLOC_RESERVE_INTERNAL": 32768,
    }
    for option, expected in required.items():
        actual = config.get(option)
        if type(actual) is not type(expected) or actual != expected:
            value = {True: "y", False: "n"}.get(expected, expected)
            raise ValueError(f"Cấu hình face yêu cầu CONFIG_{option}={value}")
    threshold = config.get("SPIRAM_MALLOC_ALWAYSINTERNAL")
    if type(threshold) is not int or not 0 <= threshold <= 4096:
        raise ValueError("Cấu hình face yêu cầu 0 <= CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL <= 4096")


def face_memory_report(build, description, python):
    map_file = (build / relative_path(description["app_elf"], "app_elf").with_suffix(".map")).resolve()
    if build.resolve() not in map_file.parents or not map_file.is_file():
        raise ValueError("Thiếu linker map trong thư mục build Kit Console")
    env = os.environ.copy()
    env.pop("ESP_IDF_SIZE_NG", None)
    data = json.loads(subprocess.check_output(
        [python, "-m", "esp_idf_size", "--format=json", str(map_file)], env=env, text=True,
    ))
    report = {}
    for region in ("iram", "diram"):
        total, used, free = (data[f"{region}_total"], data[f"used_{region}"], data[f"{region}_remain"])
        text = data[f"{region}_text"]
        if (any(type(value) is not int for value in (total, used, free, text))
                or total <= 0 or not 0 <= text <= used or total - used != free):
            raise ValueError(f"Số liệu {region.upper()} từ esp_idf_size không hợp lệ")
        report.update({f"{region}_total_bytes": total, f"{region}_used_bytes": used,
                       f"{region}_free_bytes": free, f"{region}_text_bytes": text})
    # Mã vượt vùng IRAM riêng được esp_idf_size tính vào .text của DIRAM.
    report["sram_iram_used_bytes"] = report["iram_used_bytes"] + report["diram_text_bytes"]
    return report


def memory_violations(report):
    violations = []
    for key, bounds in MEMORY_LIMITS.items():
        value = report[key]
        if "max" in bounds and value > bounds["max"]:
            violations.append(f"{key}={value} B > {bounds['max']} B")
        if "min" in bounds and value < bounds["min"]:
            violations.append(f"{key}={value} B < {bounds['min']} B")
    return violations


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
    report_file = output / f"verification{suffix}.json"
    if profile in ("face", "secure"):
        verify_face_config(build)
    config = set(Path(description["config_file"]).read_text().splitlines())
    if profile == "secure":
        required = {"CONFIG_KIT_FACE_STORE_V2=y", "CONFIG_NVS_ENCRYPTION=y",
                    "CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC=y", "CONFIG_NVS_SEC_HMAC_EFUSE_KEY_ID=0",
                    "# CONFIG_SECURE_BOOT is not set", "# CONFIG_SECURE_FLASH_ENC_ENABLED is not set"}
        if required - config:
            raise ValueError(f"Sai cấu hình Nấc 1: {sorted(required - config)}")
    firmware = image.read_bytes()
    python = idf_python(registry)
    limit = int(registry.sdk["ota_app_max_bytes"], 16)
    memory = {"app_bytes": len(firmware), "app_partition_bytes": limit}
    if profile:
        cache = (build / "CMakeCache.txt").read_text()
        migration = bool(re.search(r"^KIT_NVS_MIGRATION_SHA256:[^=]+=.+$", cache, re.M))
        memory.update(verify_ota_image(profile, config, firmware, migration))
    memory["app_free_bytes"] = limit - memory.get("app_signed_bytes", len(firmware))
    violations = []
    if profile in ("face", "secure"):
        memory.update(face_memory_report(build, description, python))
        violations = memory_violations(memory)
        memory["memory_limits"] = MEMORY_LIMITS
        memory["memory_budget_status"] = "FAIL" if violations else "PASS"
        memory["memory_violations"] = violations
    if not firmware or (profile not in ("face", "secure") and memory["app_free_bytes"] < 0):
        raise SystemExit('App vượt phân vùng hoặc rỗng')
    result = subprocess.run([str(python), '-m', 'esptool', '--chip', registry.sdk['target'], 'image_info', '--version', '2', str(image)], check=True, capture_output=True, text=True)
    (output / f"image-info{suffix}.txt").write_text(result.stdout)
    if not ('Checksum:' in result.stdout and 'Validation hash:' in result.stdout
            and result.stdout.count('(valid)') >= 2 and 'Chip ID: 9 (ESP32-S3)' in result.stdout
            and 'Flash mode: DIO' in result.stdout.splitlines()):
        raise SystemExit('Header, checksum hoặc chế độ flash DIO của ảnh không hợp lệ')
    partition = face_store_partition_artifact(build)
    symbols = verify_production_isolation(build, description, config)
    if profile and "CONFIG_KIT_TRANSPORT_MQTT=y" not in config:
        raise ValueError(f"Profile {profile} yêu cầu bật MQTT")
    face_report = {}
    if profile in ("face", "secure"):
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
        **memory,
        **face_report,
        'portal_source_bytes': len(text.encode()),
        'face_store_partition_and_production_isolation': 'PASS',
        'physical_device_tested': False,
        'runtime_heap_measured': False,
    }
    report_file.write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps(manifest, indent=2))
    if violations:
        raise ValueError("Vượt ngân sách bộ nhớ Face: " + ", ".join(violations))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
