# Kế hoạch triển khai MQTT, cloud và nhận diện khuôn mặt

Ngày quyết định: 16/11/2026. Trạng thái: kế hoạch mới theo yêu cầu người dùng, chưa triển khai MQTT/cloud/nhận diện trong phiên này.

**Tuần triển khai đầu tiên:** theo [kế hoạch MQTT cloud và LCD 7 ngày](ke-hoach-mqtt-cloud-7-ngay.md), lịch đề xuất 17–23/11/2026, 14 task/26 giờ. Tài liệu này giữ kiến trúc tổng thể; kế hoạch 7 ngày là nơi cập nhật task và bằng chứng tuần 1. Tuần đầu chưa bao gồm tích hợp nhận diện/PIN/khóa thật; không đánh dấu các cổng G4/G5 tổng thể đạt chỉ từ demo LCD.

**Đây là kế hoạch triển khai chính**, thay cho phương án đưa kênh WebSocket Kit Console trực tiếp lên cloud trong [kế hoạch server riêng cũ](ke-hoach-ket-noi-server-rieng.md) và [kế hoạch cloud/face cũ](ke-hoach-cloud-va-nhan-dien-khuon-mat.md). Hai tài liệu cũ chỉ giữ căn cứ, pinout và tiến độ lịch sử; không tiếp tục các bước triển khai cũ. Quy trình build/CI hiện có được dùng lại, không phải một kiến trúc cloud thay thế.

## 1. Mục tiêu và phạm vi

1. Web Console điều khiển thiết bị từ mạng khác qua backend và MQTT broker.
2. ESP32-S3 dùng model Espressif có sẵn để đăng ký/nhận diện khuôn mặt cục bộ, hiển thị LCD và gửi sự kiện lên server.
3. Chạy được demo học thuật với một board, đề xuất 3–5 người và 1–3 mẫu/người trước khi tăng quy mô. Số mẫu là mục tiêu thử, chưa bảo đảm tài nguyên/độ chính xác.

Đợt đầu gồm Wi-Fi/portal, MQTT/TLS, đăng nhập quản trị, trạng thái, lệnh LCD, đăng ký/xóa mẫu, nhận diện và lịch sử. Khóa thật, PIN, âm thanh, OTA và chống giả mạo là mốc sau cần thiết kế/kiểm thử riêng. Không tự huấn luyện model hoặc đưa ảnh/embedding lên cloud.

## 2. Kiến trúc đã chọn

```mermaid
flowchart TD
    W["Web Console"] <-->|"HTTPS / REST"| B["Backend Node.js"]
    B <--> D["MariaDB"]
    B <-->|"MQTT / TLS"| M["MQTT Broker"]
    M <-->|"MQTT / TLS qua Wi-Fi"| E["ESP32-S3: camera, nhận diện, LCD"]
```

- Browser gọi backend, không giữ tài khoản broker hay private key của thiết bị. UI có thể tiếp tục polling API trong bản đầu.
- Backend xác thực người dùng, kiểm tra quyền và trạng thái kit, lưu lệnh/sự kiện, publish/subscribe MQTT. Broker chỉ chuyển thông điệp, không thay database hay logic nghiệp vụ.
- ESP32 chủ động kết nối broker, không cần mở cổng router tại nơi đặt kit. Mạng thực tế phải cho phép truy cập broker/DNS/thời gian cần cho TLS.
- Nhận diện và matching chạy trên board; kết quả danh tính khác quyết định cấp quyền. Chưa điều khiển khóa chỉ vì nhận diện thành công.
- Một backend/worker MQTT trước, phù hợp named lock và cách truy cập DB hiện tại. MQTT không tự làm backend hiện có hỗ trợ nhiều replica.
- Cuối cùng camera/face, MQTT, Wi-Fi và LCD nằm trong cùng một firmware; nhiều ô OTA không làm hai firmware độc lập chạy đồng thời.

## 3. Hạ tầng và quyết định còn mở

| Thành phần | Phương án kế hoạch | Điều kiện kiểm tra |
| --- | --- | --- |
| Web/API + MariaDB | Ưu tiên Premium Cloud Hosting Mắt Bão đang có | Tạo Node.js App, một worker chạy ổn định, DB/grants, kết nối MQTT/TLS outbound, restart và idle/recycle |
| Domain web/API | Đề xuất `https://iot.vuquangthang.xyz` cùng origin | Tạo subdomain/DNS/SSL sau khi kiểm tra dịch vụ; không đổi website/email domain gốc |
| Broker để phát triển | Mosquitto local hoặc container riêng, cấu hình xác thực/ACL/TLS dùng dữ liệu thử | Có môi trường phù hợp; không cần cài Docker nếu máy chưa có và có cách chạy local khác |
| Broker cloud | Đề xuất EMQX Serverless, đăng ký trực tiếp, Spend Limit = 0; chỉ dùng free, không nhập thẻ; không dùng Azure IoT | Xác nhận tạo tài khoản/deployment thực tế không thẻ, quota, TLS/auth/ACL và outbound hosting ở D1; chưa tạo tài nguyên |
| Database | Giữ MariaDB, không quay về PostgreSQL/SQLite | Kiểm tra server thực tế, backup/restore, tài khoản runtime/migrator tách biệt |

Không tự cài broker trên shared hosting hoặc coi tài khoản broker public dùng chung là môi trường demo có bảo vệ. Không mặc định dịch vụ nào miễn phí lâu dài. Trước tạo tài nguyên broker cloud, đối chiếu điều kiện tài khoản và hạn mức; không tự mua/nâng gói hoặc thêm phương thức thanh toán. AWS IoT Core không còn là ứng viên cho tuần này; không dùng Azure IoT theo ràng buộc người dùng. Nếu broker yêu cầu thẻ hoặc hết quota, ghi bị chặn và dùng Mosquitto local để phát triển, chưa nghiệm thu cloud.

Domain web/API giữ `iot.vuquangthang.xyz` trên domain đã có tại Mắt Bão. Nếu hosting không đáp ứng, phương án dự phòng tuần 1 là backend/MariaDB local và named Tunnel có domain sau khi kiểm tra quyền DNS/gói miễn phí; không thay website/email tùy tiện. Local-only chưa đạt tiêu chí domain công khai/4G. Hạn mức và nguồn dịch vụ đã kiểm tra ngày 16/11/2026 được ghi trong kế hoạch 7 ngày.

Hiện trạng hosting đã đọc trong phiên trước: Terminal hoạt động; binary Node.js 22.18.0/24.6.0; selector enabled, nhưng nút Create Application disabled. `mysql --version` chỉ xác nhận client MariaDB 10.6.23; chưa xác minh DB server/grants. Chưa tạo app/DB/subdomain hay deploy.

**Thay đổi so với kế hoạch cũ:** không yêu cầu Mắt Bão nhận WSS trực tiếp từ ESP32. Thay vào đó, phải kiểm tra MQTT/TLS outbound và worker nhận thông điệp liên tục. Nếu hosting không giữ được worker, chọn môi trường khác cho backend + DB sau đánh giá; không giả định đổi broker sẽ khắc phục điều này. Local vẫn có thể phát triển trong lúc giải quyết hosting.

## 4. Những phần dùng lại và phải thay

| Dùng lại | Phải bổ sung/thay |
| --- | --- |
| React/Vite, Fastify và adapter MariaDB | MQTT adapter, inbox/outbox và trạng thái lệnh không phụ thuộc socket WebSocket |
| Portal/Wi-Fi/NVS/retry, ID kit, LCD/font | Cấu hình broker/TLS, provisioning credential đúng từng kit, MQTT task và message handler |
| Kiểm tra UTF-8, giới hạn text, request ID của LCD | Schema MQTT có version, correlation, boot/session, expiry và ACK nghiệp vụ |
| Model/hash ESP-DL đã ghim và harness face-smoke | Camera, face service, mapping template/user, kho mẫu và đánh giá runtime |
| Script build/CI, host test và báo cáo cũ | Test broker/TLS/ACL, reconnect, duplicate/replay, DB/outage và tải firmware tích hợp |

WebSocket v1 đang chạy được giữ làm mốc đối chiếu/khôi phục trong khi phát triển. MQTT là transport đích mới; không chạy đồng thời hai transport nhận lệnh thật trên một kit. Không xóa dữ liệu/token cũ hoặc tự biến token backend thành credential broker. Cập nhật README/protocol thành trạng thái mới khi code đã triển khai, không ghi tính năng dự kiến như đã có.

## 5. Hợp đồng MQTT cần chốt trước khi code hai phía

Namespace đề xuất: `door/v1/devices/{device_id}/...`. Đặc tả này là dự kiến, chưa có adapter thực thi. Prefix version topic khác với trường version payload; chưa tương thích tự động với Kit Console WS v1.

| Topic suffix | Chiều | QoS đề xuất | Retain | Ý nghĩa |
| --- | --- | --- | --- | --- |
| `commands` | Backend → kit | 1 | Không | Lệnh LCD, enrollment, xóa mẫu; không gửi lệnh mở khóa trong đợt đầu |
| `results` | Kit → backend | 1 | Không | Tiếp nhận/đang xử lý/thành công/thất bại theo command ID |
| `events` | Kit → backend | 1 | Không | Sự kiện nhận diện; có event ID và ACK lưu trữ riêng |
| `event-acks` | Backend → kit | 1 | Không | Xác nhận event ID đã commit vào DB, cho phép xóa khỏi outbox của kit |
| `presence` | Kit → backend | 1 | Có | Online/offline, boot/session; cấu hình Last Will offline |
| `telemetry` | Kit → backend | 0 | Không | Heartbeat, heap, phiên bản/capability; không ghi mỗi heartbeat thành lịch sử nghiệp vụ |

ACL: kit chỉ subscribe commands/event-acks của chính nó và publish results/events/presence/telemetry của chính nó; backend có quyền trong phạm vi hệ thống được quản lý. Không coi topic/device_id trong payload là xác thực; so khớp danh tính broker, topic và payload. Chứng chỉ/credential khác nhau cho từng kit; client ID ổn định và riêng cho backend/thiết bị, không dùng chung gây ngắt kết nối lẫn nhau.

Payload lệnh tối thiểu: version, command_id/request_id, device_id, type, target_boot_id/phiên đang online, issued_at, expires_at và payload. Các trường danh tính/phiên trong results phải khớp lệnh. Chọn cụ thể MQTT 3.1.1 hay 5 và tính năng broker ở mốc P0; không dựa vào message expiry của MQTT 5 nếu hai phía chưa hỗ trợ.

Ví dụ lệnh giả cho simulator, chưa phải API đã triển khai:

```json
{
  "v": 1,
  "command_id": "demo-lcd-001",
  "device_id": "kit-demo",
  "type": "display.set",
  "target_boot_id": "boot-demo-001",
  "issued_at": "2026-11-16T09:00:00Z",
  "expires_at": "2026-11-16T09:00:05Z",
  "payload": { "text": "Xin chào" }
}
```

- QoS 1 có thể giao trùng: xử lý idempotent bằng command ID + payload hash, cùng ID khác payload phải từ chối. Lưu kết quả thao tác làm thay đổi mẫu đủ bền vững để retry/reboot không đăng ký hai lần hoặc xóa nhầm mẫu mới.
- Broker PUBACK không chứng minh LCD hiển thị hay event đã vào DB. Backend chỉ báo hoàn tất theo ACK nghiệp vụ hợp lệ; LCD flush vẫn cần quan sát panel.
- Lệnh thao tác tức thời chỉ phát khi kit online, không retain, không giữ session để tự phát lệnh cũ sau offline. Khi reconnect/reboot phải kiểm tra session/boot và hết hạn ngay tại kit; backend cũng loại ACK muộn. Nếu đồng hồ kit chưa đáng tin cậy, từ chối thao tác có deadline tuyệt đối và báo trạng thái, không chỉ tính TTL mới từ lúc nhận một lệnh có thể đã trễ.
- Enrollment có cửa sổ riêng, không dùng timeout LCD 5 giây. Cần xác nhận tại board, một mặt đạt chất lượng, trạng thái rõ; đóng/hủy enrollment từ xa chưa hoàn tất khi mất kết nối. Matching không tự enroll.
- Last Will/presence retained chỉ là tín hiệu; online phải xét heartbeat mới và boot/session. Khi backend restart, retained online cũ chưa đủ chứng minh kit đang sẵn sàng.
- Schema, kích thước frame/text, JSON lỗi, rate limit, queue giới hạn và mã lỗi được chốt trong tài liệu protocol MQTT mới ở P0. Không nới payload LCD 128 byte hiện tại nếu không có lý do.

## 6. Database, dữ liệu và ngoại tuyến

- Giữ các bảng users/devices/access_permissions/access_events/device_commands. Không giả định schema hiện tại đã lưu đủ MQTT command ID, payload, boot/session, inbox/outbox hoặc sự kiện unknown.
- Đọc constraints trước migration: hiện request_id chỉ phục vụ display_text; schema lệnh face và trạng thái ACK có hạn chế riêng. Đề xuất migration bổ sung có version thay vì sửa dữ liệu tại chỗ. API DTO và trạng thái DB phải có ánh xạ rõ.
- Sự kiện face bản đầu phân biệt recognized/unknown và lưu metadata phù hợp. Không dùng `access_events.result=granted` chỉ để ghi nhận diện thành công khi chưa kiểm tra quyền; thiết kế bảng/kiểu sự kiện bổ sung nếu schema truy cập không phù hợp.
- Tạo hàng lệnh và outbox trong transaction, dispatcher gửi theo deadline; transaction và tính idempotent xử lý trường hợp restart giữa publish/ghi trạng thái. Không replay lệnh LCD đã hết hạn khi backend hồi phục.
- Kit có outbox sự kiện bền vững hữu hạn; chỉ bỏ sự kiện sau ACK ứng dụng xác nhận DB đã commit. Backend deduplicate event ID; nếu DB lỗi, không ACK lưu thành công. Kiểm thử ghi DB xong nhưng ACK thất lạc.
- Chốt dung lượng/retention, retry backoff, giới hạn tốc độ và hành vi khi outbox đầy; hiển thị số sự kiện rơi hoặc trạng thái lỗi, không hứa lưu vô hạn. Chọn queue/session broker và khả năng replay theo provider; không phụ thuộc duy nhất vào broker giữ kết quả khi backend offline.
- Mất Internet: tiếp tục nhận diện mẫu cục bộ; chưa khẳng định quyền mở cửa ngoại tuyến đã triển khai. Đồng bộ quyền có version/ACK và chính sách quyền cũ là mốc mở rộng trước khi điều khiển khóa.
- Database, NVS, backup, private key, ảnh và embedding thật ngoài Git. Không log credentials hoặc vector; migration dùng DB thử, backup/restore vào DB riêng trước cutover dữ liệu thật.

## 7. Luồng A — MQTT, backend, web và cloud

| Mốc | Công việc | Tiêu chí đạt |
| --- | --- | --- |
| A0 | Hợp đồng P0; chọn broker local và shortlist cloud, mô hình credential/ownership | Có topic/payload/ACL, deadline/session, identity binding và acceptance checklist chung |
| A1 | Broker thử + simulator backend/kit; TLS/ACL và reconnect | Pub/sub hai chiều đúng kit, credential sai/kit khác bị chặn; không dùng broker công cộng không phân quyền |
| A2 | MQTT adapter + DB inbox/outbox và API/web local; auth quản trị | Web → broker → simulator → DB; lệnh trùng/quá hạn/malformed/backend restart/DB lỗi có kết quả đúng |
| A3 | Firmware MQTT task và cấu hình broker/credential an toàn; không chặn Wi-Fi/LCD | Kit thật nhận LCD, trả ACK; TLS/hostname sai bị từ chối; nạp sau kiểm tra backup/layout |
| A4 | Chọn broker cloud và xác minh Mắt Bão Node worker/outbound/TLS/DB | HTTP và MQTT thực tế đạt, quyền cấp tối thiểu, log/health/restart và chi phí đã kiểm tra; không cần WSS inbound từ kit |
| A5 | Deploy web/backend/DB, cấu hình broker cloud, chuyển kit có chủ đích | Điện thoại 4G/5G gửi chữ, quan sát LCD; kit và web khác LAN; revoke kit chặn broker lẫn backend |

Auth quản trị gồm băm password, session có hạn/đăng xuất, cookie HTTPS, CSRF/origin/rate limit. Bỏ giả định admin loopback khi public; không rewrite Host để vượt guard. Provisioning tách việc cấp quyền broker khỏi claim thiết bị vào tài khoản: pending kit không được nhận lệnh quản trị; không cho kit tự nhận ID của kit khác. Credentials cũ được giữ để có đường quay lại, không tự reset NVS/DB. Thu hồi quyền ứng dụng phải đi kèm thu hồi broker credential/ACL, không chỉ xóa token WS.

## 8. Luồng B — camera và nhận diện cục bộ

| Mốc | Công việc | Tiêu chí đạt |
| --- | --- | --- |
| B0 | Giữ IDF 5.4.3 và model/hash đã ghim; đối chiếu board/layout/backup | Biết vùng ghi phù hợp; không nạp layout face-smoke mặc định đè Kit Console |
| B1 | Chạy smoke ảnh mẫu trên board | Có SMOKE_PASS runtime, embedding 512 chiều hữu hạn/chuẩn hóa, đo p50/p95 và heap |
| B2 | Camera theo source/pinout board; đọc sensor ID, định dạng/màu/hướng, lifetime framebuffer | Frame ổn định; thử không mặt/một mặt/nhiều mặt, không rò bộ nhớ |
| B3 | Face service dùng MSR/MNP + MFN_S8_V1, enroll/matching/unknown và mapping template_id → user_id | Người đã enroll nhận lại ở phiên khác; xóa/thêm không làm lệch danh tính |
| B4 | Kho mẫu bền vững với model version/checksum, giới hạn và khôi phục lỗi | Reboot còn đúng mẫu; ghi lỗi/file hỏng/mount lỗi không tự format, không báo nhận diện hợp lệ sai |
| B5 | Ghép task face + MQTT + LCD; lệnh enroll/delete và event/outbox | Inference không chặn heartbeat, ACK và portal; không hết RAM/watchdog khi TLS reconnect |

[Face smoke](../benchmarks/esp-face-smoke.md) mới có bằng chứng build. [Phân tích database mẫu](../benchmarks/esp-face-database.md) đã nêu nguy cơ query trả thứ tự thay vì ID sau xóa: tái hiện bằng test, sửa/bao lớp trước khi dùng mapping danh tính. Không dùng nguyên hành vi tự format hoặc in embedding của ví dụ hãng.

Kit Console có app slot `0x3f0000`, face-smoke có app 8 MiB và offset khác. Phải build/đo firmware tích hợp model + TLS + camera trước quyết định layout. Assets không được coi là vùng trống; đổi partition cần phương án backup/migration/khôi phục riêng.

**B3.1 (host)** đã có [FaceService C++17](../../firmware/kit-console/core/face_service.hpp) dùng chung. Core lọc khung mặt, chuẩn hóa embedding 512 chiều, quản lý ID mẫu tăng dần, tính khoảng cách điểm giữa hai người và kiểm tra toàn bộ snapshot trước khi thay kho mẫu trong RAM. Chạy `bash firmware/kit-console/test/run-host.sh` để kiểm thử các hành vi này với UBSan và chế độ tắt ngoại lệ.

**B3.2 (harness)** dùng profile `b3` để nối OV3660, MSR/MNP và MFN_S8_V1 vào FaceService. UART0 hỗ trợ đăng ký, so khớp, xóa mẫu và đo bộ nhớ theo lô. Sáu ca kiểm thử trên ESP32-S3 đang chờ nghiệm thu. Xem [hướng dẫn B3.2](../../firmware/face-ai/README.md#b32--faceservice-qua-uart0).

Giữ LCD BL38/MOSI20/CLK19/DC47/RST21/CS45; loa DOUT39/BCLK40/LRCK41. Camera tham khảo D0..D7=11,9,8,10,12,18,17,16; XCLK15/PCLK13/VSYNC6/HREF7/SIOC5/SIOD4, phải đối chiếu board thật. Không dùng GPIO19/20 cho native USB.

## 9. Tổ chức song song và điểm ghép

| Luồng | Phạm vi file/công việc | Đầu vào không được tự thay |
| --- | --- | --- |
| MQTT/backend/web | `tools/kit-console/`, test broker/simulator và cấu hình deploy mới | Hợp đồng P0 và interface face service |
| Camera/face | Module camera/face và test riêng trong firmware | Hợp đồng P0, pinout và cấu hình SDK/model |
| Điều phối tích hợp | `app.cpp`, CMake/dependency/sdkconfig/partition, portal, migration và protocol | Sửa lần lượt các file chung, build output riêng từng tác vụ |

Bạn phụ trách account/cloud và thao tác quan sát board, đăng ký mẫu/thử người lạ; Codex viết mã/config/test, chuẩn bị artifact, phân tích log và báo cáo. Có thể dùng hai tác vụ triển khai theo phân vùng trên khi bắt đầu; không để hai tác vụ cùng sửa file chung, dùng chung output build hoặc cùng mở serial.

Một board: smoke/camera và MQTT LCD phải kiểm thử theo phiên lần lượt. Trong lúc board chạy face, luồng A dùng simulator; khi bạn thử phần cứng, có thể tiếp tục backend/host test. Không tự tạo nhánh/worktree/commit/push khi chưa có yêu cầu Git.

Ước lượng sơ bộ 10–15 ngày làm việc có phiên thử board, không phải lịch cam kết/tác vụ đã đặt: ngày 1–2 P0/A0/A1/B0; ngày 3–6 A2 song song B1–B3; ngày 7–10 A3/A4 song song B4; ngày 11–15 A5/B5 và nghiệm thu. Các vướng hosting/quyền cloud, camera hoặc đổi layout có thể làm thay đổi thời gian.

## 10. Cổng nghiệm thu và bước bắt đầu

| Cổng | Bằng chứng cần có |
| --- | --- |
| G1 — giao thức | Simulator qua broker, TLS/ACL, duplicate/expiry/session sai và queue giới hạn đạt |
| G2 — từng chức năng board | MQTT LCD quan sát thật; smoke/camera/matching có UART và thao tác người dùng; không suy từ simulator |
| G3 — cloud | HTTPS login/API, backend MQTT/TLS outbound, DB quyền tối thiểu/backup restore; web và kit khác mạng |
| G4 — tích hợp | Một firmware chạy model/camera/MQTT/LCD, thử 100 lệnh LCD và phiên quan sát đề xuất 2 giờ, ghi rõ kết quả/lỗi |
| G5 — ngoại tuyến và dữ liệu | Reboot/mất Wi-Fi/broker/backend/DB, duplicate event, mất ACK, outbox đầy/file hỏng, thu hồi credential; không replay lệnh cũ |

Đo p50/p95 camera→kết quả và web→ACK, heap nội/PSRAM tối thiểu/khối trống lớn nhất, reconnect/lệnh timeout và sai số nhận diện trong điều kiện ánh sáng/góc/khoảng cách đã ghi. Không cam kết 99,99% hoặc chống giả mạo từ vài phép thử.

**Bước tiếp theo:** D1.1/D1.2 trong kế hoạch 7 ngày: xác minh EMQX Serverless không cần thẻ, pub/sub TLS và worker/outbound/DNS Mắt Bão; sau đó chốt hợp đồng MQTT và chạy simulator ở D2. Interface face service và các mốc nhận diện vẫn thuộc kế hoạch tổng thể sau tuần MQTT/LCD. Không mua VPS hoặc chuyển DB để bắt đầu phần mềm.

Tiến độ phiên 16/11/2026: đã thay kế hoạch và đường dẫn tài liệu, giữ các bằng chứng/cấu hình hiện có; chưa sửa runtime/schema/secrets, tạo tài nguyên cloud, deploy, migration, flash hoặc chạy lại test backend/board. Các mốc A/B/G đều chưa được đánh dấu đạt từ phiên lập kế hoạch này.

Cập nhật cùng ngày: đã lưu kế hoạch 7 ngày vào repository, chọn EMQX Serverless làm đề xuất broker phù hợp ràng buộc free/không thẻ, bổ sung phương án domain với backend local. Đây là cập nhật tài liệu; 14 task vẫn Chưa bắt đầu, chưa thay trạng thái nghiệm thu phần mềm/phần cứng.
