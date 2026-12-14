# Smoke test model khuôn mặt Espressif — 10/11/2026

## Kết quả

Build smoke test trên máy: **PASS**. Chưa nạp firmware, chưa chạy suy luận trên thiết bị và chưa benchmark camera. Không được dùng kết quả build để khẳng định độ chính xác, tốc độ hay tương thích điện của kit.

- Nguồn: https://github.com/espressif/esp-dl
- Commit: `512ed0b0dc5f5320f3d9ca5a5aea189803f87f31`
- ESP-DL 3.3.15, human_face_recognition 0.3.3, human_face_detect 0.5.2.
- ESP-IDF v5.4.3; target ESP32-S3, CPU 240 MHz, PSRAM octal 80 MHz, flash cấu hình 16 MB.
- Đã đọc bo thật qua esptool ROM: ESP32-S3 revision v0.2, PSRAM tích hợp 8 MB, flash 16 MB quad 3,3 V; khớp cấu hình. Secure Boot và Flash Encryption đang tắt. Chỉ đọc thông tin, không thay đổi eFuse hoặc flash; thao tác đã reset bo.
- Model: MFN_S8_V1; detector MSR/MNP S8 V1. Không đưa MBF vào firmware.
- Firmware `.local/face-smoke-session/smoke/build/face_model_smoke.bin` (artifact trước khi di chuyển): 3.320.736 byte, vừa phân vùng app 8 MiB.
- esptool kiểm tra: đúng chip ESP32-S3; checksum và validation hash hợp lệ.
- `verify.py` trong bản lịch sử cục bộ: kiểm tra cấu trúc/gói PDL3, SHA-256 nội bộ, model đã nhúng trong firmware và kích thước phân vùng: PASS.

Kết quả gốc nằm trong `.local/face-smoke-session/verification.json`, manifest model được giữ tại `docs/benchmarks/esp-face-source.json`; log gốc tại `.local/face-smoke-session/build.log`. Các đường dẫn ở đây tính từ gốc đồ án.

## Bản thử sẽ làm gì sau khi nạp

`firmware/face-smoke/main/app_main.cpp` là harness tối thiểu dùng API chính thức Espressif và một ảnh mẫu đi kèm ví dụ của hãng. Ảnh mẫu nằm trong `.local/`, không được Git theo dõi.

1. Kiểm tra PSRAM, giải mã ảnh mẫu.
2. Chạy detector và trích xuất đặc trưng MFN.
3. Kiểm tra có mặt và vector float 512 chiều, hữu hạn, chuẩn hóa.
4. Bỏ 5 lượt đầu, đo 20 lượt; xuất p50/p95 cho detector, feature và tổng xử lý ảnh cố định.
5. Xuất bộ nhớ trống và `SMOKE_PASS` chỉ khi các kiểm tra runtime hoàn tất.

Harness không khởi tạo camera, LCD, âm thanh, Wi-Fi, keypad hoặc đầu ra khóa. Không mount/format filesystem, không tạo database mặt. Bootloader/PSRAM/UART và các bộ nhớ hệ thống vẫn được dùng theo ESP-IDF. Đây là kiểm tra suy luận và độ ổn định cơ bản, chưa kiểm tra so khớp danh tính hay độ chính xác. Không có kết quả thời gian chạy nào ở thời điểm báo cáo.

## Lặp lại build

Chạy `bash scripts/face-smoke.sh build` từ gốc đồ án. Script mới dùng đường dẫn tương đối theo vị trí repository và chỉ build/kiểm tra file. SDK/model ở `.local/face-smoke-session/`; build mới ở `.local/face-smoke-session/build/`. Xem `firmware/face-smoke/README.md`. Các script/build gốc trong `.local/face-smoke-session/smoke/` được giữ làm lịch sử, không dùng để build lại.

## Trước lần nạp tiếp theo

- Nối USB-UART/TTL tới máy tính bằng dây dữ liệu; kiểm tra cổng serial và đọc chip/flash/security trước.
- Chuẩn bị bản sao lưu firmware và dữ liệu hiện có ngoài repository; bản sao có thể chứa Wi-Fi/token, không in hoặc commit. Nếu flash bị mã hóa, cần đánh giá khả năng khôi phục trước khi dựa vào bản đọc thô.
- Bản build có bootloader, partition table và app riêng; nạp sẽ thay firmware/phân vùng hiện tại. Chưa thực hiện thao tác này.
- Lấy log runtime qua UART; chỉ sau khi đạt mới tích hợp đúng pinout camera OV3660 và LCD của kit để đo toàn luồng.

Sau khi chuyển vào đồ án, mã harness/cấu hình/script/báo cáo được quản lý phiên bản; SDK, model, ảnh mẫu và artifact nằm trong `.local/` bị Git bỏ qua. Thư mục `datasheet/` untracked có sẵn được giữ nguyên.

## Kiểm chứng sau khi chuyển vào đồ án

Ngày 10/11/2026 đã build mới bằng `bash scripts/face-smoke.sh build`: PASS. Firmware mới tại `.local/face-smoke-session/build/face_model_smoke.bin`, dung lượng 3.321.584 byte, vừa phân vùng 8 MiB; checksum và validation hash hợp lệ. SHA-256 model gốc khớp manifest; cả hai gói model có SHA-256 nội bộ hợp lệ và được nhúng vào app. Kết quả chi tiết tại `.local/face-smoke-session/verification-current.json`.

SHA-256 firmware mới: `36f1cfdd001ef1f825238e1e9d409fc0ac8ff314c8b9163abdd2dd59fdd14848`. Artifact mới khác artifact gốc do build lại tại project/đường dẫn mới; các model đã đối chiếu hash không thay đổi. Chưa chạy runtime hoặc nạp bo trong lần chuyển này.

ESP-IDF Component Manager cần đọc thông tin tiến trình; sandbox mặc định trên máy đã chặn bước này. Lần build lại với quyền chạy phù hợp đã thành công, không cần sửa SDK hoặc bỏ qua kiểm tra.

## Cắt kernel ESP-DL & Nghiệm thu runtime B1 trên bo ESP32-S3 thật — 30/11/2026

- Đã thêm danh sách op/kernel trích xuất từ 3 model ghim tại `firmware/face-smoke/main/face_models.compile_req.yml` (`kernel_abi: 1`, `6` op: `Add`, `Concat`, `Conv`, `LUT`, `PRelu`, `RequantizeLinear`; `10` kernel `tie728` cho `esp32s3`) và đăng ký qua `esp_dl_compile_add_yml()` trong `firmware/face-smoke/main/CMakeLists.txt`.
- Kích thước `face_model_smoke.bin` giảm từ `3.321.584 B` (`3,17 MiB`) xuống **`2.493.072 B`** (`2,38 MiB`, giảm **`828.512 B` / `-24,94%`**); `.iram1` của `libesp-dl.a` giảm từ `10.900 B` xuống `2.156 B` (`-80,2%`). `scripts/verify-face-smoke.py` đạt **`build_smoke: PASS`**, giữ nguyên 100% SHA-256 hai gói model `human_face_detect` và `human_face_feat`.
- **Chạy thực tế trên bo ESP32-S3 thật (`rev0.2`, PSRAM 8 MiB Octal 80 MHz, CPU 240 MHz)** sau khi chuyển ô boot về `ota_0` bằng OTA `0.2.2` và nạp riêng `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh` (bảo toàn 100% SHA-256 vùng `0x00000–0x1FFFF`: `ddf53bc6...`):
  - Trạng thái: **`SMOKE_PASS`** ngay lần chạy đầu, không thiếu op/kernel nào; vector 512 chiều hữu hạn và chuẩn hóa (`0.9 < norm² < 1.1`), 5 lượt làm nóng + 20 lượt đo.
  - **Detector (`MSR/MNP`)**: `p50 = 40,231 ms`, `p95 = 40,242 ms`.
  - **Recognizer (`MFN_S8_V1`)**: `p50 = 250,731 ms`, `p95 = 250,734 ms`.
  - **Toàn pipeline (detect + extract 512D)**: **`p50 = 290,963 ms`, `p95 = 290,966 ms`** (~`3,4` lượt/giây).
  - **Bộ nhớ đo sau 20 lượt**: `free_internal = 283.811 B` (~`277 KiB`), `min_internal = 235.747 B` (~`230 KiB`), `free_psram = 4.478.512 B` (~`4,27 MiB`).
  - Log UART đầy đủ lưu ngoài Git tại `.local/face-smoke-session/b1-uart-trimmed.log` (`umask 077`). Sau đo đã nạp trả lại `kit-console 0.2.2` vào `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --require-mqtt`.
- **Giới hạn**: Phép thử B1 chạy trên 1 ảnh mẫu cố định (`bill1.jpg`), chưa khởi tạo camera OV3660, LCD, Wi-Fi/MQTT/TLS đồng thời và chưa đo độ chính xác so khớp người thật (thuộc B2–B5).

## Nghiệm thu Camera OV3660 + Phát hiện mặt trực tiếp (B2) — 01/12/2026

- Đã thêm module `firmware/face-smoke/main/camera_ov3660.hpp/.cpp` (pinout đúng [esp32-s3-cam-pinout.png](../../datasheet/esp32-s3-cam-pinout.png) và source vendor `bread-compact-wifi-s3cam`: `D0..D7=11,9,8,10,12,18,17,16`, `XCLK=15`, `PCLK=13`, `VSYNC=6`, `HREF=7`, `SIOC=5`, `SIOD=4`, có `static_assert` đảm bảo không trùng 9 chân LCD/loa), lớp bọc RAII `cam::Frame` tự gọi `esp_camera_fb_return()` và chế độ `bash scripts/face-smoke.sh build-b2` (`espressif/esp32-camera 2.1.4`, QVGA `320×240` `RGB565`, `fb_count=2` trong PSRAM, `CAMERA_GRAB_LATEST`).
- **Kết quả đo thực tế trên bo ESP32-S3 thật** (nạp app-only `ota_0 0x20000` qua `scripts/flash-kit-app-only.sh`, bảo toàn 100% SHA-256 vùng `0x00000–0x1FFFF`: `3b99cecf...`, log lưu ngoài Git tại `.local/face-smoke-session/b2-camera-uart-4rot.log`):
  - **Cảm biến thật**: `PID = 0x3660` (**OV3660**, I2C `0x3c`, `XCLK = 20 MHz`, `PCLK = 10 MHz`).
  - **Định dạng & hướng ảnh chuẩn**: **`DL_IMAGE_PIX_TYPE_RGB565BE`**, **`vflip = 0`**, **`hmirror = 0`**, góc gốc **`0°`** (`rot0 = 13/13`, `rot90 = 0`, `rot180 = 0`, `rot270 = 0`; không cần xoay phần mềm).
  - **Độ ổn định khung hình & suy luận**: `45/45` frame đạt (`fail = 0`), **0 mặt** (`f0 = 32`), **1 mặt thật** (`f1 = 13`, `score = 0.97–1.00`), trích xuất **3/3 vector 512D** (`MFN_S8_V1`, `norm2 = 1.000`, `feat = 251,3–251,5 ms` sau lần lazy-load đầu `338,6 ms`), `det_p50 = 35,40 ms`, `det_p95 = 41,98 ms`.
  - **Bộ nhớ & chống rò (steady-state)**: **`CAM_B2_PASS`**, `free_internal = 241.687 B` (`~236 KiB`), **`min_internal = 193.207 B`** (`~188,7 KiB`), `largest_dma = 131.072 B` (`128 KiB`), `free_psram = 4.297.460 B` (`~4,10 MiB`), **`delta_int = +64 B`**, **`delta_psram = 0 B`** (không rò bộ nhớ).
  - Sau đo đã nạp trả `kit-console 0.2.2` về `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --require-mqtt`.
- **Giới hạn còn lại**: Chưa ghi nhận khung có `>= 2` khuôn mặt cùng lúc (`fmulti = 0`) trong lượt quét thực tế, chưa chạy đồng thời LCD + Wi-Fi/MQTT/TLS + Camera và chưa đo đăng ký/so khớp danh tính (thuộc B3–B5).

## Nghiệm thu FaceService + Camera OV3660 (B3.1 & B3.2) — 02/12/2026

- **B3.1 (Core C++17 thuần):** Đã triển khai `kit::FaceService` tại `firmware/kit-console/core/face_service.hpp/.cpp` (`max_templates = 32`, `max_templates_per_user = 5`, `match_threshold = 0.55`, `match_margin = 0.08`, tách `user_id`/`template_id` xác thực khỏi `nearest_user_id`/`nearest_template_id`, không dùng C++ exceptions). Host test `firmware/kit-console/test/face_service_test.cpp` đạt 100% dưới `-std=c++17 -fno-exceptions -Wall -Wextra -Werror -fsanitize=undefined`.
- **B3.2 (Harness UART0 trên `face_recognition --profile b3`):** Build bằng `python3 scripts/firmware.py build face_recognition --profile b3`, ảnh `face_ai.bin` dung lượng **`2.616.352 / 4.128.768 B`** (dư ~`1,44 MiB` trong `ota_0`, header `DIO`, SHA-256 3 model nguồn và gói nhúng đạt). Task FreeRTOS riêng có stack `16.384 B`, hai buffer embedding 2 KiB đặt vùng tĩnh ngoài stack.
- **Kết quả đo thực tế trên bo ESP32-S3 thật** (kiểm tra chỉ-đọc `otadata`: `ota_0 seq=3 VALID`; nạp app-only `0x20000` qua `scripts/flash-kit-app-only.sh --confirm-app-only`, bảo toàn 100% SHA-256 vùng `0x00000–0x1FFFF`: `6610a282...`; log Ca 1 lưu tại `.local/face-smoke-session/b3-uart-session.log`):
  - **Ca 1 (Boot, parser UART0, `selftest`):** Đạt — `CAM_INIT_OK pid=0x3660`, `B3_READY`, parser chặn đúng `UNKNOWN_COMMAND`, `LINE_TOO_LONG` (>128 B), `INVALID_ARGS`, `INVALID_BYTE`; **`B3_SELFTEST PASS`** trên kho tạm riêng, giữ nguyên kho chính `count=0 next_id=1`.
  - **Ca 2 (Enroll & Match `u01`):** Đạt — enroll 5 mẫu `u01` (`tid=1..5`), `match 5` đạt **5/5 `MATCHED user=u01`** (`best = 0.8462–0.9073`).
  - **Ca 3 (Khung trống & Người lạ):** Đạt — khung trống trả `NO_FACE` (`feat_ran=0`), người lạ trả **`UNKNOWN`** (`user=- tid=0`, `best = 0.0988–0.1326`), không tự enroll.
  - **Ca 4 (Xóa & thêm không lệch ID + ca biên `AMBIGUOUS` / `USER_LIMIT`):** Đạt — enroll `u02` (`tid=6`) → `del 1` → enroll `u03` nhận **`tid=7`** (tăng đơn điệu, không tái dùng `1`); `match` `u02` nhận đúng **`user=u02 tid=6`** (`best = 0.8116`, `margin = 0.6880`). Khi cùng khuôn mặt nằm ở cả `u01` và `u03`, hệ thống trả **`AMBIGUOUS`** (`margin = 0.0029 < 0.08`, không mở cửa); khi enroll mẫu thứ 6 của `u02`, hệ thống chặn chuẩn **`USER_LIMIT`**. Sau `del 7`, cả `u01` (`best = 0.72–0.90`) và `u02` (`best = 0.71–0.87`) đều nhận ổn định.
  - **Ca 6 (Đo rò bộ nhớ & độ trễ 100 lượt, chạy 5 lô `match 100`, `errors = 0`):** Đạt — lô nhiều mặt nhất (`f1 = 83/100`): **`delta_int = 0 B`, `delta_psram = 0 B`** (không rò bộ nhớ), `min_int = 165.943 B` (`~162 KiB`), `largest_dma = 104.448 B` (`102 KiB`), **`stack_hwm = 10.912 / 16.384 B`** (dùng đỉnh `~5,4 KiB`), `det_p50 = 40,40 ms`, `det_p95 = 41,76 ms`, `feat_p50 = 253,74 ms`.
  - **Khôi phục sau đo:** Đã nạp trả `kit-console 0.2.2` (`.local/nghiem-thu-bo/2026-11-30-kit-ota-022/build/kit_console.bin`) về `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`.
- **Giới hạn còn lại:** **Ca 5 (2 mặt thật cùng lúc — `fmulti`, `policy reject` / `largest`) chưa đo trực tiếp trên bo** do điều kiện thử thực tế chỉ có 1 người (logic chọn/từ chối nhiều mặt đã được phủ đầy đủ trong host unit test B3.1). Chưa có lưu trữ bền vững qua reboot (B4) và chưa chạy đồng thời Wi-Fi/MQTT/TLS + LCD (B5).
