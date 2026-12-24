# Kiểm tra kit-01 ngày 16/12/2026

Lượt đầu dùng bản 0.1.2-sec15. Lượt đối chứng sau tối ưu dùng bản secure 0.1.0 trên ota_0. Chủ kit xác nhận dùng LED hoặc chưa nối khóa thật. Phiên này dùng UART, truy vấn chỉ đọc trên MariaDB và quan sát của chủ kit. Mọi giờ trong biên bản là giờ Việt Nam. Trong lượt đầu, nhóm không nạp lại firmware, thêm hoặc xóa mẫu, thay đổi quyền hay cấu hình tự mở.

## Kết quả chức năng

| Hạng mục | Quan sát | Phạm vi kết luận |
| --- | --- | --- |
| Loa | Chủ kit xác nhận nghe chuông rõ khi mở thành công. UART không báo lỗi khởi tạo loa. | Đạt cho chuông mở thành công. Chưa thử âm báo đăng ký thất bại. |
| Năm góc | Máy chủ ghi nhận kho healthy, epoch 8, generation 2. Hai ID, mỗi ID có năm mẫu đang hoạt động với đủ nhãn front, left, right, up, down. Hai lệnh multi_5 ngày 14 và 15/12 đều completed ở epoch này. | Đã xác nhận kết quả đăng ký trước đó qua dữ liệu quản lý. Không đo lại thao tác chụp từng góc. |
| Ba khung | Trong lần thu thứ hai, UART ghi ba kết quả không khớp tại 25.303, 25.833 và 26.363 ms tính từ lúc khởi động. Máy chủ ghi face.unknown lúc 14:53:47, không có lệnh cửa tương ứng. Ngõ ra vẫn khóa lúc 31.593 ms. | Phù hợp với điều kiện ba khung. UART không ghi thời điểm đưa từng sự kiện vào hàng đợi. Chủ kit thử bằng cách nghiêng mặt, chưa có người chưa đăng ký thử độc lập. |
| Tự mở | Lúc 14:50:28, máy chủ nhận face.recognized, tạo lệnh face_auto và nhận triggered. UART ghi door_triggers tăng từ 0 lên 1. Lệnh khóa thủ công lúc 14:51:53 hoàn tất. | Đạt với người có quyền trên ngõ ra thử. Chưa kiểm tra quyền bị thu hồi hoặc chốt cơ khí. |

Trong lần thu đầu, sau khi khóa lúc 14:51:53, hệ thống nhận diện lại và mở lúc 14:51:57. Khi thử cần bước ra khỏi khung hình trước khi khóa và kiểm tra lại trạng thái sau đó. Các khung không khớp khi nghiêng mặt cho thấy một người đã đăng ký vẫn có thể bị báo là người lạ.

Bộ kiểm thử C++ trên máy phát triển (`bash tests/host/run.sh`) đạt, gồm kiểm tra bộ đếm bỏ qua hai khung đầu và đếm lại khi mất dấu. Đây là bằng chứng bổ sung cho quan sát trên bo.

## Bộ nhớ trước khi tối ưu (0.1.2-sec15)

Lần đầu USB ngắt sau 90,66 giây mẫu ổn định. Lần sau đo lại từ đầu trong một log riêng. Script `scripts/verify-kit-memory-uart.py` bỏ qua 30 giây đầu sau mốc `mfn_ready`, rồi yêu cầu ít nhất 600 giây giữa mẫu đầu và cuối.

**Không đạt tiêu chí bộ nhớ.** Log thứ hai có 21 mẫu trong 601,41 giây. Bo không khởi động lại trong cửa sổ đo, không có lỗi cấp phát. Có nhận diện khi bắt đầu, sau đó chủ yếu để camera chờ. Chưa đánh giá tải nhận diện liên tục.

| Chỉ số | Giá trị (byte) | Điều kiện (byte) |
| --- | ---: | ---: |
| RAM nội trống thấp nhất | 82.091 | ≥ 81.920 |
| Khối RAM nội trống liên tục lớn nhất, lấy mức thấp nhất | 31.744 | ≥ 51.200 |
| Khối DMA trống liên tục lớn nhất, lấy mức thấp nhất | 31.744 | ≥ 36.864 |
| PSRAM trống thấp nhất | 3.128.092 | ≥ 2.621.440 |
| Chênh lệch PSRAM trống cuối so với đầu | +40 | 0 |
| Stack trống thấp nhất của main, MQTT, Face | 5.968 / 3.028 / 6.372 | ≥ 1.536 mỗi tác vụ |

Hai mẫu đầu có 3.128.092 byte PSRAM trống, 19 mẫu sau đều có 3.128.132 byte. Mức tăng 40 byte khiến phép so sánh tuyệt đối không đạt, chưa có bằng chứng PSRAM giảm dần.

Bản ghi cuối báo locked, door_triggers=1 trong phiên thứ hai. Đã đóng UART. Bằng chứng riêng tư ở `.local/nghiem-thu-bo/2026-12-16/`, dùng `retry/uart.log` cho phép đo đầy đủ.

## Đo lại sau tối ưu (0.1.0 secure, 16/12)

**RAM nội và DMA đạt ngưỡng. Phép kiểm tra UART tổng thể vẫn không đạt** vì PSRAM trống cuối lượt thấp hơn đầu lượt 228 byte. Nhóm giữ nguyên tiêu chí. Hai lượt dùng cùng cách tính, mỗi lượt gồm 21 mẫu sau giai đoạn khởi tạo mô hình.

| Chỉ số | Trước (601,41 giây) | Sau (601,34 giây) | Yêu cầu |
| --- | ---: | ---: | ---: |
| RAM nội trống thấp nhất | 82.091 B | 182.371 B | ≥ 81.920 B |
| Khối RAM nội liên tục lớn nhất, mức thấp nhất | 31.744 B | 88.064 B | ≥ 51.200 B |
| Khối DMA liên tục lớn nhất, mức thấp nhất | 31.744 B | 88.064 B | ≥ 36.864 B |
| PSRAM trống thấp nhất trong các mẫu | 3.128.092 B | 3.069.004 B | ≥ 2.621.440 B |
| PSRAM trống cuối trừ đầu | +40 B | −228 B | 0 B |
| Stack trống thấp nhất của main, MQTT và Face | 5.968 / 3.028 / 6.372 B | 5.740 / 3.024 / 6.352 B | ≥ 1.536 B mỗi tác vụ |
| Số lần cấp phát thất bại | 0 | 0 | 0 |

Bản mới đặt `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=0` và chỉ chạy máy chủ HTTP cùng dịch vụ DNS của portal khi cần. Khối RAM nội liên tục tăng 55 KiB. Hai thay đổi được đo cùng nhau nên chưa tách được đóng góp của từng thay đổi. Chênh lệch hai mẫu PSRAM đầu và cuối chưa đủ để kết luận có rò rỉ.

Đối chiếu bằng `python3 scripts/verify-kit-memory-uart.py .local/logs/2026-12-16-heapdiag/uart-10min-opt-2.log`. Bản secure có kích thước 3.628.016 B, SHA-256 `3891856a35eba4b22543ff4c41d8ffc3644df1ab53c08b157217532b56759c1e`. [Ảnh ngõ ra thử và bảng so sánh](../reports/tong-ket/02-thiet-ke-phan-cung.html#kit-led) minh họa cấu hình thử, không xác nhận chuyển động của chốt.
