-- Sau 001+002+grants, tài khoản test quản trị; dữ liệu giả, rollback toàn bộ.
BEGIN;
SET LOCAL ROLE door_backend;
INSERT INTO door.devices(id,name,token_hash,paired) VALUES ('kit-schema-test','Kit giả',repeat('a',64),1);
INSERT INTO door.device_commands(device_id,request_id,command_type,display_text,expires_at)
VALUES ('kit-schema-test','test-lcd','display_text','Xin chào',now()+interval '5 seconds');
UPDATE door.device_commands SET status='sent',sent_at=now() WHERE request_id='test-lcd';
UPDATE door.device_commands SET status='received' WHERE request_id='test-lcd';
UPDATE door.device_commands SET status='acknowledged',acknowledged_at=now() WHERE request_id='test-lcd';
DO $$ BEGIN
  BEGIN
    INSERT INTO door.device_commands(device_id,command_type,expires_at)
      VALUES('kit-schema-test','display_text',now()+interval '5 seconds');
    RAISE EXCEPTION 'Nhận display thiếu payload';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO door.device_commands(device_id,request_id,command_type,display_text,expires_at)
      VALUES('kit-schema-test','too-long','display_text',repeat('ế',43),now()+interval '5 seconds');
    RAISE EXCEPTION 'Nhận payload quá 128 byte';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO door.device_commands(device_id,request_id,command_type,display_text,expires_at)
      VALUES('kit-schema-test','test-lcd','display_text','Trùng',now()+interval '5 seconds');
    RAISE EXCEPTION 'Nhận request trùng';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    UPDATE door.devices SET id='kit-other' WHERE id='kit-schema-test';
    RAISE EXCEPTION 'Sửa được ID thiết bị';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    DELETE FROM door.devices WHERE id='kit-schema-test';
    RAISE EXCEPTION 'Xóa được thiết bị';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
-- Thu hồi token không xóa hàng hoặc command.
UPDATE door.devices SET token_hash=NULL,paired=0,code_hash='' WHERE id='kit-schema-test';
RESET ROLE;
SET LOCAL ROLE door_reader;
DO $$ BEGIN
  PERFORM id,name FROM door.devices WHERE id='kit-schema-test';
  BEGIN
    PERFORM token_hash FROM door.devices;
    RAISE EXCEPTION 'Reader đọc được token_hash';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM code_hash FROM door.devices;
    RAISE EXCEPTION 'Reader đọc được code_hash';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
