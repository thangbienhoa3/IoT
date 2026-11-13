-- Tiếp nối 001; chạy bằng door_owner sau backup, dừng các writer khi nâng cấp.
-- Đổi UUID -> text không đổi giá trị ID cũ; tái tạo FK trong cùng transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE door.access_permissions DROP CONSTRAINT access_permissions_device_id_fkey;
ALTER TABLE door.access_events DROP CONSTRAINT access_events_device_id_fkey;
ALTER TABLE door.device_commands DROP CONSTRAINT device_commands_device_id_fkey;
ALTER TABLE door.devices ALTER COLUMN id DROP DEFAULT;
ALTER TABLE door.devices ALTER COLUMN id TYPE text USING id::text;
ALTER TABLE door.access_permissions ALTER COLUMN device_id TYPE text USING device_id::text;
ALTER TABLE door.access_events ALTER COLUMN device_id TYPE text USING device_id::text;
ALTER TABLE door.device_commands ALTER COLUMN device_id TYPE text USING device_id::text;
ALTER TABLE door.access_permissions ADD FOREIGN KEY (device_id) REFERENCES door.devices(id) ON DELETE RESTRICT;
ALTER TABLE door.access_events ADD FOREIGN KEY (device_id) REFERENCES door.devices(id) ON DELETE RESTRICT;
ALTER TABLE door.device_commands ADD FOREIGN KEY (device_id) REFERENCES door.devices(id) ON DELETE RESTRICT;
ALTER TABLE door.devices
  ADD CONSTRAINT devices_kit_id CHECK (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  ADD COLUMN token_hash text CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN paired integer NOT NULL DEFAULT 0 CHECK (paired IN (0,1)),
  ADD COLUMN code_hash text NOT NULL DEFAULT '' CHECK (code_hash='' OR code_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN expires bigint NOT NULL DEFAULT 0 CHECK (expires BETWEEN 0 AND 9007199254740991),
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  ADD COLUMN firmware text NOT NULL DEFAULT '',
  ADD COLUMN ip text NOT NULL DEFAULT '',
  ADD CONSTRAINT devices_pairing_token CHECK (paired=0 OR token_hash IS NOT NULL);

-- Giữ UUID lệnh nghiệp vụ; request_id là khóa chống trùng phía giao thức kit.
ALTER TABLE door.device_commands
  ADD COLUMN request_id text CHECK (request_id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  ADD COLUMN display_text text;
-- Chỉ thay các CHECK phụ thuộc loại/trạng thái/đích lệnh, không bỏ kiểm tra thời gian.
DO $$ DECLARE c record; BEGIN
  FOR c IN SELECT conname FROM pg_constraint
    WHERE conrelid='door.device_commands'::regclass AND contype='c'
      AND (pg_get_constraintdef(oid) LIKE '%command_type%'
        OR pg_get_constraintdef(oid) LIKE '%status%')
  LOOP EXECUTE format('ALTER TABLE door.device_commands DROP CONSTRAINT %I',c.conname); END LOOP;
END $$;
ALTER TABLE door.device_commands
  ADD CONSTRAINT commands_type CHECK (command_type IN ('enroll_face','delete_face','sync_permissions','display_text')),
  ADD CONSTRAINT commands_status CHECK (status IN ('pending','sent','received','acknowledged','failed','expired')),
  ADD CONSTRAINT commands_target CHECK (
    (command_type='sync_permissions' AND user_id IS NULL AND target_version IS NOT NULL AND target_version>=0)
    OR (command_type IN ('enroll_face','delete_face') AND user_id IS NOT NULL AND target_version IS NULL)
    OR (command_type='display_text' AND user_id IS NULL AND target_version IS NULL)),
  ADD CONSTRAINT commands_display_payload CHECK (
    (command_type='display_text' AND request_id IS NOT NULL AND display_text IS NOT NULL
      AND octet_length(display_text) BETWEEN 1 AND 128 AND btrim(display_text) <> '')
    OR (command_type<>'display_text' AND display_text IS NULL AND request_id IS NULL)),
  ADD CONSTRAINT commands_received CHECK (status<>'received' OR command_type='display_text'),
  ADD CONSTRAINT commands_ack CHECK ((status='acknowledged')=(acknowledged_at IS NOT NULL)),
  ADD CONSTRAINT commands_sent CHECK (status NOT IN ('sent','received') OR sent_at IS NOT NULL),
  ADD CONSTRAINT commands_error CHECK (error_code IS NULL OR status='failed'),
  ADD CONSTRAINT commands_request_unique UNIQUE(device_id,request_id);
CREATE TABLE door.schema_migrations(version integer PRIMARY KEY);
INSERT INTO door.schema_migrations VALUES (1),(2);
REVOKE ALL ON door.schema_migrations FROM PUBLIC;
COMMIT;
