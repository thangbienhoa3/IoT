---
name: esp32-s3-camera-ai
description: >-
  Quy trình build, cắt kernel ESP-DL, kiểm tra otadata/nạp ota_0 an toàn, thu log UART
  và cấu hình Camera OV3660 cho bo ESP32-S3-CAM trong dự án IoT. Dùng khi làm việc với
  firmware Face AI (face_recognition), tích hợp AI/camera (B0–B5), đo benchmark hoặc nạp/đọc UART trên ESP32-S3.
---

# Quy trình phần cứng ESP32-S3-CAM, ESP-DL và OV3660

Dùng Logical ID `face_recognition` trong `config/firmware.json`. Tra thư mục bằng `python3 scripts/firmware.py path face_recognition` và lấy tên app từ `app_bin` trong `project_description.json`. Cấm gắn cứng đường dẫn firmware hoặc tên app `.bin` trong script. Offset nạp do script bảo vệ cố định.

Luôn tuân thủ quy tắc an toàn flash trong `AGENTS.md` (mặc định chỉ nạp vào `0x20000` qua `scripts/flash-kit-app-only.sh`, tuyệt đối không ghi vùng `0x00000–0x1FFFF` hoặc `0x410000`). Các ngoại lệ một lần và quy trình chi tiết:

- **Ngoại lệ có kiểm soát cho migration bảng phân vùng B4.0 (`0x8000`):** chỉ áp dụng một lần khi chuyển bo từ layout vendor cũ sang layout có phân vùng `face_store` (`0xFC0000`, `256 KiB`), khi có sự cho phép tường minh của người dùng, nguồn điện ổn định và bản sao lưu toàn flash 16 MiB đã xác minh SHA-256 ngoài Git (`0600`). Khi đó chỉ được dùng `bash scripts/migrate-partition-table-face-store.sh --port "$KIT_SERIAL_PORT" --backup <file> --backup-sha256 <sha256> --confirm-face-store-migration`; script chỉ ghi `3.072 B` tại `0x8000`, kiểm tra trước `0xFC0000–0xFFFFFF` trống `0xFF`, chạy `verify_flash 0x8000` và đối chiếu SHA-256 trùng khớp 100% cho `0x0000–0x7FFF` (bootloader) cùng `0x9000–0x1FFFF` (NVS/`otadata`/`phy_init`). Lưu ý rủi ro mất nguồn trong lúc ghi `0x8000` có thể làm hỏng bảng phân vùng và buộc khôi phục lại từ bản sao lưu 16 MiB ngoài Git. (Ngoại lệ cập nhật `otadata` trong runtime chỉ thuộc API OTA chính thức của ESP-IDF.) **Đã thực hiện trên kit hiện tại, không chạy lại trên bo này.**
- **Ngoại lệ Nấc 1 cho bo đã được chủ sở hữu duyệt riêng**. **Đã thực hiện trên kit hiện tại ngày 14/12/2026, không chạy lại trên bo này.** Chỉ dùng `scripts/provision-kit-hmac.py` qua Python ESP-IDF để kiểm tra đúng MAC, sao lưu hai lần vùng bảo vệ vào `.local/` (0600, đối chiếu SHA-256, layout và ota_0), kiểm tra BLOCK_KEY0 trống và ghi HMAC_UP một lần với `--confirm-key0` khi nguồn ổn định. Cho phép script gọi espefuse summary giới hạn và burn_key có khóa đọc/ghi cho đúng khối này. Không xuất khóa. Không ghi eFuse khác. Chỉ bản `kit_console --profile secure` được chuyển NVS 0x9000–0xCFFF trong runtime khi đã duyệt mất mẫu, có backup xác minh và SHA-256 NVS khớp bản build chuyển đổi. Chỉ nạp qua script app-only có MQTT. Sau chuyển đổi cấm nạp/OTA bản dùng NVS rõ, kể cả bản Face cũ. Không tự khôi phục hoặc xóa khi lỗi.
- **Ký firmware OTA Nấc 1 (`docs/how-to/ky-firmware-ota.md`)**: khóa riêng RSA-3072 phải để ngoài repo và `.local/`; CI chỉ build ảnh chưa ký. Ký tay bằng `scripts/sign-kit-ota.sh`, đối chiếu `config/ota-signing.json`. Bản ký đầu tiên (kit hiện tại đã nạp ngày 23/12/2026), đổi khóa có kế hoạch hoặc thu hồi khóa đều phải nạp qua UART (`flash-kit-app-only.sh --confirm-app-only --require-mqtt`), không đổi được khóa qua OTA ở Nấc 1. Kiểm tra `KIT_OTA_SECURITY_FLOOR` theo checklist phát hành khi vá lỗ hổng hoặc đổi định dạng dữ liệu bền không tương thích ngược.

## 1. Kiểm tra trước khi nạp vào `ota_0 (0x20000)`

1. **Kiểm tra ô boot đang hoạt động (chỉ-đọc `otadata` tại `0xD000`)**:
   - Đọc `0xD000` (8 KiB) bằng `esptool read_flash` vào `.local/` (`umask 077`), so sánh `seq` của `otadata[0]` (`ota_0`) và `otadata[1]` (`ota_1`), rồi xóa file tạm.
   - Nếu `ota_1` đang active (ví dụ sau một lượt OTA qua Wi-Fi), **không** ghi đè `otadata` hay `ota_1`. Chuyển ô boot về `ota_0` bằng 1 lượt OTA hợp lệ trước, sau đó mới nạp thử nghiệm vào `0x20000`.
2. **Đảm bảo flash mode DIO**:
   - `scripts/flash-kit-app-only.sh` nạp với `--flash_mode dio` rồi chạy `verify_flash`. Ảnh app nạp vào `0x20000` phải được build với `CONFIG_ESPTOOLPY_FLASHMODE_DIO=y` (ví dụ `python3 scripts/firmware.py build face_recognition --profile b2`) hoặc chuyển qua `esptool elf2image --flash_mode dio`.
3. **Cổng USB-UART & vào bootloader**:
   - LCD SPI dùng `GPIO19/20` (trùng Native USB). Khi firmware LCD đang chạy mà `esptool` báo `No serial data received`, chuyển sang cổng UART0 hoặc giữ `BOOT` + bấm nhả `RST` rồi thả `BOOT`.
4. **Thu log UART từ byte đầu**:
   - Dùng `python` trong môi trường `scripts/idf-env.sh` (`pyserial`, `115200` baud, `dtr=False`, pulse `rts=True` 100 ms rồi `rts=False`), lưu log dưới `.local/` với `umask 077` và không in credential/NVS.
   - Trên macOS, mở/đóng cổng serial mới cho từng lệnh lẻ có thể kích xung DTR/RTS làm reset nhẹ ESP32-S3 và rơi mất lệnh trong lúc boot. Luôn chạy chuỗi lệnh UART0 trong **một phiên mở cổng duy nhất** sau RTS reset pulse (đợi `B3_READY`/`B4_READY` trước khi gửi lệnh).
5. **Khôi phục sau phiên đo**:
   - Sau khi đo harness xong, nạp trả lại bản `kit_console --profile secure` đã ký vào `0x20000` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`.
   - Kit hiện tại đã chuyển sang NVS mã hóa: chỉ khôi phục bằng bản `kit_console --profile secure` đã ký, build và ký theo `docs/how-to/ky-firmware-ota.md`. Không dùng bản `mqtt`, `face` hoặc bản build trước ngày 14/12/2026; script nạp không chặn các bản này. Build không chỉ định profile tạo bản WebSocket, không dùng để khôi phục.

## 2. Cắt operator/kernel ESP-DL (giữ vừa ô OTA `3,94 MiB`)

- Đăng ký `face_models.compile_req.yml` qua `esp_dl_compile_add_yml()` trong `CMakeLists.txt` để tắt `DL_COMPILE_ALL`.
- Ngoài các op trích xuất từ 3 model ghim (`Add`, `Concat`, `Conv`, `PRelu`) và 10 kernel `tie728` (`esp32s3` / `pie_v1`), **bắt buộc giữ 2 op lõi runtime** `LUT` và `RequantizeLinear` (được gọi bởi `dl_module_creator.cpp` và `dl_tensor_base.cpp`).
- Luôn kiểm tra bằng `python3 scripts/firmware.py verify face_recognition` và chạy `SMOKE_PASS` thật trên bo khi thay đổi danh sách op/kernel.

## 3. Hợp đồng phần cứng Camera OV3660 (đã nghiệm thu B2)

- **Pinout đã xác minh** (`datasheet/esp32-s3-cam-pinout.png`, `bread-compact-wifi-s3cam`):
  `D0..D7 = 11, 9, 8, 10, 12, 18, 17, 16`; `XCLK = 15 (20 MHz)`, `PCLK = 13`, `VSYNC = 6`, `HREF = 7`, `SIOC = 5`, `SIOD = 4`, `PWDN = -1`, `RESET = -1`.
  Giữ `static_assert` đảm bảo không trùng 9 chân LCD/loa (`38, 20, 19, 47, 21, 45, 39, 40, 41`).
- **Định dạng & hướng ảnh chuẩn**:
  - `PID = 0x3660` (I2C `0x3c`), `FRAMESIZE_QVGA (320×240)`, `PIXFORMAT_RGB565`, `fb_count = 2` trong PSRAM, `CAMERA_GRAB_LATEST`.
  - Truyền thẳng sang ESP-DL bằng **`DL_IMAGE_PIX_TYPE_RGB565BE`**, **`vflip = 0`**, **`hmirror = 0`**, góc gốc **`0°`** (không cần xoay phần mềm).
- **Quản lý bộ nhớ & kiểm tra rò rỉ**:
  - Luôn bọc `esp_camera_fb_get()` trong lớp RAII (`cam::Frame`) gọi `esp_camera_fb_return()` khi rời scope.
  - `HumanFaceFeat` (`MFN_S8_V1`) **lazy-load** (~20 KiB RAM nội + ~924 KiB PSRAM) ở lần gọi `feature.run()` đầu tiên → chỉ đặt mốc đo rò bộ nhớ (steady-state) **sau khi lần trích xuất đầu tiên hoàn tất**.

## 4. Lưu trữ bền vững `face_store` (B4/B5)

- **Phân vùng độc quyền**: `face_store` (`0xFC0000`, `256 KiB`, subtype `0x40`, căn chỉnh 16 B) với `Meta A/B` (`KFDM v1`), `Slot A/B` (`KFDB v1` + `KFCM v1` commit footer). Không dùng chung hoặc ghi vào cuối phân vùng `assets` (`spiffs`) và không chạm `nvs` (`0x9000`).
- **Chống rollback quyền truy cập**: Không áp dụng A/B rollback tự động của firmware cho dữ liệu danh tính/quyền (`CRC hợp lệ ≠ quyền còn hiệu lực`). Nếu bản commit mới hơn hỏng/mất (`gen < trusted_generation`), phải khóa `RECOVERED_UNTRUSTED` (`match_allowed = 0`), không tự format và không khôi phục người dùng đã bị thu hồi.
- **Xóa vật lý & Migration trên bo mới**: Sau khi commit `del`/`deluser`, xóa sạch slot cũ để triệt tiêu embedding còn sót. Khi chạy `scripts/migrate-partition-table-face-store.sh` trên bo mới còn layout cũ, phải đọc bản sao lưu 16 MiB **mới nhất** ngay trước migration (vì script đối chiếu 100% vùng `0x00000–0x1FFFF` trên bo với file backup).
