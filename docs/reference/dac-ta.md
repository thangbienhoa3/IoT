# Đặc tả dự án

Trạng thái: đặc tả dự kiến để triển khai và kiểm thử; các thông số chưa được quyết định không phải là tính năng đã có.

## Yêu cầu chức năng

| Mã | Yêu cầu |
| --- | --- |
| FR-01 | Quản trị viên chọn người dùng và yêu cầu thiết bị đăng ký khuôn mặt; thiết bị lưu mẫu gắn với mã người dùng. |
| FR-02 | Thiết bị phát hiện, chuẩn hóa và so khớp khuôn mặt với mẫu đã lưu; trả về người đã đăng ký hoặc người lạ theo ngưỡng. |
| FR-03 | Thiết bị kiểm tra quyền truy cập trước khi điều khiển khóa. |
| FR-04 | Hỗ trợ chế độ khuôn mặt hoặc PIN và chế độ khuôn mặt và PIN theo cấu hình. |
| FR-05 | Thiết bị điều khiển khóa và theo dõi cảm biến cửa. |
| FR-06 | Server quản lý người dùng, gửi yêu cầu đăng ký/xóa và cập nhật quyền tới thiết bị. |
| FR-07 | Thiết bị gửi sự kiện qua MQTT; backend lưu lịch sử và dashboard hiển thị lịch sử. |
| FR-08 | Khi mất kết nối, thiết bị tiếp tục xác thực theo dữ liệu cục bộ; lưu tạm sự kiện và gửi lại khi kết nối phục hồi. |

Luồng nhận diện và cách kết hợp PIN được mô tả tại [Nhận diện và kiểm soát truy cập](../explanation/nhan-dien-va-truy-cap.md). Việc đồng bộ khi ngoại tuyến cần được thiết kế và kiểm thử; MQTT không tự cung cấp hàng đợi trên thiết bị.

## Dữ liệu và giao tiếp

Schema 5 bảng, phân quyền và hợp đồng đồng bộ được mô tả tại [Database MariaDB](database.md). Schema đã có trong repository; luồng backend, MQTT và firmware vẫn cần triển khai.

- **Người dùng:** mã định danh, quyền truy cập và thông tin quản lý cần thiết. Quy tắc cấp, thu hồi và đồng bộ quyền cần được xác định.
- **Mẫu khuôn mặt:** vector đặc trưng liên kết với người dùng; có thể lưu nhiều mẫu hoặc tổng hợp tùy thuật toán. Đây là dữ liệu sinh trắc học cần bảo vệ.
- **Sự kiện truy cập:** tối thiểu gồm người dùng nếu xác định được, phương thức và kết quả. Thời gian, mã sự kiện và trạng thái đồng bộ cần được thiết kế để phục vụ lịch sử và gửi lại.
- **Lệnh quản trị:** đăng ký/xóa mẫu và cập nhật quyền. Định dạng, xác nhận thực hiện và cách xử lý lỗi chưa được chốt.

Ví dụ thông điệp sự kiện chỉ nhằm minh họa, chưa phải hợp đồng giao tiếp hoàn chỉnh:

```json
{
  "user_id": "u01",
  "method": "face",
  "result": "granted"
}
```

## Yêu cầu vận hành và bảo vệ

- Không gửi ảnh lên server trong luồng mở cửa thông thường; giới hạn quyền truy cập dữ liệu sinh trắc học.
- Dùng tài khoản MQTT riêng với quyền phù hợp; bảo vệ kết nối bằng TLS khi phù hợp. Không đưa broker hoặc dashboard trực tiếp ra Internet khi chưa có cơ chế bảo vệ.
- Bảo vệ PIN và mẫu sinh trắc học khi lưu trữ và truyền tải; thiết kế cụ thể cần được xác định trước khi triển khai.
- Kiểm thử nhận diện và chọn ngưỡng trong điều kiện thực tế. Điểm tương đồng không phải xác suất nhận diện đúng.
- Kiểm thử mất mạng, khôi phục kết nối, gửi lại sự kiện và cập nhật quyền; xác định chính sách xử lý khi dữ liệu cục bộ đã cũ hoặc hàng đợi đầy.

## Các quyết định cần làm rõ

Mô hình và thư viện nhận diện; bo mạch, camera và bộ nhớ; ngưỡng so khớp và tiêu chí chất lượng; số người/mẫu; phương thức nhập PIN; thời hạn nhập PIN; chính sách quyền ngoại tuyến và thu hồi; loại khóa, mạch điều khiển, cảm biến và hành vi khi mất điện; cơ chế chống giả mạo; bảo mật, định dạng thông điệp, thời gian lưu và khả năng lưu sự kiện ngoại tuyến. Các thông số này cần được xác nhận trước khi triển khai và đánh giá.
