# Giao thức MQTT v1 cho Kit Console

D2.1 đặc tả lệnh thử LCD `display.set` giữa Backend và Kit; D4.2 bổ sung sự kiện thử `device.test` và xác nhận lưu DB. Hai bên kết nối broker bằng MQTT 3.1.1 qua TLS. Kit dùng clean session và đăng ký lại topic khi kết nối lại.

## Kết nối và Client ID

Mỗi Kit và mỗi Backend worker dùng một MQTT Client ID riêng trong cùng deployment và giữ nguyên ID khi kết nối lại. Ví dụ Kit dùng `kit-01` và Backend worker dùng `backend-worker-1`. MQTTX và simulator dùng ID riêng khi thử song song, ví dụ `mqttx-kit-01` và `sim-kit-01`. Nếu hai client dùng cùng ID, broker ngắt kết nối cũ khi chấp nhận kết nối mới.

## Topic và quyền

Thay `{device_id}` bằng mã Kit, ví dụ `kit-01`. Mã là một cấp topic, gồm chữ ASCII, chữ số, dấu gạch ngang hoặc gạch dưới, dài 1–64 ký tự.

| Topic | Backend | Kit tương ứng | QoS | Retain |
| --- | --- | --- | --- | --- |
| `door/v1/devices/{device_id}/commands` | Publish | Subscribe | 1 | Tắt |
| `door/v1/devices/{device_id}/results` | Subscribe | Publish | 1 | Tắt |
| `door/v1/devices/{device_id}/presence` | Subscribe | Publish | 1 | Bật |
| `door/v1/devices/{device_id}/events` | Subscribe | Publish | 1 | Tắt |
| `door/v1/devices/{device_id}/event-acks` | Publish | Subscribe | 1 | Tắt |

D2.1 chốt ba topic đầu cho luồng thử LCD; D4.2 thêm hai topic sự kiện/xác nhận. `telemetry` vẫn thuộc bước sau trong [kế hoạch MQTT/LCD 7 ngày](../plans/ke-hoach-mqtt-cloud-7-ngay.md).

ACL gắn username đã xác thực với topic được cấp. Mỗi tài khoản Kit chỉ có quyền trên topic chính xác của mình theo bảng. Backend được cấp quyền theo các Kit phụ trách và chỉ gửi lệnh cho Kit đã claim. Từ chối các quyền ngoài bảng, kể cả đăng ký wildcard từ tài khoản Kit. Client ID và trường `device_id` trong JSON không cấp quyền.

### ACL 8 rule trên EMQX Serverless (D2.2)

Trong **Access Control → Client Authorization**, cấu hình các rule dưới đây cho deployment dùng cho Kit và Backend. Trong **Client Authentication**, đặt username mỗi Kit bằng `device_id` (ví dụ `kit-01`), cấp mật khẩu riêng cho từng Kit và dành tên `backend` cho Backend. Khi thêm Kit, chỉ cần tạo tài khoản xác thực. `${username}` chiếm trọn một cấp topic và được thay bằng username đã xác thực.

| Thứ tự | Đối tượng | Username | Thao tác | Topic | Quyền |
| --- | --- | --- | --- | --- | --- |
| 1 | Username | `backend` | Publish | `door/v1/devices/+/commands` | Allow |
| 2 | Username | `backend` | Subscribe | `door/v1/devices/+/results` | Allow |
| 3 | Username | `backend` | Subscribe | `door/v1/devices/+/presence` | Allow |
| 4 | Username | `backend` | Publish & Subscribe | `#` | Deny |
| 5 | All Users | | Subscribe | `door/v1/devices/${username}/commands` | Allow |
| 6 | All Users | | Publish | `door/v1/devices/${username}/results` | Allow |
| 7 | All Users | | Publish | `door/v1/devices/${username}/presence` | Allow |
| 8 | All Users | | Publish & Subscribe | `#` | Deny |

EMQX xét rule Username và Client ID trước All Users, rồi dùng rule khớp đầu tiên. Tạo các rule Allow của All Users trước rule Deny cuối. Kiểm tra rule có sẵn theo Username và Client ID trước khi áp dụng. Broker cấp cho Backend quyền trên mọi Kit theo ba topic trong bảng. Backend kiểm tra Kit thuộc phạm vi quản lý và đã claim trước khi gửi lệnh. [Tài liệu mặc định của EMQX Cloud](https://docs.emqx.com/en/cloud/latest/deployments/default_authz.html)

All Users áp dụng cho mọi tài khoản đã xác thực. Tài khoản thử cũng nhận quyền trên topic mang username của nó. Dùng định dạng `device_id` ở trên và thu hồi tài khoản thử khi xong. MQTTX và simulator có thể dùng cùng tài khoản Kit khi thử cùng vai trò, với Client ID riêng cho từng kết nối.

Khi nghiệm thu D2.2, kiểm tra `kit-01` subscribe topic `commands` của mình thành công, bị từ chối khi subscribe topic `commands` của `kit-02` hoặc `door/v1/devices/+/commands`, và bản tin do Kit publish vào `commands` không đến bên nhận. Dùng wildcard có tiền tố vì EMQX Cloud vốn chặn subscribe `#` đứng một mình. Kiểm tra thêm Backend bị từ chối khi subscribe `door/v1/devices/backend/commands` để xác nhận rule 4. Deployment thử đã lưu cấu hình theo username cụ thể để dùng lại tài khoản D1.1. [Báo cáo D2.2](../tests/mqtt-d2-2-2026-11-19.md) ghi các rule đã áp dụng và kết quả suite MQTT 3.1.1 trên EMQX.

## Presence và LWT

Kit tạo `boot_id` mới mỗi lần khởi động và giữ nguyên khi chỉ kết nối lại MQTT. Presence có năm trường bắt buộc gồm `v` (số nguyên 1), `device_id`, `boot_id`, `status` (`online` hoặc `offline`) và `timestamp` (UTC dạng `YYYY-MM-DDTHH:MM:SSZ`, hoặc `null` khi đồng hồ chưa đồng bộ).

Firmware D4.2 chỉ báo online sau khi đăng ký cả `commands` và `event-acks` được cấp QoS 1, rồi nhận PUBACK cho presence online. Ví dụ presence:

```json
{"v":1,"device_id":"kit-01","boot_id":"boot-abc","status":"online","timestamp":"2026-11-19T07:00:00Z"}
```

Ví dụ LWT đăng ký lúc `CONNECT`, với QoS 1 và retain bật. Broker phát bản tin này khi phát hiện mất kết nối bất thường. Timestamp của LWT luôn là `null` vì payload được tạo trước khi biết thời điểm mất kết nối.

```json
{"v":1,"device_id":"kit-01","boot_id":"boot-abc","status":"offline","timestamp":null}
```

Khi chủ động ngắt, Kit gửi `offline` với QoS 1 và retain bật, đợi PUBACK rồi gửi `DISCONNECT`.

Trong D2, Kit phát lại `online` mỗi **15 giây**. Backend tính độ mới theo thời gian đơn điệu kể từ lần nhận `online` trực tiếp gần nhất. Sau **45 giây** không có bản tin trực tiếp, trạng thái chuyển sang `stale` và Backend tạm dừng gửi lệnh. Khi nhận `offline` khớp phiên đang theo dõi, Backend dừng gửi ngay.

Khi Backend kết nối hoặc kết nối lại, bản tin `online` retained được dùng để hiển thị trạng thái lần cuối. Backend chờ bản tin `online` trực tiếp để xác nhận phiên và bắt đầu tính thời hạn 45 giây. Ví dụ, nếu Backend nhận heartbeat trực tiếp lúc 14:00:15 và không nhận thêm, Kit chuyển sang `stale` lúc 14:01:00.

Khi triển khai `telemetry`, có thể chuyển heartbeat sang topic đó với QoS 0 và tắt retain. Khi ấy, `presence` retained dùng cho các lần đổi trạng thái kết nối và Backend tính độ mới từ heartbeat telemetry khớp `boot_id`. Cách này giảm lưu lượng do QoS 1 và số lần cập nhật bản tin retained.

## Lệnh display.set

Backend publish lên `door/v1/devices/kit-01/commands`. Giờ trong ví dụ minh họa định dạng và cần tạo mới khi chạy thử.

```json
{
  "v": 1,
  "device_id": "kit-01",
  "command_id": "lcd-001",
  "type": "display.set",
  "target_boot_id": "boot-abc",
  "issued_at": "2026-11-19T07:00:00Z",
  "expires_at": "2026-11-19T07:00:10Z",
  "payload": {"text": "Xin chào Thắng"}
}
```

### Giới hạn dữ liệu và bộ đệm

- Payload MQTT của lệnh tối đa **1.024 byte UTF-8** trên dữ liệu JSON gốc, tính cả khoảng trắng và escape. Topic, header MQTT và byte NUL kết thúc chuỗi trong RAM nằm ngoài giới hạn này.
- Khi ghép chunk, kiểm tra tổng độ dài ngay ở chunk đầu. Dùng vùng đệm tối đa 1.024 byte, cộng 1 byte nếu parser cần NUL kết thúc. Các chunk phải có cùng tổng độ dài và offset nối tiếp đúng số byte đã nhận. Bỏ bản tin quá giới hạn hoặc ghép lỗi. Reset trạng thái ghép khi mất kết nối hay bắt đầu bản tin mới. Chỉ parse khi đã nhận đủ và kiểm tra toàn bộ dữ liệu theo độ dài, kể cả phần sau JSON.
- Mọi trường trong ví dụ đều bắt buộc. Trường lạ hoặc khóa trùng ở object gốc hay trong `payload` trả `invalid_command` nếu xác định được ID hợp lệ. `v` là số nguyên 1. Các mã dài 1–64 ký tự theo cùng quy tắc với `device_id`. Backend tạo `command_id` mới cho mỗi lệnh.
- `payload.text` phải là chuỗi Unicode hợp lệ dài **1–128 byte UTF-8 sau giải mã JSON**. Từ chối chuỗi chỉ gồm khoảng trắng Unicode, surrogate lẻ và ký tự điều khiển U+0000–U+001F hoặc U+007F–U+009F, kể cả khi được escape trong JSON. Ví dụ, `Xin chào Thắng` dài 17 byte, còn 43 ký tự `ắ` dạng dựng sẵn dài 129 byte và bị từ chối.

### Thời hạn lệnh

- `issued_at` và `expires_at` dùng UTC dạng `YYYY-MM-DDTHH:MM:SSZ`. TTL phải thỏa `0 < expires_at - issued_at <= 30 giây`.
- Kit chỉ xử lý khi đồng hồ đã đồng bộ và topic, thiết bị, phiên đều khớp. Chấp nhận `issued_at <= now + 2 giây` để dung sai lệch đồng hồ. Kiểm tra `now < expires_at` ngay trước khi thực thi. Dung sai 2 giây chỉ áp dụng cho `issued_at`. Ví dụ, tại 07:00:00, lệnh có `issued_at` 07:00:02 qua bước kiểm tra giờ phát. Nếu đã tới `expires_at`, kết quả là `expired`.

## Kết quả

Kit publish lên `door/v1/devices/kit-01/results` sau khi hoàn tất cập nhật LCD. Trong D2, simulator phát kết quả sau thao tác cập nhật mô phỏng.

```json
{
  "v": 1,
  "device_id": "kit-01",
  "command_id": "lcd-001",
  "boot_id": "boot-abc",
  "status": "flushed",
  "error_code": null,
  "timestamp": "2026-11-19T07:00:01Z"
}
```

Các trường đều bắt buộc. `device_id` và `boot_id` là mã thực tế tại Kit. `command_id` lấy từ lệnh. `status` là `flushed` hoặc `failed`. `error_code` là null khi `flushed` và là một mã lỗi trong bảng dưới khi `failed`. `timestamp` là thời điểm tạo kết quả theo dạng UTC của lệnh hoặc null khi đồng hồ Kit chưa đồng bộ.

| Điều kiện | Xử lý |
| --- | --- |
| JSON lỗi hoặc thiếu mã lệnh hợp lệ, topic hoặc thiết bị sai | Bỏ bản tin và ghi log cục bộ |
| Phiên bản, kiểu trường, thời gian hoặc nội dung text, trường lạ, khóa trùng hoặc TTL sai | `failed / invalid_command` |
| Loại lệnh chưa hỗ trợ | `failed / unsupported_type` |
| Sai phiên khởi động | `failed / wrong_boot_id` |
| Đồng hồ chưa đồng bộ | `failed / clock_unsynced` |
| Đã tới hoặc qua hạn | `failed / expired` |
| ID cũ nhưng nội dung khác | `failed / duplicate_conflict` |
| Cache chống trùng đã đầy và các mục vẫn còn hiệu lực | `failed / busy` |
| Cập nhật LCD thất bại | `failed / display_error` |

Kit ghi nhận ID và các trường đã giải mã trước khi thực thi. Với cùng ID và cùng nội dung, bản tin đến trong lúc xử lý không tạo lượt thực thi mới. Sau khi hoàn tất, Kit trả lại kết quả đã lưu. Cache D2 giữ tối đa 32 ID, gồm lệnh đang xử lý và kết quả còn hiệu lực. Giữ mục ít nhất đến hạn lệnh và đến khi xử lý xong. Khi cache đầy, từ chối lệnh mới với `busy` thay vì loại một mục còn hiệu lực.

Backend kiểm tra topic, `device_id`, `command_id` và `boot_id` trước khi cập nhật trạng thái lệnh đang chờ. Chỉ nhận `flushed` hợp lệ trước timeout để đánh dấu thành công. Kết quả muộn hoặc sai phiên được ghi log. PUBACK xác nhận việc chuyển bản tin ở tầng MQTT. Trạng thái hiển thị lấy từ kết quả ứng dụng.


## D4.2 — Sự kiện thử `device.test` và ACK sau commit

Hợp đồng chốt trước khi triển khai song song Backend/firmware ngày 23/11/2026. Chỉ là sự kiện thử vận hành do người dùng kích hoạt; **không phải nhận diện khuôn mặt, access granted hoặc bằng chứng cửa mở**. Lưu vào bảng riêng `device_events` (migration 003), không chèn dữ liệu thử vào `access_events`.

### Kit → Backend: events

Topic `door/v1/devices/{device_id}/events`, MQTT 3.1.1, **QoS 1, retain=false**, JSON UTF-8 tối đa **1.024 byte**:

```json
{"v":1,"event_id":"boot-abc-1","device_id":"kit-01","boot_id":"boot-abc","type":"device.test","timestamp":null,"payload":{"source":"portal","seq":1}}
```

Tất cả bảy khóa gốc và hai khóa payload đều bắt buộc; không có khóa bổ sung hoặc trùng (kể cả tên khóa escape). `v` bằng số 1, `type` đúng `device.test`. `device_id`, `boot_id`, `event_id` là ASCII `[A-Za-z0-9_-]` dài 1–64, không whitespace. `timestamp` là UTC hợp lệ đúng `YYYY-MM-DDTHH:MM:SSZ` hoặc null khi Kit chưa đồng bộ giờ. `payload.source` chỉ nhận `button_short`, `portal`, `uart`; `seq` là số nguyên từ **1 đến 2.147.483.647**.

Firmware hiện chọn **portal**, không triển khai button_short/uart trigger. Nút **Gửi sự kiện thử** gửi POST `/api/v1/test-event` trong hotspot có token portal; chỉ nhận khi MQTT online, cooldown tối thiểu 1 giây. HTTP chỉ xếp yêu cầu sang main task; phản hồi 202 không chứng minh event được lưu DB. Giữ nguyên thao tác BOOT giữ 3 giây mở portal, không thay pinout.

Main task tạo `event_id = boot_id + '-' + seq` (boot hiện tại 32 ký tự hex), tăng seq sau khi thêm queue thành công. FIFO RAM tối đa **8 mục**, mỗi payload do firmware sinh tối đa 512 byte (trong giới hạn wire 1.024). Giữ nguyên ID/JSON/timestamp qua retry; khoảng cách **5 giây**, tối đa **10 lần enqueue** hoặc tuổi **120 giây** theo đồng hồ đơn điệu. Hết giới hạn chỉ kết luận chưa nhận xác nhận, không suy DB chưa lưu. Hết tuổi được xử lý ở tick kế tiếp trước phát lại; đổi đích kết nối bỏ queue cũ và ghi counter; **mất nguồn/reboot mất RAM outbox**. PUBACK tầng MQTT không xóa sự kiện; chỉ ACK ứng dụng hợp lệ mới xóa mục chờ. QoS 1 có thể tạo thêm bản trùng, Backend phải dedup bền DB.

### Backend → Kit: event-acks

Topic `door/v1/devices/{device_id}/event-acks`, **QoS 1, retain=false**, JSON UTF-8 tối đa **512 byte**:

```json
{"v":1,"device_id":"kit-01","event_id":"boot-abc-1","status":"accepted","timestamp":"2026-11-23T00:00:00Z"}
```

Đúng năm khóa bắt buộc, không khóa lạ/trùng; `status` chỉ `accepted`, timestamp UTC hợp lệ và **không null** do Backend tạo. Kit đối chiếu topic, QoS/retain, device ID, event ID đang pending và toàn bộ schema; ACK sai/trùng cho mục đã hoàn tất không được tăng accepted lần hai. Thời điểm nhận đủ frame được giữ kèm queue, để ACK tới trước hạn vẫn được chấp nhận khi main xử lý muộn do LCD; sau đó mới quét tuổi theo thời gian tick hiện tại. ACK không có boot_id vì event ID phải duy nhất theo thiết bị qua các boot. ID/correlation không thay xác thực TLS/ACL.

Backend chỉ nhận events đúng topic/device và kit trong registry active/claimed (`paired=1`, token_hash còn). Không bắt buộc presence tươi khi nhận sự kiện retry; freshness vẫn bắt buộc cho lệnh điều khiển D4.1. JSON/UTF-8 lỗi, retain, sai QoS/type/version/schema hoặc sai định danh bị bỏ, chỉ log mã an toàn.

**Transaction và dedup:** khóa duy nhất `(device_id,event_id)`. Bản mới INSERT và COMMIT thành công rồi mới publish event-acks. Bản trùng chỉ được ACK lại nếu boot/type/timestamp/source/seq giống bản đã commit; không thêm hàng thứ hai. Trùng ID nhưng khác nội dung là conflict, không ACK. DB lỗi/rollback tuyệt đối không phát ACK ứng dụng. Mất kết nối hoặc mất ACK sau commit được phục hồi bằng lần retry cùng ID: vẫn một hàng, Backend ACK lại. Thời điểm `received_at` của hàng đầu không bị retry ghi đè.

Backend giới hạn 256 ACK chưa PUBACK, timeout 10 giây rồi đóng client để không giữ outbox MQTT.js vô hạn. ACK không có outbox bền riêng; nguồn retry là queue Kit và bản ghi event bền DB. Runtime chỉ SELECT/INSERT `device_events`, không UPDATE/DELETE; migration/ghi dữ liệu chỉ được thử trên MariaDB fixture trong phiên triển khai.

### ACL D4.2 cần cấp trước khi thử EMQX

**Đề xuất, chưa áp dụng/xác minh trên EMQX thật trong phiên D4.2.** Bốn quyền mới: Backend subscribe events/publish event-acks; mỗi Kit publish events của mình/subscribe event-acks của mình. Đặt các Allow trước Deny tương ứng; giữ tất cả quyền LCD/presence và chặn ngoài phạm vi. Bảng 12 rule tổng quát thay cho mẫu 8 rule D2.2 khi nâng D4.2:

| Thứ tự | Đối tượng | Username | Thao tác | Topic | Quyền |
| --- | --- | --- | --- | --- | --- |
| 1 | Username | `backend` | Publish | `door/v1/devices/+/commands` | Allow |
| 2 | Username | `backend` | Subscribe | `door/v1/devices/+/results` | Allow |
| 3 | Username | `backend` | Subscribe | `door/v1/devices/+/presence` | Allow |
| 4 | Username | `backend` | Subscribe | `door/v1/devices/+/events` | Allow |
| 5 | Username | `backend` | Publish | `door/v1/devices/+/event-acks` | Allow |
| 6 | Username | `backend` | Publish & Subscribe | `#` | Deny |
| 7 | All Users | | Subscribe | `door/v1/devices/${username}/commands` | Allow |
| 8 | All Users | | Subscribe | `door/v1/devices/${username}/event-acks` | Allow |
| 9 | All Users | | Publish | `door/v1/devices/${username}/results` | Allow |
| 10 | All Users | | Publish | `door/v1/devices/${username}/presence` | Allow |
| 11 | All Users | | Publish | `door/v1/devices/${username}/events` | Allow |
| 12 | All Users | | Publish & Subscribe | `#` | Deny |

Deployment D2.2 đã dùng chín rule với username cụ thể; cần đối chiếu rule Username/Client ID đang có trước khi thêm quyền, không thay/xóa mù quáng theo số dòng mẫu. Kit không được publish event-acks hoặc events của Kit khác; Backend không được giả events của Kit. Thử cả trường hợp cho phép và từ chối, kiểm SUBACK QoS1, cùng đối chứng nhận bản tin. Nếu chưa cấp quyền mới, Backend/firmware mới phải failclosed ở subscribe; không bỏ kiểm SUBACK để vượt ACL.

## OTA — Cập nhật firmware

`ota.update` dùng topic `commands`, QoS 1, retain tắt. Envelope v1 giữ `device_id`, `command_id`, `target_boot_id`, `issued_at`, `expires_at`. Thời hạn nhận lệnh tối đa 60 giây. Kit kiểm tra đồng hồ đã đồng bộ, boot đích, khóa JSON trùng và kích thước thông điệp tối đa 1.024 byte. Payload gồm:

| Trường | Giá trị |
| --- | --- |
| `version` | Phiên bản nhúng trong app, tối đa 31 ký tự ASCII chữ, số, dấu chấm, gạch ngang, gạch dưới |
| `url` | HTTPS có chứng chỉ tin cậy, đường dẫn `/api/ota/downloads/<token>`; không theo redirect |
| `sha256` | 64 chữ số hex thường, tính trên toàn bộ tệp `.bin` |
| `size` | Số nguyên byte từ 304 đến 4.128.768 |

`results` dùng QoS 1, retain tắt, giữ `v=1`, `device_id`, `command_id`, `boot_id`, `timestamp`, thêm `type:"ota.update"`, `progress` (0–100) và `status`. Kit báo `accepted`, `downloading`, `verified`, `rebooting` hoặc `failed`. `error_code` là null khi không lỗi. Mã lỗi gồm `OTA_BUSY`, `OTA_DISABLED`, `OTA_URL_INVALID`, `OTA_HTTP_ERROR`, `OTA_SIZE_INVALID`, `OTA_SHA256_MISMATCH`, `OTA_FLASH_ERROR`, `OTA_LOW_MEMORY`, `OTA_CHIP_INVALID`, `OTA_VERSION_INVALID`, `OTA_CLOCK_UNSYNCED` `OTA_EXPIRED` và `OTA_IMAGE_INCOMPATIBLE`.

Presence online có thể thêm cả ba trường `running_partition` (`ota_0`/`ota_1`), `app_version`, `ota_state` (`disabled`, `pending_verify`, `busy`, `valid`, `ready`). `ready` cho phép gửi lệnh. `valid` cho biết app được xác nhận nhưng build chưa cho phép nhận thêm OTA. Backend chỉ đánh dấu `completed` khi nhận presence **trực tiếp**, có boot ID mới, khớp phiên bản/ô đích và báo `ready` hoặc `valid`. Nếu đã báo `rebooting` rồi boot mới hiện ở ô cũ, API báo `failed/OTA_ROLLED_BACK`. Nếu thiếu bằng chứng tới hạn, API báo `timed_out`. PUBACK, `verified` và retained presence chưa xác nhận thành công.

Backend gửi tối đa một lần sau khi đánh dấu dispatch trong DB. Token tải chỉ dùng một lần, hết hạn sau 90 giây, không trả qua API quản trị. Nếu quá trình tải lỗi, tạo lượt cập nhật mới sau khi kiểm tra kit; không phát lại token cũ. Cấu hình OTA sử dụng các topic `commands`, `results` và `presence` hiện có. Xem [cấu hình vận hành và điều kiện kích hoạt](../../tools/kit-console/README.md#ota-qua-wi-fi).
