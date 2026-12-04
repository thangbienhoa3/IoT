"""Đường dẫn và bằng chứng build dùng chung, không truy cập thiết bị."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys

from firmware_registry import read_build_artifact


def idf_python(registry):
    environment = os.environ.get("IDF_PYTHON_ENV_PATH")
    if environment:
        return str(Path(environment) / "bin/python")
    idf_minor = registry.sdk["idf_version"][1:].rsplit(".", 1)[0]
    candidates = list((registry.idf_tools_path / "python_env").glob(f"idf{idf_minor}_py*_env/bin/python"))
    return str(candidates[0]) if len(candidates) == 1 else sys.executable


def build_artifact(registry, logical_id, profile=None):
    build = registry.output_path(logical_id) / (f"build-{profile}" if profile else "build")
    description, image = read_build_artifact(build)
    if description.get("target") != registry.sdk["target"] or description.get("git_revision") != registry.sdk["idf_version"]:
        raise ValueError("Build sai target hoặc phiên bản ESP-IDF")
    project = description.get("project_path")
    if not project or Path(project).resolve() != registry.firmware_path(logical_id).resolve():
        raise ValueError("project_path trong metadata khác thư mục firmware hiện tại")
    return build, description, image


def build_context(registry, build, description):
    cache = (build / "CMakeCache.txt").read_text()
    if "CMAKE_GENERATOR:INTERNAL=Ninja" not in cache.splitlines():
        raise SystemExit("Build phải dùng generator Ninja")
    if not (build / "compile_commands.json").is_file():
        raise SystemExit("Thiếu compile_commands.json")
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=registry.root, text=True).strip()
    dirty = bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=registry.root, text=True))
    values = {line.split(":", 1)[0]: line.split("=", 1)[1]
              for line in cache.splitlines() if ":" in line and "=" in line and not line.startswith(("#", "//"))}
    def version(command):
        return subprocess.check_output([command, "--version"], text=True).splitlines()[0]
    lock = build / "dependencies.lock"
    if not lock.is_file():
        lock = Path(description["project_path"]) / "dependencies.lock"
    return {"generator": "Ninja", "idf_version": description["git_revision"],
            "project_name": description["project_name"], "app_bin": description["app_bin"],
            "project_version": description["project_version"], "revision": revision,
            "source_state_observed_at": "verification",
            "worktree_dirty": dirty, "hardware_validation": "NOT_RUN",
            "cmake_version": version(values["CMAKE_COMMAND"]),
            "ninja_version": version(values["CMAKE_MAKE_PROGRAM"]),
            "compiler_version": version(description["c_compiler"]),
            "sdkconfig_sha256": hashlib.sha256(Path(description["config_file"]).read_bytes()).hexdigest(),
            "dependency_lock_sha256": hashlib.sha256(lock.read_bytes()).hexdigest()}
