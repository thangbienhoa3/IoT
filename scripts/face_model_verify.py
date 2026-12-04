"""Đối chiếu model ESP-DL đã ghim với model đóng gói trong ảnh firmware."""

import hashlib
from pathlib import Path
import struct
import subprocess

from firmware_registry import read_json


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify_embedded_models(registry, build, firmware):
    source = registry.default_sdk_root / "esp-dl"
    checks = []
    manifest = read_json(registry.root / "docs/benchmarks/esp-face-source.json")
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
    return source_revision, pinned_models, checks


def verify_embedding_schema(firmware, pinned_models):
    schema = pinned_models[b"human_face_feat_mfn_s8_v1.espdl"]
    require(bytes.fromhex(schema["sha256"]) in firmware,
            "SHA-256 của EmbeddingSchema không khớp model MFN đã ghim")
