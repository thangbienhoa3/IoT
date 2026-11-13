# Kit Console — server và web quản lý MariaDB

Server dùng MariaDB >=10.6 qua driver `mariadb` 3.5.5, Node.js >=22.13, TypeScript/Fastify, React/Vite. Dùng chung các bảng project `users`, `devices`, `access_permissions`, `access_events`, `device_commands`; ID thiết bị là ID kit trực tiếp, LCD chỉ là loại lệnh kiểm thử trong bảng chung. Firmware/API/WS v1 không đổi, Wi-Fi/token vẫn ở NVS; không đưa mật khẩu Wi-Fi vào backend.

## Chạy local

Từ gốc project, sau khi cài Node/dependency và MariaDB:

```sh
npm ci --prefix tools/kit-console
npm run build --prefix tools/kit-console
bash scripts/kit-console-local.sh start
```

Script dùng bộ MariaDB tại `/opt/homebrew/opt/mariadb@10.6/bin`, có thể chỉ định `MARIADB_BIN` cho đường dẫn khác (cần `../scripts/mariadb-install-db`). Tạo cụm riêng tại `.local/kit-console/mariadb`, chỉ Unix socket, không TCP, thư mục 0700. Tài khoản root/app local không có password và dựa vào quyền thư mục của tài khoản OS; không dùng cách này cho hosting/production. Database `door_local`, app user `kit_console_local` được cấp quyền theo cột, không DELETE/TRUNCATE/DDL.

Lần đầu tạo database mới, chạy migration MariaDB 1 và grants. Lần sau dùng dữ liệu cũ, kiểm tra phiên bản; không tự migration/reset. `database` chỉ chạy MariaDB, `status` kiểm tra server. `start` chạy backend 8080; chỉ mở một backend trên cổng này. Dự án chỉ duy trì MariaDB; công cụ nhập và dữ liệu local SQLite/PostgreSQL cũ đã được gỡ theo xác nhận của người dùng.

Mở `http://localhost:8080` trên laptop. Kit dùng `http://<IPv4-LAN-laptop>:8080`. HTTP/WS LAN chưa mã hóa; quản trị chỉ loopback/Host hợp lệ/token RAM. Mất kết nối database cần restart backend sau phục hồi. Một backend giữ named lock theo database, không chạy nhiều replica.

## Quản lý MariaDB bằng phpMyAdmin local

Đã cài PHP 8.4 và phpMyAdmin 5.2.3 qua Homebrew. Từ gốc repository:

```sh
bash scripts/kit-console-db-admin.sh start
```

Mở [http://127.0.0.1:8081](http://127.0.0.1:8081), đăng nhập tài khoản `root`, để trống mật khẩu, chọn `door_local`. Đây là root của cụm riêng trong `.local/kit-console/mariadb`, có quyền sửa/xóa dữ liệu; không phải tài khoản hosting. Script chỉ nghe loopback, chặn Host lạ và trang setup, kết nối database bằng Unix socket. Không dùng cấu hình này trên hosting hoặc mở cổng ra LAN/Internet.

Script tự bảo đảm MariaDB local đã chạy; không chạy lại migration trên database có sẵn. PHP chạy ở terminal hiện tại, Ctrl+C dừng trang quản trị nhưng giữ MariaDB/backend. Khi đóng tiến trình hoặc restart laptop, chạy lại lệnh trên. Chưa cài tự khởi động khi đăng nhập.

Mã phpMyAdmin được sao chép vào `.local/kit-console/phpmyadmin/public`; config, khóa cookie, session và ảnh kiểm tra đều ngoài Git, quyền thư mục 0700. Tách cấu hình khỏi bản Homebrew dùng chung; có thể chỉ định `KIT_ADMIN_PHP` và `KIT_ADMIN_SOURCE` khi bộ cài nằm ở vị trí khác. Bản sao local không tự cập nhật khi nâng phpMyAdmin Homebrew; cần cập nhật bản sao có chủ đích. Nếu máy chưa có dependency: `brew install php@8.4 phpmyadmin`.

Đã kiểm tra đăng nhập cookie và danh sách 6 bảng trên browser; kiểm tra cú pháp Bash/PHP đạt; HTTP local trả 200, Host lạ và `/setup/` trả 403. Kho cấu hình mở rộng phpMyAdmin chưa được tạo nên một số tiện ích như lưu bookmark quan hệ có thể hiện thông báo; xem bảng, SQL và trang Xuất/Nhập vẫn có sẵn. Chưa thử import/restore hoặc migration lên Mắt Bão trong phiên này; chưa kiểm tra lại phần cứng. Tham khảo [cấu hình chính thức phpMyAdmin](https://docs.phpmyadmin.net/en/latest/config.html).

## Database có sẵn/hosting

MariaDB coi schema và database là một; DirectAdmin tạo tên database có prefix riêng. Mã SQL không hardcode `door.` và dùng database đã cấu hình, không yêu cầu CREATE DATABASE/CREATE ROLE trong migration.

Cấu hình ngoài repository, không gửi mật khẩu vào chat:

| Biến | Ý nghĩa |
| --- | --- |
| `KIT_DATABASE_URL` | URL `mariadb://...` hoặc `mysql://...`, tùy chọn thay cho thông số riêng |
| `KIT_DB_HOST`, `KIT_DB_PORT` | Host/port, mặc định localhost/3306 |
| `KIT_DB_NAME`, `KIT_DB_USER`, `KIT_DB_PASSWORD` | Database/tài khoản/password |
| `KIT_DB_SOCKET` | Unix socket local, nếu dùng |
| `KIT_DB_TLS=1`, `KIT_DB_CA_FILE` | TLS xác minh chứng chỉ; CA riêng nếu cần |
| `KIT_HOST`, `KIT_PORT` | Bind HTTP, mặc định 0.0.0.0:8080 |

URL chỉ nhận tùy chọn `socketPath`; không âm thầm chấp nhận các tùy chọn TLS trong query string. Kết nối TCP tới host ngoài loopback bắt buộc TLS, không tắt xác minh chứng chỉ. Cần test handshake TLS thực tế với nhà cung cấp; không tự đọc `.env`.

Quản trị viên tạo database **trống**, charset utf8mb4 và tài khoản migrator trước. Sau khi đặt cấu hình đích:

```sh
npm run db:migrate --prefix tools/kit-console
```

Hoặc chạy file `database/mariadb/001_initial.sql` bằng phpMyAdmin trong đúng database trống. Script migrate ưu tiên `KIT_MIGRATION_DATABASE_URL`; từ chối database có bất kỳ bảng nào trước DDL. MariaDB DDL có implicit commit: lỗi giữa chừng có thể để lại bảng đã tạo, không có rollback toàn migration. Không chạy lại/xóa bảng tự động; cần đối chiếu bản sao lưu/trạng thái và xử lý có chủ đích. Chỉ ghi version 1 sau khi tạo đủ bảng.

Tài khoản runtime cần SELECT và INSERT/UPDATE theo cột như `src/grant-runtime.ts`; không cấp ALL PRIVILEGES, DELETE/TRUNCATE/DDL. `db:grant-local` dùng tài khoản quản trị có quyền GRANT và biến `KIT_DB_APP_USER`, áp dụng cho account `@localhost`. Với hosting, cần kiểm tra cơ chế cấp quyền có sẵn, không giả định user DirectAdmin được phép GRANT. Helper reader chỉ cho đọc cột công khai của devices, không token_hash/code_hash. Chưa tạo account/database hoặc triển khai trên hosting Mắt Bão; mới kiểm tra local. WSS, đăng nhập quản trị public và firmware hỗ trợ HTTPS/tên miền vẫn cần triển khai.

## Dữ liệu và lịch sử chuyển đổi

Bản hiện tại chỉ hỗ trợ MariaDB. Đã gỡ importer, dependency `pg`, schema và script kiểm thử SQLite/PostgreSQL; không còn lệnh `import:sqlite`, `import:postgresql` hoặc nhánh import trong script local. Dữ liệu MariaDB đang dùng được giữ nguyên, gồm ghép nối kit đã chuyển trước đó; không cần flash hay xóa NVS.

Báo cáo chuyển đổi và bằng chứng cũ vẫn được giữ để tra cứu theo phiên; các lệnh/schema trong báo cáo lịch sử không phải hướng dẫn vận hành hiện tại. Mã PostgreSQL có thể tra cứu tại commit `1e0140a`. Bản sao lưu lịch sử được giữ ngoài Git; không coi việc có backup là đã thử khôi phục.

## Kiểm tra

```sh
npm run build --prefix tools/kit-console
bash scripts/test-kit-mariadb.sh
```

Bộ test tạo MariaDB tạm riêng chỉ Unix socket, mỗi fixture một database mới, dữ liệu giả; dừng server khi xong, giữ log/data để điều tra. Không chạy test trong database hosting/local đang dùng. Firmware không đổi; `bash scripts/kit-console.sh test-core` vẫn là test C++ độc lập.

Simulator: `npm run simulate --prefix tools/kit-console`, mã ghép nối/token tạm trong RAM; ACK giả không chứng minh LCD. [Báo cáo MariaDB](../../docs/tests/kit-console-mariadb.md), [schema](../../docs/reference/database.md), [giao thức](../../docs/reference/kit-console-protocol.md).
