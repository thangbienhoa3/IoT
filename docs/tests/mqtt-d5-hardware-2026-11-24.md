# Báo cáo kiểm thử D5 và nghiệm thu bo thật ESP32-S3 — 24/11/2026

## 1. Phạm vi và môi trường

- **Mục tiêu:** Kiểm thử độc lập D5 (Auth, CSRF, Ownership, Web Console hai chiều), nạp app-only bản firmware `0.2.0` (tích hợp D4.2 `device.test` và bộ kiểm tra OTA) lên ESP32-S3 thật, và xác minh luồng hai chiều `Web Console → Backend → MariaDB v5 → EMQX Serverless TLS → ESP32-S3 + LCD thật`.
- **Thiết bị thật:** ESP32-S3 rev0.2 (`MAC f8:5b:1b:92:90:50`, PSRAM 8 MiB, cổng `/dev/cu.usbmodem5C931537861`, thiết bị `kit-01`).
- **Database:** Cụm MariaDB 10.6 local (`.local/kit-console/mariadb/server.sock`), tạo database riêng `door_mqtt_local` với schema phiên bản `5` (`1,2,3,4,5`) và tài khoản runtime quyền tối thiểu `kit_mqtt_local`; giữ nguyên `door_local` cũ (schema v1).
- **Bảo mật dữ liệu:** Toàn bộ bí mật EMQX, mật khẩu tài khoản web, bản sao lưu vùng bảo vệ flash và log UART được lưu ngoài Git dưới `.local/` với quyền `0600`/`0700`; không ghi bí mật vào báo cáo này.

## 2. Kiểm thử phần mềm và rà soát mã nguồn

| Hạng mục | Lệnh / phạm vi | Kết quả |
| --- | --- | --- |
| Build TypeScript & Vite | `npm --prefix tools/kit-console run build` | Đạt (0 lỗi) |
| Kiểm tra rò rỉ bundle `tools/kit-console/dist/` | Quét credential MQTT, `password_hash`, `token_hash`, `localStorage` | Đạt (không phát hiện rò rỉ) |
| Bộ test MariaDB tạm + broker TLS giả lập | `bash scripts/test-kit-mariadb.sh` | Đạt **55/55** sau sửa hồi quy D5; **59/59** sau bổ sung OTA (0 fail) |
| Host unit test firmware | `bash scripts/kit-console.sh test-core` | Đạt (bao gồm 5 nhóm kiểm tra ảnh OTA) |

Các mục P1–P3 phát hiện trong kiểm thử Phần 4 đã được xử lý và xác minh lại: cập nhật fixture test theo phiên web/ownership, chặn `POST /api/v1/register` ở chế độ MQTT (`403 MQTT_REGISTRATION_DISABLED`), xóa bucket rate limit user khi đăng nhập thành công, hỗ trợ `KIT_TRUST_PROXY` (mặc định tắt), sửa đường dẫn Unix socket `/tmp` trên macOS trong `scripts/test-kit-mariadb.sh`, làm mới snapshot ngay sau thao tác và lọc sự kiện theo kit trên UI.

## 3. Nạp app-only an toàn và xác minh UART trên bo thật

Sử dụng duy nhất script bảo vệ `scripts/flash-kit-app-only.sh` vào `ota_0 (0x20000)` với `--confirm-app-only --require-mqtt`:

- **Ảnh app `0.2.0`:** `.local/kit-ota-build.EuXO1M/build/kit_console.bin` (`1.276.352 byte`, giới hạn ô `4.128.768 byte`, SHA-256 `3fe49092a75206b4098534eb54ec0cdd3a42738c1a2bfc173cc8df303a3f09cb`).
- **Xác minh ghi flash:** `verify_flash` đạt (`verify OK (digest matched)`).
- **Vùng bảo vệ `0x00000–0x1FFFF` (bootloader, bảng phân vùng, NVS, otadata, phy_init):**
  - SHA-256 trước nạp: `905b9899798537e69a823fdd4dfe327db2acb82d3cd4eee5792131fcff60759a`
  - SHA-256 sau nạp: `905b9899798537e69a823fdd4dfe327db2acb82d3cd4eee5792131fcff60759a`
  - Sao lưu ngoài Git tại `.local/kit-console/flash-guard-FnQzQM8u/`.
- **Quan sát UART sau boot** (`.local/kit-console/hw-20261124/uart-after-020-flash.log`):
  - Khởi động đúng bản `0.2.0` (`Compile time: Nov 24 2026 20:02:20`, `ELF SHA256: d05f8b551...`), không panic hay reboot lặp.
  - Xác nhận trạng thái phân vùng OTA trên bo thật:
    `kit_ota: running_partition=ota_0 app_version=0.2.0 esp_ota_get_state_partition=ESP_OK state=VALID (2)`
  - PSRAM 8 MiB OK (`free_psram=8.346.412 byte`), `min_internal=198.815 byte`, `largest_internal=102.400 byte`.
  - Giữ nguyên cấu hình Wi-Fi (`192.168.16.30`) và EMQX trong NVS; TLS xác thực thành công (`Certificate validated`).

## 4. Nghiệm thu hai chiều Web Console ↔ EMQX ↔ ESP32-S3 thật

Backend D5 chạy local tại `http://localhost:8080` kết nối `door_mqtt_local` và EMQX Serverless TLS (`KIT_MQTT_ENABLED=1`), tài khoản `thang` được gán ownership cho `kit-01`:

1. **Presence trực tiếp qua EMQX:**
   - `kit-01` báo `presence: "online"`, `app_version: "0.2.0"`, `running_partition: "ota_0"`, `ota_state: "ready"`, `boot_id: "e6247c06cb18d1955b52beafa6368abe"`.
2. **Chiều Web Console → EMQX → ESP32-S3 → LCD thật (`device_commands`):**
   - `2/2` lệnh đạt trạng thái `pending → sent → flushed` (`acknowledged` trong MariaDB), người dùng xác nhận hiển thị đúng chữ và dấu tiếng Việt trên LCD thật:
     - `d5-hw-14ab174a`: `Xin chào Thắng · D5+0.2.0` (`2026-11-24 13:34:44 UTC`)
     - `2ac05a09b7a33976a8a86afe4a70efd6`: `Hế lô thắng đẹp trai` (`2026-11-24 13:36:34 UTC`)
3. **Chiều ESP32-S3 → EMQX → Backend → MariaDB → Web Console (`device_events`):**
   - Kích hoạt nút thử từ portal trên bo thật; sự kiện `device.test` đi qua EMQX, được backend lưu vào `door_mqtt_local.device_events`, trả `event-acks` và hiển thị trên Event Feed của Web Console:
     - `event_id`: `e6247c06cb18d1955b52beafa6368abe-1`
     - `payload`: `{"source":"portal","seq":1}` (`2026-11-24 13:37:26.398 UTC`)

## 5. Giới hạn và phần chưa nghiệm thu

- Chưa chạy đủ loạt **20 lệnh liên tiếp** kèm quay video nghiệm thu D5 và loạt **100 lệnh / soak 2 giờ** (thuộc D7.1).
- Chưa thử kích hoạt **OTA thật qua Wi-Fi sang `ota_1`** và kịch bản rollback thực tế trên bootloader của bo.
- Chưa đưa Web Console/API lên domain công khai `https://iot.vuquangthang.xyz` (Mắt Bão + Cloudflare Named Tunnel) và thử từ điện thoại 4G/5G khác mạng (thuộc D6.1/D6.2).
- Chưa tích hợp nhận diện khuôn mặt, quyền mở cửa, PIN hoặc điều khiển khóa thật.
