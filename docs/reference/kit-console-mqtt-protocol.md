# Giao thức MQTT v1.1 cho Kit Console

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

ACK cơ bản có đúng năm khóa bắt buộc. Phần mở rộng cho nhận diện được mô tả tại [Kết quả xét quyền trên LCD](#kết-quả-xét-quyền-trên-lcd-14122026). Từ chối khóa lạ hoặc trùng. `status` chỉ `accepted`, timestamp UTC hợp lệ và **không null** do Backend tạo. Kit đối chiếu topic, QoS/retain, device ID, event ID đang pending và toàn bộ schema; ACK sai/trùng cho mục đã hoàn tất không được tăng accepted lần hai. Thời điểm nhận đủ frame được giữ kèm queue, để ACK tới trước hạn vẫn được chấp nhận khi main xử lý muộn do LCD; sau đó mới quét tuổi theo thời gian tick hiện tại. ACK không có boot_id vì event ID phải duy nhất theo thiết bị qua các boot. ID/correlation không thay xác thực TLS/ACL.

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

`results` dùng QoS 1, retain tắt, giữ `v=1`, `device_id`, `command_id`, `boot_id`, `timestamp`, thêm `type:"ota.update"`, `progress` (0–100) và `status`. Kit báo `accepted`, `downloading`, `verified`, `rebooting` hoặc `failed`. Profile Face: sau `failed` do lỗi sau khi đã qua `preflight()`, Kit ghi cờ `RTC_NOINIT_ATTR`, khởi động lại sau ~3 s và từ chối lệnh OTA mới trong **5 phút** (`OTA_COOLDOWN`), vẫn chạy slot cũ. Lệnh bị từ chối ở `preflight()` (kể cả `OTA_COOLDOWN`) không kéo dài thời gian chờ. `error_code` là null khi không lỗi.

Mã lỗi OTA gồm:
- Phía Kit: `OTA_BUSY`, `OTA_DISABLED`, `OTA_URL_INVALID`, `OTA_HTTP_ERROR`, `OTA_SIZE_INVALID`, `OTA_SHA256_MISMATCH`, `OTA_FLASH_ERROR`, `OTA_LOW_MEMORY`, `OTA_CHIP_INVALID`, `OTA_VERSION_INVALID`, `OTA_CLOCK_UNSYNCED`, `OTA_EXPIRED`, `OTA_IMAGE_INCOMPATIBLE` (lệch profile, descriptor v1/sai), `OTA_DOWNGRADE_REJECTED` (sàn bảo mật thấp hơn app đang chạy), `OTA_IMAGE_VALIDATION_FAILED` (`esp_ota_end()` trả `ESP_ERR_OTA_VALIDATE_FAILED`, gồm sai chữ ký/thiếu chữ ký/cấu trúc ảnh hỏng), `OTA_COOLDOWN` (đang chờ 5 phút sau lỗi).
- Phía Server bổ sung khi tải lên / tạo job: `OTA_SIGNATURE_MISSING` (thiếu khối chữ ký Secure Boot v2 ở sector 4 KiB cuối), `OTA_SIGNER_UNKNOWN` (digest khóa công khai không nằm trong `config/ota-signing.json`), `OTA_DOWNGRADE_REJECTED`, `OTA_IMAGE_INCOMPATIBLE` (chặn sớm theo presence khi có đủ thông tin), `OTA_COOLDOWN` (job lỗi gần nhất chưa quá 5 phút).

Descriptor v2 (16 B tại offset 288 trong `.rodata_custom_desc`): `magic = "KITOTA2\0"` (8 B), `profile` (`1 = mqtt`, `2 = face`, `3 = secure`, 1 B), `floor` (`1..255`, 1 B), `reserved` (6 B bằng `0`). Bản chuyển đổi `KIT_NVS_MIGRATION_SHA256` không gắn descriptor và bị từ chối qua OTA.

Presence online có thể thêm bộ ba `running_partition` (`ota_0`/`ota_1`), `app_version`, `ota_state` (`disabled`, `pending_verify`, `busy`, `valid`, `ready`), và tùy chọn thêm **`profile`** (`"mqtt"`/`"face"`/`"secure"`) cùng **`security_floor`** (số nguyên `1..255`). Khi presence thiếu hai trường mới (firmware cũ), server bỏ qua bước chặn sớm và để kit quyết định cuối; khi có mặt, server từ chối tạo job với `OTA_IMAGE_INCOMPATIBLE` (lệch profile) hoặc `OTA_DOWNGRADE_REJECTED` (sàn thấp hơn). Cờ thử `KIT_OTA_SKIP_PRESENCE_PRECHECK=1` chỉ dùng trên instance thử và bị từ chối khởi động khi `NODE_ENV=production`. `ready` cho phép gửi lệnh. `valid` cho biết app được xác nhận nhưng build chưa cho phép nhận thêm OTA. Backend chỉ đánh dấu `completed` khi nhận presence **trực tiếp**, có boot ID mới, khớp phiên bản/ô đích và báo `ready` hoặc `valid`. Nếu đã báo `rebooting` rồi boot mới hiện ở ô cũ, API báo `failed/OTA_ROLLED_BACK`. Nếu thiếu bằng chứng tới hạn, API báo `timed_out`. PUBACK, `verified` và retained presence chưa xác nhận thành công.

Backend gửi tối đa một lần sau khi đánh dấu dispatch trong DB. Token tải chỉ dùng một lần, hết hạn sau 90 giây, không trả qua API quản trị. Nếu quá trình tải lỗi, tạo lượt cập nhật mới sau khi kiểm tra kit và hết thời gian chờ 5 phút; không phát lại token cũ. Cấu hình OTA sử dụng các topic `commands`, `results` và `presence` hiện có. Xem [hướng dẫn ký firmware OTA Nấc 1](../how-to/ky-firmware-ota.md) và [cấu hình vận hành](../../tools/kit-console/README.md#ota-qua-wi-fi).

## B5 — Lệnh và sự kiện nhận diện khuôn mặt

Hợp đồng v1.1 giữ `v: 1`, MQTT 3.1.1/TLS, QoS 1, năm topic và 12 rule ACL D4.2. Chỉ `presence` dùng retain. Giới hạn tin B5 là 1.024 byte UTF-8 trên JSON gốc, riêng `event-acks` giữ giới hạn 512 byte của D4.2. Từ chối khóa lạ và trùng ở mọi object, kể cả tên khóa được escape. Fixture dùng chung cho C++17 và TypeScript. Truyền chuỗi `wire` nguyên vẹn vào parser để giữ khóa trùng, escape và độ dài UTF-8. `expect` là `accept`, `drop` hoặc mã lỗi mong đợi. [Fixture MQTT Face v1](../../tests/fixtures/mqtt-face-v1.json)

Triển khai Backend đọc đồng thời firmware `0.2.2` và B5 trước. Chỉ gửi `face.*` khi nhận heartbeat `online` trực tiếp, còn tươi, của đúng `boot_id` có `face.proto_v: 1`. Xóa capability khi phiên đang theo dõi đổi sang heartbeat thiếu `face`, kể cả sau rollback. Các lệnh LCD, OTA và sự kiện thử của `0.2.2` giữ wire format hiện có. B5.0 chỉ build probe tích hợp, chưa quảng bá capability Face.

### Presence

`face` là object tùy chọn bên cạnh các trường OTA. Khi có mặt, object mang đủ các trường sau.

```json
{"proto_v":1,"health":"healthy","count":3,"capacity":32,"epoch":7,"generation":5,"camera_ok":true,"outbox_pending":0,"outbox_dropped":0}
```

- `health` gồm `healthy`, `recovered_untrusted`, `commit_unknown`, `wipe_pending`, `model_mismatch`, `corrupt`, `io_error`, `legacy_migration_required`, `key_missing`.
- `count` là số mẫu, từ 0 đến `capacity` (32). `epoch` và `generation` là stamp kho, dùng số nguyên JSON biểu diễn chính xác ở cả hai đầu (tối đa `2^53 - 1`). `camera_ok` là boolean. `outbox_pending` là số mục đang chờ ACK, `outbox_dropped` là bộ đếm bền số mục bị loại.

### Commands và thời hạn

Dùng envelope `v`, `device_id`, `command_id`, `type`, `target_boot_id`, `issued_at`, `command_expires_at`, `payload`. ID dùng quy tắc ASCII 1–64 ký tự ở trên. `user_id` dùng cùng quy tắc. `display_name` dài 1–64 byte UTF-8 sau giải mã. `template_id` là số nguyên dương. Tất cả khóa được liệt kê trong mỗi payload đều bắt buộc.

| `type` | `payload` |
| --- | --- |
| `face.enroll` | `{"user_id":"u01","display_name":"Người thử","capture_timeout_s":30,"expected_epoch":7,"expected_generation":5}` |
| `face.delete_template` | `{"template_id":4,"expected_epoch":7,"expected_generation":6}` |
| `face.delete_user` | `{"user_id":"u01","expected_epoch":7,"expected_generation":6}` |
| `face.wipe` | `{"expected_epoch":7,"expected_generation":6,"allow_recovery":false}` |
| `face.sync` | `{"cursor":0}` |

1. **`command_expires_at`** là hạn bắt đầu xử lý, dùng UTC như `issued_at`. Yêu cầu `0 < command_expires_at - issued_at <= 30 s`, `issued_at <= now + 2 s` và `now < command_expires_at`. Kit kiểm đồng hồ SNTP, topic, device và boot đích trước khi xếp hàng và kiểm hạn trước khi worker bắt đầu xử lý. Dung sai 2 giây áp dụng riêng cho `issued_at`.
2. **`capture_timeout_s`** là số giây nguyên từ 10 đến 60, mặc định Backend gửi 30. Worker đo bằng đồng hồ đơn điệu kể từ lúc thực sự mở camera cho phiên enroll. Hạn này bao gồm chờ xác nhận BOOT và thu mẫu.
3. **`result_expires_at`** là hạn Backend chờ kết quả ứng dụng, lưu cùng lệnh ở Backend. Khi tới hạn mà chưa xác minh được trạng thái cuối, Backend chuyển sang `unconfirmed`, khóa gửi lại thao tác theo trạng thái cũ và yêu cầu `face.sync`. Kết quả đến muộn vẫn được xử lý và dedup theo trạng thái thực tế của kho.

Cache `command_id` từ lúc xếp hàng. ID trùng cùng nội dung dùng lại trạng thái đã có, ID trùng khác nội dung trả `duplicate_conflict`. Cả bốn lệnh sửa kho mang cặp `expected_epoch` và `expected_generation` từ trạng thái quản trị viên đã xem. Backend kiểm cặp này trước khi gửi và trả HTTP `409 STALE_STATE` nếu lệch. Worker kiểm lại ngay trước khi ghi flash. `face.wipe` cần xác nhận hai lớp trên Web. `allow_recovery: true` chỉ dành cho wipe phục hồi đã xác nhận. `face.sync` chỉ đọc metadata, bắt đầu bằng `cursor: 0`.

### Results

Envelope giữ `v`, `device_id`, `command_id`, `boot_id`, `status`, `error_code`, `timestamp` và thêm `type` đúng loại lệnh `face.*`.

- `capturing` dành cho `face.enroll`, chỉ phát khi worker đã mở camera cho phiên. `error_code` là `null`.
- `failed` dùng cho từ chối sớm, trước khi sửa flash. Mã Face gồm `OTA_BUSY`, `OTA_PENDING_VERIFY`, `FACE_BUSY`, `STATE_CONFLICT`, `STORE_UNHEALTHY`, `CAMERA_ERROR`, `outbox_full` (không có chỗ lưu kết quả bền), `cancelled` (lệnh đã bị hủy) và `counter_exhausted` (bộ đếm kho đã chạm giới hạn). Mã kiểm tra envelope và giao nhận dùng `invalid_command`, `wrong_boot_id`, `clock_unsynced`, `expired`, `duplicate_conflict` và `unsupported_type` khi chưa hỗ trợ loại lệnh. Nếu không xác định được ID hợp lệ, hoặc topic/device sai, bỏ bản tin và ghi log cục bộ theo quy tắc hiện có.

### Events và event-acks

Giữ envelope bảy khóa của `device.test`. MQTT transport cấp một seq tăng đơn điệu cho toàn bộ `device.test` và `face.*` trong mỗi boot. ID là `"<boot_id>-<seq>"`. Khi bật Face v1.1, Kit dùng `boot_id` 16 ký tự hex để ID phiên vừa header KFEO. Sự kiện tạo trước SNTP giữ `timestamp: null` qua retry và reboot, kể cả khi đồng hồ đã đồng bộ sau đó.

| `type` | Khóa bắt buộc trong `payload` |
| --- | --- |
| `face.command_result` | `command_id`, `command_type`, `outcome`, `error_code`, `template_id`, `user_id`, `removed`, `store_health`, `store_epoch`, `generation`, `count` |
| `face.catalog` | `command_id`, `store_health`, `store_epoch`, `generation`, `next_template_id`, `cursor`, `next_cursor`, `items` |
| `face.recognized`, `face.unknown`, `face.ambiguous` | `user_id`, `template_id`, `score`, `margin`, `store_epoch`, `generation`, `seq` |

- `face.command_result` là kết quả cuối của lệnh sửa kho. `outcome` là `completed`, `failed` hoặc `uncertain`. Dùng `uncertain` khi commit hoặc dọn slot cũ chưa thể xác minh, ví dụ `commit_unknown` hoặc `cleanup_failed`. `error_code` là `null` khi hoàn tất. `template_id`, `user_id` và `removed` là `null` nếu không áp dụng. `store_health` dùng enum của presence và stamp là trạng thái Kit quan sát khi tạo kết quả.
- `face.catalog` trả tối đa 8 mẫu và phải vừa 1.024 byte mỗi trang. Mỗi item chỉ có `template_id`, `user_id`. `next_cursor` là `null` khi hết trang, nếu còn thì bằng `cursor` cộng số mẫu đã gửi. Backend hoàn tất lệnh của trang hiện tại trong transaction. Sau COMMIT, Backend gửi ACK rồi tự xếp một lệnh `face.sync` mới với `next_cursor` nếu kit vẫn online, hỗ trợ Face và tài khoản còn quyền. Danh mục chỉ được đối soát ở trang cuối. Các trang phải cùng stamp và boot, hoặc bắt đầu lại từ trang đầu khi stamp đổi. Dữ liệu chỉ gồm metadata, không gửi embedding hay ảnh mặt. Kit giữ tối đa một trang chờ ACK ứng dụng trong RAM. Retry giữ nguyên `event_id` từ bộ cấp chung đến khi nhận ACK, hết hạn, có `face.sync` mới hoặc stamp kho đổi. Trang không chiếm flash hay 4 slot kết quả lệnh. `face.sync` là truy vấn chỉ đọc, idempotent khi Kit online. Sau reboot, truy vấn bắt đầu từ trang đầu với `boot_id` mới.
- `face.recognized` có định danh mẫu/người đã khớp. `face.unknown` và `face.ambiguous` dùng `null` cho hai định danh. `score` và `margin` dùng `null` khi thiếu số đo tương ứng. `face.unknown` chỉ phát khi kho có mẫu và không tìm được người khớp, dùng điểm ứng viên gần nhất nếu có và `margin: null`. Khung trống, nhiều mặt, embedding lỗi, kho rỗng, lỗi kho và lỗi camera đều không phát sự kiện nhận diện. `seq` khớp hậu tố `event_id`.

Kit giữ sự kiện bền trong ring `KFEO v1` append-only ở hai sector `0x2000–0x3FFF` tính từ đầu `face_store`. Vùng có 32 record × 256 byte, gồm 4 slot dành cho `face.command_result` và 28 slot cho Watch/`device.test`. Giữ tối đa 24 giờ, retry sau 5, 10, 20, 30 rồi 60 giây mỗi lượt. Watch phát tối đa một sự kiện mỗi 5 giây toàn cục, có trần ghi offline theo ngày. `outbox_dropped` ghi nhận mất mục. Kit giữ nguyên ID/payload khi phát lại. Trần mặc định là 200 lượt ghi Watch/test offline, khôi phục từ record xác thực mới nhất sau reboot. Khi có UTC, đổi quota lúc sang ngày mới. Khi thiếu UTC, giữ quota qua reboot và chỉ mở cửa sổ mới sau 24 giờ chạy liên tục. Sự kiện có UTC hết hạn theo thời điểm tạo. Với sự kiện chưa có UTC, đo tuổi bằng đồng hồ đơn điệu từ lúc tạo hoặc nạp lại sau reboot vì thiếu mốc thời gian bền.

Mỗi record KFEO dài đúng 256 byte, little-endian và căn lề 16 byte. Ghi một lần 240 byte đầu khi enqueue. Chỉ ghi 16 byte cuối một lần khi nhận ACK ứng dụng. Các số thực trong payload Watch dùng IEEE 754 binary64.

| Offset | Nội dung |
| --- | --- |
| `0–47` | Header gồm `KFEO` (4 byte), version 1 (1), kind (1), flags (2), `event_seq` (4), `record_seq` (8), timestamp Unix (8), độ dài `boot_id` (1) và `boot_id` đệm 0 (19). 32 bit cao của `record_seq` là số thứ tự tăng dần, 22+10 bit thấp lần lượt giữ ngày UTC từ 1970 cộng 1 (0 nếu chưa có ngày) và số lượt ghi offline đã dùng. |
| `48–207` | Payload kiểu nhị phân (160 byte). Kết quả lệnh lần lượt lưu epoch/generation (8+8), template_id/removed (4+4), count (2), command_type/outcome/error_code/store_health (1+1+1+1), hai ID (mỗi ID dài 1+64 byte). |
| `208–239` | Tag HMAC-SHA256 miền `0x05` trên bytes `0–207`. |
| `240–255` | `ack_marker` (16 byte); sau erase toàn `0xFF`, sau ACK ghi 16 byte đầu của HMAC miền `0x05` trên 240 byte đã ghi nối với byte `0x01`. Marker hỏng giữ mục ở trạng thái chờ và cần sao chép record sang khối trống trước khi ghi ACK lại. |

Backend dùng `event_dedup` trong MariaDB với khóa `(device_id, event_id)` cho tất cả loại sự kiện, lưu `event_type`, `payload_sha256`, `received_at`. Ghi dedup và cập nhật nghiệp vụ trong cùng transaction, rồi phát `event-acks` sau COMMIT. Bản trùng nội dung nhận lại ACK. Cùng ID mà nội dung khác ghi `MQTT_EVENT_CONFLICT` và bỏ ACK. PUBACK chỉ xác nhận tầng MQTT. Kit chỉ bỏ mục pending khi nhận ACK ứng dụng hợp lệ theo schema D4.2.

Backend lưu `(last_known_epoch, last_known_generation)` bền theo Kit. Khi epoch lùi, hoặc generation lùi trong cùng epoch, báo `STORE_ROLLBACK_DETECTED` và khóa lệnh sửa kho đến khi quản trị viên xác minh. HMAC xác thực nội dung kho, nên cần mốc Backend để phát hiện khôi phục bản cũ có tag hợp lệ. Sau khi chuyển lên HMAC `tag_alg=1`, kho không quay lại CRC `tag_alg=0`. CRC chỉ dùng để nhận diện kho B4 cũ khi xem xét chuyển đổi kho rỗng đã xác minh hoặc khóa với `legacy_migration_required`.

### MQTT Face v1.2 — đăng ký 5 góc (`proto_v: 2`)

Bản v1.2 mở rộng tương thích ngược v1.1, giữ `v: 1` ở mọi envelope và giữ đóng băng 49 vector của [fixture v1](../../tests/fixtures/mqtt-face-v1.json). Vector mới nằm trong [fixture v2](../../tests/fixtures/mqtt-face-v2.json). Đặc tả: đăng ký khuôn mặt 5 góc (lưu cục bộ).

- **Presence:** firmware mới phát `face.proto_v: 2`, giữ 9 khóa cơ bản và có thể thêm `access_notice: 1`. Backend chấp nhận `proto_v` 1 hoặc 2 và từ chối giá trị khác. Capability Face chỉ cần object `face` hợp lệ trên heartbeat trực tiếp, còn tươi, đúng `boot_id`.
- **`face.enroll` có hai dạng wire, không có dạng thứ ba:**

| Chế độ | `payload` | `capture_timeout_s` |
| --- | --- | --- |
| `single` (kit `proto_v` 1 và 2) | Đúng 5 khóa v1.1, không gửi `enroll_mode` | `10..60`, mặc định 30 |
| `multi_5` (chỉ kit `proto_v: 2`) | 5 khóa trên + `"enroll_mode":"multi_5"` | `10..90`, mặc định 60 |

  Firmware trả `invalid_command` cho `"enroll_mode":"single"`, `enroll_mode` lạ, `enroll_mode` trên lệnh khác `face.enroll`, và payload 5 khóa có timeout > 60. `enroll_mode` thuộc nội dung dedup: cùng `command_id` mà đổi chế độ trả `duplicate_conflict`. Hạn `capture_timeout_s` của `multi_5` gồm chờ BOOT và cả 5 bước.
- **`face.command_result` của `multi_5` hoàn tất** thêm đúng hai khóa sau `template_id`: `"template_ids":[11,12,13,14,15]` (5 ID liên tiếp, phần tử đầu bằng `template_id`) và `"pose_tags":["front","left","right","up","down"]` theo đúng thứ tự này. Các trường hợp khác (`single`, `failed`, `uncertain`, lệnh khác) không có hai khóa, giữ nguyên v1.1. Backend từ chối ID trùng, thiếu phần tử, `template_ids[0] ≠ template_id`, `pose_tag` lạ hoặc sai thứ tự, thiếu `pose_tags`, hoặc có hai khóa khi `outcome ≠ completed`.
- **Phiên all-or-nothing:** firmware giữ 5 embedding trong RAM/PSRAM tới khi đủ 5 góc rồi ghi `KFDB v1` một lần (`enroll_batch`). Hết giờ, lỗi camera, OTA hoặc hủy giữa chừng không ghi mẫu nào. Firmware kiểm sớm `count + 5 > 32` (`database_full`) và số mẫu của người dùng `+ 5 > 5` (`user_limit`) trước khi mở camera.
- **`KFEO v1`:** record vẫn 256 byte. Cờ `kBatchCount = 128` chỉ đặt khi enroll hoàn tất với nhiều hơn 1 mẫu, số mẫu lưu ở byte `20..23` của payload. Record 1 mẫu giữ nguyên golden vector. Nâng cấp là một chiều: firmware `proto_v: 1` từ chối record có cờ này nếu hạ cấp thủ công. Đo A/B 1 góc/5 góc chạy trên cùng firmware `proto_v: 2` bằng hai chế độ.
- **Backend (schema MariaDB v8, migration `008_face_multi_angle.sql`):** `FaceService` fail-closed khi `schemaVersion < 8` (`503 FACE_SCHEMA_REQUIRED`). API `POST /api/kits/:id/face/enroll` nhận `enroll_mode` (mặc định `multi_5` nếu kit `proto_v: 2`, ngược lại `single`) và trả `400 UNSUPPORTED_ENROLL_MODE` (kit `proto_v: 1`), `409 DATABASE_FULL`, `409 USER_LIMIT`. Kết quả 5 ID được ghi đủ 5 dòng `face_templates` kèm `pose_tag` và `face_commands.result_template_count = 5` trong một transaction. `face.catalog` giữ `pose_tag` đã có; mẫu chỉ thấy qua `face.sync` để `pose_tag = NULL`.

## Mở khóa từ xa — `door.unlock`

Phần cửa dùng `door.proto_v: 2`. Topic vẫn là `door/v1/devices/{id}/commands` và `results`, envelope B5 phiên bản 1, QoS 1, không retain, tối đa 1.024 byte. Backend chỉ phát lệnh sau heartbeat trực tiếp, còn hạn, có ngõ ra bật và đúng phiên. Với v1, API báo cần cập nhật firmware.

| Lệnh | Payload | Kết quả thành công |
| --- | --- | --- |
| `door.unlock` | `{}`, hoặc `{"face_event_id":"boot-abc-1"}` khi tự mở và kit hỗ trợ thông báo quyền | `triggered` kết thúc lệnh. Giữ mở, không gửi thêm `completed`. |
| `door.lock` | `{}` | `completed` kết thúc lệnh, kể cả khi đã khóa. |

Kit từ chối `duration_ms`, khóa JSON lạ hoặc trùng. Cả hai lệnh cần đúng boot, đồng hồ đồng bộ, TTL dương tối đa 10 giây, `issued_at <= now + 2 s` và `now < command_expires_at`. Hạn gửi lệnh không giới hạn thời gian giữ mở. Cache giữ kết quả ít nhất đến hạn cộng 2 giây. Bản sao nhận kết quả cũ. Đổi hành động trên cùng ID bị từ chối.

Presence báo `"door":{"proto_v":2,"enabled":true,"state":"locked"}`. Khi `unlocked`, kit gửi thêm `open_command_id` của lần thực sự chuyển sang mở. Mở lần nữa không đổi ID hoặc tăng bộ đếm. Trạng thái chỉ phản ánh ngõ ra. Mất mạng giữ nguyên trạng thái. Khi khởi động, bắt đầu OTA hoặc đổi đích MQTT, kit yêu cầu khóa. Sau khi chuyển từ mở sang khóa, chờ 2 giây trước lần mở mới. Lệnh khóa không bị chặn bởi OTA hay thời gian nghỉ.

Kết quả giữ nguyên loại lệnh. Thành công có `error_code: null`. Khi `failed`, mã có thể là `invalid_command`, `wrong_boot_id`, `clock_unsynced`, `expired`, `duplicate_conflict`, `unsupported_type`, `busy`, `DOOR_DISABLED`, `DOOR_BUSY`, `DOOR_COOLDOWN`, `OTA_BUSY` hoặc `OTA_PENDING_VERIFY`. Backend phát một lần sau COMMIT, đối chiếu thiết bị, ID, boot và hành động. Sau hạn cộng 10 giây, lệnh đã phát chưa có kết quả chuyển sang `unconfirmed` và vẫn nhận kết quả muộn.

Khi cửa đang mở, lượt nhận diện đủ điều kiện vẫn ghi `granted` và ACK tương ứng, không tạo lệnh mới. [Bộ dữ liệu kiểm thử C++ và TypeScript](../../tests/fixtures/mqtt-door-v1.json) dùng envelope v1 và giao thức cửa v2.

## Kết quả xét quyền trên LCD (14/12/2026)

Cập nhật backend trước firmware vì parser presence cũ kiểm tra đúng tập khóa. Kit mới thêm `face.access_notice: 1` vào heartbeat. Khi kit đang online với năng lực này và schema từ v10, backend mở rộng ACK cho `face.recognized` sau COMMIT và sau lần xét quyền cuối. ACK của kit cũ và các sự kiện khác giữ nguyên năm trường. Giới hạn vẫn là 512 byte, QoS 1, không retain.

- `"access":"granted"` cho biết quyền đã được duyệt và lệnh đã chuyển cho MQTT hoặc ngõ ra đã mở sẵn. Trạng thái cảm biến cửa không nằm trong ACK.
- `"access":"denied","deny_reason":"PERMISSION_DENIED"` là ví dụ từ chối. Backend dùng quyết định từ `access_events`. Nếu đã tạo lệnh nhưng lần xét cuối chặn gửi, lấy lỗi từ `door_commands` có `dispatched_at IS NULL`. Cả lần đầu và lần phát lại đều đọc cùng nguồn. Giữ nhật ký chỉ ghi thêm.
- Lệnh tự mở gửi cho kit hỗ trợ có thêm `payload.face_event_id`. Lệnh thủ công giữ nguyên. Kit chỉ kết thúc chờ với đúng sự kiện. Lệnh đã kích ngõ ra và ACK đến sau chỉ phát một tiếng chuông. Từ chối khóa trùng trong JSON, kể cả trường tùy chọn.
- ACK hợp lệ có phần quyền sai vẫn xác nhận giao sự kiện, LCD báo “Chưa mở được cửa”. Khi không có trường mở rộng, giữ lời chào tương thích. Không dùng ACK để kích ngõ ra.
- Chờ tối đa 3.000 ms. Từ mốc này bỏ qua kết quả LCD trễ, vẫn xử lý giao nhận. Kết quả giữ 2.500 ms. Đổi người, đăng ký hoặc OTA hủy lượt chờ cũ. Không có quyền, hết hạn và tài khoản bị tắt dùng chung câu “Không có quyền mở cửa này”. Khi tắt tự mở chỉ chào. Khi bật tự mở nhưng ngõ ra tắt, LCD báo “Chưa mở được cửa” ngay cả khi web mô phỏng mở.
