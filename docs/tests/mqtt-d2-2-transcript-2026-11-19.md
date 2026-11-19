# Transcript D2.2 — 19/11/2026

Các phần dưới trích kết quả đã chạy. Transcript không chứa giá trị thông tin xác thực, hostname deployment, payload gốc hoặc chi tiết chứng chỉ. ID lệnh và boot ID được sinh riêng cho từng lượt.

## Quan sát EMQX Cloud trước cấu hình

~~~text
Default Authorization mode: Blacklist, unmatched requests allowed
Client ID: No Data
Username: No Data
All Users: No Data
Default Authentication: Backend D1.1 and Kit-01 D1.1 present
~~~

## EMQX thật qua MQTTX — publish chéo

MQTT 5 qua TLS. Backend đăng ký `door/v1/devices/kit-02/results` với QoS 0. Hai Kit gửi lần lượt trên cùng topic với QoS 1 và tắt retain.

| Bên gửi | Marker | Quan sát |
| --- | --- | --- |
| Kit-02 | `kit02-control-before` | Backend nhận |
| Kit-01 | `kit01-must-be-denied` | MQTTX báo `Error: Publish error: Not authorized`. Backend không nhận |
| Kit-02 | `kit02-control-after` | Backend nhận |

## EMQX thật qua simulator — MQTT 3.1.1

Lượt chạy từ Terminal trên Mac mini ngày 19/11/2026, do người dùng cung cấp. Cả 10 vòng đều trả `flushed` cho `kit-01`, cùng boot ID và mỗi vòng có command ID riêng. Trích log dưới đây giữ vòng đầu và vòng cuối. Các mã định danh ngẫu nhiên được rút gọn.

~~~text
PASS presence-online protocol=3.1.1 tls=8883 qos=1 boot_id=2a2e2c33…
PASS round-01 status=flushed command_id=83a5a166…-round-01 boot_id=2a2e2c33… device_id=kit-01
PASS round-10 status=flushed command_id=83a5a166…-round-10 boot_id=2a2e2c33… device_id=kit-01
PASS json-malformed observed_drop=1 flush_delta=0
PASS json-missing-id observed_drop=1 flush_delta=0
PASS json-missing-field error_code=invalid_command flush_delta=0
PASS expired error_code=expired flush_delta=0
PASS wrong-boot-id error_code=wrong_boot_id flush_delta=0
PASS duplicate-same cached_result=1 flush_delta=0
PASS duplicate-conflict error_code=duplicate_conflict flush_delta=0
PASS auth-wrong-password connack=4
PASS acl-sub-other suback=0x80
PASS acl-sub-bare-hash suback=0x80
PASS acl-sub-prefix-hash suback=0x80
PASS acl-sub-prefix-plus suback=0x80
PASS acl-backend-sub-own-commands suback=0x80
PASS acl-pub-other observation=PUBACK+no_delivery+controls_ok
PASS acl-pub-commands observation=PUBACK+no_delivery+controls_ok
PASS presence-lwt retained=1 status=offline timestamp=null boot_id=2a2e2c33…
PASS reconnect-clean boot_id=2a2e2c33… graceful_offline_puback=1
PASS cloud-suite
~~~

## EMQX thật — kiểm tra đầu vào ở lượt trước

Trích đầu ra tiến trình. Mã thoát 2. Tiến trình dừng trước khi mở kết nối.

~~~text
> cloud
> node cloud.mjs

BLOCKED preflight missing=MQTT_HOST,MQTT_BACKEND_USERNAME,MQTT_BACKEND_PASSWORD,MQTT_KIT_USERNAME,MQTT_KIT_PASSWORD,MQTT_KIT02_USERNAME,MQTT_KIT02_PASSWORD,MQTT_ACL_VERIFIED=1,MQTT_CLOCK_SYNCED=1
~~~

## Kiểm thử logic Kit local

Trích đầu ra của npm test. Mã thoát 0.

~~~text
ok 1 - JSON lỗi
ok 2 - JSON lỗi sau object
ok 3 - Thiếu command_id
ok 4 - Thiếu payload
ok 5 - Thiếu device_id
ok 6 - Sai kiểu device_id
ok 7 - Sai topic
ok 8 - Sai device_id
ok 9 - Sai boot_id
ok 10 - Hết hạn đúng tại expires_at
ok 11 - Giờ phát vượt dung sai 2 giây
ok 12 - Đồng hồ chưa đồng bộ
ok 13 - TTL 31 giây
ok 14 - Ngày UTC không hợp lệ
ok 15 - Khóa gốc trùng
ok 16 - Khóa payload trùng sau giải mã
ok 17 - Trường lạ
ok 18 - UTF-8 lỗi
ok 19 - Text 129 byte
ok 20 - Text chứa surrogate lẻ
ok 21 - Text chỉ có khoảng trắng Unicode
ok 22 - Text chứa ký tự điều khiển
ok 23 - Payload 1.025 byte
ok 24 - Loại lệnh khác
ok 25 - Text 128 byte, JSON 1.024 byte, TTL 30 giây và dung sai 2 giây
ok 26 - Trùng ID, nội dung giống nhau trả lại đúng kết quả đã lưu
ok 27 - Trùng ID, nội dung khác trả duplicate_conflict
ok 28 - Trùng ID khi đang cập nhật không thực thi lần hai
ok 29 - Cache 32 mục trả busy và cho nhận lệnh mới khi mục cũ hết hạn
ok 30 - Lỗi LCD trả display_error và cache kết quả
ok 31 - Presence online và LWT offline mang cùng boot_id
1..31
# tests 31
# pass 31
# fail 0
~~~

## MQTT 3.1.1 qua broker giả lập trong bộ nhớ

Trích đầu ra adapter. Mã thoát 0. Dòng đầu đổi nhãn cổng thành \`tls_option\` để thể hiện đây là giá trị cấu hình; transport giả lập không làm TLS handshake. Các mã CONNACK, SUBACK và kết quả ACL do broker giả lập tạo.

~~~text
PASS presence-online protocol=3.1.1 tls_option=8883 qos=1 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2
PASS round-01 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-01 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-02 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-02 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-03 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-03 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-04 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-04 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-05 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-05 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-06 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-06 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-07 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-07 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-08 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-08 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-09 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-09 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS round-10 status=flushed command_id=849c62dc-022f-4cfb-8fd0-805fe09154c6-round-10 boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 device_id=kit-01
PASS json-malformed observed_drop=1 flush_delta=0
PASS json-missing-id observed_drop=1 flush_delta=0
PASS json-missing-field error_code=invalid_command flush_delta=0
PASS expired error_code=expired flush_delta=0
PASS wrong-boot-id error_code=wrong_boot_id flush_delta=0
PASS duplicate-same cached_result=1 flush_delta=0
PASS duplicate-conflict error_code=duplicate_conflict flush_delta=0
PASS auth-wrong-password connack=4
PASS acl-sub-other suback=0x80
PASS acl-sub-bare-hash suback=0x80
PASS acl-sub-prefix-hash suback=0x80
PASS acl-sub-prefix-plus suback=0x80
PASS acl-backend-sub-own-commands suback=0x80
PASS acl-pub-other observation=PUBACK+no_delivery+controls_ok
PASS acl-pub-commands observation=PUBACK+no_delivery+controls_ok
PASS presence-lwt retained=1 status=offline timestamp=null boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2
PASS reconnect-clean boot_id=947d1af9-f2b6-4d22-bd49-9cd9224b8cf2 graceful_offline_puback=1
PASS cloud-suite
~~~
