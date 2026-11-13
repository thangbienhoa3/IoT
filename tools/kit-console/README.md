# Kit Console — server và web quản lý

Bản demo LAN cho kit ESP32-S3, độc lập dịch vụ XiaoZhi. Server dùng **PostgreSQL 16+** qua `pg`; Node.js >=22.13, TypeScript strict, React/Vite. Server dùng trực tiếp schema `door` của đồ án: `devices` dùng ID kit, mọi lệnh lưu trong `device_commands`; không có schema/bảng riêng cho thử Wi-Fi hoặc LCD. ESP32 vẫn lưu Wi-Fi/token trong NVS; mật khẩu Wi-Fi không gửi vào PostgreSQL.

## Chạy local trên laptop hiện tại

Đã thiết lập PostgreSQL riêng cho demo tại `.local/kit-console/postgresql/`, database `door_local`, schema project `door`; đã chuyển ghép nối kit và kiểm tra LCD thật. Mở `http://localhost:8080` khi backend đang chạy. Sau khi backend đã dừng, từ gốc repository chạy:

```sh
bash scripts/kit-console-local.sh start
```

Script dùng PostgreSQL có sẵn qua `pg_config`, khởi động cụm local nếu cần và chạy server. Lần đầu tạo cluster/database/roles và áp dụng 001→002→grants vào database mới; cluster đã có thì chỉ kiểm tra phiên bản, không tự migration. `database` chỉ khởi động PostgreSQL; `status` kiểm tra tiến trình PostgreSQL. `import <nguồn.sqlite>` dùng tài khoản quản trị local để nhập từ nguồn read-only, chỉ dùng với đích trống sau backup; không chạy lại import trên database đang dùng.

PostgreSQL chỉ mở Unix socket trong thư mục 0700, port 55440, không TCP. Local trust dựa trên quyền truy cập thư mục của tài khoản OS, không dùng cho nhiều người dùng hoặc production. Tài khoản server `kit_console_local` thuộc `door_backend`, không có superuser/createdb/createrole. Script đặt biến PG* trong tiến trình, không cần nhập password database trên kit; không đưa Wi-Fi/token thật vào Git. Các bước PostgreSQL cấu hình riêng bên dưới dành cho môi trường khác. [Bằng chứng kit thật và dữ liệu đã chuyển](../../docs/tests/kit-console-postgresql-local-2026-11-13.md).

## Cài đặt PostgreSQL

Thông tin kết nối và mật khẩu phải cấu hình bên ngoài repository. Quản trị viên chuẩn bị database đích, tài khoản migrator và tài khoản backend LOGIN riêng. Không dùng tài khoản superuser/owner để chạy ứng dụng. Không tự áp dụng vào production hoặc database chứa dữ liệu chưa đối chiếu.

Các lệnh dưới dùng tên service **minh họa**, cần cấu hình bên ngoài repository trước. Từ gốc repository:

```sh
psql 'service=door_admin' -X -v ON_ERROR_STOP=1 -f database/bootstrap_roles.sql
psql 'service=door_migrator' -X -v ON_ERROR_STOP=1 -c 'SET ROLE door_owner' -f database/migrations/001_initial.sql
psql 'service=door_migrator' -X -v ON_ERROR_STOP=1 -c 'SET ROLE door_owner' -f database/migrations/002_server_devices.sql
psql 'service=door_migrator' -X -v ON_ERROR_STOP=1 -c 'SET ROLE door_owner' -f database/grants.sql
```

Bootstrap chạy một lần mỗi instance, tạo `door_owner`, `door_backend`, `door_reader` NOLOGIN. Migrator phải được phép `SET ROLE door_owner`; owner cần CREATE trên database. Cấp membership `door_backend` cho tài khoản ứng dụng, không cấp owner/superuser/CREATEROLE hoặc quyền CREATE. `door_reader` chỉ đọc cột thiết bị công khai, không đọc hash token/mã. Quản trị viên kiểm tra quyền `public` và CONNECT của database dùng chung.

**Database mới:** áp dụng 001 → 002 → grants. **Database đã có 001:** dừng writer, sao lưu/kiểm tra backup, chỉ chạy 002 → grants, không chạy lại 001. Migration 002 đổi `devices.id` và ba khóa ngoại UUID sang text; giữ nguyên chuỗi ID cũ, quyền/sự kiện/lệnh. Thiết bị mới bắt buộc có ID do kit gửi, không phát sinh UUID cho device. ID không phải chứng cứ xác thực. UUID của user, sự kiện và lệnh nghiệp vụ giữ nguyên.

002 thay các CHECK của lệnh để hỗ trợ `display_text`, bổ sung trường ghép nối trên `devices`, `request_id` và payload tối đa 128 byte trên `device_commands`, tạo bảng phiên bản `door.schema_migrations`. Khóa ngoại được tái tạo trong cùng transaction; không DROP bảng/cột, DELETE/TRUNCATE dữ liệu hoặc đổi ID cũ. ALTER TYPE có thể khóa/ghi lại bảng; đặt lock timeout 5 giây, cần cửa sổ bảo trì. Migration chạy một lần; lỗi rollback toàn bộ. `grants.sql` hiện yêu cầu cả 001+002, có thể áp dụng lại. Server chỉ kiểm tra phiên bản, không chạy DDL. [Chi tiết schema](../../docs/database.md).

## Chạy server

Cấu hình `KIT_DATABASE_URL` hoặc các biến chuẩn `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` bên ngoài repository, ưu tiên secret manager hoặc cấu hình môi trường cục bộ. Không đưa giá trị thật vào lệnh lưu trong tài liệu hay Git. Driver Node `pg` không tự đọc service `psql`; cấu hình môi trường phải trỏ đúng database/tài khoản tương ứng. Không tự tải `.env`. Với PostgreSQL từ xa, cấu hình TLS và xác minh chứng chỉ theo môi trường; không tắt kiểm tra chứng chỉ.

```sh
npm ci --prefix tools/kit-console
npm run build --prefix tools/kit-console
npm start --prefix tools/kit-console
```

Mở `http://localhost:8080` trên laptop. Kit cấu hình `http://<IP-LAN-laptop>:8080`; router không được bật client isolation. Server listen `0.0.0.0`, có thể đổi `KIT_HOST`, `KIT_PORT`. Trang/API quản trị chỉ nhận yêu cầu loopback với Host hợp lệ, Origin cùng origin và token phiên trong RAM; kit dùng bearer token riêng. HTTP/WS giữa kit và server chỉ dành cho LAN thử nghiệm, chưa mã hóa; không mở port Internet.

Bảng `door.devices` lưu hồ sơ thiết bị và hash token/mã ghép nối. Thu hồi ghép nối đặt token NULL và paired=0, đóng WS, giữ hồ sơ/quyền/lịch sử; đăng ký lại dùng cùng ID, không tự bật thiết bị disabled. Bảng `door.device_commands` dùng chung cho các lệnh nghiệp vụ và `display_text` kiểm thử. UI polling 1,5 giây, kit dùng WebSocket. Một server sở hữu database qua session advisory lock; server thứ hai bị từ chối trước khi khôi phục trạng thái lệnh. Không dùng transaction-pooling proxy cho kết nối giữ lock này. Các thao tác HTTP, frame WS và timer được xử lý tuần tự qua truy vấn bất đồng bộ để giữ thứ tự và chống gửi trùng.

Khởi động lại chỉ đánh dấu lệnh `display_text` đang `sent/received` thành `failed` với error `INTERRUPTED`, không tự gửi lại hoặc sửa lệnh nhận diện. API vẫn hiển thị `interrupted`. ACK `display_flushed` được lưu là `acknowledged` kèm `acknowledged_at`; timeout lưu `expired`. Lỗi lưu trữ trả HTTP 503 đã lọc thông tin; không gửi lệnh mới nếu chưa lưu được. Mất kết nối PostgreSQL trên client hiện cần khởi động lại server sau khi database phục hồi; chưa có tự tái kết nối. Backend không có quyền DELETE/TRUNCATE, không tự dọn lịch sử. API demo chỉ trả 100 lệnh `display_text` gần nhất. Chưa có worker gửi lệnh nhận diện; các lệnh đó không được phát qua adapter LCD. Token chỉ lưu hash ở server.

## Chuyển dữ liệu SQLite cũ

Dừng đúng server SQLite nguồn trước khi nhập, kể cả runner riêng của phiên phần cứng. Sao lưu SQLite bằng công cụ backup phù hợp (chú ý WAL); giữ bản sao an toàn ngoài repository. Chọn đúng nguồn: mặc định cũ `.local/kit-console/console.sqlite`; phiên bo ngày 12/11 dùng `.local/kit-console/hardware-20261112-174545/hardware-console.sqlite` riêng. Không gộp hoặc ghi đè hai nguồn.

Sau khi áp dụng 001+002/grants, dùng **tài khoản nhập dữ liệu được phép làm owner** cấu hình riêng qua `KIT_IMPORT_DATABASE_URL` (hoặc cấu hình PG* dành cho migrator). Không cấp thêm quyền cho tài khoản server. Importer hiện yêu cầu hai bảng `door.devices` và `door.device_commands` trống; nếu database project có dữ liệu, cần đối soát và kế hoạch gộp riêng, không xóa dữ liệu để làm trống. Ví dụ:

```sh
npm run import:sqlite --prefix tools/kit-console -- /duong/dan/nguon.sqlite
```

Importer mở nguồn read-only với snapshot; nhận cấu hình import riêng (ưu tiên `KIT_IMPORT_DATABASE_URL`, sau đó `KIT_DATABASE_URL` hoặc PG*), giữ lock độc quyền ứng dụng/bảng và nhập tất cả trong transaction. Giữ nguyên ID, trạng thái ghép nối, hash token/mã, mốc thời gian và nội dung lịch sử; `sent/received` chuyển thành `failed/INTERRUPTED` trong bảng chung (API là `interrupted`); UUID lệnh mới được tạo, request ID cũ giữ trong `request_id`. SQLite không có TTL/sent_at/acknowledged_at nên các trường này được tái dựng cho lịch sử: thời hạn 5 giây, sent_at và acknowledged_at (nếu đã flush) lấy thời điểm tạo; không coi đó là số đo thời gian ACK thật. Lịch sử có device ID không còn tồn tại làm import rollback vì khóa ngoại; cần đối soát nguồn, không tự bỏ dòng. Nguồn được giữ nguyên. Đích có dữ liệu hoặc server đang giữ lock sẽ bị từ chối; dữ liệu không hợp lệ làm rollback toàn bộ. Không in token, hash hay chuỗi kết nối. `node:sqlite` chỉ còn dùng trong importer/test, có thể phát cảnh báo experimental.

Đối chiếu số dòng trả về, khởi động server mới với cùng địa chỉ LAN/port, kiểm tra kit reconnect bằng token cũ và gửi một lệnh LCD. Kit chưa ghép nối có thể cần mã mới do mã cũ hết hạn. Không chạy hai backend trên cùng port. Không cần đổi firmware hoặc xóa NVS. Nếu cần quay lại SQLite, dừng server mới và chạy phiên bản cũ với nguồn đã giữ; các thay đổi phát sinh trong PostgreSQL sau chuyển đổi không tự đồng bộ về SQLite.

## Chạy không cần bo và kiểm tra

Mở terminal thứ hai, chạy `npm run simulate --prefix tools/kit-console`. Simulator tạo ID `sim-...`, in mã ghép nối tạm, giữ token trong RAM. `SIMULATOR-0.1` và `simulated:true` xác định giả lập; ACK không chứng minh LCD thật.

```sh
npm run build --prefix tools/kit-console
bash scripts/test-kit-postgresql.sh
bash scripts/kit-console.sh test-core
```

Script PostgreSQL cần bộ công cụ `pg_config/initdb/pg_ctl/psql`. Script tạo cụm riêng trong thư mục tạm 0700, chỉ Unix socket, không TCP; trust local chỉ trong thư mục test, không phải cấu hình triển khai. Mỗi ca dùng database mới và dữ liệu giả, role `door_backend` hạn chế; importer dùng `door_owner`; script chạy cả SQL test của project rồi test server; cụm được dừng sau test, log/data được giữ để điều tra. Không dùng database đang chạy. `npm test` trực tiếp cần biến môi trường cụm test do script cung cấp và sẽ thất bại rõ ràng nếu thiếu; không skip im lặng.

[Báo cáo PostgreSQL](../../docs/tests/kit-console-postgresql.md), [bằng chứng SQLite trước chuyển đổi](../../docs/tests/kit-console.md), [giao thức](../../docs/kit-console-protocol.md).
