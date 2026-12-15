# Kiểm thử CLI và OTA ngày 15/12/2026

## Hợp nhất lệnh kiểm thử và vận hành

- Giảm từ 16 xuống 11 script Bash. `./iot server` dùng lại script tunnel, `./iot db` gọi MariaDB local hoặc phpMyAdmin. Xem [bảng lệnh](../how-to/build-va-ci.md).
- `./iot test host` và `./iot test --skip-mariadb` đạt. Giữ cả hai bài OTA và log cho công cụ thu thập bằng chứng. Đã kiểm tra cách chuyển tham số và mã thoát bằng script giả lập.

## Kiểm thử tích hợp, USB và OTA trên kit Nấc 1

- Dùng backend đang chạy và MariaDB 10.6.28 của tunnel. Bộ tích hợp trên máy có cả thay đổi xác thực của PR #41, dùng MariaDB 10.11.20 tạm qua socket riêng, đạt 250/250. Chromium đạt 12/12, 14 mã từ chối khớp. Secure Boot ký thử trên máy đạt, bootloader 28.672/32.768 B, từ chối cả ảnh thiếu chữ ký và ảnh bị sửa. Không bật Secure Boot hoặc Flash Encryption trên bo.
- Xác minh đúng bo, bản app Nấc 1 ban đầu và ota_0 VALID (seq 5). Sao lưu hai ô app và kho mặt mã hóa. Dùng profile secure bật OTA riêng, không đặt digest chuyển NVS. Script app-only có MQTT nạp 0.1.1-sec15 vào ota_0, verify thành công, SHA-256 vùng bảo vệ giống nhau trước và sau nạp USB.
- Backend kích hoạt OTA qua Wi-Fi sang 0.1.2-sec15 (3.640.640 B), verified sau 106,5 giây và completed sau 136,6 giây tính từ phản hồi tạo job. Sau reset, **ota_1 VALID (seq 6)**, MQTT online, OTA ready, camera OK, khóa báo locked. Kho mặt mã hóa 262.144 B khớp từng byte, 5 mẫu, epoch 8, generation 1. Không thử tác động chốt hoặc xác thực bằng mặt thật. Không nạp USB đè ota_0 khi ota_1 đang chạy. Muốn quay lại ota_0 cần OTA chính thức với ảnh secure tương thích.
- `./iot test live` qua HTTPS đạt 18/18, LCD 5/5 flushed, p50 1.312 ms, p95 1.341 ms. Bằng chứng local trong `.local/ota-secure.vCcVTduB/`, log UART sau reset `.local/integration-uart-hketl3t7`. Không đưa log, bản sao hay firmware vào Git.
- Riêng UART-01 báo 0 mẫu bộ nhớ. Log ngắn trước và sau OTA cùng báo WARN với largest_internal và largest_dma 31.744 B, không ghi nhận OOM. Sau OTA min_internal 82.043 B. Cổng riêng `verify-kit-memory-uart.py` không đạt do thiếu mốc mfn_ready. Bước tiếp theo là chỉnh bộ đọc UART của verify-cli và đo tối thiểu 600 giây sau khi mô hình trích xuất embedding lần đầu.
