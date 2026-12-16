# Rà soát Kit Console ngày 16/12/2026

Phạm vi gồm giao diện, bộ test với MariaDB tạm, cấu hình tiến trình demo và phụ thuộc. Ảnh chụp dùng API giả. AH01 và AH02 kiểm tra dữ liệu thử trong MariaDB. Các ảnh giao diện không dùng dữ liệu vận hành. Phép thử bo sau đó đối chiếu riêng các sự kiện trong DB và chưa xác nhận chuyển động của khóa thật.

## Bảng lỗi

Chưa ghi nhận lỗi P0 (mở sai cửa, lộ dữ liệu) hay P1 (chặn luồng demo) trong phạm vi đã thử. Điều này chưa đủ để kết luận về toàn hệ thống. Lượt thử trên bo sau đó đã xác nhận chuông mở thành công và ngõ ra tự mở. Hai ID đủ năm góc. Phép thử ba khung chưa có người lạ độc lập.

### Còn mở

| Mức | Phát hiện | Việc cần làm |
| --- | --- | --- |
| P2 | Thay đổi proxy, giới hạn kích thước yêu cầu và kiểm thử header còn trong cây làm việc | Rà riêng khi chuẩn bị phát hành |
| P3 | Dòng dịch giữa các trang khi có sự kiện mới. Truy vấn trang sâu tốn thời gian | Đánh giá phân trang theo mốc thời gian và mã sự kiện sau demo |
| P3 | Chưa xác nhận HSTS và Permissions-Policy ở biên, health công khai, phiên cũ chưa dọn | Kiểm tra phản hồi từ ngoài mạng và chính sách lưu phiên |

### Đã xử lý

| Mức | Phát hiện | Cách xử lý và kiểm tra |
| --- | --- | --- |
| P2 | LibreSSL từ chối tạo chứng chỉ hết hạn | Ưu tiên OpenSSL Homebrew trên Mac. MQTT-02/29 đạt với OpenSSL 3.6.5 |
| P2 | MariaDB Homebrew 10.6 và 10.11 dừng với signal 11 khi chạy song song | Chạy tuần tự từng tệp trên macOS. Chỉ là biện pháp tránh lỗi, chưa xác định nguyên nhân trong MariaDB |
| P3 | Tiêu đề Khuôn mặt bị lặp trên điện thoại | Gỡ tiêu đề phụ, giữ tên vùng cho trình đọc màn hình |
| P3 | Tổng quan chỉ hiện lỗi và tự tải sau 10 giây | Thêm nút Thử lại và thông báo thời gian |
| P3 | Dữ liệu lưu khi kit ngoại tuyến dễ bị hiểu là dữ liệu mới | Thêm cảnh báo trên Tổng quan |
| P3 | Bộ lọc Người trống khi API lỗi | Báo lỗi, tạm khóa ô chọn, cho phép tải lại |
| P3 | Ngày và giờ theo trình duyệt lệch khỏi thống kê UTC+7 | Thống nhất giờ Việt Nam. Chromium đặt tại New York kiểm tra cả ranh giới ngày và nhãn giờ |

## Kiểm thử và cấu hình

- Build TypeScript và Vite đạt. Chromium đạt 12/12. Đã chụp 34 ảnh gồm bốn tab ở hai kích thước 375 và 1440 px, bốn trạng thái có kit và hai ảnh chưa ghép kit. Không ghi nhận tràn ngang. [Chương 03](../reports/tong-ket/03-thiet-ke-chi-tiet.html) dùng bốn ảnh đại diện.
- MariaDB tạm 10.6.28 (script mặc định) và 10.11.20 đều đạt 259/259 khi chạy tuần tự, gồm AH01, AH02 và MQTT-02/29. Hai lượt chạy song song trước đó bị gián đoạn khi tiến trình DB dừng. Không dùng các lượt này để đánh giá từng ca.
- Script tunnel báo backend và HTTPS trả 200, DB sẵn sàng. Tiến trình backend có origin HTTPS đúng tên miền demo và bật tin cậy proxy cục bộ. Không thay cấu hình, không kiểm tra cookie qua tài khoản thật.
- Khi kiểm tra web, máy chưa thấy USB-UART. Sau khi kết nối, nhóm đã [thử trên bo và đo lại RAM](nghiem-thu-kit-2026-12-16.md). [Nhật ký 15/12](../plans/ke-hoach-ket-noi-server-rieng.md) ghi nhận bản secure trên ota_1. Cần kiểm tra lại trạng thái trước mọi lần nạp.

## Rủi ro và biện pháp đã kiểm tra

| Rủi ro | Bằng chứng | Giới hạn |
| --- | --- | --- |
| Tài khoản khác xem lịch sử kit | AH01 và các kiểm thử phân quyền trên DB tạm | Chưa thử với tài khoản vận hành |
| Kết nối MQTT tới máy chủ không tin cậy | MQTT-02/29 thử CA lạ, chứng chỉ hết hạn và lỗi đăng nhập | Broker mô phỏng. Kết quả ACL thật P1–P14 ngày 15/12 là 27/27 |
| Phụ thuộc có cảnh báo | npm audit báo 3 mức vừa, 1 thấp, liên quan glob, help-me, mqtt, minimatch | Không chạy sửa cưỡng bức vì có thể chuyển MQTT từ 4 lên 5 |
| Bản cập nhật đang chờ | Bảy PR Dependabot đang mở, gồm #25–29 và #32–33 | API báo tính năng cảnh báo Dependabot đang tắt. Chưa merge PR |
| Thông tin xác thực trong lịch sử | Đã dò 1.082 đối tượng văn bản trên các ref Git cục bộ bằng mẫu khóa riêng, token phổ biến và chuỗi mật khẩu | Mười đường dẫn khớp mẫu, chín thuộc kiểm thử và một thuộc công cụ MQTT. Chưa xác nhận có bí mật thật. Dò theo mẫu có thể bỏ sót định dạng khác và không bao gồm tệp nhị phân |

Khi mất mạng, giao thức cửa v2 vẫn giữ ngõ ra đang mở. Trước khi thử phần cứng cần có cách quan sát ngõ ra và đưa hệ thống về trạng thái khóa. Không dùng ảnh giao diện hoặc ACK làm bằng chứng cửa đã khóa vật lý.
