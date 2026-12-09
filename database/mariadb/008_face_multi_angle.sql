-- MariaDB >=10.6. Đăng ký khuôn mặt 5 góc: chỉ thêm cột và nới CHECK, không xóa dữ liệu.
-- Mẫu/lệnh cũ giữ pose_tag/enroll_mode NULL (đăng ký 1 góc trước v8).
ALTER TABLE face_templates
 ADD COLUMN IF NOT EXISTS pose_tag VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL
  CHECK(pose_tag IS NULL OR pose_tag IN ('front','left','right','up','down'));

-- CHECK mức cột của 006 nằm trong định nghĩa cột (DROP CONSTRAINT không gỡ được trên 10.6):
-- MODIFY giữ nguyên kiểu SMALLINT UNSIGNED NULL, chỉ nới khoảng lên 10..90 s cho multi_5.
ALTER TABLE face_commands
 MODIFY COLUMN capture_timeout_s SMALLINT UNSIGNED NULL
  CHECK(capture_timeout_s IS NULL OR capture_timeout_s BETWEEN 10 AND 90),
 ADD COLUMN IF NOT EXISTS enroll_mode VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL
  CHECK(enroll_mode IS NULL OR enroll_mode IN ('single','multi_5')),
 ADD COLUMN IF NOT EXISTS result_template_count TINYINT UNSIGNED NULL
  CHECK(result_template_count IS NULL OR result_template_count BETWEEN 1 AND 5);

INSERT IGNORE INTO schema_migrations VALUES(8);
