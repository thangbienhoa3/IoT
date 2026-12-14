# Báo cáo nghiệm thu OTA qua Wi-Fi (`0.2.0` → `0.2.1`) và kiểm thử tự động — 27/11/2026

## 1. Phạm vi và môi trường

- **Mục tiêu:**
  1. Xây dựng và chạy thử bộ công cụ kiểm thử tự động ([auto-test.sh](../../scripts/auto-test.sh) và [verify-cli.ts](../../tools/kit-console/src/verify-cli.ts)) ở cả chế độ `local` (phần mềm/mô phỏng) và `live` (hệ thống thật).
  2. Nghiệm thu thực tế luồng **OTA qua Wi-Fi** trên bo ESP32-S3 thật (`kit-01`) từ `0.2.0` (`ota_0`) lên `0.2.1` (`ota_1`) qua `https://iot.vuquangthang.xyz` (Cloudflare Named Tunnel + Backend Fastify + MariaDB v5 + EMQX Serverless TLS).
- **Ảnh ứng dụng OTA mới (`0.2.1`):**
  - Build riêng bằng ESP-IDF 5.4.3 từ `sdkconfig.defaults;sdkconfig.mqtt.defaults` + `CONFIG_KIT_OTA_ALLOW_ACTIVATION=y` với `-D KIT_APP_VERSION=0.2.1` (lưu ngoài Git tại `.local/kit-ota-021/build/kit_console.bin`).
  - Kích thước: `1.276.352 byte` (trong giới hạn ô `4.128.768 byte`).
  - SHA-256: `db4341ec631b537e3e5c1337b1d0dce03048d7bccbb482ab61df525993177bcc`.
- **Bảo toàn phần cứng và dữ liệu:** Không chạy `idf.py flash` hay ghi cáp; chỉ cập nhật qua OTA chính thức vào ô không hoạt động; giữ nguyên pinout LCD/loa, `partitions.csv`, NVS Wi-Fi/EMQX và database `door_local` cũ. Không lưu mật khẩu/cookie/CSRF/credential MQTT trong báo cáo này.

## 2. Kết quả kiểm thử tự động trên máy (`--mode local`)

Chạy bằng `bash scripts/auto-test.sh --mode local` (tách bước MariaDB để đáp ứng quyền Unix socket):

| Bước | Nội dung | Kết quả | Thời lượng |
| --- | --- | --- | ---: |
| `01-firmware-core` | Host C++ firmware (`state-test` 11 nhóm + `ota-image-test` 5 nhóm) | **PASS** | 1 s |
| `02-mqtt-d22` | Simulator MQTT D2.2 + `measure-board.test.mjs` | **PASS** | 1 s |
| `03-web-build` | `tsc --noEmit` + Vite build Web Console | **PASS** | 1 s |
| `04-bundle-scan` | Quét rò rỉ `password_hash`, `token_hash`, credential MQTT, `localStorage` trong `dist/` | **PASS** | 0 s |
| `05-mariadb-suite` | Bộ test tích hợp MariaDB tạm + TLS MQTT + Auth + OTA + E2E `verify-cli` | **PASS (62/62)** | 35 s |

Log lưu ngoài Git tại `.local/kit-console/lich-su/auto-test/auto-test-2026-11-27T08-58-36Z/` và `.local/kit-console/lich-su/auto-test/auto-test-2026-11-27T08-58-56Z/`.

## 3. Nghiệm thu OTA qua Wi-Fi thật (`0.2.0` → `0.2.1`)

- Backend chạy local (`127.0.0.1:8080`) nối `door_mqtt_local` (schema v5), `KIT_MQTT_ENABLED=1`, `KIT_WEB_ORIGIN=https://iot.vuquangthang.xyz`, `KIT_OTA_ORIGIN=https://iot.vuquangthang.xyz`, `KIT_TRUST_PROXY=1` qua Cloudflare Named Tunnel `kit-console-iot`.
- Người dùng upload ảnh `kit_console.bin` (`0.2.1`, `1.276.352 byte`) trên Web Console, đối chiếu SHA-256 và kích hoạt OTA cho `kit-01`.
- Bo ESP32-S3 thật tải ảnh qua link HTTPS dùng một lần, xác minh toàn vẹn, cập nhật `otadata`, tự khởi động lại sang bản **`0.2.1`**, giữ nguyên cấu hình Wi-Fi/EMQX trong NVS và tự kết nối lại EMQX báo `presence=online`, `app_version=0.2.1`, `ota_state=ready`.

## 4. Nghiệm thu tự động trực tiếp trên bo thật sau OTA (`--mode live`)

Chạy lệnh `bash scripts/auto-test.sh --mode live --url https://iot.vuquangthang.xyz --device kit-01 --user thang` lúc `2026-11-27T09:57:37Z` → `09:57:53Z` (báo cáo thô lưu ngoài Git tại `.local/kit-console/lich-su/nghiem-thu/verify-2026-11-27T09-53-46/`):

- **Tổng kết:** **17/17 PASS**, 0 thất bại, 0 bỏ qua.
- **Trạng thái thiết bị (`DEV-01`):** `presence=online`, `online=true`, `transport=mqtt`, **`app_version=0.2.1`**, `ota_state=ready`.
- **Bảo mật & Xác thực (`SEC-01..05`, `AUTH-01..02`):**
  - `GET /api/auth/me` chưa đăng nhập → `401 UNAUTHORIZED` + `Cache-Control: no-store`.
  - Sai `Origin` khi login hoặc gửi lệnh → `403 ORIGIN_INVALID`.
  - `POST /api/v1/register` ở chế độ MQTT → `403 MQTT_REGISTRATION_DISABLED`.
  - Thiếu `X-CSRF-Token` → `403 CSRF_INVALID`.
  - Đăng xuất (`204`) vô hiệu hóa cookie cũ (`401`).
- **Kiểm tra biên (`VAL-01..04`):** Từ chối đúng text rỗng (`400 INVALID_TEXT`), chuỗi 180 byte > 128 byte UTF-8 (`400 INVALID_TEXT`), `request_id` chứa ký tự lạ (`400 INVALID_ID`) và JSON sai cú pháp (`400`).
- **Lệnh LCD & Sự kiện (`CMD-01..03`, `EVT-01`):**
  - Lệnh mẫu `"Xin chào Thắng"` (`d7-sample-52cb67d1dc05ce24`) → `flushed` (`1.830 ms`).
  - Gửi trùng `request_id` cùng nội dung → idempotent giữ nguyên bản ghi (`194 ms`).
  - Gửi trùng `request_id` khác nội dung → `409 ID_CONFLICT` (`145 ms`).
  - `GET /api/admin/devices/kit-01/events` → đọc thành công `2` sự kiện.
- **Loạt 5 lệnh liên tiếp (`SOAK-01`, chu kỳ 2 giây):**
  - Hoàn tất **5/5 `flushed`**, `0` timeout, `0` lỗi khác.
  - RTT: `min = 1.546 ms`, **`p50 = 1.722 ms`**, **`p95 = 1.926 ms`**, `max = 1.926 ms` (đạt ngưỡng mục tiêu `p95 ≤ 5.000 ms`).

| # | `request_id` | Nội dung | Trạng thái | RTT (ms) |
| ---: | --- | --- | --- | ---: |
| 1 | `soak-001-997ee850ea1e` | `Xin chào Thắng` | `flushed` | 1926 |
| 2 | `soak-002-d0286c654a8e` | `Kiểm tra độ ổn định #002 (09:57:44)` | `flushed` | 1546 |
| 3 | `soak-003-993cb44424d2` | `Thử nghiệm hệ thống #003 (09:57:46)` | `flushed` | 1715 |
| 4 | `soak-004-2886b6c08599` | `Kết nối MQTT ổn định #004 (09:57:48)` | `flushed` | 1727 |
| 5 | `soak-005-e5bbbb5f74af` | `Đo thời gian phản hồi #005 (09:57:50)` | `flushed` | 1722 |

## 5. Giới hạn và phần chưa nghiệm thu

- Chưa ghi kèm log UART trong phiên OTA/live này để xác minh trực tiếp dòng chuyển `PENDING_VERIFY → VALID` và thống kê heap nội trên phiên `0.2.1`, và chưa thử kịch bản **rollback thật** (ngắt Wi-Fi > 60 giây sau khi boot ô mới để xác minh bootloader tự quay về ô cũ).
- Chưa xác nhận trực quan từng dòng trên LCD vật lý của cả 5 lệnh `SOAK-01` (ACK `flushed` xác nhận flush driver, không thay quan sát panel thật).
- Chưa chạy loạt **100 lệnh / soak 2 giờ** (`--mode d7-full`), các ca lỗi vật lý/dịch vụ (ngắt Wi-Fi 30 s, dừng/khởi động lại DB/broker, thu hồi credential EMQX) và quay video bàn giao D7.2.
- Chưa tích hợp camera, nhận diện khuôn mặt cục bộ, quyền truy cập, PIN hoặc điều khiển khóa thật.
