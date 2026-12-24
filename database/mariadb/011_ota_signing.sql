-- Bổ sung metadata ký và ràng buộc profile/sàn bảo mật cho ảnh OTA; để NULL cho bản cũ.
ALTER TABLE ota_releases
 ADD COLUMN profile ENUM('mqtt','face','secure') NULL,
 ADD COLUMN floor TINYINT UNSIGNED NULL CHECK(floor BETWEEN 1 AND 255),
 ADD COLUMN signer_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL;

INSERT INTO schema_migrations VALUES(11);
