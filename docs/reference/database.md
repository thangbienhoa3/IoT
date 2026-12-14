# Database project — MariaDB

Server hiện dùng **MariaDB >=10.6**, driver `mariadb`, bảng InnoDB và charset utf8mb4. Mã nguồn PostgreSQL cũ được lưu ở nhánh `features/kit-console-postgresql`, commit `1e0140a`; schema, script kiểm thử và importer SQLite/PostgreSQL đã được gỡ khỏi bản hiện tại.

Schema MariaDB mới nằm ở [001_initial.sql](../../database/mariadb/001_initial.sql). Database do quản trị viên/DirectAdmin tạo trước; mã dùng tên bảng trong database được cấu hình, không hardcode schema `door`. Vì vậy có thể dùng tên có prefix của hosting.

## Cấu trúc nghiệp vụ

| Bảng | Dữ liệu/quy tắc |
| --- | --- |
| `users` | UUID CHAR(36), display_name, active/disabled, created_at/updated_at. Không lưu ảnh, embedding, PIN hay password. |
| `devices` | ID kit VARCHAR(64) trực tiếp, name, active/disabled, last_seen_at, phiên bản quyền mong muốn/đã ACK; token_hash, paired (0/1), code_hash/expires/attempts, firmware/IP, timestamps. Không lưu Wi-Fi password hoặc token plaintext. |
| `access_permissions` | UUID, user/device FK, active/revoked, valid_from/valid_until tùy chọn, timestamps. UNIQUE(user_id,device_id), khoảng hiệu lực [from,until). |
| `access_events` | UUID do kit giữ khi gửi lại, device FK, user FK nullable, method face/pin/face_and_pin, result granted/denied, occurred_at nullable, received_at. Runtime chỉ thêm/đọc. Granted không chứng minh cửa mở vật lý. |
| `device_commands` | UUID, device/user FK, loại lệnh, trạng thái, target_version, timestamps/expiry/error; request_id/display_text chỉ cho lệnh kiểm thử. Không có bảng LCD riêng. |
| `door_commands` | UUID lệnh, kit, tài khoản quản trị, boot đích, hành động, thời lượng cũ, kết quả và mốc thời gian. Nhật ký mở khóa từ xa. |
| `schema_migrations` | Phiên bản MariaDB, hiện 7. Chỉ migrator ghi, runtime đọc. |

UUID là CHAR(36); mặc định UUID() cho user/quyền/lệnh, ID sự kiện do kit cung cấp. ID kit/request dùng ASCII collation ascii_bin, phân biệt hoa thường; ID chỉ gồm chữ/số/_/- dài 1–64, không dùng ID làm xác thực. Các FK dùng ON DELETE RESTRICT, không cascade. UNIQUE/constraints bảo vệ dữ liệu dù lỗi ứng dụng.

Timestamps dùng DATETIME(3), quy ước UTC. Connection đặt session UTC; Date bind chuyển thành chuỗi UTC có milliseconds, driver trả DATETIME dạng chuỗi, API epoch từ TIMESTAMPDIFF. `updated_at` dùng ON UPDATE CURRENT_TIMESTAMP(3), chỉ tự thay khi hàng đổi. BIGINT/DECIMAL chuyển sang Number có checkNumberRange, giá trị ngoài khoảng biểu diễn an toàn làm truy vấn thất bại thay vì làm tròn âm thầm.

## Lệnh và đồng bộ quyền

| Loại | Ràng buộc đích/payload |
| --- | --- |
| enroll_face/delete_face | Có user_id, không target_version/request_id/display_text |
| sync_permissions | Không user_id, có target_version >=0, không payload LCD |
| display_text | Không user_id/target_version, có request_id và text 1–128 byte UTF-8 không trắng |

Trạng thái bảng: pending/sent/received/acknowledged/failed/expired; received chỉ dùng display_text. expires_at phải lớn hơn created_at, sent/received có sent_at, acknowledged luôn có acknowledged_at, error_code chỉ khi failed. UNIQUE(device_id,request_id) chống trùng lệnh giao thức; request_id NULL cho lệnh nghiệp vụ.

API kit giữ tên kết quả v1: display_flushed→acknowledged; timeout→expired; disconnected/interrupted→failed với error tương ứng. Server chỉ phát/xử lý/recover display_text, không tự phát lại hoặc sửa lệnh nhận diện. Không tự xóa lịch sử. Thu hồi ghép nối đặt token NULL/paired=0, giữ thiết bị, quyền, sự kiện và lệnh; disabled chặn xác thực/đăng ký/lệnh mới trên server. Kit ngoại tuyến vẫn cần cơ chế thu hồi quyền riêng.

Worker đồng bộ quyền chưa triển khai. Hợp đồng của worker: transaction khóa hàng thiết bị FOR UPDATE khi đổi quyền, tăng desired version và tạo lệnh sync cùng transaction; snapshot quyền nhất quán; ACK hợp lệ chỉ tăng acknowledged version, không vượt desired. Không coi CHECK hoặc ALTER schema là đã thực hiện đồng bộ. Mở cửa theo nhận diện/PIN và chống giả mạo vẫn thuộc các mốc riêng.

## Nhật ký mở khóa từ xa

[Migration 010](../../database/mariadb/010_door_latch.sql) thêm `action` với hai giá trị `unlock` và `lock`. Lệnh cũ nhận `unlock` và giữ thời lượng. Lệnh mới có `duration_ms=NULL`. Cột `device_door_settings.auto_unlock_duration_ms` vẫn còn trong DB nhưng ứng dụng không dùng nữa. Chỉ `pending` và `sent` còn chờ kết quả. Thống kê mở từ xa loại trừ `action='lock'`. Khi nhận diện hợp lệ lúc đang mở, `access_events` ghi `granted` với `door_command_id=NULL`.

[Migration 007](../../database/mariadb/007_door.sql) thêm `door_commands` và bản ghi phiên bản. Bảng ràng buộc `duration_ms` trong 500–5.000 ms, khóa ngoại kit/tài khoản và lưu các mốc theo UTC. Nhật ký `access_events` tiếp tục chứa các sự kiện quyền truy cập tại kit.

Backend ghi lệnh và `dispatched_at` trong một transaction. Publish MQTT một lần sau COMMIT. PUBACK đưa lệnh `pending` sang `sent`; kết quả đúng ID và boot đích xác nhận `triggered`, `completed` hoặc `failed`. Lệnh chưa có kết luận sau `result_expires_at` chuyển `unconfirmed`; kết quả hợp lệ đến muộn có thể bổ sung bằng chứng. Callback publish báo lỗi chỉ ghi sự kiện vận hành `DOOR_PUBLISH_FAILED` gắn mã kit (chủ kit xem được qua `GET /api/admin/devices`) và giữ lệnh `pending`, vì không biết kit đã nhận lệnh hay chưa. Lệnh tự mở cửa chỉ ghi `dispatched_at` sau khi qua kiểm tra lại, rồi kiểm tra lại presence và đồng hồ một lần nữa sau lần ghi đó. Không còn hợp lệ, hoặc backend từ chối gửi, thì lệnh thành `failed` với `dispatched_at=NULL` và đúng lý do (`MQTT_OFFLINE`, `BOOT_MISMATCH`, `COMMAND_EXPIRED`, `DOOR_DISABLED`, `DOOR_BUSY`, `OTA_BUSY`, `OTA_PENDING_VERIFY`, `FACE_STORE_UNTRUSTED`...). Lỗi DB sau COMMIT mà trước publish đánh `failed DISPATCH_ERROR`. Khi hết `result_expires_at`, lệnh còn `dispatched_at=NULL` (chưa từng giao cho MQTT) thành `failed DISPATCH_ERROR` thay vì `unconfirmed`. Runtime được SELECT và ghi các cột đã liệt kê trong [grant-runtime.ts](../../tools/kit-console/src/grant-runtime.ts).

## Khởi tạo và phân quyền

Theo [README server](../../tools/kit-console/README.md), tạo database trống và cấu hình ngoài repository rồi chạy `npm run db:migrate --prefix tools/kit-console`. Chế độ khởi tạo từ chối đích có bảng sẵn. Với schema 1–9, dừng backend và dùng `KIT_MIGRATION_UPGRADE=1` theo hướng dẫn vận hành, rồi cấp lại quyền runtime. **MariaDB DDL tự commit**, không bảo đảm rollback migration khi lỗi giữa chừng; không dùng lại đích đã tạo dở mà chưa đối soát và có phương án xử lý. Không có script DROP/TRUNCATE/reset tự động. Chỉ ghi version sau khi tạo đủ bảng.

Tách migrator khỏi runtime. Helper [grant-runtime.ts](../../tools/kit-console/src/grant-runtime.ts) cấp runtime SELECT và INSERT/UPDATE theo cột; không DELETE/TRUNCATE/DDL, không sửa ID/created_at/payload lệnh hoặc lịch sử sự kiện. Reader chỉ đọc cột devices công khai, không token_hash/code_hash. Không đưa credentials vào SQL/Git. DirectAdmin có thể hạn chế GRANT theo cột; phải kiểm tra quyền thực tế khi triển khai, không tự dùng ALL PRIVILEGES cho server.

Server giữ một connection và GET_LOCK theo database để chỉ một instance hoạt động, xử lý thao tác HTTP/WS/timer tuần tự. Named lock tồn tại qua transaction, không phải khóa bảo mật ngăn tài khoản quản trị; cần phân quyền thực tế. Database từ xa bắt buộc TLS xác minh chứng chỉ; local socket đặt thư mục 0700 và không mở TCP.

## Dữ liệu cũ, backup và kiểm thử

Bản hiện tại chỉ hỗ trợ MariaDB; không còn công cụ nhập SQLite/PostgreSQL. Dữ liệu MariaDB đã chuyển trước đó được giữ nguyên; cụm PostgreSQL và các file SQLite chạy local cũ đã được xóa theo xác nhận ngày 13/11/2026. Báo cáo và bản sao lưu lịch sử vẫn được giữ để tra cứu.

Với MariaDB cần logical backup/snapshot phù hợp và restore vào database riêng để kiểm chứng; backup cùng ổ không bảo vệ khi hỏng ổ. Chưa có job backup/retention/audit quản trị hoặc phép thử restore.

[Báo cáo MariaDB](../tests/kit-console-mariadb.md) tách host test, chuyển dữ liệu local và ACK của kit thật; không coi build/host test là phần cứng đã nghiệm thu. Các bằng chứng PostgreSQL trước chuyển đổi được giữ riêng trong docs/tests.
