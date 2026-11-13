# Gỡ SQLite/PostgreSQL cũ — 13/11/2026

Người dùng xác nhận cho phép bỏ SQLite/PostgreSQL vì chưa có dữ liệu quan trọng. Bản hiện tại chỉ duy trì MariaDB; dữ liệu MariaDB và ghép nối kit đã chuyển trước đó được giữ nguyên. Không commit/push.

## Thay đổi

- Gỡ `src/import-sqlite.ts`, `src/import-postgresql.ts`, lệnh npm/script local nhập dữ liệu và dependency `pg`/`@types/pg` cùng các package phụ thuộc riêng của chúng.
- Gỡ schema/migration/grants/test SQL PostgreSQL trong `database/` và `scripts/test-kit-postgresql.sh`; schema hiện hành là [MariaDB 001](../../database/mariadb/001_initial.sql).
- Gỡ test importer SQLite/PostgreSQL. Giữ các ca hồi quy server và bổ sung lại ca migration MariaDB từ chối đích có dữ liệu, đối chiếu toàn bộ hàng thiết bị/lệnh trước và sau.
- Dừng cụm riêng `.local/kit-console/postgresql/data` bằng `pg_ctl -m fast -w stop`, sau đó xóa thư mục cụm riêng. Xóa `.local/kit-console/console.sqlite`, database `hardware-console.sqlite` và hai file WAL/SHM trong session `hardware-20261112-174545`. Không gỡ PostgreSQL/SQLite đã cài trên máy hoặc tác động instance khác.
- Giữ bản sao SQLite `sqlite-before-postgresql-20261113-180305.sqlite` cùng sidecar và dump `mariadb-transition-20261113-192753/postgresql-before.dump` ngoài Git. Giữ báo cáo/hash lịch sử; các đường dẫn nguồn trong bằng chứng cũ thuộc mốc mã cũ.
- Cập nhật README gốc, README server, tài liệu database, mục lục hướng dẫn và kế hoạch tiến độ.

## Kiểm tra

- `npm run build --prefix tools/kit-console`: TypeScript và Vite đạt.
- `bash scripts/test-kit-mariadb.sh`: **28/28 pass**, không fail/skip, MariaDB 10.6.28; database giả tạm riêng. Log/data giữ tại `/private/tmp/kit-console-maria.kxA2jn`; cụm test đã dừng.
- Lần chạy test trong sandbox bị chặn bind Unix socket; chạy lại ngoài sandbox sau phê duyệt đã đạt. Dừng PostgreSQL cũng cần quyền ngoài sandbox để gửi signal.
- `git diff --check`, kiểm tra cú pháp shell và rà soát dependency/import: đạt. Chỉ còn ví dụ URL PostgreSQL trong ca từ chối cấu hình sai, không có driver/importer PostgreSQL hoặc `node:sqlite` trong mã/test.

## Giới hạn và bước tiếp theo

Không flash/reset NVS hoặc thay pinout LCD/loa. Chưa kiểm tra lại kit/LCD thật, restore backup, mất nguồn hoặc tải dài hạn trong phiên này. Bộ test dùng thiết bị mô phỏng, không chứng minh phần cứng đã nghiệm thu. Bước tiếp theo vẫn là xác nhận LCD và đối chiếu điều kiện hosting theo kế hoạch; vận hành hiện hành xem [README server](../../tools/kit-console/README.md).
