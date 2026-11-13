-- Chạy bằng door_owner sau migration. Áp dụng cho các bảng hiện có.
BEGIN;
REVOKE ALL ON ALL TABLES IN SCHEMA door FROM PUBLIC, door_backend, door_reader;
GRANT USAGE ON SCHEMA door TO door_backend, door_reader;
GRANT SELECT ON door.users, door.devices, door.access_permissions, door.access_events,
    door.device_commands, door.schema_migrations TO door_backend;
-- Reader không được đọc hash token hoặc mã ghép nối.
GRANT SELECT ON door.users, door.access_permissions, door.access_events, door.device_commands TO door_reader;
GRANT SELECT (id,name,status,last_seen_at,desired_permissions_version,acknowledged_permissions_version,
    created_at,updated_at,firmware,ip) ON door.devices TO door_reader;
GRANT INSERT (display_name, status) ON door.users TO door_backend;
GRANT UPDATE (display_name, status) ON door.users TO door_backend;
GRANT INSERT (id, name, status, token_hash, paired, code_hash, expires, attempts, firmware, ip, last_seen_at) ON door.devices TO door_backend;
GRANT UPDATE (name, status, last_seen_at, desired_permissions_version, acknowledged_permissions_version, token_hash, paired, code_hash, expires, attempts, firmware, ip)
    ON door.devices TO door_backend;
GRANT INSERT (user_id, device_id, status, valid_from, valid_until)
    ON door.access_permissions TO door_backend;
GRANT UPDATE (status, valid_from, valid_until) ON door.access_permissions TO door_backend;
GRANT INSERT (id, device_id, user_id, method, result, occurred_at)
    ON door.access_events TO door_backend;
GRANT INSERT (device_id, user_id, command_type, target_version, expires_at, request_id, display_text, created_at, sent_at, status, acknowledged_at, error_code)
    ON door.device_commands TO door_backend;
GRANT UPDATE (status, sent_at, acknowledged_at, error_code)
    ON door.device_commands TO door_backend;
-- Bảng và hàm mới cần được cấp quyền rõ ràng trong migration tiếp theo.
ALTER DEFAULT PRIVILEGES IN SCHEMA door REVOKE ALL ON TABLES FROM PUBLIC;
-- Quyền EXECUTE mặc định của PUBLIC là global; REVOKE theo schema không
-- loại bỏ quyền global đó. Áp dụng cho hàm mới do door_owner tạo.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
COMMIT;
