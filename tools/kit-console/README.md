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

Lần đầu tạo database mới, chạy migration MariaDB 1–2 và grants. Lần sau dùng dữ liệu cũ, kiểm tra phiên bản; không tự migration/reset. `database` chỉ chạy MariaDB, `status` kiểm tra server. `start` chạy backend 8080; chỉ mở một backend trên cổng này. Dự án chỉ duy trì MariaDB; công cụ nhập và dữ liệu local SQLite/PostgreSQL cũ đã được gỡ theo xác nhận của người dùng.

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

Hoặc chạy file `database/mariadb/001_initial.sql` bằng phpMyAdmin trong đúng database trống. Script migrate ưu tiên `KIT_MIGRATION_DATABASE_URL`; mặc định từ chối database có bất kỳ bảng nào trước DDL. Cách nâng v1→v2 có chủ đích xem mục D4.1 bên dưới. MariaDB DDL có implicit commit: lỗi giữa chừng có thể để lại bảng đã tạo, không có rollback toàn migration. Không chạy lại/xóa bảng tự động; cần đối chiếu bản sao lưu/trạng thái và xử lý có chủ đích. Ghi version 1 sau các bảng ban đầu và version 2 sau bảng/index outbox.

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

## D4.1 — Backend MQTT/TLS (một worker, tùy chọn)

`mqtt` dùng **4.3.8**, cùng phiên bản simulator D2.2. Không đặt `KIT_MQTT_ENABLED=1` thì backend tiếp tục chạy WebSocket; schema v1 vẫn được hỗ trợ ở chế độ này. MQTT cần schema v2, nếu thiếu thì dừng khởi động, không tự migration.

| Biến môi trường ngoài Git | Ý nghĩa |
| --- | --- |
| `KIT_MQTT_ENABLED=1` | Bật duy nhất transport MQTT cho luồng LCD; từ chối attach WebSocket điều khiển |
| `KIT_MQTT_HOST` | Hostname broker thuần, không URL/userinfo |
| `KIT_MQTT_PORT` | Mặc định 8883 |
| `KIT_MQTT_USERNAME`, `KIT_MQTT_PASSWORD` | Tài khoản Backend được cấp ACL; không đưa vào shell history/log hoặc Git |
| `KIT_MQTT_CLIENT_ID` | Mặc định `backend-worker-1`, giữ nguyên qua reconnect/restart và riêng cho worker này |
| `KIT_MQTT_CA_FILE` | CA riêng nếu cần; mặc định dùng CA tin cậy của Node |

Luôn MQTT 3.1.1 qua `mqtts`, kiểm tra CA/hostname (`rejectUnauthorized: true`). Subscribe `door/v1/devices/+/results` và `+/presence` phải được cấp đúng QoS 1. Chỉ heartbeat `online` trực tiếp xác nhận phiên sống; retained chỉ hiển thị lần cuối. Presence stale sau 45 giây theo đồng hồ đơn điệu; offline đúng boot chặn ngay. Freshness nằm RAM, restart/reconnect phải chờ heartbeat trực tiếp mới; `last_seen_at` chỉ phục vụ lịch sử.

Giữ nguyên admin loopback, Host/Origin và token RAM. Hiện chỉ có một quản trị viên local; `paired=1`, `status=active`, `token_hash` còn hiệu lực là điều kiện claim. Chưa có đăng nhập/ownership theo từng người dùng (D5.2), không công khai API admin qua tunnel/rewrite Host. Kit MQTT phải có ID trùng registry đã đăng ký/ghép nối; credential broker độc lập với token WS. Thu hồi ở backend đồng thời kết thúc lệnh MQTT đang chờ với `failed/REVOKED` trong transaction, tránh phát lại sau claim mới; không tự thu hồi credential/ACL broker.

- POST `/api/admin/devices/:id/display`: body `{request_id,text}` như cũ; text chuẩn hóa NFC rồi kiểm tra 1–128 byte UTF-8, không toàn khoảng trắng/ký tự điều khiển/surrogate lẻ. Request ID cũ cùng nội dung trả bản ghi cũ, khác nội dung trả conflict. UUID `command_id` là ID toàn cục của hàng DB, khác `request_id` dùng để chống gửi trùng theo kit.
- Transaction lưu `device_commands` và `mqtt_command_outbox` cùng lúc. Payload bất biến giữ `target_boot_id`, hạn phát và toàn bộ JSON <=1.024 byte. Thời gian wire UTC làm tròn xuống giây; `expires_at = issued_at + 10 giây`, thời gian thực còn khoảng 9–10 giây ở thời điểm tạo.
- Một dispatcher dùng hàng đợi tuần tự chung với API/WS/SQL và named lock hiện có. Kiểm tra lại active/claim, boot, freshness và deadline trước publish QoS 1, retain tắt. Giới hạn 256 lệnh đang chờ toàn cục/64 mỗi kit, 256 tác vụ inbound, 1.000 presence trong RAM.
- Ghi `dispatched_at` trước publish. PUBACK chỉ ghi `broker_acked_at`/`sent_at` và trạng thái `sent`; chỉ results hợp lệ mới thành `flushed` hoặc `failed`. Results đến trước PUBACK không bị callback hạ trạng thái. Hết deadline thành `timed_out`; kết quả trùng/muộn/sai phiên/topic/schema bị bỏ qua với event mã lỗi an toàn.
- Không phát lại hàng đã đánh dấu dispatched. Khi restart, hàng đã phát còn dở thành `failed/INTERRUPTED` hoặc `timed_out` nếu hết hạn. Hàng chưa từng phát chỉ được thử lần đầu khi còn hạn và có heartbeat trực tiếp đúng boot. Mỗi reconnect tạo client MQTT.js mới, không dùng lại outbox thư viện cũ; PUBACK quá deadline thì đóng client để giải phóng hàng chưa ACK, không replay lệnh hết hạn.
- Đây là lựa chọn ưu tiên không replay thao tác: crash sau ghi `dispatched_at` nhưng trước publish có thể làm mất lần gửi. Không tuyên bố exactly-once hoặc PUBACK chứng minh LCD/DB Backend đã hoàn tất. Cần request mới khi người dùng quyết định thử lại.

| API MQTT | DB giữ nguyên CHECK của 001 |
| --- | --- |
| `pending` | `pending`, `sent_at` null |
| `sent` | `sent`, có `sent_at` sau PUBACK |
| `flushed` | `acknowledged`, có `acknowledged_at`, `error_code` null |
| `failed` | `failed`, có mã lỗi giao thức hoặc `INTERRUPTED`/`REVOKED` |
| `timed_out` | `expired`, không ghi error_code |

GET `/api/admin/devices/:id/commands/:request_id` và snapshot `/api/admin/devices` cung cấp trạng thái, command ID, error code và các mốc DB. Lịch sử WS vẫn dùng tên cũ `display_flushed`/`timeout`; không sửa giao diện D5 trong phiên D4.1. Các DATETIME trả về theo UTC.

### Migration và kiểm thử D4.1

`001_initial.sql` giữ nguyên. `002_mqtt_outbox.sql` chỉ thêm bảng/index/version, không DROP/TRUNCATE/DELETE/đổi kiểu. Tạo database trống bằng `db:migrate` sẽ áp dụng cả 001 và 002. Với bản v1 có sẵn, quản trị viên cần dừng runtime, sao lưu và kiểm tra đúng đích trước khi chủ động chạy `KIT_MIGRATION_UPGRADE=1 npm run db:migrate --prefix tools/kit-console`, rồi cấp quyền cột cho bảng mới bằng helper grants hiện có. Migration giữ named lock giống runtime, từ chối schema khác hoặc backend còn chạy; DDL implicit commit nên lỗi giữa chừng cần kiểm tra thủ công, không tự xóa/chạy lại. **Phiên D4.1 chỉ chạy các thao tác này trên database fixture thử riêng, chưa nâng DB local đang dùng/production.**

Runtime chỉ được INSERT `command_id,target_boot_id,payload`, UPDATE `dispatched_at,broker_acked_at` của outbox; không sửa payload/boot, DELETE hoặc DDL. Helper grants vẫn hỗ trợ schema v1 khi chưa bật MQTT. Script local nhận cả version `1` và `1,2`, không tự nâng dữ liệu cũ.

```sh
npm run build --prefix tools/kit-console
bash scripts/test-kit-mariadb.sh
```

Script test chạy `npm test` với `KIT_TEST_DB_SOCKET` trỏ cụm MariaDB mới, chỉ Unix socket, mỗi test một database riêng. Broker thử chỉ loopback, MQTT qua TLS với CA/key sinh tạm ngoài Git, dùng `mqtt-packet` 6.10.0 (dev dependency) và simulator D2.2. Broker thử không mô phỏng đầy đủ EMQX/ACL; chưa nghiệm thu broker hoặc LCD thật. Log/data test được giữ ngoài repository.
