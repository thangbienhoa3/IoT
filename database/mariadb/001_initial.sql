-- MariaDB >=10.6, database đích do quản trị viên/DirectAdmin tạo trước.
-- Chỉ áp dụng vào database trống. DDL auto-commit; không coi BEGIN là rollback DDL.
-- Thời gian DATETIME(3) theo UTC, tất cả bảng InnoDB.
CREATE TABLE users (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY DEFAULT (UUID()),
 display_name VARCHAR(255) NOT NULL CHECK (CHAR_LENGTH(TRIM(display_name))>0),
 status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE devices (
 id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY CHECK(id REGEXP '^[a-zA-Z0-9_-]{1,64}$'),
 name VARCHAR(255) NOT NULL CHECK(CHAR_LENGTH(TRIM(name))>0),
 status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
 last_seen_at DATETIME(3),
 desired_permissions_version BIGINT NOT NULL DEFAULT 0 CHECK(desired_permissions_version>=0),
 acknowledged_permissions_version BIGINT NOT NULL DEFAULT 0,
 token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin CHECK(token_hash REGEXP '^[0-9a-f]{64}$'),
 paired TINYINT NOT NULL DEFAULT 0 CHECK(paired IN (0,1)),
 code_hash VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '' CHECK(code_hash='' OR code_hash REGEXP '^[0-9a-f]{64}$'),
 expires BIGINT NOT NULL DEFAULT 0 CHECK(expires BETWEEN 0 AND 9007199254740991),
 attempts INT NOT NULL DEFAULT 0 CHECK(attempts>=0),
 firmware VARCHAR(64) NOT NULL DEFAULT '',
 ip VARCHAR(64) NOT NULL DEFAULT '',
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 CHECK(acknowledged_permissions_version BETWEEN 0 AND desired_permissions_version),
 CHECK(paired=0 OR token_hash IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE access_permissions (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY DEFAULT (UUID()),
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
 valid_from DATETIME(3), valid_until DATETIME(3),
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 UNIQUE(user_id,device_id),
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 CHECK(valid_from IS NULL OR valid_until IS NULL OR valid_until>valid_from),
 INDEX permissions_device_idx(device_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE access_events (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
 method VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(method IN ('face','pin','face_and_pin')),
 result VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(result IN ('granted','denied')),
 occurred_at DATETIME(3), received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 INDEX events_device_time_idx(device_id,received_at), INDEX events_user_time_idx(user_id,received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE device_commands (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY DEFAULT (UUID()),
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
 command_type VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(command_type IN ('enroll_face','delete_face','sync_permissions','display_text')),
 status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sent','received','acknowledged','failed','expired')),
 target_version BIGINT,
 request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin CHECK(request_id REGEXP '^[a-zA-Z0-9_-]{1,64}$'),
 display_text TEXT,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 expires_at DATETIME(3) NOT NULL, sent_at DATETIME(3), acknowledged_at DATETIME(3),
 error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin,
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
 UNIQUE(device_id,request_id),
 CHECK(expires_at>created_at),
 CHECK((command_type='sync_permissions' AND user_id IS NULL AND target_version IS NOT NULL AND target_version>=0)
  OR(command_type IN ('enroll_face','delete_face') AND user_id IS NOT NULL AND target_version IS NULL)
  OR(command_type='display_text' AND user_id IS NULL AND target_version IS NULL)),
 CHECK((command_type='display_text' AND request_id IS NOT NULL AND display_text IS NOT NULL AND OCTET_LENGTH(display_text) BETWEEN 1 AND 128 AND CHAR_LENGTH(TRIM(display_text))>0)
  OR(command_type<>'display_text' AND display_text IS NULL AND request_id IS NULL)),
 CHECK(status<>'received' OR command_type='display_text'),
 CHECK((status='acknowledged')=(acknowledged_at IS NOT NULL)),
 CHECK(status NOT IN ('sent','received') OR sent_at IS NOT NULL),
 CHECK(error_code IS NULL OR status='failed'),
 INDEX commands_pending_idx(device_id,status,created_at), INDEX commands_user_idx(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE schema_migrations (version INT PRIMARY KEY) ENGINE=InnoDB;
INSERT INTO schema_migrations VALUES(1);
