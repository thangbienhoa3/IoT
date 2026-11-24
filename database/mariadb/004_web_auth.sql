-- MariaDB >=10.6. Chỉ thêm bảng quản trị web, thời gian DATETIME(3) theo UTC.
CREATE TABLE admin_accounts (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY DEFAULT (UUID()),
 username VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE
   CHECK(username REGEXP '^[A-Za-z0-9_-]{1,64}$' AND username NOT REGEXP '[^A-Za-z0-9_-]'),
 password_hash VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;
CREATE TABLE admin_sessions (
 token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 csrf_token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 expires_at DATETIME(3) NOT NULL,
 revoked_at DATETIME(3),
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY(account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT,
 INDEX admin_sessions_expiry_idx(expires_at)
) ENGINE=InnoDB;
CREATE TABLE device_owners (
 account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(account_id,device_id),
 FOREIGN KEY(account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT,
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 INDEX device_owners_device_idx(device_id)
) ENGINE=InnoDB;
INSERT INTO schema_migrations VALUES(4);
