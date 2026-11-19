"""Kiem tra artifact build cuc bo, khong mo serial hoac ghi thiet bi."""

import hashlib
import json
import struct
import subprocess
from build_context import ROOT, OUTPUT_ROOT, idf_python, build_context


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def main():
    repo = ROOT
    local = OUTPUT_ROOT / "face-smoke-session"
    source = repo / ".local/face-smoke-session"
    build = local / "build"
    binary = build / "face_model_smoke.bin"
    firmware = binary.read_bytes()
    checks = []
    manifest = json.loads((repo / "docs/benchmarks/esp-face-source.json").read_text())
    source_revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=source / "esp-dl", text=True).strip()
    require(source_revision == manifest["commit"], "ESP-DL khac commit da ghi nhan")
    for entry in manifest["models"]:
        model = (source / "esp-dl" / entry["path"]).read_bytes()
        require(hashlib.sha256(model).hexdigest() == entry["sha256"], "Model khac SHA-256 da ghi nhan")
    for name, expected in (("human_face_feat", 1), ("human_face_detect", 2)):
        packed = (build / "espdl_models" / (name + ".espdl")).read_bytes()
        require(packed[:4] == b"PDL3", "Sai dinh dang model")
        require(struct.unpack_from("<I", packed, 20)[0] == len(packed), "Sai kich thuoc model")
        require(struct.unpack_from("<I", packed, 56)[0] == expected, "Sai so model")
        digest = hashlib.sha256(packed[:24] + bytes(32) + packed[56:]).digest()
        require(digest == packed[24:56], "Model package bi hong")
        require(packed in firmware, "Model chua duoc nhung vao firmware")
        for index in range(expected):
            data_offset, name_offset, name_size = struct.unpack_from("<III", packed, 60 + 12 * index)
            require(data_offset % 16 == 0 and name_offset + name_size <= len(packed), "Sai offset model")
            require(packed[data_offset:data_offset + 4] == b"EDL2", "Sai dinh dang model con")
        checks.append({"check": name + "_integrity_and_embedded", "status": "PASS"})
    require(len(firmware) <= 8 * 1024 * 1024, "App vuot phan vung 8 MiB")
    config = (local / "sdkconfig").read_text()
    for option in ('CONFIG_IDF_TARGET="esp32s3"', 'CONFIG_ESPTOOLPY_FLASHSIZE="16MB"',
                   "CONFIG_SPIRAM_MODE_OCT=y", "CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ=240",
                   "CONFIG_ESP_CONSOLE_UART_DEFAULT=y"):
        require(option in config.splitlines(), "Cau hinh khong khop: " + option)
    python = idf_python()
    result = subprocess.run([str(python), "-m", "esptool", "--chip", "esp32s3", "image_info",
                             "--version", "2", str(binary)], capture_output=True, text=True, check=True)
    require("Checksum:" in result.stdout and "Validation hash:" in result.stdout
            and result.stdout.count("(valid)") >= 2
            and "Chip ID: 9 (ESP32-S3)" in result.stdout, "Image header/checksum khong hop le")
    (local / "image-info-current.txt").write_text(result.stdout)
    report = {"build_smoke": "PASS", "build_context": build_context(build), "esp_dl_commit": source_revision, "app_bytes": len(firmware),
              "firmware_sha256": hashlib.sha256(firmware).hexdigest(), "checks": checks,
              "device_runtime_smoke": "NOT_RUN", "camera_test": "NOT_RUN", "flash_performed": False}
    (local / "verification-current.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
