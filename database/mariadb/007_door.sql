-- MariaDB >=10.6. Nhật ký mở khóa từ xa, thời gian UTC.
CREATE TABLE IF NOT EXISTS door_commands (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 target_boot_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(target_boot_id REGEXP '^[A-Za-z0-9_-]{1,64}$' AND target_boot_id NOT REGEXP '[^A-Za-z0-9_-]'),
 duration_ms SMALLINT UNSIGNED NOT NULL CHECK(duration_ms BETWEEN 500 AND 5000),
 status ENUM('pending','sent','triggered','completed','failed','timed_out','unconfirmed') NOT NULL DEFAULT 'pending',
 error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 issued_at DATETIME(3) NOT NULL,
 command_expires_at DATETIME(3) NOT NULL,
 result_expires_at DATETIME(3) NOT NULL,
 dispatched_at DATETIME(3) NULL,
 triggered_at DATETIME(3) NULL,
 finished_at DATETIME(3) NULL,
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 FOREIGN KEY(account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT,
 INDEX door_commands_dispatch_idx(status,command_expires_at),
 INDEX door_commands_device_idx(device_id,issued_at),
 CHECK(command_expires_at > issued_at AND result_expires_at > command_expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO schema_migrations VALUES(7);
