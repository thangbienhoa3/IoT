# Nhận diện và kiểm soát truy cập

**Phát hiện khuôn mặt** tìm sự hiện diện và vị trí khuôn mặt trong ảnh. **Nhận diện khuôn mặt** so sánh đặc trưng để xác định người đã đăng ký hoặc người lạ. Hai bước này khác nhau và đều dự kiến chạy trên ESP32-S3.

## Đăng ký khuôn mặt

1. Quản trị viên chọn người dùng, ví dụ `u01`, và yêu cầu thiết bị thu khuôn mặt.
2. Camera thu một hoặc nhiều ảnh ở các góc và điều kiện ánh sáng khác nhau.
3. Thiết bị phát hiện khuôn mặt, căn chỉnh và chuẩn hóa ảnh theo yêu cầu mô hình.
4. Mô hình trích xuất vector đặc trưng (*embedding*) và thiết bị lưu mẫu liên kết với `u01`.

Vector là dãy số phục vụ so sánh, không phải ảnh khuôn mặt, nhưng vẫn là dữ liệu sinh trắc học. Có thể lưu nhiều mẫu hoặc tổng hợp mẫu tùy thuật toán. Cách xử lý khi không phát hiện mặt, có nhiều mặt hoặc đăng ký thất bại cần được thiết kế khi triển khai.

## Nhận diện tại cửa

1. Camera lấy khung hình và thiết bị phát hiện khuôn mặt.
2. Kiểm tra chất lượng, chẳng hạn ảnh quá mờ, mặt quá nhỏ hoặc góc quá lệch.
3. Căn chỉnh, chuẩn hóa và trích xuất vector đặc trưng.
4. So sánh vector với các mẫu đã lưu và áp dụng ngưỡng của mô hình.
5. Nếu mẫu tốt nhất đạt ngưỡng, xác định người tương ứng; nếu không, trả về người lạ.
6. Kiểm tra quyền và chế độ xác thực, sau đó cho phép hoặc từ chối mở khóa.

Ví dụ, mẫu gần nhất là `u01` vẫn chưa đủ để khẳng định danh tính nếu điểm không đạt ngưỡng. Điểm `0,85` không mặc nhiên có nghĩa là xác suất đúng 85%; ngưỡng cần được thử nghiệm trong điều kiện thực tế.

## Kết hợp PIN

| Chế độ | Quy tắc dự kiến |
| --- | --- |
| Khuôn mặt **hoặc** PIN | Khuôn mặt hợp lệ hoặc PIN hợp lệ có thể xác thực; sau đó kiểm tra quyền trước khi mở. Cách xác định người dùng khi chỉ nhập PIN cần được thiết kế. |
| Khuôn mặt **và** PIN | Sau khi nhận diện người dùng, yêu cầu đúng PIN của người đó trong thời gian cho phép, rồi kiểm tra quyền trước khi mở. |

Sau khi cho phép, thiết bị điều khiển khóa, theo dõi cảm biến cửa và gửi sự kiện. Thời gian chờ PIN, giới hạn thử sai và xử lý hết thời gian chưa được chốt.

Nhận diện khuôn mặt không tự cung cấp khả năng phát hiện người thật. Việc chống giả mạo bằng ảnh hoặc video cần một cơ chế riêng và phải được kiểm thử riêng.
