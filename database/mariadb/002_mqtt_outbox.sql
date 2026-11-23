-- Chỉ thêm bảng; không sửa dữ liệu/bảng 001. DDL MariaDB có implicit commit.
CREATE TABLE mqtt_command_outbox (
 command_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 target_boot_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(target_boot_id REGEXP '^[A-Za-z0-9_-]{1,64}$'),
 payload TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK(JSON_VALID(payload) AND OCTET_LENGTH(payload) BETWEEN 1 AND 1024),
 dispatched_at DATETIME(3),
 broker_acked_at DATETIME(3),
 FOREIGN KEY(command_id) REFERENCES device_commands(id) ON DELETE RESTRICT,
 CHECK(broker_acked_at IS NULL OR dispatched_at IS NOT NULL),
 INDEX mqtt_outbox_dispatch_idx(dispatched_at,command_id)
) ENGINE=InnoDB;
CREATE INDEX commands_status_expiry_idx ON device_commands(status,expires_at);
INSERT INTO schema_migrations VALUES(2);
