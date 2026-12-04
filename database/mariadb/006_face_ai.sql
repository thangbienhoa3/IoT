-- MariaDB >=10.6. Chỉ thêm bảng cho Face AI (B5.3), không sửa bảng cũ 001–005.
-- Thời gian DATETIME(3) theo UTC, tất cả bảng InnoDB.
-- Dùng CREATE TABLE IF NOT EXISTS để chịu được kịch bản DDL bị ngắt giữa chừng.

CREATE TABLE IF NOT EXISTS device_users (
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_by_account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 PRIMARY KEY(device_id,user_id),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by_account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT,
 INDEX device_users_user_idx(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS device_face_state (
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 last_known_epoch BIGINT UNSIGNED NOT NULL DEFAULT 0,
 last_known_generation BIGINT UNSIGNED NOT NULL DEFAULT 0,
 last_health VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'healthy',
 last_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
 rollback_detected_at DATETIME(3) NULL,
 rollback_observed_epoch BIGINT UNSIGNED NULL,
 rollback_observed_generation BIGINT UNSIGNED NULL,
 rollback_cleared_at DATETIME(3) NULL,
 rollback_cleared_by_account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 FOREIGN KEY(rollback_cleared_by_account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS face_templates (
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 store_epoch BIGINT UNSIGNED NOT NULL,
 template_id INT UNSIGNED NOT NULL CHECK(template_id>=1),
 user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active' CHECK(status IN ('active','deleted')),
 enrolled_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 deleted_at DATETIME(3) NULL,
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 PRIMARY KEY(device_id,store_epoch,template_id),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 INDEX face_templates_active_idx(device_id,status,user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS face_commands (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 template_id INT UNSIGNED NULL,
 command_type ENUM('face.enroll','face.delete_template','face.delete_user','face.wipe','face.sync') NOT NULL,
 target_boot_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(target_boot_id REGEXP '^[A-Za-z0-9_-]{1,64}$'),
 expected_epoch BIGINT UNSIGNED NULL,
 expected_generation BIGINT UNSIGNED NULL,
 capture_timeout_s SMALLINT UNSIGNED NULL CHECK(capture_timeout_s IS NULL OR capture_timeout_s BETWEEN 10 AND 60),
 allow_recovery TINYINT(1) NOT NULL DEFAULT 0 CHECK(allow_recovery IN (0,1)),
 cursor_value BIGINT UNSIGNED NULL,
 status ENUM('pending','sent','capturing','completed','failed','unconfirmed','timed_out') NOT NULL DEFAULT 'pending',
 error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 result_template_id INT UNSIGNED NULL,
 result_removed INT UNSIGNED NULL,
 result_epoch BIGINT UNSIGNED NULL,
 result_generation BIGINT UNSIGNED NULL,
 issued_at DATETIME(3) NOT NULL,
 command_expires_at DATETIME(3) NOT NULL,
 result_expires_at DATETIME(3) NOT NULL,
 dispatched_at DATETIME(3) NULL,
 finished_at DATETIME(3) NULL,
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 FOREIGN KEY(account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT,
 INDEX face_commands_dispatch_idx(status,command_expires_at),
 INDEX face_commands_device_idx(device_id,issued_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS face_events (
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 event_id VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(event_id REGEXP '^[A-Za-z0-9_-]{1,96}$'),
 boot_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(boot_id REGEXP '^[A-Za-z0-9_-]{1,64}$'),
 event_type ENUM('face.recognized','face.unknown','face.ambiguous') NOT NULL,
 user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 template_id INT UNSIGNED NULL,
 score DOUBLE NULL,
 margin DOUBLE NULL,
 store_epoch BIGINT UNSIGNED NOT NULL,
 generation BIGINT UNSIGNED NOT NULL,
 seq INT UNSIGNED NOT NULL CHECK(seq>=1),
 occurred_at DATETIME(3) NULL,
 received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(device_id,event_id),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 INDEX face_events_device_time_idx(device_id,received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS event_dedup (
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 event_id VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(event_id REGEXP '^[A-Za-z0-9_-]{1,96}$'),
 event_type VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 payload_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(payload_sha256 REGEXP '^[0-9a-f]{64}$'),
 received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(device_id,event_id),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 INDEX event_dedup_time_idx(device_id,received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO schema_migrations VALUES(6);
