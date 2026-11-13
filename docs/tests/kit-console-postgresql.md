# Kiểm thử web server dùng schema project — 13/11/2026

Server dùng PostgreSQL qua `pg` với schema `door`: ID kit chính là `door.devices.id`, lệnh kiểm thử dùng `door.device_commands` loại `display_text`. Không có schema/bảng LCD hoặc Wi-Fi riêng. Migration 001 giữ nguyên, thêm 002 cho nâng cấp. Không thay firmware/pinout, không triển khai worker nhận diện hay điều khiển khóa trong phiên này.

## Kết quả và cách tái hiện

macOS, Node.js 22.23.3, PostgreSQL 16.15 Homebrew, `pg` 8.16.3. TypeScript strict/Vite production build đạt. `bash scripts/test-kit-postgresql.sh` đạt **27 test, 27 pass, 0 fail, 0 skip**; trước test Node, script chạy thành công `database/tests/schema.sql` và `database/tests/server.sql` trong database riêng, mỗi bộ rollback dữ liệu giả.

Cụm PostgreSQL mới trong thư mục tạm 0700, chỉ Unix socket, giữ fsync. Mỗi fixture dùng database riêng. Test tạo role theo `database/bootstrap_roles.sql`, chạy 001→002→grants bằng `door_owner`; server dùng `door_backend`. Importer dùng tài khoản owner riêng để khóa bảng, không nới quyền DELETE/TRUNCATE cho backend. Cụm dừng sau test, data/log giữ để điều tra; không dùng dữ liệu/credentials vận hành.

Raw TAP lần cuối: `/private/tmp/kit-console-pg.xSdKaB/test.log`; SQL logs là `schema-setup.log`/`schema-test.log` cùng thư mục. [Metadata và hash](kit-console-postgresql-evidence.json). Lệnh tái hiện:

```sh
npm run build --prefix tools/kit-console
bash scripts/test-kit-postgresql.sh
```

Sandbox chặn shared memory của initdb; đã chạy cụm tạm ngoài sandbox sau phê duyệt. Vòng kiểm thử đầu của schema chung phát hiện backend không có quyền LOCK độc quyền bảng để import. Đã chuyển bước import sang migrator/owner, giữ nguyên hạn chế backend; bộ cuối chạy qua toàn bộ các ca.

## Các ca đã chạy

BE01–BE15 là 15 ca hồi quy: ghép nối, expiry/khóa/dùng lại mã, bảo vệ quản trị, UTF-8, chống request trùng, ACK muộn, heartbeat/thay session, token qua restart, 100 lệnh với kit giả, thu hồi token, frame sai, Host giả, queue đầy, restart không phát lại. API vẫn dùng trạng thái v1; bảng project lưu các trạng thái nghiệp vụ tương ứng.

| Ca | Đầu vào | Kết quả |
| --- | --- | --- |
| PG01 | 16 request giống nhau đồng thời | 1 hàng lệnh và 1 frame gửi |
| PG02 | 12 mã sai; 8 lần dùng mã đúng đồng thời | attempts=5; đúng 1 lần ghép nối thành công |
| PG03 | Mở server thứ hai | Bị từ chối trước recovery, lệnh đang `sent` giữ nguyên |
| PG04 | Nhập SQLite giả rồi nhập lại | Giữ ID/hash/paired/thời gian tạo/chữ Việt; nguồn trùng byte; lệnh chờ thành failed/INTERRUPTED; lần hai bị từ chối |
| PG05 | Lệnh nguồn không hợp lệ | Rollback cả thiết bị đã chèn, đích vẫn trống |
| PG06 | Đích không trống, có lệnh sent | Từ chối nhập, không chạy recovery trên đích |
| PG07 | Đóng kết nối lưu trữ của server | HTTP quản trị/WS auth trả 503 đã lọc; shutdown sạch |
| PG08 | Backend thử DDL/UPDATE version | Bị từ chối; không có CREATE hoặc membership owner |
| PG09 | Chạy migration 002 lần hai sau nhập | Bị từ chối, rollback giữ thiết bị/lịch sử |
| DOOR01 | Seed dữ liệu trên 001 rồi nâng cấp | Chuỗi UUID cũ, quyền, sự kiện, phiên bản quyền và lệnh face sent được giữ; FK vẫn chặn ID không tồn tại; không tạo schema kit_console |
| DOOR02 | Ghép nối kit-direct-id, gửi/ACK LCD rồi thu hồi và đăng ký lại | ID dùng trực tiếp; lệnh trong bảng chung thành acknowledged có timestamp; thu hồi giữ thiết bị/lệnh; token mới khác, không tạo hàng thiết bị thứ hai |
| DOOR03 | Vô hiệu hóa kit đang kết nối | Chặn xác thực/gửi lệnh/đăng ký lại; online=false; sweep đóng phiên |

SQL suite cũ tiếp tục xác minh quy tắc quyền, lịch sử và giới hạn backend. SQL suite mới kiểm tra ID kit, display payload bắt buộc/biên UTF-8, request trùng, sent→received→acknowledged, thu hồi giữ hàng, chống sửa ID/xóa dữ liệu, reader không đọc token_hash/code_hash.

## Quyết định và giới hạn

ACK `display_flushed` lưu thành `acknowledged`+timestamp; timeout thành `expired`; disconnected/interrupted thành `failed`+error. Startup recovery, query lịch sử và xử lý ACK chỉ áp dụng `display_text`; không sửa hoặc phát lệnh nhận diện. Không tự xóa lịch sử. [Hướng dẫn migration và nhập dữ liệu](../../tools/kit-console/README.md).

Tại thời điểm bộ host test này, chưa có PostgreSQL đích. Phiên tiếp theo đã thiết lập local, chuyển SQLite và xác nhận LCD thật, xem [báo cáo vận hành local](kit-console-postgresql-local-2026-11-13.md). Chưa thử restore backup, crash/mất điện trong migration/import, tải lâu dài, TLS/mạng database từ xa. Không build/test lại firmware vì firmware không đổi. Một server/importer trên mỗi database qua session lock; không hỗ trợ nhiều replica hay transaction-pooling proxy. Mất kết nối PostgreSQL cần restart server sau phục hồi. Các giới hạn HTTP/WS LAN, portal và phần cứng trước đó vẫn còn. ID kit/MAC không thay thế xác thực token; nhận diện không có nghĩa là chống giả mạo.
