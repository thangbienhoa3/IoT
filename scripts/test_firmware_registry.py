"""Hồi quy đổi tên firmware và artifact trong repository tạm."""

import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from scripts.firmware_registry import FirmwareRegistry, ROOT, read_build_artifact


class FirmwareRegistryTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.config = self.root / "config/firmware.json"
        self.config.parent.mkdir()
        self.config.write_text((ROOT / "config/firmware.json").read_text())
        self.registry = FirmwareRegistry(self.root)
        self.logical_id = "face_recognition"
        self.entry = self.registry.firmwares[self.logical_id]
        self.project = self.root / self.entry["path"]
        self.project.mkdir(parents=True)
        self.build_dir = self.root / "build"
        self.build_dir.mkdir()
        self.metadata = self.build_dir / "project_description.json"

    def test_resolves_renamed_firmware_directory(self):
        self.entry["path"] = "firmware/renamed"
        renamed = self.root / self.entry["path"]
        self.project.rename(renamed)
        data = {"sdk": self.registry.sdk, "firmwares": self.registry.firmwares}
        self.config.write_text(json.dumps(data))
        self.assertEqual(FirmwareRegistry(self.root).firmware_path(self.logical_id), renamed)

    def test_resolves_renamed_app_from_metadata_even_with_old_binary_present(self):
        old = self.build_dir / "original.bin"
        new = self.build_dir / "renamed.bin"
        for image in (old, new):
            image.write_bytes(b"test")
            self.metadata.write_text(json.dumps({"app_bin": image.name}))
            self.assertEqual(read_build_artifact(self.build_dir)[1], image)

    def test_cli_resolves_project_from_another_working_directory(self):
        scripts = self.root / "scripts"
        scripts.mkdir()
        for name in ("firmware.py", "firmware_registry.py"):
            shutil.copyfile(ROOT / "scripts" / name, scripts / name)
        result = subprocess.run(
            [sys.executable, str(scripts / "firmware.py"), "path", self.logical_id],
            cwd=self.build_dir, check=True, text=True, capture_output=True,
        )
        self.assertEqual(Path(result.stdout.strip()), self.project)

    def test_unknown_logical_id(self):
        with self.assertRaisesRegex(ValueError, "Logical ID không tồn tại"):
            self.registry.firmware_path("unknown")

    def test_cli_profiles_are_scoped_by_logical_id(self):
        output = self.root / "scripts"
        output.mkdir()
        for name in ("firmware.py", "firmware_registry.py"):
            shutil.copyfile(ROOT / "scripts" / name, output / name)
        self.registry.root.joinpath(self.registry.firmwares["kit_console"]["path"]).mkdir()
        for verifier in ("verify-face-ai.py", "verify-kit-console.py"):
            (output / verifier).write_text("import sys\nfrom pathlib import Path\n"
                                           "print(Path(sys.argv[0]).name, *sys.argv[1:])\n")
        cli = [sys.executable, str(output / "firmware.py")]
        for logical_id, verifier, profiles in (
            ("face_recognition", "verify-face-ai.py", ("b2", "b3", "b4")),
            ("kit_console", "verify-kit-console.py", ("mqtt", "face")),
        ):
            for profile in profiles:
                with self.subTest(logical_id=logical_id, profile=profile):
                    result = subprocess.run(
                        [*cli, "verify", logical_id, "--profile", profile],
                        cwd=self.build_dir, check=True, text=True, capture_output=True,
                    )
                    self.assertEqual(result.stdout.strip(), f"{verifier} --profile {profile}")
        for logical_id, profile in (("kit_console", "b4"), ("kit_console", "other"),
                                    ("face_recognition", "mqtt")):
            for command in ("build", "verify"):
                with self.subTest(logical_id=logical_id, profile=profile, command=command):
                    result = subprocess.run(
                        [*cli, command, logical_id, "--profile", profile],
                        cwd=self.build_dir, text=True, capture_output=True,
                    )
                    self.assertEqual(result.returncode, 2)
                    self.assertIn("--profile không hợp lệ", result.stderr)

    def test_duplicate_logical_id(self):
        self.config.write_text('{"sdk": {}, "firmwares": {"face_recognition": {}, "face_recognition": {}}}')
        with self.assertRaisesRegex(ValueError, "Khóa JSON trùng: face_recognition"):
            FirmwareRegistry(self.root)

    def test_missing_project_directory(self):
        self.project.rmdir()
        with self.assertRaisesRegex(ValueError, "Thư mục firmware không tồn tại"):
            self.registry.firmware_path(self.logical_id)

    def test_missing_project_description(self):
        with self.assertRaisesRegex(ValueError, "Thiếu project_description.json"):
            read_build_artifact(self.build_dir)

    def test_missing_app_bin_field(self):
        self.metadata.write_text("{}")
        with self.assertRaisesRegex(ValueError, "app_bin"):
            read_build_artifact(self.build_dir)

    def test_missing_binary_from_metadata(self):
        self.metadata.write_text('{"app_bin": "missing.bin"}')
        (self.build_dir / "other.bin").write_bytes(b"test")
        with self.assertRaisesRegex(ValueError, "File app_bin không tồn tại"):
            read_build_artifact(self.build_dir)


if __name__ == "__main__":
    unittest.main()
