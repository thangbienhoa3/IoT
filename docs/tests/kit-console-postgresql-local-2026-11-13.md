# Web server PostgreSQL local và kit thật — 13/11/2026

Người dùng kết nối kit, báo LCD giữ “Kit Console / Đang khởi động…” và chọn chạy PostgreSQL trên laptop như demo Wi-Fi trước. Áp dụng `debug`/`testing`, đối chiếu kế hoạch, giữ firmware và pinout.

## Chẩn đoán và triển khai

- Có cổng USB–UART `/dev/cu.usbmodem5C931537861`. Đọc UART 115200 trong 8 giây bằng pyserial, không chủ động phát xung reset/flash: 5.529 byte, có boot marker, không có panic marker; Wi-Fi vào trạng thái run, IP STA 192.168.16.38, lỗi transport tới server cổng 8080.
- Tại thời điểm kiểm tra không có backend listen 8080, PostgreSQL mặc định 5432 không phản hồi. Mã firmware chỉ đổi LCD khi mở portal, nhận welcome hoặc lệnh display; kết nối saved Wi-Fi mà chưa nhận welcome có thể giữ dòng khởi động. Dòng đó không đủ để kết luận firmware treo; phiên này đã xác nhận kit sau đó online và nhận lệnh thành công.
- Người dùng chốt PostgreSQL local. Tạo cụm riêng tại `.local/kit-console/postgresql/data`, Unix socket tại thư mục `socket` 0700, port 55440, không mở TCP database. Trust local chỉ qua socket trong thư mục riêng của tài khoản OS, không phải cấu hình triển khai cho nhiều người dùng/production.
- Database `door_local`, owner `door_owner`, role ứng dụng LOGIN `kit_console_local` thuộc `door_backend`, không có superuser/createdb/createrole. Áp dụng 001→002→grants vào database mới; thu hồi CREATE public. Không sửa instance PostgreSQL dùng chung.
- Source đúng của kit là SQLite phiên phần cứng `hardware-20261112-174545/hardware-console.sqlite`: 1 kit paired, 113 lệnh, 0 lịch sử thiếu device. SQLite mặc định khác không mở được trong kiểm tra; không dùng/ghi đè nguồn đó.
- Tạo logical backup bằng SQLite backup API, integrity_check=ok, tại `.local/kit-console/sqlite-before-postgresql-20261113-180305.sqlite`; SHA-256 `e14db9f04fbf1b1829c6218facf5b699242c5bbd8de2fd0db64cf9837a6f3d84`. Backup và nguồn cũ giữ nguyên trên cùng ổ, không phải bản sao chống hỏng ổ.
- Import từ backup vào hai bảng project trống bằng tài khoản quản trị local; kết quả 1 thiết bị, 113 lệnh. Không in token/hash hoặc mật khẩu Wi-Fi. Server dùng tài khoản ứng dụng hạn chế, listen HTTP/WS 8080.

## Kết quả trên kit thật

Kit `kit-f85b1b929050` tự trở lại online, paired=1, IP 192.168.16.38, không cần nhập Wi-Fi/mã mới. Server mới gửi request `pg-local-4099ce5aeb1e422fab6fa18d7b6fe869` với hai dòng:

```text
PostgreSQL local
Kết nối thành công
```

API quan sát trạng thái `display_flushed`; người dùng xác nhận **hai dòng hiển thị đúng trên LCD thật**. Không diễn giải phép thử này thành nhận diện khuôn mặt/điều khiển cửa đã hoạt động. Các test host/SQL trước đó được ghi ở [báo cáo schema project](kit-console-postgresql.md).

## Vận hành tiếp

Đã thêm `scripts/kit-console-local.sh` với các chế độ database/start/import/status. Đã thực thi database (tạo cluster/roles/migration), import backup và start thành công; `bash -n` đạt. Khi backend hiện tại đã dừng, chạy lại bằng:

```sh
bash scripts/kit-console-local.sh start
```

Script khởi động PostgreSQL local nếu cần, kiểm tra phiên bản schema rồi chạy web server; không tự nâng cấp hoặc xóa dữ liệu của cluster đã tồn tại. Truy cập `http://localhost:8080`; chỉ mở một backend trên port này. Server được giữ chạy sau phiên để người dùng tiếp tục dùng web. PostgreSQL chưa cài launch agent tự chạy khi đăng nhập.

Raw UART/summary và evidence API đã lọc nằm trong `.local/kit-console/diagnostic-20261113-180011/` và `.local/kit-console/postgresql/local-connection-evidence.json`, ngoài Git. Không nạp firmware, erase NVS hoặc sửa pinout. Chưa thử restart laptop, mất điện, restore backup, tải dài hạn; các giới hạn HTTP/WS LAN và portal vẫn còn. LCD báo khởi động khi server vắng mặt là giới hạn hiển thị hiện hữu, chưa sửa firmware trong phiên này.
