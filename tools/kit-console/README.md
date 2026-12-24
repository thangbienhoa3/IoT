# Kit Console — server và web quản lý MariaDB

Server dùng MariaDB >=10.6 qua driver `mariadb` 3.5.5, Node.js >=22.13, TypeScript/Fastify, React/Vite. Dùng chung các bảng project `users`, `devices`, `access_permissions`, `access_events`, `device_commands`; ID thiết bị là ID kit trực tiếp, LCD chỉ là loại lệnh kiểm thử trong bảng chung. Firmware/API/WS v1 không đổi, Wi-Fi/token vẫn ở NVS; không đưa mật khẩu Wi-Fi vào backend.

## Dùng Web Console

Chọn kit ở menu bên trái và kiểm tra trạng thái kết nối. Trên màn hình hẹp hơn 1024px, dùng thanh điều hướng dưới; mở **Thêm** để chọn kit, vào **Cập nhật OTA** (nếu có), **Thiết bị** hoặc đăng xuất.

| Tab | Dùng để | Lưu ý |
| --- | --- | --- |
| Tổng quan | Xem trạng thái kit, biểu đồ và 5 sự kiện gần nhất | Cảnh báo khi kit mất kết nối: số liệu đã lưu có thể thiếu sự kiện mới. Khi tải lỗi, nhấn **Thử lại** hoặc chờ 10 giây |
| Lịch sử ra vào | Tra từng lượt, lọc theo ngày, loại sự kiện, người | Giữ bộ lọc khi tải lỗi. Nếu ô **Người** bị vô hiệu hóa, chọn **Tải lại danh sách**. Tự tải lại sau 5 giây khi trang đang hiển thị |
| Khuôn mặt | Xem kho mẫu, thêm người, đăng ký và xóa mẫu | Chọn một người trong danh sách để xem các góc đã lưu |
| Cửa | Mở, khóa cửa, xem lịch sử lệnh, bật tự mở và cấp quyền | Mở khóa phải nhập `MO-CUA`, kể cả từ **Tổng quan** |
| Cập nhật OTA | Lưu tệp firmware và kích hoạt cập nhật | Lưu được khi kit ngoại tuyến. Để kích hoạt, chọn phiên bản khác bản đang chạy và đợi kit trực tuyến, sẵn sàng cập nhật |
| Thiết bị | Xem IP, giao thức, firmware, phân vùng, Boot ID, lần liên lạc cuối; ghép nối kit | Chỉ hiện trường có dữ liệu |

Quy tắc đọc số liệu:

- Web hiển thị giờ Việt Nam (UTC+7). Chọn cùng một ngày ở **Từ ngày** và **Đến ngày** để xem từ 0 giờ đến trước 0 giờ hôm sau, kể cả khi máy dùng múi giờ khác.
- **Sự kiện gần nhất** lấy tối đa 5 dòng từ 20 sự kiện mới nhất. Các lượt mở thành công bằng khuôn mặt của cùng ID, cùng thời lượng, cùng ngày và cách nhau trong 30 giây tính từ lượt mới nhất được gộp thành một dòng, hiển thị giờ của lượt mới nhất. Xem từng lượt trong **Lịch sử ra vào**. Lệnh chưa xác nhận vẫn hiện riêng.
- Thời lượng mở lấy từ lệnh, không phải số đo thực tế.
- Biểu đồ **Tổng quan** có bảng số liệu theo giờ hoặc ngày bên dưới. Khi màn hình hẹp hoặc chữ lớn, biểu đồ chỉ hiện một số nhãn thời gian. Dùng Enter hoặc chạm để mở bảng xem đủ các mốc.
- **Xuất Excel** trong **Lịch sử ra vào** lấy mọi sự kiện khớp bộ lọc, không chỉ trang đang xem. Nếu có hơn khoảng 100.000 sự kiện, chọn khoảng ngày ngắn hơn. File có tên người ra vào, chỉ gửi cho người cần xem.
- Giao diện dùng phông chữ hệ thống, không cần tải font từ Internet.

## Chạy local

Từ gốc project, sau khi cài Node/dependency và MariaDB:

```sh
npm ci --prefix tools/kit-console
npm run build --prefix tools/kit-console
bash scripts/kit-console-local.sh start
```

Script dùng bộ MariaDB tại `/opt/homebrew/opt/mariadb@10.6/bin`, có thể chỉ định `MARIADB_BIN` cho đường dẫn khác (cần `../scripts/mariadb-install-db`). Tạo cụm riêng tại `.local/kit-console/mariadb`, chỉ Unix socket, không TCP, thư mục 0700. Tài khoản root/app local không có password và dựa vào quyền thư mục của tài khoản OS; không dùng cách này cho hosting/production. Database `door_local`, app user `kit_console_local` được cấp quyền theo cột, không DELETE/TRUNCATE/DDL.

Lần đầu tạo database mới, chạy migration MariaDB 1–10 và grants. Lần sau dùng dữ liệu cũ, kiểm tra phiên bản; không tự migration/reset. `database` chỉ chạy MariaDB, `status` kiểm tra server. `start` chạy backend 8080; chỉ mở một backend trên cổng này. Dự án chỉ duy trì MariaDB; công cụ nhập và dữ liệu local SQLite/PostgreSQL cũ đã được gỡ theo xác nhận của người dùng.

Mở `http://localhost:8080` trên laptop. Kit dùng `http://<IPv4-LAN-laptop>:8080`. HTTP/WS LAN chưa mã hóa. Trang quản trị dùng tài khoản và cookie phiên.

Backend tự mở lại phiên MariaDB nếu mất kết nối trong lúc chạy. Phiên mới phải lấy lại khóa theo database và xác nhận phiên bản schema trước khi xử lý truy vấn. Khi DB vẫn ngừng hoặc khóa đang do tiến trình khác giữ, API cần DB trả `503 STORAGE_UNAVAILABLE`. Nếu mất phiên giữa thao tác ghi hoặc lúc commit, yêu cầu đó có thể trả lỗi và backend không tự phát lại câu lệnh.

`GET /api/health` không yêu cầu đăng nhập, trả `200 {"ok":true}` khi truy vấn DB thành công hoặc `503 {"ok":false,"error":"STORAGE_UNAVAILABLE"}` khi chưa dùng được DB. Cả hai phản hồi đều có `Cache-Control: no-store`. Lệnh `bash scripts/kit-console-tunnel.sh status` hiển thị riêng kết quả DB của backend và mã HTTP của trang web.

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

Hoặc chạy file `database/mariadb/001_initial.sql` bằng phpMyAdmin trong đúng database trống. Script migrate ưu tiên `KIT_MIGRATION_DATABASE_URL`; mặc định từ chối database có bất kỳ bảng nào trước DDL. Cách nâng v1/v2/v3 lên v4 xem mục D5 bên dưới. MariaDB DDL có implicit commit: lỗi giữa chừng có thể để lại bảng đã tạo, không có rollback toàn migration. Không chạy lại/xóa bảng tự động; cần đối chiếu bản sao lưu/trạng thái và xử lý có chủ đích. Mỗi migration ghi phiên bản sau khi tạo xong các bảng và index của nó.

Tài khoản runtime cần SELECT và INSERT/UPDATE theo cột như `src/grant-runtime.ts`; không cấp ALL PRIVILEGES, DELETE/TRUNCATE/DDL. `db:grant-local` dùng tài khoản quản trị có quyền GRANT và biến `KIT_DB_APP_USER`, áp dụng cho account `@localhost`. Với hosting, cần kiểm tra cơ chế cấp quyền có sẵn, không giả định user DirectAdmin được phép GRANT. Helper reader chỉ cho đọc cột công khai của devices, không token_hash/code_hash. Chưa tạo account/database hoặc triển khai trên hosting Mắt Bão; mới kiểm tra local. WSS, triển khai trang quản trị trên HTTPS và firmware hỗ trợ tên miền vẫn cần nghiệm thu.

## Dữ liệu và lịch sử chuyển đổi

Bản hiện tại chỉ hỗ trợ MariaDB. Đã gỡ importer, dependency `pg`, schema và script kiểm thử SQLite/PostgreSQL; không còn lệnh `import:sqlite`, `import:postgresql` hoặc nhánh import trong script local. Dữ liệu MariaDB đang dùng được giữ nguyên, gồm ghép nối kit đã chuyển trước đó; không cần flash hay xóa NVS.

Báo cáo chuyển đổi và bằng chứng cũ vẫn được giữ để tra cứu theo phiên; các lệnh/schema trong báo cáo lịch sử không phải hướng dẫn vận hành hiện tại. Mã PostgreSQL có thể tra cứu tại commit `1e0140a`. Bản sao lưu lịch sử được giữ ngoài Git; không coi việc có backup là đã thử khôi phục.

## Kiểm tra

```sh
npm run build --prefix tools/kit-console
bash scripts/test-kit-mariadb.sh
```

Trên macOS, bài kiểm thử chứng chỉ MQTT hết hạn cần OpenSSL 3 của Homebrew. Bộ test ưu tiên `openssl@3` trong `/opt/homebrew` hoặc `/usr/local` vì LibreSSL hệ thống từ chối `-days -1`. Script chạy tuần tự các tệp test trên macOS vì MariaDB Homebrew từng dừng với signal 11 khi chạy song song.

Bộ test tạo MariaDB tạm riêng chỉ Unix socket, mỗi fixture một database mới, dữ liệu giả; dừng server khi xong, giữ log/data để điều tra. Không chạy test trong database hosting/local đang dùng. `bash tests/host/run.sh` chạy bộ test C++ độc lập.

Simulator: `npm run simulate --prefix tools/kit-console`, mã ghép nối/token tạm trong RAM; ACK giả không chứng minh LCD. [Báo cáo MariaDB](../../docs/tests/kit-console-mariadb.md), [schema](../../docs/reference/database.md), [giao thức](../../docs/reference/kit-console-protocol.md).

## D4.1 — Backend MQTT/TLS (một worker, tùy chọn)

`mqtt` dùng **4.3.8**, cùng phiên bản simulator D2.2. Không đặt `KIT_MQTT_ENABLED=1` thì backend tiếp tục chạy WebSocket; D5 yêu cầu schema v4 khi khởi động web/API với cả hai transport. Backend không tự migration.

| Biến môi trường ngoài Git | Ý nghĩa |
| --- | --- |
| `KIT_MQTT_ENABLED=1` | Bật duy nhất transport MQTT cho luồng LCD; từ chối attach WebSocket điều khiển |
| `KIT_MQTT_HOST` | Hostname broker thuần, không URL/userinfo |
| `KIT_MQTT_PORT` | Mặc định 8883 |
| `KIT_MQTT_USERNAME`, `KIT_MQTT_PASSWORD` | Tài khoản Backend được cấp ACL; không đưa vào shell history/log hoặc Git |
| `KIT_MQTT_CLIENT_ID` | Mặc định `backend-worker-1`, giữ nguyên qua reconnect/restart và riêng cho worker này |
| `KIT_MQTT_CA_FILE` | CA riêng nếu cần; mặc định dùng CA tin cậy của Node |

Luôn MQTT 3.1.1 qua `mqtts`, kiểm tra CA/hostname (`rejectUnauthorized: true`). Subscribe `door/v1/devices/+/results`, `+/presence` và `+/events` phải được cấp đúng QoS 1. Chỉ heartbeat `online` trực tiếp xác nhận phiên sống; retained chỉ hiển thị lần cuối. Presence stale sau 45 giây theo đồng hồ đơn điệu; offline đúng boot chặn ngay. Freshness nằm RAM, restart/reconnect phải chờ heartbeat trực tiếp mới; `last_seen_at` chỉ phục vụ lịch sử.

`paired=1`, `status=active` và `token_hash` còn hiệu lực là điều kiện claim. D5 kiểm tra phiên web và ownership riêng trước khi thao tác với kit. Kit MQTT phải có ID trùng registry đã đăng ký/ghép nối; credential broker độc lập với token WS. Thu hồi ở backend đồng thời kết thúc lệnh MQTT đang chờ với `failed/REVOKED` trong transaction, tránh phát lại sau claim mới; không tự thu hồi credential/ACL broker.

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

GET `/api/admin/devices/:id/commands/:request_id` và snapshot `/api/admin/devices` cung cấp trạng thái, command ID, error code và các mốc DB. API D5 chuẩn hóa trạng thái lệnh cho cả MQTT và WebSocket. `created_at` và `updated_at` trả về ISO 8601 UTC.

### Migration và kiểm thử D4.1

`002_mqtt_outbox.sql` thêm bảng/index/version. Runtime chỉ được INSERT `command_id,target_boot_id,payload` và UPDATE `dispatched_at,broker_acked_at` của outbox. Xem mục D5 để chuẩn bị schema hiện hành.

```sh
npm run build --prefix tools/kit-console
bash scripts/test-kit-mariadb.sh
```

Script test chạy `npm test` với `KIT_TEST_DB_SOCKET` trỏ cụm MariaDB mới, chỉ Unix socket, mỗi test một database riêng. Broker thử chỉ loopback, MQTT qua TLS với CA/key sinh tạm ngoài Git, dùng `mqtt-packet` 6.10.0 (dev dependency) và simulator D2.2. Broker thử không mô phỏng đầy đủ EMQX/ACL; chưa nghiệm thu broker hoặc LCD thật. Log/data test được giữ ngoài repository.


## D4.2 — Sự kiện thử `device.test`

Migration `003_device_events.sql` thêm bảng `device_events`, tách hoàn toàn khỏi `access_events`; không giả nhận diện hoặc cấp quyền cửa. Bảng giữ `UNIQUE(device_id,event_id)`, boot/type, thời gian thiết bị nullable, thời gian nhận Backend và payload JSON. Runtime chỉ SELECT/INSERT theo cột, không UPDATE/DELETE/DDL. Backend MQTT cần đủ SUBACK QoS 1 cho results/presence/events.

Kit phát topic `door/v1/devices/{id}/events`, QoS1, retain=false, tối đa 1.024 byte. Mọi khóa đều bắt buộc: `v=1`, `event_id`, `device_id`, `boot_id`, `type=device.test`, `timestamp` UTC chính xác giây hoặc null, `payload={source,seq}`. ID ASCII 1–64 ký tự `[A-Za-z0-9_-]`; source chỉ `button_short`, `portal`, `uart`; seq nguyên 1–2147483647. Backend từ chối UTF-8/JSON lỗi, khóa thừa/trùng, sai topic/ID/type, retained hoặc QoS khác 1. Kit phải active/đã claim; không yêu cầu presence tươi để nhận lại sự kiện sau reconnect.

Transaction kiểm tra claim, dedup rồi INSERT; **chỉ sau COMMIT** mới publish `event-acks` QoS1 retain=false với `{v:1,device_id,event_id,status:"accepted",timestamp:<giờ Backend UTC>}`, <=512 byte. Cùng device/event ID và cùng boot/type/timestamp/source/seq chỉ giữ một hàng, nhưng ACK lại để kết thúc retry sau mất ACK. Trùng ID khác nội dung không ACK. SQL lỗi/COMMIT lỗi không ACK. ACK chưa được broker PUBACK được giữ hữu hạn tối đa 256 mục/10 giây; chạm giới hạn bỏ lần phát ACK để Kit retry, quá hạn đóng client, không giữ outbox MQTT.js vô hạn. ACK ứng dụng không lưu bền: sau mất kết nối Kit retry cùng ID, Backend dùng hàng DB đã commit để ACK lại.

API đọc D5 yêu cầu phiên quản trị hợp lệ và giới hạn theo ownership:

- GET `/api/admin/device-events`: 100 sự kiện mới nhất.
- GET `/api/admin/devices/:id/events`: 100 sự kiện mới nhất của kit được chỉ định nếu tài khoản sở hữu kit.

Sự kiện chứa payload object, không credential broker/token. Trước khi thử cloud phải bổ sung ACL events/event-acks cho Backend và từng Kit; chưa sửa rule EMQX trong phiên triển khai.

`npm run build --prefix tools/kit-console` và `bash scripts/test-kit-mariadb.sh` kiểm tra local với broker TLS giả lập/DB MariaDB mới, gồm dedup ba lần, DB fail không ACK, commit xong mất ACK rồi retry, ID conflict, kit chưa claim/disabled, API guard và nâng schema v1/v2→v3 giữ dữ liệu. Không coi test local là bằng chứng ESP32-S3 hoặc EMQX thật.


## D5 — Đăng nhập và quản lý kit theo tài khoản

1. Với database cũ, dừng backend, sao lưu và xác nhận đúng database đích. Chạy `KIT_MIGRATION_UPGRADE=1 npm --prefix tools/kit-console run db:migrate` bằng tài khoản migrator để áp dụng các migration còn thiếu đến schema 12. Với database trống dùng `db:migrate` mặc định. Cấp lại quyền runtime bằng `db:grant-local` hoặc cơ chế tương ứng của hosting. Runtime đọc tài khoản/ownership, chỉ thêm hoặc thu hồi phiên, và chỉ được cập nhật cột `totp_last_step` trên `admin_accounts` và đặt khóa lần đầu qua view `admin_totp_enrollment`. Chạy lại `db:grant-local` cả khi đã ở schema 12.
2. Khi backend dừng, dùng cấu hình MariaDB của quản trị viên. `KIT_ADMIN_DATABASE_URL` có thể trỏ riêng tới kết nối này. Tạo tài khoản bằng `npm --prefix tools/kit-console run admin -- create <username>`, đọc mật khẩu qua stdin (kết thúc bằng EOF trên pipe) hoặc `KIT_ADMIN_PASSWORD` được cấp từ ngoài shell history. Chọn mật khẩu riêng đủ mạnh. Username phân biệt hoa thường và dùng 1–64 chữ ASCII, chữ số, dấu gạch ngang hoặc gạch dưới. Sau khi tạo tài khoản, cấu hình `KIT_TOTP_KEY` (32 byte hex ngoài repo) cho backend. Đăng ký Google Authenticator khi đăng nhập web lần đầu hoặc dùng `npm --prefix tools/kit-console run admin -- totp-enroll <username>` trên TTY. Mất điện thoại hoặc mất khóa dùng `totp-reset <username>`. Xem chi tiết tại [hướng dẫn bật 2FA quản trị](../../docs/how-to/bat-2fa-quan-tri.md).
3. Dùng `npm --prefix tools/kit-console run admin -- grant <username> <device_id>` hoặc thay `grant` bằng `revoke`. Kit phải có hàng trong registry trước khi gán. Với kit mới, dùng chế độ WebSocket trong LAN để đăng ký, dừng backend để gán quyền, rồi khởi động lại ở chế độ WebSocket và ghép nối bằng mã trên LCD. Sau khi ghép nối, có thể chuyển sang MQTT bằng cùng ID. Khi đã bật MQTT, `POST /api/v1/register` trả `403 MQTT_REGISTRATION_DISABLED` và chỉ kit đã được cấp trong registry mới có thể hoạt động. CLI giữ named lock chung với backend/migration khi sửa tài khoản/quyền. Thu hồi chỉ xóa liên kết ownership, giữ dữ liệu kit và lịch sử.
4. Khởi động backend. `KIT_WEB_ORIGIN` đặt origin trình duyệt chính xác, gồm scheme, hostname và cổng nếu không mặc định, không có dấu slash cuối. Mặc định dùng `http://localhost:<KIT_PORT>`. Khi chạy qua HTTPS, đặt origin HTTPS công khai. Cookie có Secure nếu origin HTTPS, `NODE_ENV=production` hoặc `KIT_COOKIE_SECURE=1`. `KIT_SESSION_TTL_SECONDS` mặc định 43.200, từ 1 giây đến 30 ngày. Có tài khoản đã đăng ký TOTP mà thiếu hoặc sai `KIT_TOTP_KEY` thì server từ chối khởi động.

Khi đăng ký lần đầu, web gửi thêm `setup: true` với Origin khớp qua HTTPS hoặc loopback. Sau khi kiểm tra mật khẩu, API trả `{enrollment,qr,manual}` (không cookie, không lưu cache). Web gửi lại mật khẩu, `setup: true`, `enrollment` và `code` trong 5 phút. Mỗi tài khoản chỉ có một QR đang chờ trên tiến trình. Khởi động lại sẽ hủy QR này. CLI `verify` và `soak` yêu cầu nhập mã trên TTY.

`POST /api/auth/login` nhận `{username,password,code?}` và trả `{user:{id,username},csrf_token,expires_at}` kèm cookie HttpOnly, SameSite=Lax, Path=/. Server kiểm mật khẩu trước (mật khẩu sai không lộ trạng thái TOTP); tài khoản chưa đăng ký TOTP khi không yêu cầu thiết lập trả `403 TOTP_ENROLL_REQUIRED`; thiếu `code` trả `401 TOTP_REQUIRED` để web hiện ô nhập mã 6 chữ số; mã sai, ngoài cửa sổ ±1 chu kỳ hoặc đã dùng trả `401 UNAUTHORIZED`. `GET /api/auth/me` trả phiên hiện tại. `POST /api/auth/logout` thu hồi phiên và trả 204 kèm cookie hết hạn. API đổi trạng thái quản trị và logout yêu cầu `X-CSRF-Token`; nếu có Origin thì phải khớp cấu hình. Thiếu phiên, hết hạn hoặc tài khoản bị vô hiệu trả 401; lỗi origin, CSRF hoặc ownership trả 403. Login giới hạn 5 lượt lỗi liên tiếp theo IP + username và 30 lượt theo IP mỗi 15 phút, giữ trong RAM (mọi lần gọi đều trừ lượt, kể cả `TOTP_REQUIRED` hay mã TOTP sai). Đăng nhập thành công xóa bộ đếm theo IP + username. Khi vượt ngưỡng, API trả 429. Fastify mặc định lấy IP từ kết nối trực tiếp.

Với Cloudflare Tunnel chạy cùng máy, `scripts/kit-console-tunnel.sh` mặc định bind backend vào `127.0.0.1` và bật `KIT_TRUST_PROXY=1`. Khi bật bằng `1` hoặc `true`, Fastify chỉ tin proxy trên loopback. Server đọc `X-Forwarded-For` từ phải sang trái và dùng IP đầu tiên ngoài loopback để tính giới hạn đăng nhập. [Cloudflare có thể giữ các địa chỉ đã có trong header](https://developers.cloudflare.com/fundamentals/reference/http-headers/#x-forwarded-for). Chỉ bật tùy chọn này khi tin cậy các tiến trình cùng máy. Với proxy trên máy khác, server sẽ tính theo IP của proxy.

Giới hạn body mặc định là 4 KiB, kể cả dữ liệu nhị phân. Đăng nhập nhận tối đa 8 KiB. Vượt giới hạn trả HTTP 413 với mã `BODY_TOO_LARGE`. Riêng `POST /api/admin/ota/releases` dùng `otaMaxSize` và giữ mã `OTA_SIZE_INVALID`.

Web dùng cookie cùng origin và poll khoảng 1,5 giây để cập nhật lệnh/sự kiện; khi tab bị ẩn thì ngừng gọi API và tải lại ngay khi tab hiện lại. Gửi lệnh và ghép nối thành công làm mới ngay. Feed sự kiện có thể xem tất cả hoặc lọc theo kit đang chọn. UI hiển thị kit đã đăng ký thuộc quyền sở hữu, giữ CSRF trong bộ nhớ và yêu cầu quan sát LCD thật sau khi nhận trạng thái `flushed`. Lệnh chờ hoặc đã gửi trước khi gỡ ownership vẫn theo vòng đời của lệnh. Thiết lập và hành vi runtime D5 cần được kiểm thử riêng trước khi đưa vào vận hành.

## OTA qua Wi-Fi

OTA dùng MQTT và schema v5. Cập nhật backend trước firmware vì backend cũ từ chối presence có trường OTA. Backend chạy D5 bình thường trên schema v4 khi chưa cấu hình OTA. Trên **database thử đã chọn**, dừng server, áp dụng migration 005 bằng `KIT_MIGRATION_UPGRADE=1` theo quy trình migration, rồi cấp lại quyền runtime. Migration 005 chỉ thêm `ota_releases`, `ota_jobs` và bản ghi version. Tệp `.bin` lưu ngoài Git tại `.local/ota-releases/` theo mặc định, quyền 0600, tối đa 128 bản firmware. Có thể đổi thư mục bằng `KIT_OTA_RELEASE_DIR`. Giữ file cùng bản sao DB nếu cần khôi phục kho release.

Bật MQTT và đặt `KIT_OTA_ORIGIN` là origin HTTPS mà kit truy cập được, ví dụ `https://kit.example.test`. Dùng chứng chỉ được bộ CA của ESP-IDF tin cậy. Bảo đảm proxy chuyển tiếp request body đến 4.128.768 byte và không ghi URL `/api/ota/downloads/<token>` vào log truy cập. `KIT_WEB_ORIGIN` vẫn phục vụ kiểm tra origin của trình duyệt. Không cần thêm topic ACL mới cho OTA.

| API | Hợp đồng |
| --- | --- |
| `GET /api/admin/ota/releases` | Danh sách release của tài khoản hiện tại |
| `POST /api/admin/ota/releases` | Body nhị phân `application/octet-stream`, header `X-Firmware-Version`, `X-Firmware-SHA256`, cookie và CSRF. Server tính lại kích thước/hash, kiểm header chip, phiên bản và dấu tương thích MQTT/rollback, trả 201 cùng metadata |
| `GET /api/admin/devices/:id/ota` | Lịch sử và tiến độ của kit thuộc tài khoản |
| `POST /api/admin/devices/:id/ota` | Body `{release_id}`, CSRF, ownership, kit MQTT có heartbeat mới và báo `ready`, trả 202 |
| `GET /api/ota/downloads/:token` | Link HTTPS một lần, hết hạn 90 giây, trả tệp với `Content-Length` và `Cache-Control: no-store` |

Trên trang kit, chọn ảnh app `.bin`, nhập đúng phiên bản trong ảnh, lưu và chọn bản vừa lưu. Kiểm tra SHA-256 rồi xác nhận kích hoạt. UI lấy tiến độ khoảng 1,5 giây một lần. Khi kit đã bắt đầu tải, backend chặn thao tác reset đăng ký cho tới khi lượt OTA kết thúc.

Điều kiện trước thử trên bo: đã có firmware chứa updater, bootloader **đang cài** hỗ trợ rollback, ô app hiện tại được chọn và có trạng thái `VALID`. Firmware từ build mặc định báo `disabled` hoặc `valid` và từ chối kích hoạt. Chỉ bật `CONFIG_KIT_OTA_ALLOW_ACTIVATION=y` trong build dành riêng cho bo đã kiểm tra điều kiện. Bật cờ lúc build không đổi bootloader trên bo. Xem [hướng dẫn firmware](../../firmware/kit-console/README.md#ota-qua-wi-fi).

## Tự mở cửa và lịch sử ra vào (schema 10)

Trong tab **Cửa**, bật công tắc **Quyền mở cửa** để cấp quyền ngay đến khi thu hồi, tắt để thu hồi. Công tắc chỉ đổi trạng thái khi máy chủ xác nhận. Với quyền chưa có hiệu lực hoặc đã hết hạn, chọn **Hủy quyền theo lịch** để bỏ lịch cũ. Bật công tắc sẽ thay lịch cũ bằng quyền không giới hạn thời gian. Nếu ngõ ra tắt và có lượt mô phỏng, chọn **Khóa mô phỏng** để kết thúc. Trạng thái mô phỏng chỉ lưu trong RAM của server theo phiên khởi động kit.

Các bảng lịch sử ở **Cửa**, **Lịch sử ra vào** và **Khuôn mặt** mặc định hiển thị 5 dòng mỗi trang. Dùng mũi tên cuối bảng để chuyển trang. Đổi giữa 5 và 10 dòng sẽ về trang đầu và giữ bộ lọc. Hai bảng ở **Khuôn mặt** phân trang độc lập trong số bản ghi gần nhất đã tải.

Cập nhật backend trước web để phân trang lệnh mở khóa. `GET /api/kits/:id/door/commands` nhận `limit` (1–100, mặc định 20) và `offset` (0–100000, mặc định 0). Trường `has_more` cho biết còn trang sau. Thời gian chờ mở khóa tính theo lệnh vừa hoàn tất, độc lập với trang đang xem.

Công tắc **Bật tự mở cửa** lưu ngay qua `PUT /api/kits/:id/door/settings`, chỉ nhận `auto_unlock_enabled` kiểu boolean. Mặc định tắt. Tab **Cửa** làm mới cấu hình và quyền mỗi 5 giây. Lượt nhận diện hợp lệ khi đang mở vẫn ghi nhận quyền, không phát thêm lệnh.

## Mở khóa cửa từ xa

Dừng backend, sao lưu DB, chạy `KIT_MIGRATION_UPGRADE=1 npm run db:migrate --prefix tools/kit-console` bằng tài khoản migrator và cấp lại quyền runtime cho schema 10. Cập nhật backend, web rồi firmware cùng đợt. Tải lại tab cũ. Kit còn giao thức cửa v1 sẽ báo cần cập nhật firmware.

**Mở khóa** gửi `POST /api/kits/:id/door/unlock` với `{"confirm":"MO-CUA"}`. **Khóa cửa** gửi `POST /api/kits/:id/door/lock` với `{}`. Cả hai kiểm tra phiên quản trị, CSRF, quyền sở hữu, lệnh đang chờ và giới hạn 6 lệnh mỗi loại mỗi phút. Mở bằng web hoặc khuôn mặt đều giữ mở khi mất mạng. Muốn khóa từ xa phải chờ có mạng. Cảnh báo sau 10 phút không tự khóa.

Web đọc trạng thái ngõ ra từ heartbeat trực tiếp. Thời điểm mở lấy theo giờ phát lệnh tương ứng với `open_command_id`, nếu thiếu thì lấy lúc backend thấy trạng thái mở. Lịch sử lệnh cũ vẫn hiện số giây. Thống kê mở từ xa chỉ tính lệnh mở thành công. [Giao thức MQTT](../../docs/reference/kit-console-mqtt-protocol.md#mở-khóa-từ-xa--doorunlock)

Để mô phỏng qua MQTT, đặt `KIT_MQTT_ENABLED=1`, `KIT_SIM_DEVICE_ID` trùng ID kit thử đã ghép nối và cấu hình TLS/ACL riêng cho kit thử ở các biến `KIT_MQTT_*` ngoài Git. Chạy `npm run simulate --prefix tools/kit-console`. Simulator phát presence, trả `triggered` khi mở và `completed` khi khóa; đặt `KIT_SIM_DOOR_ERROR` thành một mã lỗi MQTT cửa (chẳng hạn `DOOR_COOLDOWN`) để thử kết quả `failed`. Dùng broker thử và kit mô phỏng riêng để tránh trùng Client ID với bo thật.
