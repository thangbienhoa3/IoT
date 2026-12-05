"""Hồi quy đổi tên firmware và artifact trong repository tạm."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from scripts.firmware import needs_reconfigure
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

    def _install_launcher(self):
        scripts = self.root / "scripts"
        scripts.mkdir(exist_ok=True)
        for name in ("firmware.py", "firmware_registry.py"):
            shutil.copyfile(ROOT / "scripts" / name, scripts / name)
        launcher = self.root / "iot"
        shutil.copy2(ROOT / "iot", launcher)
        return launcher, scripts

    def test_iot_launcher_help_and_subcommands(self):
        launcher, _ = self._install_launcher()
        top = subprocess.run([str(launcher), "--help"], cwd=self.root, check=True, text=True, capture_output=True)
        self.assertIn("usage: ./iot", top.stdout)
        self.assertIn("Ví dụ:", top.stdout)
        self.assertNotIn("sdk-env", top.stdout)
        for command in ("build", "verify", "info", "path"):
            with self.subTest(command=command):
                self.assertIn(command, top.stdout)
                sub = subprocess.run(
                    [str(launcher), command, "--help"],
                    cwd=self.root, check=True, text=True, capture_output=True,
                )
                self.assertIn(f"usage: ./iot {command}", sub.stdout)
                self.assertIn("Ví dụ:", sub.stdout)

    def test_iot_launcher_info_path_and_output_root(self):
        launcher, _ = self._install_launcher()
        source = subprocess.run(
            [str(launcher), "path", self.logical_id],
            cwd=self.build_dir, check=True, text=True, capture_output=True,
        )
        self.assertEqual(Path(source.stdout.strip()), self.project)

        custom_out = self.root / "custom-out"
        env = {**os.environ, "IOT_OUTPUT_ROOT": str(custom_out)}
        output = subprocess.run(
            [str(launcher), "path", self.logical_id, "--output"],
            cwd=self.root, env=env, check=True, text=True, capture_output=True,
        )
        expected_out = custom_out / self.entry["output_subdir"]
        self.assertEqual(Path(output.stdout.strip()), expected_out)

        info = subprocess.run(
            [str(launcher), "info", self.logical_id],
            cwd=self.root, env=env, check=True, text=True, capture_output=True,
        )
        payload = json.loads(info.stdout)
        self.assertEqual(payload["logical_id"], self.logical_id)
        self.assertEqual(Path(payload["path"]), self.project)
        self.assertEqual(Path(payload["output"]), expected_out)
        self.assertEqual(payload["sdk"]["target"], "esp32s3")

    def test_iot_launcher_forwards_verify_and_exit_codes(self):
        launcher, scripts = self._install_launcher()
        verifier = scripts / "verify-face-ai.py"
        verifier.write_text("import sys\nprint(*sys.argv[1:])\n")
        ok = subprocess.run(
            [str(launcher), "verify", self.logical_id, "--profile", "b4"],
            cwd=self.root, check=True, text=True, capture_output=True,
        )
        self.assertEqual(ok.stdout.strip(), "--profile b4")

        verifier.write_text("import sys\nsys.exit(7)\n")
        failed = subprocess.run(
            [str(launcher), "verify", self.logical_id],
            cwd=self.root, text=True, capture_output=True,
        )
        self.assertEqual(failed.returncode, 7)

        bad_profile = subprocess.run(
            [str(launcher), "verify", self.logical_id, "--profile", "invalid"],
            cwd=self.root, text=True, capture_output=True,
        )
        self.assertEqual(bad_profile.returncode, 2)

        unknown = subprocess.run(
            [str(launcher), "path", "unknown"],
            cwd=self.root, text=True, capture_output=True,
        )
        self.assertNotEqual(unknown.returncode, 0)
        self.assertNotEqual(unknown.returncode, 2)

        sdk_env = subprocess.run(
            [sys.executable, str(scripts / "firmware.py"), "sdk-env"],
            cwd=self.root, check=True, text=True, capture_output=True,
        )
        lines = sdk_env.stdout.strip().splitlines()
        self.assertEqual(len(lines), 5)
        self.assertEqual(lines[3], "esp32s3")

    def test_needs_reconfigure_detects_newer_kconfig_and_defaults(self):
        defaults = self.project / "sdkconfig.defaults"
        defaults.write_text("CONFIG_FOO=y\n")
        kconfig = self.project / "main" / "Kconfig.projbuild"
        kconfig.parent.mkdir(parents=True)
        kconfig.write_text('menu "Test"\nendmenu\n')
        self.assertFalse(needs_reconfigure(self.project, self.build_dir, [str(defaults)]))

        header = self.build_dir / "config" / "sdkconfig.h"
        header.parent.mkdir(parents=True)
        header.write_text("#define CONFIG_FOO 1\n")
        os.utime(defaults, (1000, 1000))
        os.utime(kconfig, (1000, 1000))
        os.utime(header, (2000, 2000))
        self.assertFalse(needs_reconfigure(self.project, self.build_dir, [str(defaults)]))

        os.utime(kconfig, (3000, 3000))
        self.assertTrue(needs_reconfigure(self.project, self.build_dir, [str(defaults)]))

        os.utime(kconfig, (1000, 1000))
        os.utime(defaults, (3000, 3000))
        self.assertTrue(needs_reconfigure(self.project, self.build_dir, [str(defaults)]))

    def test_missing_binary_from_metadata(self):
        self.metadata.write_text('{"app_bin": "missing.bin"}')
        (self.build_dir / "other.bin").write_bytes(b"test")
        with self.assertRaisesRegex(ValueError, "File app_bin không tồn tại"):
            read_build_artifact(self.build_dir)


if __name__ == "__main__":
    unittest.main()
