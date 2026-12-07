#!/usr/bin/env python3
"""Kiểm tra bộ nhớ Kit Console Face từ log UART văn bản hoặc uart.jsonl."""

import argparse
import json
from pathlib import Path
import re


LIMITS = {"min_internal": 80 * 1024, "largest_internal": 50 * 1024,
          "largest_dma": 36 * 1024, "free_psram": 2560 * 1024}
# Đặc tả mục 3.1: stack HWM mỗi task tối thiểu 1.536 B (main, MQTT, kit_face).
STACK_LIMIT = 1536
STACK_FIELDS = ("stack_free", "mqtt_stack_free", "stack_face")
FIELDS = (*LIMITS, "oom_cnt", *STACK_FIELDS)
LOG = re.compile(r"^[IWE] \(\s*(\d+)\) (kit_face|kit_memory): (.*)$")
ANSI = re.compile(r"\x1b\[[0-9;]*m")
CRASH = re.compile(r"Guru Meditation|abort\(\) was called|assert failed|watchdog.*triggered"
                   r"|brownout detector was triggered", re.I)
PERIOD_MS = 30_000
MIN_DURATION_MS = 600_000


def measure(lines, *, jsonl=False):
    warmup_at = None
    previous_sample = None
    saw_boot = False
    samples = []
    for number, line in enumerate(lines, 1):
        if jsonl:
            try:
                line = json.loads(line)["line"]
                if not isinstance(line, str):
                    raise ValueError
            except (ValueError, KeyError, TypeError):
                raise ValueError(f"JSONL không hợp lệ ở dòng {number}") from None
        line = ANSI.sub("", line).strip()
        if CRASH.search(line):
            raise ValueError(f"Firmware báo lỗi runtime ở dòng {number}")
        if line.startswith("ESP-ROM:esp32s3"):
            if saw_boot or previous_sample is not None or warmup_at is not None:
                raise ValueError(f"Bo khởi động lại ở dòng {number}")
            saw_boot = True
        match = LOG.match(line)
        if not match:
            continue
        timestamp, tag, message = match.groups()
        timestamp = int(timestamp)
        if tag == "kit_face" and message == "mfn_ready":
            if warmup_at is not None:
                raise ValueError("Nhiều mốc mfn_ready trong cùng log UART")
            warmup_at = timestamp
        if tag == "kit_memory" and message.startswith("CẢNH BÁO OOM"):
            raise ValueError(f"Firmware báo OOM ở dòng {number}")
        if tag != "kit_memory" or not message.startswith("Bộ nhớ (byte):"):
            continue
        if previous_sample is not None and timestamp <= previous_sample:
            raise ValueError(f"Timestamp bộ nhớ không tăng ở dòng {number}")
        previous_sample = timestamp
        values = {}
        for field in FIELDS:
            matches = re.findall(rf"\b{field}=([0-9]+)(?=\s|;|$)", message)
            if len(matches) != 1:
                raise ValueError(f"Thiếu hoặc sai trường {field} ở dòng {number}")
            values[field] = int(matches[0])
        if values["oom_cnt"]:
            raise ValueError(f"oom_cnt={values['oom_cnt']} ở dòng {number}")
        if warmup_at is None or timestamp < warmup_at + PERIOD_MS:
            continue
        if samples and timestamp - samples[-1][0] > PERIOD_MS + 5000:
            raise ValueError(f"Khoảng trống log bộ nhớ quá 35 giây ở dòng {number}")
        samples.append((timestamp, values))

    if warmup_at is None:
        raise ValueError("Thiếu mốc mfn_ready sau lần trích xuất embedding đầu tiên")
    duration = samples[-1][0] - samples[0][0] if samples else 0
    if duration < MIN_DURATION_MS:
        raise ValueError(f"Chỉ có {duration / 1000:g} giây mẫu ổn định, cần ít nhất 600 giây")
    minima = {field: min(values[field] for _, values in samples) for field in (*LIMITS, *STACK_FIELDS)}
    drift = samples[-1][1]["free_psram"] - samples[0][1]["free_psram"]
    report = {"samples": len(samples), "duration_ms": duration,
              **{field: minima[field] for field in LIMITS}, "oom_cnt": 0, "psram_drift_bytes": drift,
              **{f"min_{field}": minima[field] for field in STACK_FIELDS}}
    limits = {**LIMITS, **dict.fromkeys(STACK_FIELDS, STACK_LIMIT)}
    failures = [f"{field}={minima[field]} B < {limit} B"
                for field, limit in limits.items() if minima[field] < limit]
    if drift != 0:
        failures.append(f"PSRAM drift={drift:+d} B, yêu cầu 0 B")
    return report, failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path, help="File .jsonl từ capture-uart.py hoặc log văn bản")
    args = parser.parse_args()
    try:
        with args.log.open(encoding="utf-8", errors="replace") as log:
            report, failures = measure(log, jsonl=args.log.suffix == ".jsonl")
    except (OSError, ValueError) as error:
        raise SystemExit(f"Cổng UART FAIL — {error}") from None
    print(json.dumps(report, indent=2))
    if failures:
        raise SystemExit("Cổng UART FAIL — " + ", ".join(failures))
    print("Cổng UART PASS")


if __name__ == "__main__":
    main()
