-- Chạy một lần bởi quản trị viên trong instance riêng của dự án.
-- Không tạo LOGIN hoặc mật khẩu trong repository.
BEGIN;
CREATE ROLE door_owner NOLOGIN;
CREATE ROLE door_backend NOLOGIN;
CREATE ROLE door_reader NOLOGIN;
COMMIT;
