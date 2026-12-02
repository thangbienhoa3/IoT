"""Đọc cấu hình firmware và tìm artifact từ metadata ESP-IDF."""

import json
import os
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Khóa JSON trùng: {key}")
        result[key] = value
    return result


def read_json(path):
    if not path.is_file():
        raise ValueError(f"Thiếu {path.name}: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
    except ValueError as error:
        raise ValueError(f"{path.name}: {error}") from error
    if not isinstance(data, dict):
        raise ValueError(f"Cần đối tượng JSON trong {path}")
    return data


def relative_path(value, field):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} phải là đường dẫn tương đối")
    path = Path(value)
    if path.is_absolute() or '..' in path.parts or not path.parts:
        raise ValueError(f"{field} phải là đường dẫn tương đối bên trong thư mục gốc")
    return path


class FirmwareRegistry:
    def __init__(self, root=ROOT):
        self.root = root.resolve()
        data = read_json(self.root / "config/firmware.json")
        self.sdk = data.get("sdk")
        self.firmwares = data.get("firmwares")
        if not isinstance(self.sdk, dict) or not isinstance(self.firmwares, dict):
            raise ValueError("Registry cần đối tượng sdk và firmwares")

    def firmware_path(self, logical_id):
        entry = self.firmwares.get(logical_id)
        if entry is None:
            raise ValueError(f"Logical ID không tồn tại: {logical_id}")
        if not isinstance(entry, dict):
            raise ValueError(f"Cấu hình firmware không hợp lệ: {logical_id}")
        path = self.root / relative_path(entry.get("path"), f"{logical_id}.path")
        if not path.is_dir():
            raise ValueError(f"Thư mục firmware không tồn tại: {path}")
        return path

    def output_path(self, logical_id):
        self.firmware_path(logical_id)
        output_root = Path(os.environ.get("IOT_OUTPUT_ROOT") or self.root / ".local").resolve()
        return output_root / relative_path(self.firmwares[logical_id].get("output_subdir"), "output_subdir")

    def portal_path(self, logical_id):
        directory = self.firmware_path(logical_id)
        portal = directory / relative_path(self.firmwares[logical_id].get("portal_html"), "portal_html")
        if not portal.is_file():
            raise ValueError(f"Thiếu portal_html: {portal}")
        return portal

    @property
    def default_sdk_root(self):
        return self.root / relative_path(self.sdk.get("default_sdk_root"), "default_sdk_root")

    @property
    def sdk_root(self):
        return Path(os.environ.get("IOT_SDK_ROOT") or self.default_sdk_root).resolve()

    @property
    def idf_path(self):
        return Path(os.environ.get("IDF_PATH") or self.sdk_root / "esp-idf").resolve()

    @property
    def idf_tools_path(self):
        fallback = (Path.home() / ".espressif" if os.environ.get("IDF_PATH") and not os.environ.get("IOT_SDK_ROOT")
                    else self.sdk_root / "idf-tools")
        return Path(os.environ.get("IDF_TOOLS_PATH") or fallback).resolve()

    def validate(self):
        if not re.fullmatch(r"v\d+\.\d+\.\d+", str(self.sdk.get("idf_version"))):
            raise ValueError("sdk.idf_version phải có dạng vMAJOR.MINOR.PATCH")
        if self.sdk.get("target") != "esp32s3":
            raise ValueError("sdk.target phải là esp32s3")
        for field in ("ota_app_offset", "ota_app_max_bytes"):
            if not re.fullmatch(r"0x[0-9a-fA-F]+", str(self.sdk.get(field))) or int(self.sdk[field], 16) == 0:
                raise ValueError(f"sdk.{field} phải là số hex dương")
        # SDK và output được cài hoặc sinh cục bộ, có thể chưa có trên clone mới.
        if self.default_sdk_root.exists() and not self.default_sdk_root.is_dir():
            raise ValueError(f"default_sdk_root phải là thư mục: {self.default_sdk_root}")
        if not self.firmwares:
            raise ValueError("Registry chưa khai báo firmware")
        for logical_id in self.firmwares:
            if not re.fullmatch(r"[a-z][a-z0-9_]*", logical_id):
                raise ValueError(f"Logical ID không hợp lệ: {logical_id}")
            path = self.firmware_path(logical_id)
            for filename in ("CMakeLists.txt", "sdkconfig.defaults"):
                if not (path / filename).is_file():
                    raise ValueError(f"Thiếu {filename}: {path}")
            output_subdir = relative_path(self.firmwares[logical_id].get("output_subdir"), "output_subdir")
            output = self.root / ".local" / output_subdir
            if output.exists() and not output.is_dir():
                raise ValueError(f"output_subdir phải là thư mục: {output}")
            if "portal_html" in self.firmwares[logical_id] or logical_id == "kit_console":
                self.portal_path(logical_id)


def resolve_app_binary(build, description):
    app_bin = relative_path(description.get("app_bin"), "app_bin")
    build = build.resolve()
    image = (build / app_bin).resolve()
    if image.suffix != ".bin" or build not in image.parents:
        raise ValueError("app_bin phải trỏ tới file .bin bên trong thư mục build")
    if not image.is_file():
        raise ValueError(f"File app_bin không tồn tại: {image}")
    return image


def read_build_artifact(build):
    description = read_json(build / "project_description.json")
    return description, resolve_app_binary(build, description)
