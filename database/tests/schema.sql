-- Chạy bằng quản trị viên test có thể SET ROLE cả ba nhóm quyền.
-- Dữ liệu giả; rollback khi hoàn tất. psql phải bật ON_ERROR_STOP.
BEGIN;
SET LOCAL ROLE door_owner;
INSERT INTO door.users(id, display_name) VALUES
 ('00000000-0000-4000-8000-000000000001', 'Người dùng thử');
INSERT INTO door.devices(id, name) VALUES
 ('00000000-0000-4000-8000-000000000002', 'Cửa thử');
INSERT INTO door.access_permissions(user_id, device_id) VALUES
 ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002');

DO $$ BEGIN
    BEGIN
        INSERT INTO door.access_permissions(user_id, device_id) VALUES
        ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002');
        RAISE EXCEPTION 'Không chặn quyền trùng';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        UPDATE door.access_permissions SET valid_from = '2026-11-03T00:00:00Z', valid_until = '2026-11-02T00:00:00Z';
        RAISE EXCEPTION 'Không chặn thời hạn ngược';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        DELETE FROM door.users WHERE id = '00000000-0000-4000-8000-000000000001';
        RAISE EXCEPTION 'Không bảo vệ khóa ngoại';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    BEGIN
        UPDATE door.devices SET acknowledged_permissions_version = 1
        WHERE id = '00000000-0000-4000-8000-000000000002';
        RAISE EXCEPTION 'Không chặn xác nhận phiên bản vượt mục tiêu';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO door.device_commands(device_id, command_type, expires_at)
        VALUES ('00000000-0000-4000-8000-000000000002', 'enroll_face', now() + interval '5 minutes');
        RAISE EXCEPTION 'Không chặn lệnh thiếu người dùng';
    EXCEPTION WHEN check_violation THEN NULL; END;
END $$;

-- Kiểm tra quyền mặc định cho hàm do owner tạo trong tương lai.
CREATE FUNCTION door.future_test_function() RETURNS integer LANGUAGE sql AS 'SELECT 1';
DO $$ BEGIN
    IF has_function_privilege('door_backend', 'door.future_test_function()', 'EXECUTE') THEN
        RAISE EXCEPTION 'Hàm mới tự cấp EXECUTE cho backend qua PUBLIC';
    END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE door_backend;
-- Luồng hợp lệ cũng phải hoạt động bằng đúng quyền backend, gồm trigger.
INSERT INTO door.users(display_name) VALUES ('Người dùng backend thử');
INSERT INTO door.devices(id,name) VALUES ('kit-backend-test','Cửa backend thử');
UPDATE door.users SET display_name = 'Tên mới thử'
 WHERE id = '00000000-0000-4000-8000-000000000001';
UPDATE door.devices SET desired_permissions_version = 1
 WHERE id = '00000000-0000-4000-8000-000000000002';
UPDATE door.access_permissions SET status = 'revoked'
 WHERE user_id = '00000000-0000-4000-8000-000000000001';
INSERT INTO door.device_commands(device_id, command_type, target_version, expires_at)
 VALUES ('00000000-0000-4000-8000-000000000002', 'sync_permissions', 1, now() + interval '5 minutes');
UPDATE door.device_commands SET status = 'acknowledged', acknowledged_at = now()
 WHERE device_id = '00000000-0000-4000-8000-000000000002';
UPDATE door.devices SET acknowledged_permissions_version = 1
 WHERE id = '00000000-0000-4000-8000-000000000002';
INSERT INTO door.access_events(id, device_id, method, result) VALUES
 ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002', 'face', 'denied');
INSERT INTO door.access_events(id, device_id, method, result) VALUES
 ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002', 'face', 'denied')
 ON CONFLICT (id) DO NOTHING;
DO $$ BEGIN
    IF (SELECT count(*) FROM door.access_events WHERE id = '00000000-0000-4000-8000-000000000003') <> 1 THEN
        RAISE EXCEPTION 'Gửi lại sự kiện bị trùng';
    END IF;
    BEGIN
        DELETE FROM door.access_events;
        RAISE EXCEPTION 'Backend xóa được lịch sử';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        UPDATE door.access_events SET result = 'granted';
        RAISE EXCEPTION 'Backend sửa được lịch sử';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        TRUNCATE door.device_commands;
        RAISE EXCEPTION 'Backend truncate được bảng';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        DROP TABLE door.access_events;
        RAISE EXCEPTION 'Backend drop được bảng';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        UPDATE door.users SET id = gen_random_uuid();
        RAISE EXCEPTION 'Backend sửa được định danh';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
-- Kiểm tra toàn bộ bảng thay vì chỉ một bảng đại diện.
DO $$ DECLARE table_name text; BEGIN
    FOREACH table_name IN ARRAY ARRAY['users', 'devices', 'access_permissions', 'access_events', 'device_commands'] LOOP
        BEGIN
            EXECUTE format('DELETE FROM door.%I', table_name);
            RAISE EXCEPTION 'Backend xóa được bảng %', table_name;
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        BEGIN
            EXECUTE format('TRUNCATE door.%I', table_name);
            RAISE EXCEPTION 'Backend truncate được bảng %', table_name;
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
    BEGIN
        EXECUTE 'CREATE TABLE door.unexpected_table(id integer)';
        RAISE EXCEPTION 'Backend tạo được bảng';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        UPDATE door.device_commands SET target_version = 2;
        RAISE EXCEPTION 'Backend sửa được nội dung lệnh';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE door_reader;
DO $$ BEGIN
    PERFORM 1 FROM door.users;
    BEGIN
        INSERT INTO door.users(display_name) VALUES ('Không được ghi');
        RAISE EXCEPTION 'Reader ghi được dữ liệu';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
