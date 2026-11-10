# Phân tích firmware nhà bán bộ kit MY_ESP32-S3-CAM

Ngày kiểm tra: 10/11/2026. Chỉ tải và phân tích tĩnh; không nạp bo, không chạy mã nguồn hay công cụ của nhà bán.

Nguồn tải trực tiếp: https://ycnp6l8ow4h6.feishu.cn/wiki/Xkxrwv9pQi35yXkeBnPcKH3onEb

## Các file

| File | Byte | Kết quả đọc metadata ứng dụng |
|---|---:|---|
| v2.0.3-bread-compact-wifi-s3cam-3660.bin | 9.604.767 | Project xiaozhi, app 2.0.3, ESP-IDF 5.4.2, thời gian build nội bộ 30/09/2025 23:05:54 |
| merged-binary.bin | 9.604.767 | Project xiaozhi, app 2.2.4, ESP-IDF 5.5.4, thời gian build nội bộ 11/07/2026 15:48:26 |
| xiaozhi-esp32-2.2.4.zip | 4.805.866 | Source khai báo PROJECT_VER 2.2.4; manifest yêu cầu ESP-IDF >=5.5.2 |

Các thời gian trên là trường metadata trong file, không xác minh ngày phát hành hay tác giả. Nhà bán gắn bản merged-binary.bin với trường hợp camera đảo ảnh. Hai bản khác cả phiên bản ứng dụng/SDK, không thể kết luận chỉ thay đổi hướng camera. Chưa tái build để chứng minh source ZIP tạo đúng binary 2.2.4.

SHA-256 và nguồn nằm trong manifest.json. Các bản tải về và bản phân tích được giữ trong `.local/vendor-kit/` (Git bỏ qua). Manifest được quản lý tại `docs/benchmarks/vendor-kit-files.json`.

## Kiểm tra cấu trúc

esptool chính thức đã đọc bootloader và ứng dụng của cả hai bản: chip ESP32-S3, flash 16 MB, DIO 80 MHz, checksum và validation hash hợp lệ. Kiểm tra này giúp phát hiện lỗi cấu trúc/toàn vẹn, không chứng minh phần mềm an toàn hoặc đúng tác giả.

Đây là ảnh flash gộp bắt đầu bằng bootloader tại offset 0, có bảng phân vùng tại 0x8000, không phải model AI độc lập hoặc app-only binary.

| Phân vùng | Offset | Kích thước |
|---|---:|---:|
| nvs | 0x9000 | 0x4000 |
| otadata | 0xD000 | 0x2000 |
| phy_init | 0xF000 | 0x1000 |
| ota_0 | 0x20000 | 0x3F0000 |
| ota_1 | 0x410000 | 0x3F0000 |
| assets | 0x800000 | 0x800000 |

Bảng phân vùng và phần assets có trong hai file giống hệt từng byte. Vùng NVS có trong hai file đều toàn 0xFF: việc nạp cả ảnh sẽ ghi đè vùng cấu hình này. File gộp dài khoảng 9,16 MiB, ngắn hơn toàn bộ 16 MiB flash; phần sau cuối file không thể được coi là đã được thay thế nếu chỉ ghi đúng file này.

Các file *.app.bin trong thư mục phân tích là phần ứng dụng trích từ ota_0 để kiểm tra, có thể chứa padding; không dùng làm hướng dẫn nạp.

## Chức năng thực tế đọc được từ source ZIP

Ứng dụng là Xiaozhi AI: thu âm, trao đổi qua mạng, phát tiếng và hiển thị. README ghi mặc định dùng server xiaozhi.me. main/Kconfig.projbuild khai báo URL OTA mặc định https://api.tenclass.net/xiaozhi/ota/.

Camera được đăng ký thành công cụ MCP self.camera.take_photo. Lệnh gọi Capture(), rồi Explain(question); hàm Explain mã hóa JPEG và POST multipart/form-data gồm câu hỏi + camera.jpg tới explain_url_ được cấu hình từ giao thức. Đây là luồng gửi ảnh tới dịch vụ xử lý, không phải pipeline nhận diện danh tính khuôn mặt tại thiết bị.

Không tìm thấy pipeline MFN/HumanFace/nhận diện khuôn mặt cục bộ trong đường mã board này và các file ứng dụng đã kiểm tra. Có phụ thuộc ESP-SR cho tính năng giọng nói; không được nhầm với ESP-WHO/ESP-DL face recognition. Đây là kết luận từ phân tích source cung cấp, không phải kiểm chứng mọi hành vi của hai binary đóng gói.

## Board config phù hợp kit

Source: `.local/vendor-kit/source/xiaozhi-esp32-2.2.4/main/boards/bread-compact-wifi-s3cam/config.h`.

- Mic: WS 1, SCK 2, DIN 42; thu 16 kHz.
- Loa: DOUT 39, BCLK 40, LRCK 41; phát 24 kHz.
- LCD: BL 38, MOSI 20, CLK 19, DC 47, RST 21, CS 45.
- Camera: D0..D7 = 11,9,8,10,12,18,17,16; XCLK 15, PCLK 13, VSYNC 6, HREF 7, SIOC 5, SIOD 4; PWDN/RESET không dùng.
- BOOT GPIO0; LED GPIO48.
- GPIO14 được định nghĩa LAMP_GPIO cho ví dụ lamp; chưa coi là chân tự do của toàn phần cứng chỉ dựa vào macro.

InitializeCamera() cấu hình RGB565, VGA, 1 frame buffer trong PSRAM, XCLK 20 MHz, SetHMirror(false). Source chứa cấu hình LCD ST7789 240x240 và nhiều kích thước khác; chưa trích được cấu hình build thực của binary để xác nhận mọi tùy chọn.

README board còn ghi OV2640 trong khi nhà bán đặt tên firmware OV3660; comment README chưa đủ để bác bỏ hỗ trợ OV3660 trong driver. Cần đọc sensor ID trên bo khi kiểm thử thực tế.

## Ý nghĩa cho đồ án

Tận dụng pinout và mã khởi tạo camera/LCD/I2S từ board config. Model nhận diện cục bộ vẫn dùng Espressif MFN/MSR/MNP với firmware riêng. Các binary của nhà bán có ích cho kiểm tra chức năng nguyên bản của kit nhưng không phải bài benchmark nhận diện khuôn mặt. Chưa flash; khi chuyển vào đồ án, firmware và source nhà bán nằm trong `.local/vendor-kit/` bị Git bỏ qua; dữ liệu untracked hiện có được giữ nguyên.
