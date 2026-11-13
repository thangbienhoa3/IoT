# Hệ thống kiểm soát cửa bằng nhận diện khuôn mặt

Đồ án xây dựng hệ thống kiểm soát cửa sử dụng ESP32-S3 và camera để nhận diện khuôn mặt tại thiết bị, kiểm tra quyền truy cập và điều khiển khóa. Thiết bị kết nối Wi-Fi, gửi sự kiện qua MQTT đến backend để lưu lịch sử và hiển thị trên dashboard.

Repository đã có schema PostgreSQL, script phân quyền và kiểm thử SQL; backend và firmware điều khiển cửa chưa được triển khai.

Đã có bản demo độc lập [Kit Console](tools/kit-console/README.md): portal Wi-Fi trên kit, server/web quản lý dùng PostgreSQL với schema `door`, ID kit trực tiếp và bảng `device_commands` cho lệnh kiểm thử LCD. Đã [chạy PostgreSQL local với kit thật](docs/tests/kit-console-postgresql-local-2026-11-13.md). [Firmware](firmware/kit-console/README.md) đã có [kiểm thử trên máy](docs/tests/kit-console.md), sao lưu toàn flash, nạp app và [kiểm thử trên bo](docs/tests/kit-console-hardware-2026-11-12.md); chưa phải firmware điều khiển cửa.

Đã có [harness smoke test model khuôn mặt](firmware/face-smoke/README.md) để build thử cho ESP32-S3; đây chưa phải firmware điều khiển cửa. [Báo cáo và manifest](docs/benchmarks/README.md) ghi nhận thử nghiệm, firmware của nhà bán và cách giữ SDK/model/artifact cục bộ ngoài Git.

## Tài liệu

- [Tổng quan và kiến trúc](docs/tong-quan.md): mục tiêu, thành phần và cách triển khai.
- [Database PostgreSQL](docs/database.md): 5 bảng, phân quyền, migration và hợp đồng đồng bộ.
- [Đặc tả dự án](docs/dac-ta.md): yêu cầu chức năng, dữ liệu, bảo mật và các quyết định cần làm rõ.
- [Nhận diện và kiểm soát truy cập](docs/nhan-dien-va-truy-cap.md): đăng ký, nhận diện và kết hợp mã PIN.
- [Kết nối và vận hành](docs/ket-noi-va-van-hanh.md): Wi-Fi, MQTT, hoạt động ngoại tuyến và kịch bản demo.

Nên đọc theo thứ tự trên để nắm kiến trúc trước khi đi vào các luồng chi tiết.
