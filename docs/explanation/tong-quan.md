# Tổng quan và kiến trúc

[Kế hoạch triển khai chính](../plans/ke-hoach-mqtt-cloud-va-nhan-dien.md) ngày 16/11/2026 chọn Web/HTTPS → Backend → MQTT Broker → ESP32, với nhận diện cục bộ. Phân biệt thiết kế đích bên dưới với bản demo Kit Console hiện đang dùng WebSocket LAN.

## Mục tiêu

Xây dựng hệ thống cửa thông minh có khả năng nhận diện người đã đăng ký, kiểm tra quyền truy cập, điều khiển khóa và lưu lịch sử. Việc nhận diện và quyết định truy cập dự kiến chạy cục bộ trên ESP32-S3 để không phụ thuộc vào server trong mỗi lần mở cửa.

## Thành phần

| Thành phần | Vai trò dự kiến |
| --- | --- |
| ESP32-S3 và camera | Thu ảnh, nhận diện khuôn mặt, kiểm tra quyền và PIN, điều khiển khóa, đọc cảm biến cửa. |
| Router Wi-Fi | Kết nối thiết bị và server trong mạng nội bộ. |
| MQTT broker | Chuyển thông điệp giữa thiết bị và backend. |
| Backend và database | Quản lý người dùng, yêu cầu và quyền; nhận, lưu sự kiện. |
| Dashboard | Cho quản trị viên quản lý và xem lịch sử qua trình duyệt. |

```mermaid
flowchart LR
    Camera[Camera] --> ESP[ESP32-S3]
    ESP -->|Điều khiển| Lock[Khóa]
    Sensor[Cảm biến cửa] --> ESP
    ESP <-->|Wi-Fi và MQTT| Broker[MQTT broker]
    Broker <--> Backend[Backend]
    Backend <--> DB[(Database)]
    Dashboard[Dashboard] <-->|HTTP| Backend
```

Khi demo, broker, backend và database có thể chạy trên laptop cùng mạng Wi-Fi với ESP32-S3. Khi triển khai trong nhà, có thể dùng máy tính bật thường xuyên hoặc Raspberry Pi làm server.

## Phạm vi và giới hạn

- Mẫu khuôn mặt được lưu trên thiết bị để so khớp cục bộ; không cần gửi ảnh lên server mỗi lần mở cửa.
- Nhận diện đúng không chứng minh có người thật trước camera. Chống giả mạo bằng ảnh hoặc video là chức năng riêng, chưa được xác định là đã triển khai.
- Khả năng chạy mô hình, số lượng mẫu và hiệu năng cần được kiểm chứng trên cấu hình ESP32-S3, camera và bộ nhớ thực tế.
- Kit Console hiện dùng MariaDB, schema và hướng dẫn tại [Database MariaDB](../reference/database.md). Backend demo dùng Node.js/TypeScript; backend điều khiển cửa, phần cứng khóa và dashboard đầy đủ vẫn cần triển khai.
