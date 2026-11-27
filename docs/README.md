# Tài liệu đồ án

Điểm bắt đầu cho tài liệu thiết kế, hướng dẫn và bằng chứng kiểm thử. Nội dung viết bằng tiếng Việt; tên thư mục dùng chữ thường, tên file dùng kebab-case không dấu để dễ dùng trong URL và công cụ dòng lệnh.

## Đọc theo nhu cầu

| Nhu cầu | Điểm bắt đầu |
| --- | --- |
| Hiểu mục tiêu, kiến trúc | [Tổng quan](explanation/tong-quan.md), [nhận diện và truy cập](explanation/nhan-dien-va-truy-cap.md), [kết nối và vận hành](explanation/ket-noi-va-van-hanh.md) |
| Tra yêu cầu và hợp đồng hiện hành | [Đặc tả dự án](reference/dac-ta.md), [database MariaDB](reference/database.md), [giao thức MQTT v1](reference/kit-console-mqtt-protocol.md) |
| Chạy, build và kiểm thử | [Hướng dẫn theo tác vụ](how-to/README.md), [hướng dẫn build ESP-IDF](how-to/build-va-ci.md) |
| Triển khai MQTT, cloud và nhận diện khuôn mặt | [Kế hoạch chính](plans/ke-hoach-mqtt-cloud-va-nhan-dien.md): kiến trúc, topic/ACK, phân công và cổng nghiệm thu |
| Theo dõi tuần 1 MQTT và LCD | [Kế hoạch 7 ngày](plans/ke-hoach-mqtt-cloud-7-ngay.md): D1 → D7 và ma trận nghiệm thu |
| Tra nhật ký tiến độ và pinout LCD/loa | [Sổ tiến độ](plans/ke-hoach-ket-noi-server-rieng.md) |
| Xem bằng chứng kiểm thử và benchmark | [Báo cáo kiểm thử](tests/README.md), [nghiên cứu và benchmark](benchmarks/README.md) |

## Quy ước tổ chức

- **Tài liệu hiện hành:** cập nhật cùng thay đổi mã; ghi rõ phần dự kiến và phần đã nghiệm thu trên phần cứng thật.
- **Kế hoạch (`plans/`):** giữ tiến độ/quyết định có ngày và liên kết bằng chứng; không coi đề xuất hay host test là nghiệm thu phần cứng.
- **Báo cáo (`tests/`):** ghi ngày, phiên bản/hash, môi trường, lệnh tái hiện, kết quả thực đo và phần chưa thử.
- **Quy tắc Git:** Markdown, JSON manifest đã rà soát đưa vào Git; log thô, database thật/test, backup flash/NVS, binary `.bin/.elf`, SDK/toolchain, mật khẩu/credential và dữ liệu sinh trắc học thật giữ ngoài Git trong `.local/` với quyền bảo vệ.
