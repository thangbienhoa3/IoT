-- MariaDB >=10.6. Chỉ thêm cột lưu khóa TOTP (mã hóa AES-256-GCM) và bước chống dùng lại mã.
ALTER TABLE admin_accounts
 ADD COLUMN totp_secret VARBINARY(64) NULL,
 ADD COLUMN totp_last_step BIGINT NULL;

INSERT INTO schema_migrations VALUES(12);
