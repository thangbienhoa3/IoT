-- MariaDB >=10.6. Tự mở cửa khi nhận diện khuôn mặt khớp (online-only qua Backend).
-- Chỉ thêm bảng/cột và nới account_id; không xóa dữ liệu. Lệnh cũ tự nhận trigger_source='manual'.
CREATE TABLE IF NOT EXISTS device_door_settings (
 device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 auto_unlock_enabled TINYINT NOT NULL DEFAULT 0 CHECK(auto_unlock_enabled IN (0,1)),
 auto_unlock_duration_ms SMALLINT UNSIGNED NOT NULL DEFAULT 3000 CHECK(auto_unlock_duration_ms BETWEEN 500 AND 5000),
 updated_by_account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
 FOREIGN KEY(updated_by_account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE door_commands
 MODIFY COLUMN account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN IF NOT EXISTS trigger_source VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'manual'
  CHECK(trigger_source IN ('manual','face_auto')),
 ADD COLUMN IF NOT EXISTS face_event_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD CONSTRAINT door_commands_source_chk CHECK(
  (trigger_source='manual' AND account_id IS NOT NULL AND face_event_id IS NULL) OR
  (trigger_source='face_auto' AND account_id IS NULL AND face_event_id IS NOT NULL)),
 ADD UNIQUE KEY door_commands_face_event_uq(device_id,face_event_id);

ALTER TABLE access_events
 ADD COLUMN IF NOT EXISTS face_event_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN IF NOT EXISTS door_command_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN IF NOT EXISTS deny_reason VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD CONSTRAINT access_events_door_command_fk FOREIGN KEY(door_command_id) REFERENCES door_commands(id) ON DELETE SET NULL,
 ADD UNIQUE KEY access_events_face_event_uq(device_id,face_event_id);

INSERT IGNORE INTO schema_migrations VALUES(9);
