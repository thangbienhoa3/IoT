"""Kiem tra artifact build cuc bo, khong mo serial hoac ghi thiet bi."""

import argparse
import hashlib
import json
from pathlib import Path
import struct
import subprocess
from build_context import build_artifact, build_context, idf_python
from firmware import face_store_partition_artifact
from firmware_registry import FirmwareRegistry, read_json


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = {
        "b2": "CONFIG_FACE_SMOKE_CAMERA_B2=y",
        "b3": "CONFIG_FACE_SMOKE_B3=y",
        "b4": "CONFIG_FACE_SMOKE_B4=y",
    }
    parser.add_argument("--profile", choices=tuple(modes))
    profile = parser.parse_args().profile
    registry = FirmwareRegistry()
    build, description, binary = build_artifact(registry, "face_recognition", profile)
    local = build.parent
    # CMake và Component Manager vẫn dùng checkout ESP-DL cục bộ này.
    source = registry.default_sdk_root / "esp-dl"
    firmware = binary.read_bytes()
    checks = []
    manifest = json.loads((registry.root / "docs/benchmarks/esp-face-source.json").read_text())
    source_revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=source, text=True).strip()
    require(source_revision == manifest["commit"], "ESP-DL khac commit da ghi nhan")
    pinned_models = {}
    for entry in manifest["models"]:
        model = (source / entry["path"]).read_bytes()
        require(len(model) == entry["bytes"] and hashlib.sha256(model).hexdigest() == entry["sha256"],
                "Model khac kich thuoc hoac SHA-256 da ghi nhan")
        pinned_models[Path(entry["path"]).name.encode("ascii")] = entry
    checks.append({"check": "source_model_sha256", "status": "PASS"})
    verified_models = set()
    for name, expected in (("human_face_feat", 1), ("human_face_detect", 2)):
        packed = (build / "espdl_models" / (name + ".espdl")).read_bytes()
        require(len(packed) >= 60 + 12 * expected and packed[:4] == b"PDL3", "Sai dinh dang model")
        require(struct.unpack_from("<I", packed, 20)[0] == len(packed), "Sai kich thuoc model")
        require(struct.unpack_from("<I", packed, 56)[0] == expected, "Sai so model")
        digest = hashlib.sha256(packed[:24] + bytes(32) + packed[56:]).digest()
        require(digest == packed[24:56], "Model package bi hong")
        require(packed in firmware, "Model chua duoc nhung vao firmware")
        for index in range(expected):
            data_offset, name_offset, name_size = struct.unpack_from("<III", packed, 60 + 12 * index)
            require(data_offset % 16 == 0 and name_offset + name_size <= len(packed), "Sai offset model")
            require(packed[data_offset:data_offset + 4] == b"EDL2", "Sai dinh dang model con")
            model_name = packed[name_offset:name_offset + name_size]
            entry = pinned_models.get(model_name)
            require(entry is not None and model_name.startswith(name.encode("ascii") + b"_")
                    and model_name not in verified_models, "Model con không khớp manifest")
            embedded_model = packed[data_offset:data_offset + entry["bytes"]]
            require(hashlib.sha256(embedded_model).hexdigest() == entry["sha256"],
                    "SHA-256 model nhúng không khớp manifest")
            verified_models.add(model_name)
        checks.append({"check": name + "_integrity_and_embedded", "status": "PASS"})
    require(verified_models == pinned_models.keys(), "Thiếu model đã ghim trong firmware")
    limit = int(registry.sdk["ota_app_max_bytes"], 16)
    require(0 < len(firmware) <= limit, "App rỗng hoặc vượt dung lượng ota_0")
    config = (local / (f"sdkconfig-{profile}" if profile else "sdkconfig")).read_text().splitlines()
    if profile:
        require(modes[profile] in config, f"Cấu hình {profile} không khớp: {modes[profile]}")
    if profile in ("b3", "b4"):
        require("CONFIG_ESP_CONSOLE_UART_NUM=0" in config and
                "CONFIG_ESP_CONSOLE_UART_BAUDRATE=115200" in config,
                f"{profile.upper()} cần UART0 115200")
    if profile == "b4":
        face_store_partition_artifact(build)
        schema = pinned_models[b"human_face_feat_mfn_s8_v1.espdl"]
        require(bytes.fromhex(schema["sha256"]) in firmware,
                "SHA-256 của EmbeddingSchema B4 không khớp model MFN đã ghim")
        checks.append({"check": "b4_embedding_schema_sha256", "status": "PASS"})
        app_offset = read_json(build / "flasher_args.json")["app"]["offset"]
        require(int(app_offset, 16) == int(registry.sdk["ota_app_offset"], 16),
                "B4 cần app tại offset ota_0")
        checks.append({"check": "b4_face_store_partition_and_ota_0", "status": "PASS"})
    for option in (f'CONFIG_IDF_TARGET="{registry.sdk["target"]}"', "CONFIG_ESPTOOLPY_FLASHMODE_DIO=y",
                   'CONFIG_ESPTOOLPY_FLASHSIZE="16MB"',
                   "CONFIG_SPIRAM_MODE_OCT=y", "CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ=240",
                   "CONFIG_ESP_CONSOLE_UART_DEFAULT=y"):
        require(option in config, "Cau hinh khong khop: " + option)
    python = idf_python(registry)
    result = subprocess.run([str(python), "-m", "esptool", "--chip", registry.sdk["target"], "image_info",
                             "--version", "2", str(binary)], capture_output=True, text=True, check=True)
    require("Checksum:" in result.stdout and "Validation hash:" in result.stdout
            and result.stdout.count("(valid)") >= 2
            and "Chip ID: 9 (ESP32-S3)" in result.stdout, "Image header/checksum khong hop le")
    require("Flash mode: DIO" in result.stdout.splitlines(), "Image header không dùng flash mode DIO")
    checks.append({"check": "esp32s3_dio_image_header_and_checksum", "status": "PASS"})
    label = profile or "current"
    (local / f"image-info-{label}.txt").write_text(result.stdout)
    report = {"build_smoke": "PASS", "build_context": build_context(registry, build, description), "esp_dl_commit": source_revision, "app_bytes": len(firmware),
              "app_partition_bytes": limit,
              "firmware_sha256": hashlib.sha256(firmware).hexdigest(), "checks": checks,
              "device_runtime_smoke": "NOT_RUN", "camera_test": "NOT_RUN", "flash_performed": False}
    (local / f"verification-{label}.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError) as error:
        raise SystemExit(str(error)) from error
