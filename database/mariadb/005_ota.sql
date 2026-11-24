-- Chỉ thêm bảng OTA, giữ nguyên lệnh LCD và dữ liệu hiện có. DATETIME theo UTC.
CREATE TABLE ota_releases (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 version VARCHAR(31) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 size INT UNSIGNED NOT NULL CHECK(size BETWEEN 304 AND 4128768),
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY(account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT,
 INDEX ota_release_account_idx(account_id,created_at)
) ENGINE=InnoDB;
CREATE TABLE ota_jobs (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 release_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 boot_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 target_partition ENUM('ota_0','ota_1') NOT NULL,
 status ENUM('pending','sent','accepted','downloading','verified','rebooting','completed','failed','timed_out') NOT NULL DEFAULT 'pending',
 progress TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK(progress<=100),
 error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin,
 issued_at DATETIME(3) NOT NULL,
 command_expires_at DATETIME(3) NOT NULL,
 expires_at DATETIME(3) NOT NULL,
 dispatched_at DATETIME(3),
 download_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin UNIQUE,
 download_expires_at DATETIME(3),
 download_used_at DATETIME(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 FOREIGN KEY(release_id) REFERENCES ota_releases(id) ON DELETE RESTRICT,
 INDEX ota_job_dispatch_idx(status,command_expires_at),
 INDEX ota_job_device_idx(device_id,issued_at)
) ENGINE=InnoDB;
INSERT INTO schema_migrations VALUES(5);
