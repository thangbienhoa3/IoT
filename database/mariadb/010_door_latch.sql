-- Giữ thời lượng của các lệnh v1. Lệnh v2 không có thời hạn mở.
ALTER TABLE door_commands
 ADD COLUMN action ENUM('unlock','lock') NOT NULL DEFAULT 'unlock',
 MODIFY COLUMN duration_ms SMALLINT UNSIGNED NULL CHECK(duration_ms BETWEEN 500 AND 5000);

INSERT INTO schema_migrations VALUES(10);
