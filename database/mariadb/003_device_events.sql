-- MariaDB >=10.6. Chỉ thêm bảng sự kiện thử, không sửa access_events hay dữ liệu cũ.
CREATE TABLE device_events (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 event_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(event_id REGEXP '^[A-Za-z0-9_-]{1,64}$'),
 boot_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(boot_id REGEXP '^[A-Za-z0-9_-]{1,64}$'),
 event_type VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL CHECK(event_type='device.test'),
 occurred_at DATETIME(3),
 received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 payload TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK(JSON_VALID(payload) AND OCTET_LENGTH(payload) BETWEEN 1 AND 1024),
 UNIQUE(device_id,event_id),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 INDEX device_events_time_idx(device_id,received_at,id)
) ENGINE=InnoDB;
INSERT INTO schema_migrations VALUES(3);
