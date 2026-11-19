"""Đường dẫn và bằng chứng build dùng chung, không truy cập thiết bị."""
import json
import hashlib
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
OUTPUT_ROOT = Path(os.environ.get("IOT_OUTPUT_ROOT", str(ROOT / ".local"))).resolve()


def idf_python():
    environment = os.environ.get("IDF_PYTHON_ENV_PATH")
    if environment:
        return str(Path(environment) / "bin/python")
    candidates = list((ROOT / ".local/face-smoke-session/idf-tools/python_env").glob("idf5.4_py*_env/bin/python"))
    return str(candidates[0]) if len(candidates) == 1 else sys.executable


def build_context(build):
    cache = (build / "CMakeCache.txt").read_text()
    if "CMAKE_GENERATOR:INTERNAL=Ninja" not in cache.splitlines():
        raise SystemExit("Build phải dùng generator Ninja")
    if not (build / "compile_commands.json").is_file():
        raise SystemExit("Thiếu compile_commands.json")
    description = json.loads((build / "project_description.json").read_text())
    if description["target"] != "esp32s3" or description["git_revision"] != "v5.4.3":
        raise SystemExit("Build sai target hoặc phiên bản ESP-IDF")
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    dirty = bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True))
    values = {line.split(":", 1)[0]: line.split("=", 1)[1]
              for line in cache.splitlines() if ":" in line and "=" in line and not line.startswith(("#", "//"))}
    def version(command):
        return subprocess.check_output([command, "--version"], text=True).splitlines()[0]
    lock = Path(description["project_path"]) / "dependencies.lock"
    return {"generator": "Ninja", "idf_version": description["git_revision"],
            "project_version": description["project_version"], "revision": revision,
            "source_state_observed_at": "verification",
            "worktree_dirty": dirty, "hardware_validation": "NOT_RUN",
            "cmake_version": version(values["CMAKE_COMMAND"]),
            "ninja_version": version(values["CMAKE_MAKE_PROGRAM"]),
            "compiler_version": version(description["c_compiler"]),
            "sdkconfig_sha256": hashlib.sha256(Path(description["config_file"]).read_bytes()).hexdigest(),
            "dependency_lock_sha256": hashlib.sha256(lock.read_bytes()).hexdigest()}
