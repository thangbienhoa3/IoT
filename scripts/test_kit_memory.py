"""Hồi quy cổng bộ nhớ cho Kit Console Face."""

import json
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


SCRIPTS = Path(__file__).resolve().parent
build_gate = runpy.run_path(str(SCRIPTS / "verify-kit-console.py"))
uart_gate = runpy.run_path(str(SCRIPTS / "verify-kit-memory-uart.py"))


class BuildMemoryTests(unittest.TestCase):
    def test_budgets_are_inclusive_and_all_regions_are_checked(self):
        limits = {"sram_iram_used_bytes": 86016, "diram_free_bytes": 195000, "app_free_bytes": 450000}
        failures = build_gate["memory_violations"]
        self.assertEqual(failures(limits), [])
        for field, limit in limits.items():
            with self.subTest(field=field):
                maximum = field == "sram_iram_used_bytes"
                violation = limit + 1 if maximum else limit - 1
                operator = ">" if maximum else "<"
                self.assertEqual(failures({**limits, field: violation}),
                                 [f"{field}={violation} B {operator} {limit} B"])

    def test_budget_failure_writes_full_manifest_after_other_checks(self):
        with TemporaryDirectory() as directory:
            output = Path(directory)
            build = output / "build-face"
            bootloader = build / "bootloader/bootloader.bin"
            bootloader.parent.mkdir(parents=True)
            image, partition = build / "image.bin", build / "partition.bin"
            for artifact in (image, partition, bootloader):
                artifact.write_bytes(b"test")
            (build / "linked.map").touch()
            config = output / "sdkconfig-face"
            config.write_text("CONFIG_KIT_TRANSPORT_MQTT=y\n")
            portal = output / "portal.html"
            portal.write_text("__TOKEN__")
            registry = SimpleNamespace(sdk={"ota_app_max_bytes": "0x100", "idf_version": "v5.4.3",
                                            "target": "esp32s3"}, portal_path=lambda _: portal)
            size_json = dict(iram_total=16384, used_iram=16383, iram_remain=1, iram_text=15356,
                             diram_total=341760, used_diram=150000, diram_remain=191760, diram_text=69634)
            stubs = {
                "FirmwareRegistry": Mock(return_value=registry),
                "build_artifact": Mock(return_value=(build, {"config_file": config, "app_elf": "linked.elf"}, image)),
                "verify_face_config": Mock(),
                "idf_python": Mock(return_value=sys.executable),
                "face_store_partition_artifact": Mock(return_value=partition),
                "verify_production_isolation": Mock(return_value=(
                    "cam::init( HumanFaceDetect::HumanFaceDetect( HumanFaceFeat::HumanFaceFeat( "
                    "kit::FaceService::FaceService( kit::FaceStore::inspect_slots("
                )),
                "verify_embedded_models": Mock(return_value=("commit", {}, [])),
                "verify_embedding_schema": Mock(),
                "build_context": Mock(return_value={"generator": "Ninja"}),
            }
            image_info = "Checksum: (valid)\nValidation hash: (valid)\nChip ID: 9 (ESP32-S3)\nFlash mode: DIO"
            main = build_gate["main"]
            with patch.dict(main.__globals__, stubs), patch.object(sys, "argv", ["verify", "--profile", "face"]), \
                    patch("subprocess.check_output", return_value=json.dumps(size_json)), \
                    patch("subprocess.run", return_value=SimpleNamespace(stdout=image_info)) as esptool, \
                    patch("builtins.print"), self.assertRaisesRegex(ValueError, "Vượt ngân sách bộ nhớ Face"):
                main()
            esptool.assert_called_once()
            for check in ("face_store_partition_artifact", "verify_production_isolation", "verify_embedded_models"):
                stubs[check].assert_called_once()

            report = json.loads((output / "verification-face.json").read_text())
            self.assertEqual(report["memory_budget_status"], "FAIL")
            self.assertEqual(report["sram_iram_used_bytes"], 86017)
            self.assertEqual(report["memory_violations"], [
                "sram_iram_used_bytes=86017 B > 86016 B",
                "diram_free_bytes=191760 B < 195000 B",
                "app_free_bytes=252 B < 450000 B",
            ])
            self.assertEqual(report["face_store_partition_and_production_isolation"], "PASS")
            self.assertIn(image.name, report["files"])
            self.assertIn({"check": "embedding_schema_sha256", "status": "PASS"}, report["checks"])

    def test_disabled_wifi_options_must_exist_in_build_config(self):
        config = dict(KIT_TRANSPORT_MQTT=True, KIT_FACE_AI=True, MBEDTLS_EXTERNAL_MEM_ALLOC=True,
                      SPIRAM_TRY_ALLOCATE_WIFI_LWIP=True, ESP_WIFI_IRAM_OPT=False,
                      ESP_WIFI_RX_IRAM_OPT=False, LWIP_TCPIP_TASK_AFFINITY_CPU0=True,
                      MQTT_TASK_CORE_SELECTION_ENABLED=True, SPIRAM_MALLOC_RESERVE_INTERNAL=32768,
                      SPIRAM_MALLOC_ALWAYSINTERNAL=4096)
        with TemporaryDirectory() as directory:
            build = Path(directory)
            sdkconfig = build / "config/sdkconfig.json"
            sdkconfig.parent.mkdir()
            sdkconfig.write_text(json.dumps(config))
            build_gate["verify_face_config"](build)
            del config["ESP_WIFI_RX_IRAM_OPT"]
            sdkconfig.write_text(json.dumps(config))
            with self.assertRaisesRegex(ValueError, "CONFIG_ESP_WIFI_RX_IRAM_OPT"):
                build_gate["verify_face_config"](build)


class UartMemoryTests(unittest.TestCase):
    def setUp(self):
        def sample(ms):
            # Đúng thứ tự trường của dòng kit_memory profile Face trong app.cpp.
            return (f"I ({ms}) kit_memory: Bộ nhớ (byte): min_internal=81920 "
                    "largest_internal=51200 free_psram=2621440 largest_dma=36864 largest_main=49152 oom_cnt=0 "
                    "free_internal=98304 min_psram=2500000 stack_face=1536 pressure=NORMAL "
                    "stack_free=1536 mqtt_stack_free=1536; results_chờ=0 enqueue_lỗi=0")

        self.warmup = ["I (1000) kit_face: mfn_ready", sample(30000).replace("free_psram=2621440", "free_psram=2700000")]
        self.samples = [sample(ms) for ms in range(60000, 660001, 30000)]
        self.measure = uart_gate["measure"]

    def test_jsonl_uses_steady_state_window(self):
        lines = [json.dumps({"line": f"\x1b[0;32m{line}\x1b[0m"}) for line in self.warmup + self.samples]
        report, failures = self.measure(lines, jsonl=True)
        self.assertEqual(failures, [])
        self.assertEqual(report["duration_ms"], 600000)
        self.assertEqual(report["psram_drift_bytes"], 0)

    def test_limits_and_drift(self):
        self.samples[3] = self.samples[3].replace("largest_dma=36864", "largest_dma=36863")
        self.samples[-1] = self.samples[-1].replace("free_psram=2621440", "free_psram=2621439")
        report, failures = self.measure(self.warmup + self.samples)
        self.assertEqual(report["psram_drift_bytes"], -1)
        self.assertEqual(len(failures), 3)

    def test_full_face_line_reports_stack_minima(self):
        noise = [
            "W (1500) kit_memory: Áp lực bộ nhớ CRIT: hoãn tự mở Portal, giữ BOOT để mở",
            "I (1600) kit_memory: heap_stage=after_mfn_ready free_internal=98304 largest_internal=51200 largest_main=49152",
            "Heap summary for capabilities 0x00001800:",
            "  At 0x3fc9b120 len 196608 free 65536 allocated 131072 min_free 60000",
        ]
        self.samples[4] = self.samples[4].replace("stack_face=1536", "stack_face=6000")
        report, failures = self.measure(self.warmup + noise + self.samples)
        self.assertEqual(failures, [])
        self.assertEqual(report["samples"], len(self.samples))
        for field in ("stack_free", "mqtt_stack_free", "stack_face"):
            self.assertEqual(report[f"min_{field}"], 1536)

    def test_low_stack_fails(self):
        for field, value in (("stack_face", 0), ("stack_free", 1535), ("mqtt_stack_free", 1535)):
            with self.subTest(field=field):
                samples = list(self.samples)
                samples[5] = samples[5].replace(f" {field}=1536", f" {field}={value}")
                report, failures = self.measure(self.warmup + samples)
                self.assertEqual(report[f"min_{field}"], value)
                self.assertEqual(failures, [f"{field}={value} B < 1536 B"])

    def test_rejects_incomplete_evidence_and_faults(self):
        good = self.warmup + self.samples
        for lines, reason in (
            (self.samples, "mfn_ready"),
            (good[:-1], "600 giây"),
            (self.warmup + self.samples[:2] + self.samples[3:], "Khoảng trống"),
            (good + ["ESP-ROM:esp32s3"], "khởi động lại"),
            (good + ["Guru Meditation Error: Core 0 panic'ed"], "lỗi runtime"),
            (good + ["E (631000) kit_memory: CẢNH BÁO OOM: oom_cnt=1 last_size=4096 last_caps=0x1000"], "OOM"),
            ([self.warmup[0], self.warmup[1].replace("oom_cnt=0", "oom_cnt=1")] + self.samples, "oom_cnt=1"),
            (self.warmup + [self.samples[0].split(" largest_dma=")[0]] + self.samples[1:], "largest_dma"),
            (self.warmup + [self.samples[0].replace(" stack_face=1536", "")] + self.samples[1:], "stack_face"),
        ):
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                self.measure(lines)
