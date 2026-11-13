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
