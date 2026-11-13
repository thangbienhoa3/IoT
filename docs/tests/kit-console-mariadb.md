# Chuyển web server sang MariaDB — 13/11/2026

Theo yêu cầu người dùng: đã commit mốc PostgreSQL `1e0140a` trên `features/kit-console-postgresql`, sau đó tạo nhánh `features/kit-console-mariadb` trước khi sửa. Áp dụng git-workflow/testing. Thay đổi MariaDB chưa commit/push; không triển khai hoặc sửa dữ liệu trên hosting Mắt Bão.

## Thay đổi và kiểm tra

Runtime dùng MariaDB Connector/Node.js 3.5.5; PostgreSQL driver chỉ còn dev dependency cho công cụ nhập dữ liệu. Schema mới gồm 5 bảng nghiệp vụ chung và schema_migrations=1; dùng database cấu hình sẵn, không hardcode door schema. ID kit trực tiếp, UUID/liên kết và cơ chế lệnh giữ nguyên. Date bind chuẩn hóa UTC milliseconds, DATETIME(3) trả chuỗi UTC; prepared statement cho tham số, single connection và GET_LOCK theo database. Có importer PostgreSQL read-only đủ 5 bảng và importer SQLite cũ, nhập InnoDB transaction vào đích trống, không dùng LOCK TABLES implicit commit. DDL MariaDB không có rollback toàn migration; runner chặn đích không trống và chỉ ghi version cuối.

Môi trường: macOS, Node.js 22.23.5, MariaDB 10.6.28 Homebrew (hosting quan sát trước đó là 10.6.23, chưa test đúng hosting). Cài MariaDB đã làm Homebrew nâng dependency simdjson khiến Node cũ không khởi động; đã reinstall Node 22, build/test chạy lại thành công. Driver đầu tiên có advisory nên đã nâng lên 3.5.5 trước khi dùng dữ liệu thật; npm audit bản cuối 0 advisory.

Bản cuối:

- TypeScript strict + Vite production build: đạt.
- `bash scripts/test-kit-mariadb.sh`: **33 test, 33 pass, 0 fail, 0 skip**.
- `bash -n scripts/kit-console-local.sh scripts/test-kit-mariadb.sh` và `git diff --check`: đạt.
- `npm audit --prefix tools/kit-console --json`: 0 low/moderate/high/critical.

Bộ test tạo MariaDB mới chỉ Unix socket trong thư mục tạm 0700; mỗi fixture một database, user runtime theo cột, owner riêng, dữ liệu giả. Không dùng database runtime. Server test dừng sau suite, log/data giữ tại `/private/tmp/kit-console-maria.ZD66fC/`, TAP ở `test.log`. [Metadata/hash](kit-console-mariadb-evidence.json).

27 ca kế thừa BE01–BE15, PG01–PG09, DOOR01–DOOR03 đã chuyển sang MariaDB; mã PG trong tên ca chỉ là định danh lịch sử. DOOR01 hiện kiểm schema chung/UUID/FK/lệnh face, không còn giả lập ALTER TYPE PostgreSQL. Các ca xác minh ghép nối/expiry/giới hạn sai mã, localhost admin/Host/Origin, byte UTF-8, request trùng/concurrency, ACK muộn/session cũ, restart/token, 100 lệnh với ACK kit giả, queue đầy, thu hồi giữ lịch sử, disabled, reader/runtime, nhập lại bị chặn và rollback DML.

| Ca mới | Nội dung | Kết quả |
| --- | --- | --- |
| MA01 | Quyền trùng, thời hạn đảo, append-only events, chống sửa ID/payload/thời gian tạo, giới hạn text | Từ chối đúng; payload 128 byte nhận, 129 byte bị chặn |
| MA02 | kit-A/kit-a, R/r; epoch123ms | Phân biệt ID hoa/thường; giữ chính xác UTC milliseconds |
| MA03 | Snapshot có đủ 5 bảng, UUID/hash/timestamp/FK | Đối chiếu từng hàng/cột bằng nhau, từ chối nhập lần hai |
| MA04 | Snapshot sai cột sau khi chèn users | Rollback users và mọi bảng; đích trống |
| MA05 | Reader đọc cột công khai, thử token_hash/code_hash và ghi user | Đọc công khai được, hash/ghi bị chặn |
| MA06 | URL PostgreSQL, remote không TLS, tùy chọn URL không hỗ trợ | Từ chối; TLS remote bật xác minh chứng chỉ |

Hai lỗi phát hiện trong quá trình chuyển đã được sửa: INSERT ON DUPLICATE KEY UPDATE đòi quyền không phù hợp với ID bất biến, thay bằng INSERT hoặc UPDATE có điều kiện trong transaction; driver text protocol định dạng Date theo local tạo lệch UTC 8 giờ, thay bằng serialize Date UTC rõ ràng và prepared bind. Không sửa test để chấp nhận thời gian sai.

## Chuyển dữ liệu local và kit thật

Đã khởi tạo cụm MariaDB riêng `.local/kit-console/mariadb`, database door_local, runtime kit_console_local, chỉ socket/thư mục 0700. Đây là môi trường local một tài khoản OS, không phải cấu hình hosting. PostgreSQL và SQLite cũ được giữ nguyên.

Đã xác định đúng backend PostgreSQL local PID 24885 trước khi dừng bằng SIGTERM. Trước chuyển có pg_dump custom tại `.local/kit-console/mariadb-transition-20261113-192753/postgresql-before.dump`, 37.927 byte, SHA-256 `f04e855f8245b5db4950b6fcdc4f92ff54d63427cac2c627fd20d34de4c66641`; pg_restore --list đọc được. Chưa restore thử; backup cùng ổ.

Importer PostgreSQL thực thi thành công: users=0, devices=1, access_permissions=0, access_events=0, device_commands=116. Giữ kit/token đã paired. Đã đối chiếu 117 hàng nguồn với MariaDB, 0 sai khác về dữ liệu cần giữ; bỏ qua devices.last_seen_at/updated_at vì kit đã heartbeat vào server mới. Đích có thêm 1 lệnh kiểm thử sau chuyển; không diễn giải tổng117 lệnh thành trùng dữ liệu.

Backend MariaDB mới chạy cổng8080. Kit thật kit-f85b1b929050 tự online, paired=1; gửi hai dòng “MariaDB local / Kết nối thành công”, request `maria-local-1e97a74760354212ab63e571f830e3c6`, API quan sát ACK `display_flushed`. **Chưa có xác nhận quan sát panel vật lý trong phiên MariaDB**; không dùng ACK thay cho xác nhận LCD thật. Không flash/reset NVS hoặc thay pinout.

Evidence API và đối chiếu read-only nằm ngoài Git tại `.local/kit-console/mariadb/local-evidence.json` và `transfer-comparison.json`. Runtime/DB được giữ chạy, mở `http://localhost:8080` và tải lại trang để nhận token quản trị RAM mới. Sau khi backend dừng, chạy `bash scripts/kit-console-local.sh start`.

## Giới hạn

Chưa test hosting Mắt Bão, grant theo cột trên DirectAdmin, WSS/proxy public, TLS handshake database từ xa, build/nạp firmware, mọi glyph LCD, ngắt nguồn, restore backup hoặc soak test. MariaDB10.6 đã ngoài hỗ trợ upstream; test bản10.6.28 nhằm tương thích dòng10.6 hosting, không khẳng định patch10.6.23 an toàn. Quyền mạng/hosting cần xác minh trước public; web quản trị vẫn chỉ loopback và firmware chỉ HTTP IPv4 LAN. Chưa triển khai worker nhận diện/MQTT/điều khiển cửa. Không đồng bộ ngược các thay đổi mới ở MariaDB về PostgreSQL; quay lại phải đối soát, không reset/xóa nguồn.
