# Hệ thống kiểm soát cửa bằng nhận diện khuôn mặt

Đồ án xây dựng hệ thống kiểm soát cửa sử dụng ESP32-S3 và camera để nhận diện khuôn mặt tại thiết bị, kiểm tra quyền truy cập và điều khiển khóa. Thiết bị kết nối Wi-Fi, trao đổi lệnh và sự kiện qua MQTT/TLS với backend MariaDB và Web Console.

Repository hiện có schema MariaDB v5, Web Console đăng nhập/ownership, OTA qua Wi-Fi và nền MQTT/TLS hai chiều đã nghiệm thu trên bo ESP32-S3 thật qua domain HTTPS (`https://iot.vuquangthang.xyz`, Cloudflare Named Tunnel). Phần camera, nhận diện khuôn mặt tích hợp, mã PIN và điều khiển khóa thật thuộc giai đoạn tiếp theo.

- [Kit Console (Backend & Web)](tools/kit-console/README.md): Fastify + React/Vite + MariaDB v5, MQTT/TLS, đăng nhập/CSRF/ownership, OTA qua Wi-Fi và công cụ kiểm thử tự động (`scripts/auto-test.sh`).
- [Firmware Kit Console](firmware/kit-console/README.md): ESP-IDF 5.4.3, Wi-Fi/portal, LCD tiếng Việt, MQTT/TLS, sự kiện `device.test` và OTA có tự kiểm 60 giây.
- [Harness Face AI](firmware/face-ai/README.md) và [benchmark model/kit](docs/benchmarks/README.md): bản build thử model khuôn mặt ESP-DL cho ESP32-S3 (chưa tích hợp vào firmware điều khiển cửa).

Dùng `./iot --help` để xem lệnh build, kiểm thử và quản lý server. Chạy `./iot test host` để kiểm tra firmware trên máy. Tra cấu hình bằng `./iot info face_recognition` hoặc `./iot info kit_console`. Xem [hướng dẫn build và kiểm tra](docs/how-to/build-va-ci.md).

## Tài liệu

- [Kế hoạch triển khai chính: MQTT, cloud và nhận diện](docs/plans/ke-hoach-mqtt-cloud-va-nhan-dien.md): kiến trúc tổng thể `Web → Backend → MQTT Broker → ESP32` và lộ trình sang camera/nhận diện cục bộ.
- [Kế hoạch thực hiện 7 ngày: MQTT cloud và LCD](docs/plans/ke-hoach-mqtt-cloud-7-ngay.md): theo dõi tiến độ tuần 1 (D1 → D7) và ma trận nghiệm thu.
- [Sổ tiến độ và căn cứ pinout](docs/plans/ke-hoach-ket-noi-server-rieng.md): nhật ký các mốc đã làm và pinout LCD/loa bắt buộc giữ.
- [Giao thức MQTT v1](docs/reference/kit-console-mqtt-protocol.md): hợp đồng topic, ACL, lệnh `display.set`, sự kiện `device.test` và OTA.
- [Báo cáo kiểm thử hiện hành](docs/tests/README.md): bằng chứng D1 → D6, nghiệm thu bo thật D5, 4G/5G D6 và OTA `0.2.1` + kiểm thử tự động.
- [Mục lục và quy ước tài liệu](docs/README.md): phân nhóm tài liệu và quy tắc chọn nội dung đưa vào Git.
- [Tổng quan và kiến trúc](docs/explanation/tong-quan.md), [Database MariaDB](docs/reference/database.md), [Đặc tả dự án](docs/reference/dac-ta.md), [Nhận diện và kiểm soát truy cập](docs/explanation/nhan-dien-va-truy-cap.md), [Kết nối và vận hành](docs/explanation/ket-noi-va-van-hanh.md).
