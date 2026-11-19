# Kết nối và vận hành

Kế hoạch triển khai hiện hành: [MQTT, cloud và nhận diện](../plans/ke-hoach-mqtt-cloud-va-nhan-dien.md), thay kế hoạch cloud/WSS trực tiếp ngày 16/11/2026. Các luồng MQTT dưới đây là thiết kế; Kit Console đang chạy vẫn dùng WebSocket LAN. Tên topic hợp đồng mới sẽ theo kế hoạch hiện hành thay cho các ví dụ cũ trong trang này.

## Vai trò các giao thức

| Công nghệ | Vai trò |
| --- | --- |
| Wi-Fi | Kết nối ESP32-S3 vào mạng nội bộ. |
| MQTT | Truyền sự kiện, trạng thái và yêu cầu giữa thiết bị và các thành phần server qua broker. |
| HTTP | Có thể dùng cho API giữa dashboard và backend. |
| Bluetooth/BLE | Lựa chọn bổ sung cho cấu hình Wi-Fi hoặc kết nối gần; nếu gửi dữ liệu tới server thường cần gateway. |

Wi-Fi cung cấp kết nối mạng; MQTT và HTTP là các giao thức có thể chạy trên kết nối đó.

Xem [nghiên cứu kit và kế hoạch Wi-Fi–localhost–LCD ngày 12/11/2026](../archive/ke-hoach-wifi-localhost-2026-11-12.md) cho phương án cấu hình ban đầu qua USB–UART, kiểm tra LAN/Internet riêng và thử gói tin hiển thị trên LCD. Đây là kế hoạch triển khai, chưa phải tính năng đã có.

## Luồng sự kiện minh họa

1. ESP32-S3 nhận diện `u01`, kiểm tra quyền và điều khiển khóa nếu được phép.
2. Thiết bị publish sự kiện tới topic ví dụ `home/door01/events`.
3. Broker chuyển thông điệp cho backend đang subscribe; backend lưu sự kiện vào database.
4. Dashboard truy vấn backend qua HTTP để hiển thị lịch sử.

Tên topic và payload là ví dụ; cần thiết kế hợp đồng giao tiếp, xác nhận và xử lý lỗi trước khi triển khai. MQTTX có thể dùng để quan sát và thử thông điệp; nó không thay thế backend lưu lịch sử.

## Mất mạng và đồng bộ

Thiết bị dự kiến tiếp tục xác thực bằng mẫu và quyền đã lưu cục bộ khi mất Wi-Fi hoặc server. Để không mất lịch sử, firmware cần tự lưu tạm sự kiện và gửi lại sau khi phục hồi; cần thiết kế giới hạn bộ nhớ, xử lý trùng lặp và chính sách khi hàng đợi đầy. MQTT không tự tạo chức năng này trên ESP32-S3. Quyền mới hoặc bị thu hồi chỉ có thể được đồng bộ khi kết nối trở lại, vì vậy cần xác định chính sách đối với dữ liệu cũ.

## Chuẩn bị demo

1. Chạy broker, backend và database trên laptop; mở dashboard trong trình duyệt.
2. Kết nối laptop và ESP32-S3 vào cùng router Wi-Fi; cấu hình địa chỉ broker mà thiết bị truy cập được.
3. Đăng ký người dùng, kiểm tra quyền và thử các chế độ xác thực đã triển khai.
4. Quan sát sự kiện trên MQTTX và xác nhận lịch sử trên dashboard.
5. Thử mất mạng và khôi phục, kiểm tra xác thực cục bộ và gửi lại sự kiện nếu các chức năng này đã được triển khai.

Kiểm tra trước khả năng kết nối giữa laptop và ESP32-S3: mạng của trường có thể chặn các thiết bị liên lạc trực tiếp. Router riêng giúp chủ động hơn. Dùng tài khoản và quyền MQTT phù hợp; không công khai broker hoặc dashboard khi chưa có bảo vệ.

## Demo kết nối server riêng

[Kit Console](../../tools/kit-console/README.md) triển khai phần mềm của [kế hoạch server riêng](../plans/ke-hoach-ket-noi-server-rieng.md): hotspot/portal trên ESP32 và WebSocket tới server laptop, web quản lý ghép nối và gửi chữ LCD. Đây là mốc khác phương án UART ở kế hoạch trước; chưa tích hợp MQTT/backend cửa. Xem [bằng chứng kiểm thử](../tests/kit-console.md) để phân biệt host test/build, simulator và các bước phần cứng chưa thực hiện.
