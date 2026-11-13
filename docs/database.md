# Database PostgreSQL

## Phạm vi triển khai

Repository có schema PostgreSQL (yêu cầu phiên bản 16 trở lên), script phân quyền và kiểm thử SQL. Web server Kit Console đã dùng schema này để ghép nối/kết nối kit và gửi lệnh kiểm thử. MQTT consumer, backend điều khiển cửa và firmware nhận diện/điều khiển cửa chưa được triển khai. Các bước đồng bộ bên dưới là hợp đồng cần triển khai, chưa phải hành vi tự động của database.

Mẫu khuôn mặt nằm trên ESP32. Schema không lưu ảnh, embedding, PIN, mật khẩu Wi-Fi hoặc token nguyên bản; `devices` lưu hash token/mã ghép nối. Tài khoản đăng nhập dashboard và cơ chế bảo vệ PIN cần thiết kế riêng.

Kit Console dùng trực tiếp các bảng `door` bên dưới, không có schema/bảng riêng cho Wi-Fi hoặc LCD. Xem [hướng dẫn cài đặt và chuyển SQLite](../tools/kit-console/README.md) và [báo cáo kiểm thử](tests/kit-console-postgresql.md).

## Các bảng

| Bảng | Vai trò và quy tắc |
| --- | --- |
| `door.users` | UUID, tên, trạng thái `active/disabled`, thời gian tạo/cập nhật. |
| `door.devices` | ID text do kit gửi (`kit-...`), tên cửa, trạng thái, lần liên lạc cuối, phiên bản quyền mong muốn và đã xác nhận. Mỗi thiết bị tương ứng một cửa; có hash token/mã ghép nối, paired, firmware/IP và lần liên lạc. UUID cũ được bảo toàn dưới dạng chuỗi khi nâng cấp. |
| `door.access_permissions` | Một quyền hiện hành cho mỗi cặp người dùng–thiết bị; trạng thái `active/revoked`, khoảng hiệu lực tùy chọn. Khoảng hiệu lực là `[valid_from, valid_until)`; NULL nghĩa là không giới hạn đầu tương ứng. |
| `door.access_events` | UUID do thiết bị tạo, thiết bị, người dùng tùy chọn, phương thức, kết quả, giờ xảy ra tùy chọn và giờ backend nhận. Chỉ thêm/đọc bằng vai trò backend. |
| `door.device_commands` | Lệnh `enroll_face/delete_face/sync_permissions/display_text`, đích, thời hạn, trạng thái, phiên bản quyền đích và mã lỗi. Không có payload JSON tùy ý chứa bí mật. |

Định nghĩa nền ở [001](../database/migrations/001_initial.sql), thay đổi cho web server ở [002](../database/migrations/002_server_devices.sql). Thiết bị dùng ID kit trực tiếp, không ánh xạ UUID; user/sự kiện/lệnh nghiệp vụ vẫn dùng UUID. `device_commands.request_id` giữ khóa chống trùng của giao thức, UNIQUE theo thiết bị. Payload `display_text` chỉ dùng kiểm thử, không có bảng LCD riêng. `door.schema_migrations` ghi phiên bản 1 và 2. Các khóa ngoại dùng `RESTRICT`; không có xóa dây chuyền. Trigger cập nhật `updated_at`. Backend không được sửa ID, thời gian tạo, nội dung lịch sử hoặc đích của lệnh đã tạo; không có DELETE/TRUNCATE. Thời gian tạo lệnh có thể chỉ định khi INSERT để phục vụ nhập lịch sử; UPDATE thời gian vẫn bị chặn. Reader không đọc được token_hash/code_hash.

## Phân quyền và cài đặt

Tách instance dev/test khỏi instance dữ liệu thật; chỉ dùng dữ liệu giả trong môi trường phát triển. Không để chuỗi kết nối thật trong repository hoặc môi trường Codex. `.gitignore` không phải cơ chế chặn đọc bí mật.

Script bootstrap tạo ba nhóm quyền NOLOGIN: `door_owner` sở hữu schema; `door_backend` chạy ứng dụng; `door_reader` đọc báo cáo. Quản trị viên tạo tài khoản LOGIN và cấp đúng nhóm ngoài repository. Tài khoản backend không được là superuser, có quyền tạo role/database, sở hữu database/bảng hoặc là thành viên của `door_owner`. Dev/test/prod phải có thông tin kết nối và tài khoản riêng.

Trong instance riêng, quản trị viên tạo database trống, chuyển quyền sở hữu database cho `door_owner`, thu hồi quyền CREATE trên schema `public` và giới hạn CONNECT theo tài khoản. Không dùng database đang chứa dữ liệu cho hướng dẫn khởi tạo này.

Ví dụ chạy bằng các PostgreSQL service đã cấu hình bên ngoài repository (không chứa mật khẩu trong lệnh):

```sh
psql 'service=door_test_admin' -X -v ON_ERROR_STOP=1 -f database/bootstrap_roles.sql
psql 'service=door_test_migrator' -X -v ON_ERROR_STOP=1 -c 'SET ROLE door_owner' -f database/migrations/001_initial.sql
psql 'service=door_test_migrator' -X -v ON_ERROR_STOP=1 -c 'SET ROLE door_owner' -f database/migrations/002_server_devices.sql
psql 'service=door_test_migrator' -X -v ON_ERROR_STOP=1 -c 'SET ROLE door_owner' -f database/grants.sql
psql 'service=door_test_admin' -X -v ON_ERROR_STOP=1 -f database/tests/schema.sql
```

Service migrator phải kết nối tài khoản được phép `SET ROLE door_owner`. Service quản trị test cần chuyển được sang cả ba nhóm quyền; không cấp quyền này cho backend thật. Bộ test tự chuyển vai trò và rollback toàn bộ dữ liệu giả, kể cả hàm tạm dùng kiểm tra quyền mặc định.

Bootstrap chạy một lần mỗi instance; migration chạy một lần mỗi database và thất bại nếu schema đã tồn tại. Ghi nhận migration đã áp dụng trong quy trình triển khai; hiện chưa có migration runner. Mỗi migration có transaction. Với database đã áp dụng 001, chỉ chạy 002 rồi grants; dừng writer và có backup đã kiểm chứng trước ALTER TYPE. 002 giữ ID cũ bằng cast text, tái tạo FK trong transaction, không xóa hàng/cột. Có thể khóa/ghi lại bảng, lock timeout 5 giây; khi lỗi toàn bộ migration rollback. Không có script tự động reset hoặc rollback xóa bảng; sửa schema bằng migration tiếp theo sau khi kiểm tra bản sao lưu. `grants.sql` có thể áp dụng lại; migration thêm bảng phải cấp quyền cụ thể, không tự mở quyền ghi. Lệnh thu hồi EXECUTE mặc định áp dụng cho mọi hàm mới do `door_owner` tạo trong database, vì quyền mặc định từ PUBLIC là global, không thể thu hồi chỉ theo schema.

## Đồng bộ quyền và lệnh

1. Khi thay đổi quyền, backend mở transaction và khóa hàng thiết bị bằng `SELECT ... FOR UPDATE`. Cập nhật quyền, tăng `desired_permissions_version`, tạo lệnh `sync_permissions` với phiên bản mới và thời hạn rồi commit. Phiên bản tính theo toàn bộ tập quyền của cửa, không tính riêng từng người.
2. Bản chụp quyền phải được đọc nhất quán cùng phiên bản; chỉ bao gồm người dùng `active`, quyền `active` và thông tin thời hạn. Khi vô hiệu hóa người dùng, phải cập nhật đồng bộ cho mọi thiết bị liên quan trong cùng transaction; khóa thiết bị theo thứ tự ID để giảm deadlock. Database chưa tự thực hiện quy trình này bằng trigger.
3. Worker gửi lệnh sau commit, giữ nguyên UUID khi gửi lại. Trạng thái `sent` chỉ biểu thị đã gửi; `acknowledged` biểu thị thiết bị đã xác nhận thực hiện. Thiết bị lưu kết quả theo UUID để chống thực hiện lại, từ chối lệnh hết hạn và bản quyền cũ. Snapshot phải được áp dụng nguyên tử trước khi xác nhận.
4. Backend xác thực nguồn MQTT, kiểm tra thiết bị và phiên bản khớp lệnh, rồi cập nhật xác nhận trong transaction. Dùng giá trị lớn nhất giữa phiên bản đã xác nhận và phiên bản ACK hợp lệ để ACK cũ không làm lùi trạng thái. Không coi ACK của lệnh đăng ký/xóa mặt là ACK quyền.
5. Chuyển trạng thái dự kiến: `pending → sent → acknowledged/failed`; `pending/sent → expired` khi quá hạn. Cho phép ACK đến trước lúc worker ghi `sent`, nhưng không để worker ghi đè trạng thái cuối; dùng UPDATE có điều kiện trạng thái. Timeout không chứng minh thiết bị chưa thực hiện lệnh; cần đối soát trước khi tạo yêu cầu đăng ký/xóa mới. Kiểm tra chuyển trạng thái và thời hạn thuộc backend, các CHECK chỉ bảo vệ hình dạng bản ghi.

Quyền backend có thể UPDATE nhiều hàng; phân quyền không chặn mọi lỗi logic. Các thao tác thay đổi quyền phải có giới hạn phạm vi, transaction và kiểm thử backend. Vô hiệu hóa thiết bị trên server không thể tự ngăn cửa ngoại tuyến hoạt động. Chính sách quyền cũ, thời gian tin cậy và hành vi khi mất điện vẫn cần quyết định và kiểm thử trên phần cứng.

## Nhận sự kiện

Backend kiểm tra nguồn thiết bị rồi INSERT với `ON CONFLICT (id) DO NOTHING`. UUID phải giữ nguyên qua lần gửi lại và khởi động lại; khi trùng ID cần đối chiếu nội dung, cảnh báo nếu khác và không sửa lịch sử. `received_at` do database ghi; `occurred_at` để NULL nếu thiết bị chưa có giờ tin cậy. Người lạ có `user_id = NULL`. Sự kiện `granted` chỉ nói quyết định cho phép, không chứng minh cửa đã mở vật lý.

## Audit, sao lưu và kiểm thử

Chưa tạo `admin_audit_events`: trước khi quản lý quyền thật, cần quyết định tài khoản quản trị, thời hạn lưu và bổ sung migration audit với actor/action/target/outcome/request_id và thay đổi trước/sau đã lọc bí mật. Ghi audit cùng transaction thay đổi. Hiện schema chưa cung cấp khả năng truy vết người quản trị.

Lưu bản sao lưu bên ngoài repository và ngoài quyền xóa của backend/Codex. Dùng `pg_dump` định dạng custom với service sao lưu do quản trị viên cấu hình; sao lưu thêm cấu hình role bằng quy trình quản trị riêng. Thử `pg_restore` vào database trống tách biệt và đối chiếu dữ liệu trước khi dùng thật. Chưa cung cấp job tự động sao lưu hay chính sách xóa dữ liệu cá nhân/lịch sử; không coi vô hiệu hóa là xóa dữ liệu.

[Bộ kiểm thử SQL](../database/tests/schema.sql) dùng transaction rollback với dữ liệu giả để kiểm tra quyền trùng, thời hạn, khóa ngoại, phiên bản xác nhận, lệnh thiếu đích, chống ghi trùng sự kiện, luồng ghi hợp lệ bằng backend, quyền chống DELETE/TRUNCATE trên cả 5 bảng, chống sửa lịch sử/định danh/nội dung lệnh, chống CREATE/DROP và quyền mặc định của hàm mới. Chỉ chạy trong database test. Bộ này chưa kiểm thử concurrency, MQTT, đồng bộ ngoại tuyến hoặc phần cứng.

Ngày 02/11/2026 đã kiểm chứng trên PostgreSQL 16.15 trong cụm tạm tách biệt: khởi tạo từ database trống; áp dụng grants hai lần; chạy bộ SQL hai lần và xác nhận rollback không để lại dữ liệu; chạy lại migration bị từ chối mà vẫn giữ đủ 5 bảng; `pg_dump`/`pg_restore` sang database trống khác, đối chiếu dữ liệu giả và chạy lại bộ SQL thành công. Đây là kết quả kiểm thử thủ công; chưa có CI hoặc job sao lưu tự động.


## Lệnh kiểm thử qua web server

`display_text` dùng chung `device_commands`, bắt buộc `request_id` và `display_text` 1–128 byte, không có user/target_version. Ba loại lệnh nhận diện/quyền không được có payload/mã request của LCD và vẫn chịu CHECK đích như trước. `received` chỉ dành cho loại kiểm thử. Web server chỉ phát/xử lý kết quả của `display_text`; chưa có worker phát lệnh nhận diện.

| API/kit | Trạng thái lưu trong bảng chung |
| --- | --- |
| `sent` / `received` | `sent` / `received`, có `sent_at` |
| `display_flushed` | `acknowledged`, có `acknowledged_at` |
| `timeout` | `expired` |
| `disconnected` / `interrupted` | `failed`, error `DISCONNECTED` / `INTERRUPTED` |

Restart server chỉ kết thúc lệnh kiểm thử đang chờ, không sửa trạng thái lệnh nhận diện. Không tự phát lại và không tự xóa lịch sử. Thu hồi token giữ hàng devices, quyền và sự kiện; status disabled chặn đăng ký/xác thực/gửi lệnh mới trên server, không đảm bảo kit ngoại tuyến dừng hoạt động. Các hợp đồng đồng bộ quyền/nhận diện ở trên vẫn cần triển khai.
