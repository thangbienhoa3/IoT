# Hệ thống kiểm soát cửa bằng nhận diện khuôn mặt

Đồ án xây dựng hệ thống kiểm soát cửa sử dụng ESP32-S3 và camera để nhận diện khuôn mặt tại thiết bị, kiểm tra quyền truy cập và điều khiển khóa. Thiết bị kết nối Wi-Fi, gửi sự kiện qua MQTT đến backend để lưu lịch sử và hiển thị trên dashboard.

Repository đã có schema project và web server dùng MariaDB; chỉ duy trì MariaDB, báo cáo SQLite/PostgreSQL cũ được giữ làm lịch sử; backend và firmware điều khiển cửa chưa được triển khai.

Đã có bản demo độc lập [Kit Console](tools/kit-console/README.md): portal Wi-Fi trên kit, server/web quản lý dùng MariaDB, ID kit trực tiếp và bảng `device_commands` cho lệnh kiểm thử LCD. Đã có [bằng chứng MariaDB và chuyển dữ liệu local](docs/tests/kit-console-mariadb.md). [Firmware](firmware/kit-console/README.md) đã có [kiểm thử trên máy](docs/tests/kit-console.md), sao lưu toàn flash, nạp app và [kiểm thử trên bo](docs/tests/kit-console-hardware-2026-11-12.md); chưa phải firmware điều khiển cửa.

Đã có [harness smoke test model khuôn mặt](firmware/face-smoke/README.md) để build thử cho ESP32-S3; đây chưa phải firmware điều khiển cửa. [Báo cáo và manifest](docs/benchmarks/README.md) ghi nhận thử nghiệm, firmware của nhà bán và cách giữ SDK/model/artifact cục bộ ngoài Git.

## Tài liệu

[Kế hoạch triển khai chính: MQTT, cloud và nhận diện](docs/plans/ke-hoach-mqtt-cloud-va-nhan-dien.md), chốt ngày 16/11/2026: Web → Backend → MQTT Broker → ESP32. Thay kế hoạch cloud/WSS trực tiếp cũ; đây là thiết kế sắp triển khai, Kit Console hiện vẫn dùng WebSocket LAN.

[Kế hoạch thực hiện 7 ngày: MQTT cloud và LCD](docs/plans/ke-hoach-mqtt-cloud-7-ngay.md): lịch đề xuất 17–23/11/2026, 14 task/26 giờ, broker miễn phí không cần thẻ, dùng domain Mắt Bão cho web/API và tiêu chí nghiệm thu board thật. Đây là kế hoạch tuần 1, chưa phải các tính năng đã triển khai.

[Build CMake/Ninja và CI](docs/how-to/build-va-ci.md), [kế hoạch CI/CD](docs/plans/ke-hoach-cmake-ninja-ci-cd.md): môi trường ESP-IDF 5.4.3, kiểm tra phần mềm và artifact; CD/phát hành là đề xuất, chưa tự nạp firmware.

[Mục lục và quy ước tài liệu](docs/README.md) phân nhóm tài liệu hiện hành, hướng dẫn, bằng chứng và lịch sử; quy định nội dung đưa vào Git.

- [Tổng quan và kiến trúc](docs/explanation/tong-quan.md): mục tiêu, thành phần và cách triển khai.
- [Database MariaDB](docs/reference/database.md): bảng project, phân quyền, migration và hợp đồng đồng bộ.
- [Đặc tả dự án](docs/reference/dac-ta.md): yêu cầu chức năng, dữ liệu, bảo mật và các quyết định cần làm rõ.
- [Nhận diện và kiểm soát truy cập](docs/explanation/nhan-dien-va-truy-cap.md): đăng ký, nhận diện và kết hợp mã PIN.
- [Kết nối và vận hành](docs/explanation/ket-noi-va-van-hanh.md): Wi-Fi, MQTT, hoạt động ngoại tuyến và kịch bản demo.

Nên đọc theo thứ tự trên để nắm kiến trúc trước khi đi vào các luồng chi tiết.
