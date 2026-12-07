# Kế hoạch mở rộng Unified Project CLI (`./iot`) và Quality Gates

- **Ngày lập:** 2026-12-07
- **Trạng thái:** Đã chốt kế hoạch — chưa triển khai mã nguồn
- **Phạm vi:** Chuẩn hóa điểm truy cập dòng lệnh `./iot` hiện có thành CLI điều phối thống nhất cho build, test, verify, lint, CI và (ở pha sau) thao tác phần cứng có kiểm soát, không viết lại logic nghiệp vụ của các script hiện hành.

---

## 1. Bối cảnh và hiện trạng repository

Repository hiện đã có nền tảng script và CI tương đối đầy đủ nhưng còn phân tán:

| Thành phần hiện có | Vai trò hiện tại | Ghi chú quan trọng |
| --- | --- | --- |
| `./iot` | Wrapper Bash gọi `scripts/firmware.py` (`build`, `verify`, `info`, `path`) | Đang được `.github/workflows/ci.yml` gọi (`./iot path kit_console`, `shellcheck ... iot`). **Bắt buộc giữ tương thích ngược.** |
| `config/firmware.json` | Registry Logical ID (`kit_console`, `face_recognition`) và thông số SDK | Mọi script và CLI mới phải tra cứu qua `scripts/firmware_registry.py`, không gắn cứng đường dẫn hay tên `.bin`. |
| `scripts/verify-kit-console.py` | Kiểm tra cấu hình và ngân sách bộ nhớ tĩnh (`MEMORY_LIMITS`) | Ngưỡng tĩnh đang nằm trực tiếp trong mã nguồn Python. |
| `scripts/verify-kit-memory-uart.py` | Kiểm tra log UART runtime (`LIMITS`, `MIN_DURATION_MS`) | Ngưỡng runtime đang nằm tách biệt với ngưỡng tĩnh. |
| `scripts/check_repository.py`, `scripts/check_pinout.py` | Kiểm tra tham chiếu repo, hằng số bảo vệ flash và pinout LCD/loa | Đang chạy rời rạc trong CI Stage 1. |
| `scripts/kit-console.sh test-core`, `tests/host/run.sh`, `tools/kit-console` | Kiểm thử C++17 ASan/UBSan, unit test Web Console và Portal | Đang chạy rời rạc trong CI Stage 2. |
| `scripts/flash-kit-app-only.sh` | Script bảo vệ nạp `ota_0` (`0x20000`), kiểm tra SHA-256 vùng `0x00000–0x1FFFF` | Giữ nguyên làm lớp bảo vệ duy nhất khi nạp firmware. |
| `.github/workflows/ci.yml`, `.github/workflows/kit-face-memory.yml` | CI Stage 1, Stage 2 và kiểm tra bộ nhớ build Face | Nên tái sử dụng `./iot` ở Pha 2 để local và CI dùng chung một chuẩn. |

### Quyết định kỹ thuật cốt lõi

1. **Zero-dependency với Python stdlib (`argparse` + `json`):**
   - Môi trường phát triển local đang dùng Python 3.9 (không có `tomllib` của Python 3.11+); CI `ubuntu-24.04` và container `espressif/idf:v5.4.3` không cài sẵn `typer`/`rich`/`tomli`.
   - Dùng `argparse` + `json` (stdlib) đảm bảo `./iot` chạy ngay trên macOS, Ubuntu CI và Docker ESP-IDF mà không cần cài thêm package hay venv.
2. **File cấu hình tập trung `config/quality-gates.json`:**
   - Nhất quán định dạng JSON với `config/firmware.json`.
   - Phân tách rõ 3 nhóm ngưỡng: `face.build` (tĩnh), `face.runtime` (nghiệm thu bo thật) và `face.optimization` (ngưỡng cân nhắc tối ưu vòng đời Portal, không phải điều kiện fail nghiệm thu).
3. **Giữ tương thích ngược 100%:**
   - Các lệnh đang dùng (`./iot path <id>`, `./iot info <id>`, `./iot build <id> [--profile ...]`, `./iot verify <id> [--profile ...]`) và toàn bộ script dưới `scripts/` tiếp tục hoạt động bình thường.
4. **Fail-closed và không báo PASS giả:**
   - Thiếu báo cáo, sai cấu hình, thiếu file ngưỡng hoặc kiểm thử lỗi đều trả về exit code khác `0`.
   - Khi thiếu công cụ cục bộ (ví dụ `shellcheck`, `ruff`, `cppcheck`, `clang-format`), gate phải báo rõ `SKIP` (hoặc `FAIL` khi bật `--strict` / chạy trong CI), tuyệt đối không báo `PASS`.

---

## 2. Cấu trúc thư mục dự kiến

```text
IoT/
├── iot                           # Entrypoint duy nhất (giữ shellcheck sạch)
├── config/
│   ├── firmware.json             # Hiện có
│   └── quality-gates.json        # Mới: ngưỡng Static/Runtime/Optimization tập trung
├── tools/
│   └── iot_cli/                  # Mới: gói điều phối Python stdlib
│       ├── __init__.py
│       ├── __main__.py
│       ├── cli.py                # Parser & routing (--help, --version, --dry-run)
│       ├── config.py             # Đọc & xác thực config/quality-gates.json
│       ├── runner.py             # Thực thi subprocess, đo thời gian, thu exit code
│       ├── reporting.py          # Bảng terminal gọn + xuất báo cáo JSON (.local/reports/)
│       ├── safety.py             # Chính sách an toàn phần cứng & chặn truy cập hardware ở Host CI
│       └── commands/
│           ├── firmware_cmd.py   # Ủy quyền build/verify/info/path sang scripts/firmware.py
│           ├── doctor.py         # Kiểm tra công cụ môi trường
│           ├── test.py           # Điều phối unit test & host sanitizers
│           ├── lint.py           # Điều phối lint & kiểm tra tĩnh
│           ├── verify.py         # Mở rộng verify (firmware artifact + verify uart)
│           ├── ci.py             # Điều phối ci quick / host / (pha sau: hardware/stress/release)
│           └── hardware.py       # Pha 3: wrapper mỏng cho flash/monitor/report
├── tests/
│   └── cli/                      # Mới: unit test riêng cho ./iot
└── docs/
    └── how-to/cli-reference.md   # Pha 2: tài liệu tham chiếu lệnh ./iot
```

---

## 3. Command Mapping

| Lệnh `./iot` | Điều phối tới script / kiểm tra hiện có | Chạm phần cứng | Pha |
| --- | --- | --- | --- |
| `./iot path <id> [--output]` | `scripts/firmware.py path ...` (giữ nguyên) | Không | Đã có |
| `./iot info <id>` | `scripts/firmware.py info ...` (giữ nguyên) | Không | Đã có |
| `./iot build <id> [--profile <p>]` | `scripts/firmware.py build ...` (giữ nguyên) | Không | Đã có |
| `./iot verify <id> [--profile <p>]` | `scripts/firmware.py verify ...` (giữ nguyên) | Không | Đã có |
| `./iot verify uart <log>` | `scripts/verify-kit-memory-uart.py <log>` | Không | Pha 1 |
| `./iot doctor` | Kiểm tra Python, ESP-IDF 5.4.3, `clang-format`, `cppcheck`, `shellcheck`, `ruff`, Node/npm, compiler | Không | Pha 1 |
| `./iot test [host\|registry\|memory\|pinout\|web\|portal\|all]` | `tests/host/run.sh`, `scripts/kit-console.sh test-core`, các `unittest` trong `scripts/`, `tools/kit-console` unit test, `portal_test.mjs` | Không | Pha 1 |
| `./iot lint [--strict]` | `check_repository.py`, `check_pinout.py`, `ruff`, `shellcheck`, `cppcheck`, `clang-format`, kiểm tra URL ngoài trong `tools/kit-console/web/` | Không | Pha 1 |
| `./iot ci quick` | Lint + unit test Python/Web/Portal + C++17 host ASan/UBSan (không build ESP-IDF) | Không | Pha 1 |
| `./iot ci host [--skip-build] [--json <path>]` | Toàn bộ Host Quality Gates (bao gồm build/verify các profile firmware nếu không `--skip-build`), xuất JSON vào `.local/reports/host-ci.json` | Không | Pha 1 |
| `./iot flash <id> --port <p> --confirm-app-only [--require-mqtt]` | Preflight artifact/hash rồi gọi `scripts/flash-kit-app-only.sh` | Có | Pha 3 |
| `./iot monitor --port <p> --out <log>` | Gom log UART vào `.local/` với `umask 077` | Có | Pha 3 |
| `./iot ci hardware` / `./iot report` | Đối chiếu log UART thực tế qua `verify uart` và tổng hợp báo cáo JSON trong `.local/reports/` | Có / Không | Pha 3 |

---

## 4. Schema `config/quality-gates.json` (dự kiến)

```json
{
  "schema_version": 1,
  "face": {
    "build": {
      "sram_iram_used_bytes": { "max": 86016 },
      "diram_free_bytes": { "min": 195000 },
      "app_free_bytes": { "min": 450000 }
    },
    "runtime": {
      "min_internal_bytes": 81920,
      "largest_internal_bytes": 51200,
      "largest_dma_bytes": 36864,
      "free_psram_bytes": 2621440,
      "psram_drift_max_bytes": 0,
      "oom_max_count": 0,
      "steady_state_min_ms": 600000,
      "period_ms": 30000,
      "max_gap_ms": 35000
    },
    "optimization": {
      "portal_lifecycle_review_min_internal_bytes": 102400,
      "portal_lifecycle_review_largest_internal_bytes": 65536
    }
  }
}
```

- `scripts/verify-kit-console.py` đọc `face.build`.
- `scripts/verify-kit-memory-uart.py` đọc `face.runtime` (và có thể in ghi chú tham khảo đối chiếu `face.optimization`, không dùng `face.optimization` để làm FAIL nghiệm thu).

---

## 5. Chính sách an toàn bắt buộc

1. **Cách ly hoàn toàn Host CI khỏi phần cứng:** `./iot ci quick`, `./iot ci host`, `./iot test`, `./iot lint`, `./iot verify` không được mở cổng serial, không gọi `esptool`, không thay đổi thiết bị thật.
2. **Bảo toàn cơ chế nạp an toàn hiện tại:** `./iot flash` (Pha 3) chỉ là lớp preflight mỏng gọi `scripts/flash-kit-app-only.sh`. Cấm gọi `idf.py flash`, `erase_flash`, `espefuse.py` hoặc ghi bất kỳ địa chỉ nào ngoài `0x20000` (`ota_0`).
3. **Human Approval Gate:** Cờ `--confirm-app-only` trên CLI là chốt kỹ thuật, không thay thế phê duyệt tường minh của người dùng trước khi nạp hoặc chạy bài test trên bo thật.
4. **Không tự động nới ngưỡng:** Không được sửa giảm ngưỡng trong `config/quality-gates.json` để làm CI PASS.
5. **Bảo vệ log và dữ liệu nhạy cảm:** Mọi báo cáo JSON, log build và log UART đều lưu dưới `.local/` (ngoài Git) với quyền hạn chế (`umask 077`), không ghi credential Wi-Fi/MQTT hay dữ liệu sinh trắc học thật.

---

## 6. Lộ trình triển khai theo 3 pha

### Pha 1 — Ngưỡng tập trung & Host Quality Gate (ưu tiên triển khai trước)
1. Tạo `config/quality-gates.json` và cập nhật `scripts/verify-kit-console.py`, `scripts/verify-kit-memory-uart.py` đọc từ file này; bổ sung test fail-closed trong `scripts/test_kit_memory.py`.
2. Xây dựng gói `tools/iot_cli/` (stdlib `argparse`) và cập nhật `./iot` điều phối qua `tools/iot_cli/`, giữ nguyên 100% hành vi của `path`, `info`, `build`, `verify`.
3. Triển khai các lệnh: `doctor`, `test`, `lint`, `verify uart`, `ci quick`, `ci host` cùng cờ chung `--help`, `--version`, `--dry-run`, `--json`.
4. Viết unit test trong `tests/cli/` kiểm thử routing, `--dry-run`, exit code, báo cáo JSON, trạng thái `SKIP`/`FAIL` khi thiếu công cụ và tương thích ngược.
5. Xác minh:
   - `./iot doctor`
   - `./iot ci quick`
   - `python3 -m unittest discover -s tests/cli`
   - `python3 scripts/check_repository.py`
   - `python3 -m unittest scripts/test_firmware_registry.py`
   - `python3 -m unittest discover -s scripts -p test_kit_memory.py`

### Pha 2 — Đồng bộ GitHub Actions & Tài liệu
1. Cập nhật `.github/workflows/ci.yml` gọi `./iot lint --strict` và `./iot test` để local và CI dùng chung một nguồn sự thật (giữ nguyên bước Docker `gitleaks` và workflow `kit-face-memory.yml`).
2. Thêm `docs/how-to/cli-reference.md` hướng dẫn đầy đủ cách dùng `./iot` và định dạng JSON report.
3. Cập nhật `AGENTS.md` và `docs/how-to/build-va-ci.md` để AI Agent và lập trình viên ưu tiên dùng `./iot`.

### Pha 3 — Lớp điều phối phần cứng có kiểm soát (triển khai khi vào chu kỳ nghiệm thu bo thật định kỳ)
1. Bổ sung `./iot flash` (preflight + gọi `scripts/flash-kit-app-only.sh`).
2. Bổ sung `./iot monitor` và `./iot ci hardware` (gom log UART vào `.local/` với `umask 077` và chạy `./iot verify uart`).
3. Bổ sung `./iot report` tổng hợp báo cáo host + runtime JSON thành báo cáo nghiệm thu.

---

## 7. Tiêu chí hoàn tất và lưu ý nghiệm thu

- Mọi bước trong Pha 1 và Pha 2 chỉ xác minh ở mức **host / CI**, không thay thế nghiệm thu trên bo ESP32-S3 thật.
- Pha 3 khi triển khai cần được kiểm thử riêng phần preflight trên host (`--dry-run` / mock) trước, và chỉ chạy trên bo thật khi có phê duyệt tường minh của người dùng.

---

## 8. Nhật ký tiến độ

| Ngày | Mốc | Trạng thái | Ghi chú |
| --- | --- | --- | --- |
| 2026-12-07 | Rà soát thực tế repo và lập kế hoạch 3 pha | Hoàn tất | Chưa sửa mã nguồn; chờ tách nhánh hoặc chốt thời điểm triển khai Pha 1. |
