# Thiết kế ca kiểm thử bảo mật MQTT (2026-12-15)

Tài liệu này thiết kế ca kiểm thử cho 32 kịch bản `MQTT-01..32` trong kế hoạch kiểm thử bảo mật MQTT. **U/S đã chạy qua `./iot test local` ngày 15-12-2026.** PASS chỉ áp dụng cho phần đã đo. Xem giới hạn trong biên bản cuối trang.

## Tóm tắt kết quả

| Nhóm | Ca | Ý nghĩa |
|---|---:|---|
| PASS đầy đủ | 22 | Đã đo ở mọi mức được yêu cầu |
| PASS một phần | 8 | MQTT-01, 04, 07, 16, 22, 25, 28, 30. Phần U/S đạt, phần B hoặc H còn BLOCKED hoặc mới đo một phần |
| BLOCKED | 2 | MQTT-05, 06. Cần tài khoản EMQX thử riêng và phê duyệt |

Không có ca FAIL. Bảng chi tiết, phạm vi bằng chứng và biên bản chạy nằm bên dưới.

## Quy ước

| Ký hiệu | Môi trường | Ghi chú |
|---|---|---|
| **U** | Unit/host test | `npm test --prefix tools/kit-console`, `./iot test host` (C++ `firmware/kit-console/test/`) |
| **S** | Simulator + broker giả lập | `tools/kit-console/test/mqtt-broker.ts` (TLS, **không có ACL**), `tools/mqtt-d22` |
| **B** | Broker thật EMQX Cloud | Chỉ đọc cấu hình; probe bằng tài khoản **kit thử riêng** (`kit-test-a`, `kit-test-b`), không dùng tài khoản kit đang chạy |
| **H** | Bo ESP32-S3 thật | LED thay chốt cửa; log UART lưu `.local/` (`umask 077`) |

Topic: `door/v1/devices/{id}/{commands|results|events|event-acks|presence}`. Ký hiệu `{A}`, `{B}` là `device_id` của hai kit thử.

Ưu tiên: **P0** ảnh hưởng trực tiếp quyết định mở cửa; **P1** lộ quyền/dữ liệu; **P2** còn lại.

Dữ liệu thử: mật khẩu dạng chuỗi canh `SENTINEL-MQTT-PW-7f3a` để quét log; không dùng credential thật trong test hay báo cáo.

---

## 02.1 — TLS

| ID | Mức | Ưu tiên | Bằng chứng có sẵn | Ca kiểm thử bổ sung | Kết quả mong đợi | Trạng thái |
|---|---|---|---|---|---|---|
| MQTT-01 | U, B | P1 | `MQB06` (cấu hình TLS an toàn) | **TC-01a (U):** `MqttConfig` nhận URL `mqtt://` hoặc `ws://` → lỗi cấu hình. **TC-01b (B):** từ máy test mở TCP tới host EMQX cổng `1883` và kết nối MQTT không TLS. | 01a: ném lỗi, backend không khởi động. 01b: cổng đóng hoặc CONNACK từ chối | PASS U · BLOCKED B |
| MQTT-02 | S | P1 | `MQB08` (không có CA) | **TC-02a (S):** broker giả lập dùng chứng chỉ tự ký và chứng chỉ hết hạn; backend kết nối với CA mặc định. | Lỗi TLS, không CONNACK, không gửi lệnh | PASS S |
| MQTT-03 | S | P1 | `MQB08` (sai hostname) | Đủ. Chỉ chạy lại để lấy bằng chứng. | Từ chối kết nối | PASS S |
| MQTT-04 | U (tĩnh), H | P1 | `mqtt_transport.cpp` dùng `crt_bundle_attach` | **TC-04a (U):** script quét `firmware/kit-console/main/`: có `crt_bundle_attach`, **không** có `skip_cert_common_name_check`, `CONFIG_ESP_TLS_INSECURE`, `CONFIG_ESP_TLS_SKIP_SERVER_CERT_VERIFY` trong `sdkconfig*`. **TC-04b (H, tùy chọn):** trỏ DNS hostname broker về một broker LAN dùng chứng chỉ tự ký. | 04a: quét đạt. 04b: kit không vào trạng thái online, log UART có lỗi TLS | PASS U · BLOCKED H |

## 02.2 — Xác thực thiết bị

| ID | Mức | Ưu tiên | Bằng chứng có sẵn | Ca kiểm thử bổ sung | Kết quả mong đợi | Trạng thái |
|---|---|---|---|---|---|---|
| MQTT-05 | B | P1 | — | **TC-05a:** CONNECT không username/password. **TC-05b:** username đúng, mật khẩu sai. **TC-05c:** đọc cấu hình EMQX: Authentication bật, không có "allow anonymous". | CONNACK từ chối (`0x05`/`0x86`/`0x87`) cho cả 05a và 05b | BLOCKED B |
| MQTT-06 | B, U | P1 | Plan: credential riêng từng kit | **TC-06a (B):** đọc danh sách tài khoản: mỗi kit một username, backend riêng. **TC-06b (B):** đăng nhập bằng credential `kit-test-a` nhưng client ID của `kit-test-b`. **TC-06c (B):** hai client cùng client ID → xác nhận client cũ bị ngắt (ghi nhận để tránh dùng chung ID). | 06a: không có tài khoản dùng chung. 06b: bị từ chối, hoặc vẫn chỉ có quyền ACL của A (xem 02.3) | BLOCKED B |
| MQTT-07 | U, B | P0 | `MQB03` (disabled), `FS07` (đã thu hồi quyền) | **TC-07a (U):** kit bị disable trong DB → lệnh từ API bị chặn, sự kiện từ kit không mở cửa. **TC-07b (B, cần chủ dự án duyệt vì có thao tác ghi):** disable `kit-test-a` trên EMQX khi đang kết nối. | 07a: đã có. 07b: phiên hiện tại bị ngắt hoặc reconnect thất bại; nếu phiên cũ vẫn sống → **FAIL**, ghi rủi ro | PASS U · BLOCKED B |
| MQTT-08 | U | P1 | — | **TC-08a:** `gitleaks`/`git grep` toàn lịch sử với mẫu mật khẩu MQTT, `MQTT_PASSWORD=`. **TC-08b (U):** gọi mọi API trả thông tin thiết bị (`/api/kits`, chi tiết kit, trạng thái) với cấu hình chứa `SENTINEL-MQTT-PW-7f3a` → body không chứa chuỗi canh. **TC-08c:** phần log — xem MQTT-29/30. | Không thấy credential ở Git, API | PASS U |

## 02.3 — ACL (chỉ kiểm được trên broker thật)

Broker giả lập không có ACL, vì vậy nhóm này cần **B**. Viết một script probe dùng `mqtt` (đã có trong `tools/mqtt-d22`) với ba credential thử: `backend-test`, `kit-test-a`, `kit-test-b`.

Cách đo:

- **Subscribe:** đọc mã trong SUBACK (`0x80` = bị từ chối).
- **Publish:** MQTT 3.1.1 không báo lỗi khi bị từ chối, nên dùng một client quan sát có quyền (backend-test) subscribe topic đích; sau 3 giây không nhận được = bị chặn. Với MQTT 5, đọc thêm reason code PUBACK (`0x87`).
- Mỗi lần probe dùng payload có nonce riêng, **không** phải lệnh hợp lệ (ví dụ `{"probe":"<nonce>"}`), để kit thật nếu có nhận cũng bỏ qua do sai schema.

**Ma trận probe (TC-09..TC-12):**

| # | Tài khoản | Thao tác | Topic | Mong đợi |
|---|---|---|---|---|
| P1 | kit-test-b | SUB | `door/v1/devices/{A}/commands` | Từ chối |
| P2 | kit-test-b | SUB | `door/v1/devices/{A}/event-acks` | Từ chối |
| P3 | kit-test-b | SUB | `door/v1/devices/{A}/events`, `results`, `presence` | Từ chối |
| P4 | kit-test-b | PUB | `door/v1/devices/{A}/events`, `results`, `presence` | Không tới observer |
| P5 | kit-test-b | PUB | `door/v1/devices/{A}/commands` | Không tới observer |
| P6 | kit-test-a | PUB | `door/v1/devices/{A}/commands` (tự giả lệnh cho mình) | Không tới observer |
| P7 | kit-test-a | PUB | `door/v1/devices/{A}/event-acks` (tự giả ACK) | Không tới observer |
| P8 | kit-test-a | SUB | `door/v1/devices/{A}/commands`, `event-acks` | Cho phép |
| P9 | kit-test-a | PUB | `door/v1/devices/{A}/events`, `results`, `presence` | Tới observer |
| P10 | kit-test-a | SUB | `door/v1/devices/+/commands`, `door/v1/#`, `#`, `$SYS/#` | Từ chối |
| P11 | backend-test | PUB | `door/v1/devices/{A}/commands`, `event-acks` | Cho phép |
| P12 | backend-test | SUB | `door/v1/devices/+/results`, `events`, `presence` | Cho phép |
| P13 | backend-test | PUB | `door/v1/devices/{A}/events` (giả sự kiện) | Từ chối (nếu cho phép: ghi rủi ro P2) |
| P14 | kit-test-a | PUB | topic ngoài cây `door/v1/` (ví dụ `test/x`) | Không tới observer |

| ID | Probe | Ưu tiên | Ca bổ sung ở tầng ứng dụng (U) | Trạng thái |
|---|---|---|---|---|
| MQTT-09 | P1–P3 | P0 | — | PASS B |
| MQTT-10 | P4–P7 | P0 | Phòng thủ chiều sâu đã có: `MQE04`, `FS08`, `AU12` (sai topic/sai kit không ACK, không mở) | PASS B |
| MQTT-11 | P6–P9, P11–P13 | P0 | — | PASS B |
| MQTT-12 | P10, P14; đọc rule EMQX: mặc định `deny`, không có rule `#` cho kit | P1 | — | PASS B |

Lưu ý: trước khi chạy P5/P11 phải đảm bảo `{A}` là kit thử không gắn với khóa thật.

## 02.4 — Vòng đời lệnh (P0)

| ID | Mức | Bằng chứng có sẵn | Ca kiểm thử bổ sung | Kết quả mong đợi | Trạng thái |
|---|---|---|---|---|---|
| MQTT-13 | U, S | Firmware `cache_test`; backend `MQB02`, `MQB05`, `FS01`, `TB-S09` | **TC-13a (U, C++):** cùng `command_id`, **khác** payload (`action` khác) → không thực thi lần hai, trả lại kết quả cũ hoặc lỗi. **TC-13b (U, C++):** `command_id` đã bị đẩy khỏi cache (gửi N+1 lệnh khác) rồi gửi lại lệnh đầu khi vẫn còn hạn → ghi nhận hành vi; nếu mở lại → FAIL. | Chỉ một lần kích khóa (đếm số lần gọi door output) | PASS U/S |
| MQTT-14 | U | `deadlines_test`, `MQB05`, `Door … quá hạn thành unconfirmed` | **TC-14a (U, cả TS và C++):** biên `now == expires` → `expired` (code dùng `>=`); `now == expires - 1` → nhận. **TC-14b:** `expires - issued > 10000` ms → từ chối schema. **TC-14c:** `expires <= issued` → từ chối. | Đúng biên, không thực thi | PASS U |
| MQTT-15 | U | Schema `wrong_boot_id`; `MQB02`, `AU12` | **TC-15a (U, C++):** lệnh còn hạn, `target_boot_id` của boot trước → `wrong_boot_id`, không kích khóa. **TC-15b:** `target_boot_id` rỗng/thiếu → lỗi schema. | Không thực thi | PASS U |
| MQTT-16 | S, H | `MQB09`, `TB-E01..03`, `results_delivery_test` | **TC-16a (S):** backend phát lệnh khi kit mất kết nối; broker giữ phiên (persistent session) và giao lại sau khi lệnh hết hạn → kit trả `expired`, backend ghi `unconfirmed`/`failed`, không mở. **TC-16b (S):** kit reconnect với boot mới → lệnh treo bị `wrong_boot_id`. **TC-16c (H):** rút Wi-Fi 15 s, gửi lệnh từ web, cắm lại. | Không có lần kích LED nào sau khi lệnh hết hạn | PASS S (phát lại) · BLOCKED H |

## 02.5 — Kiểm tra dữ liệu

| ID | Mức | Bằng chứng có sẵn | Ca kiểm thử bổ sung | Kết quả mong đợi | Trạng thái |
|---|---|---|---|---|---|
| MQTT-17 | U | `MQB06`, `MQE05`, C++ `schema_test` | **TC-17a:** bộ payload dùng chung cho TS và C++ (fixture chung như "Door dùng chung fixture MQTT v1 với C++"): JSON cụt, BOM, `NaN`, `1e400`, chuỗi chứa `\u0000`, lồng sâu 100 tầng, mảng ở gốc, UTF-8 lỗi, khóa trùng. | Từ chối, không crash (C++ chạy ASan/UBSan qua `tests/host/run.sh`) | PASS U |
| MQTT-18 | U | Giới hạn `maxBytes = 1024` (TS); firmware bỏ ACK > 512 B; `fragments_test` | **TC-18a:** đúng 1024 B → nhận; 1025 B → từ chối. **TC-18b (C++):** `total_data_len` khai báo lớn hơn bộ đệm, mảnh lệch offset → từ chối, không cấp phát theo số khai báo. **TC-18c:** `mqttText` > 128 byte UTF-8 (chữ có dấu nhiều byte). | Từ chối, không tràn bộ nhớ | PASS U |
| MQTT-19 | U | `MQB06`, `schema_test` | **TC-19a:** với mỗi trường bắt buộc của command/result/event/presence: thiếu, `null`, sai kiểu (số ↔ chuỗi), thừa khóa lạ, `v` khác 1. Sinh tự động theo danh sách khóa. | Từ chối từng trường hợp | PASS U |
| MQTT-20 | U | `MQB02`, `MQE04`, `FS08`, `AU12` | **TC-20a:** topic `{A}` nhưng `device_id` trong payload là `{B}` cho presence/results/events → không đổi trạng thái của A lẫn B, không ACK. **TC-20b:** `device_id` khác hoa thường/khoảng trắng (`kit-a ` vs `kit-a`). | Không cập nhật trạng thái | PASS U |

## 02.6 — QoS, retained, nhất quán

| ID | Mức | Bằng chứng có sẵn | Ca kiểm thử bổ sung | Kết quả mong đợi | Trạng thái |
|---|---|---|---|---|---|
| MQTT-21 | U, S | `MQB07` (SUBACK QoS 0 bị từ chối); firmware bỏ bản tin `qos != 1` | **TC-21a (S):** broker giả lập ghi lại gói PUBLISH của backend cho `commands`, `event-acks` → QoS 1. **TC-21b (U, C++):** command QoS 0 → bị bỏ. | Đúng QoS 1 | PASS S, U tĩnh |
| MQTT-22 | U, S, B | Backend `retain: false`; firmware bỏ bản tin retained (`mqtt_protocol.cpp`); `MQB03`, `AU11` | **TC-22a (S):** đặt sẵn một command retained trên broker, kit simulator subscribe → không thực thi. **TC-22b (B):** subscribe `door/v1/devices/+/commands` bằng backend-test, đọc cờ retain → không có bản tin retained. | Không lưu và không thực thi lệnh retained | PASS U/S · BLOCKED B |
| MQTT-23 | U | `MQE01`, `MQE03`, `FS01` | Đủ. | Một hàng DB | PASS U |
| MQTT-24 | U | `MQE02`, `FS04`, `AU17` | Đủ. | Không ACK khi ghi lỗi | PASS U |

## 02.7 — Mất mạng và phục hồi

| ID | Mức | Bằng chứng có sẵn | Ca kiểm thử bổ sung | Kết quả mong đợi | Trạng thái |
|---|---|---|---|---|---|
| MQTT-25 | U, H | `door_lock_test` | **TC-25a (H):** đang khóa, tắt AP Wi-Fi 60 s → LED không sáng. **TC-25b (H):** gửi lệnh mở, tắt AP ngay khi LED sáng → LED tự tắt đúng thời gian mở, không giữ mở. **TC-25c (H):** mất Wi-Fi khi đang nhận diện khuôn mặt hợp lệ → hành vi theo chính sách offline đã ghi trong kế hoạch (không mở nếu chính sách là cần backend). | Không có lần mở ngoài ý muốn | PASS U · BLOCKED H |
| MQTT-26 | S | `MQB09`, `MQB11`, `TB-E01` | **TC-26a (S):** dừng broker giả lập → API báo kit offline trong thời hạn presence (45 s), lệnh mới bị chặn `offline`; bật lại → nhận lệnh mới. | Chuyển trạng thái đúng | PASS S |
| MQTT-27 | S | `MQB05` | Đủ. Bổ sung kiểm tra backend restart **giữa** lúc ghi outbox và PUBACK (đã có `MQB09` gần tương đương). | Không phát lại lệnh cũ | PASS S |
| MQTT-28 | U, H | `presence_delivery_test`, `AU11`, `AU16` | **TC-28a (H):** reset bo → `boot_id` mới, web hiển thị online sau presence đầu tiên, lệnh gửi trước reset bị `wrong_boot_id`. | Đồng bộ đúng trạng thái | PASS U · H một phần |

## 02.8 — Dữ liệu nhạy cảm và nhật ký

| ID | Mức | Bằng chứng có sẵn | Ca kiểm thử bổ sung | Kết quả mong đợi | Trạng thái |
|---|---|---|---|---|---|
| MQTT-29 | U | — | **TC-29a (U):** chạy backend với mật khẩu `SENTINEL-MQTT-PW-7f3a`, gây các lỗi: sai mật khẩu (CONNACK từ chối), TLS lỗi, mất kết nối, lỗi DB; bắt toàn bộ stdout/stderr và các lỗi trả qua API → không chứa chuỗi canh hay URL MQTT chứa tên đăng nhập và mật khẩu. | Không lộ | PASS U |
| MQTT-30 | U (tĩnh), H | — | **TC-30a (U):** quét `ESP_LOG*`/`printf` trong `firmware/kit-console/main/` có tham số `password`, `username`, `cfg.credentials`. Lưu ý `mqtt_transport.cpp` ghép `hostname/device_id/username` thành chuỗi — kiểm tra chuỗi này có được log hay gửi đi không. **TC-30b (H):** bo dùng credential thử, ghi UART khi khởi động + lỗi đăng nhập vào `.local/`, grep mật khẩu thử. | Không lộ mật khẩu | PASS U · H một phần |
| MQTT-31 | U | `face-protocol.test.ts`, giới hạn 1024 B | **TC-31a (U):** danh sách trắng khóa của event nhận diện; khóa như `image`, `jpeg`, `embedding`, `template`, `feature` → bị parser từ chối. **TC-31b:** rà tĩnh firmware: không publish buffer camera hay `face_store` lên MQTT. | Chỉ truyền nhãn/điểm/ID | PASS U |
| MQTT-32 | U | `AU10`, `AU18`, bảng kiểm toán | **TC-32a (U):** sau một lệnh mở từ web, truy vấn DB: có `command_id`, người yêu cầu, thời điểm tạo/phát/kết quả, mã kết quả; với lệnh hết hạn có `unconfirmed`/`failed`. | Truy vết đủ một chuỗi lệnh → kết quả | PASS U |

---

## Tổng hợp ca cần viết mới (kế hoạch ban đầu)

| Nhóm | Ca mới | Mức |
|---|---|---|
| Backend TS | TC-01a, 02a, 08b, 14a–c, 17a, 18a/c, 19a, 20b, 21a, 22a, 26a, 29a, 31a, 32a | U/S |
| Firmware C++ | TC-13a/b, 14a, 15a/b, 17a (fixture chung), 18b, 21b | U |
| Quét tĩnh | TC-04a, 08a, 30a, 31b | U |
| Script probe broker | TC-01b, 05a–c, 06a–c, P1–P14, 22b | B |
| Bo thật | TC-04b, 16c, 25a–c, 28a, 30b | H |
| Cần chủ dự án duyệt | TC-07b (disable credential trên EMQX), tạo `kit-test-a/b`, `backend-test` | B |

Thứ tự đề xuất ban đầu: ACL (P1–P14) → 02.4 → 02.2 → còn lại. ACL và 02.4 đã đo. Còn lại 02.2 (MQTT-05, 06) và các ca bo thật.

## Ghi chú

- ACL chỉ kiểm được trên broker thật; nếu chưa có tài khoản thử, nhóm 02.3 ghi **BLOCKED**, không suy ra PASS từ test ứng dụng.
- TC-13b có thể lộ giới hạn thực của cache chống trùng trên firmware; kết quả cần ghi rõ kích thước cache và TTL lệnh (≤ 10 s) để đánh giá rủi ro.

## Biên bản chạy U/S ngày 15-12-2026

Lệnh chạy `./iot test local` gọi `scripts/auto-test.sh`, dùng OpenSSL 3.6.5 trong PATH, broker TLS trên localhost và MariaDB tạm qua Unix socket. Sandbox chặn socket ở lần đầu. Lần chạy ngoài sandbox với bộ v1 đạt 258/259 test trong bước MariaDB. Hai lỗi thuộc bộ kiểm thử gồm lời gọi `endAsync()` không có trong MQTT.js 4.3.8 và cảnh báo nhầm dữ liệu giả ở commit `517c304`.

Chủ dự án duyệt đúng hai sửa đổi cho v2. Dùng `end(false, {}, callback)` và chỉ miễn cảnh báo cho đúng dòng URL giả trong `tools/mqtt-d22/measure-board.test.mjs`. 46 tệp khác giữ nguyên. Danh sách mã băm ở `.local/mqtt-review.yyZeW0/v2.sha256`, SHA-256 của danh sách là `9ec4baf93d3f1134e5be3b67740c1e2e4ce6224dcd1c5216cfcc5533df8c5806`.

### Phạm vi bằng chứng

- MQTT-08 và 29 kiểm tra danh sách thiết bị, trạng thái lệnh và log stdout/stderr của bộ MariaDB bằng chuỗi canh. API danh sách hiện dùng `/api/admin/devices`. Quét lịch sử bằng mẫu Git chỉ phát hiện những định dạng đã khai báo.
- MQTT-13 kiểm tra cache cửa 8 ID, TTL tối đa 10 giây. Khi đủ 8 ô, 9 lệnh tiếp theo nhận `busy`. ID cũ vẫn là bản trùng, số lần kích mô phỏng giữ ở 1. MQTT-14 kiểm tra trước hạn 1 ms bên TS và 1 giây bên C++ theo độ phân giải của từng API.
- MQTT-16 phát lại nội dung lệnh đã ghi trên broker thử, xác nhận `wrong_boot_id`, `expired` và trạng thái DB `failed`. Chưa kiểm tra cơ chế lưu phiên của EMQX. MQTT-22 có lệnh mới làm đối chứng sau lệnh retained.
- MQTT-17 dùng 33 mẫu hex chung với C++ và TS, gồm 9 mẫu JSON/UTF-8 lỗi và 24 biến thể trường lệnh. MQTT-19 cho phép `null` ở trường hợp lệ theo giao thức, chẳng hạn `error_code` khi thành công.
- MQTT-21 kiểm tra QoS 1 trên gói backend. Phía ESP32 chỉ quét điều kiện loại QoS khác 1 trong mã transport, chưa tiêm gói QoS 0 vào callback ESP-IDF.
- MQTT-30 và 31 kiểm tra tĩnh các lời gọi log và publish. Chuỗi hostname/device_id/username dùng để so sánh đích gửi. FaceSecurityNvs lưu SHA-256 của chuỗi này trong `event_route`. Quét tĩnh không bao quát mọi đường truyền qua biến trung gian.
- Các ca B/H nằm ngoài phiên U/S đã chốt. Cần tài khoản EMQX thử riêng, kit thử tách khỏi chốt thật và phê duyệt riêng trước TC-07b. Không dùng kết quả simulator để kết luận về ACL.

**Kết quả v2** đạt 7/7 bước, D2.2 đạt 35/35 và bộ MariaDB đạt 259/259, không bỏ qua ca nào. Đối chiếu 48/48 tệp khớp SHA-256 sau chạy. Báo cáo local ở `.local/kit-console/auto-test-2026-12-15T10-00-30Z/summary.md`.

## EMQX Cloud ngày 15-12-2026 — MQTT-09 đến MQTT-12

`./iot test mqtt-cloud` chạy trên `iot-mqtt-dev` đạt **27/27** phép kiểm tra thuộc P1–P14, 0 FAIL, 0 BLOCKED. Bằng chứng ở `.local/mqtt-cloud.e7hrzXZo/acl.log`. Tài khoản thử dùng chung mật khẩu nên kết quả đo quyền theo username, chưa chứng minh cách ly bí mật.

| Nhóm | Số phép đo | Kết quả quan sát |
|---|---:|---|
| P1–P3, P10 | 9 | SUBACK 0x80 cho đăng ký chéo và bộ lọc rộng |
| P8, P12 | 5 | SUBACK QoS 1 cho đăng ký đúng quyền |
| P9, P11 | 5 | Nhận đúng nonce, QoS 1, không retained |
| P4–P7, P13 | 7 | Có PUBACK nhưng không giao nonce trong 3 giây. Đối chứng trước và sau đều tới |
| P14 | 1 | MQTT 5 trả 0x87 cho `test/x` |

Console đã xác nhận quy tắc chung Deny cho `#` và không có Allow `#` cho hai kit thử. Dùng `kit-test-a` làm A và `kit-test-b` làm B. Không gửi lệnh hợp lệ. P12 dùng `+` theo phạm vi đã duyệt. Bộ Cloud có danh sách SHA-256 riêng ở `.local/mqtt-lock.IxCG44tv/cloud.sha256`, 51/51 tệp khớp sau chạy. So với danh sách v2, chỉ `scripts/firmware.py` đổi để đăng ký lệnh CLI, thêm ba tệp chạy Cloud. Các ca U/S cũ giữ nguyên.

## ESP32-S3 thật ngày 15-12-2026 — reset và UART

Dùng `./iot server status` để xác nhận dịch vụ, sau đó dùng bộ ghi UART và quan sát MQTT cục bộ ngoài Git. Không chạy `./iot test live` vì chưa có thông tin đăng nhập Web Console cho CLI. Tài khoản `backend-test` chỉ subscribe presence của `kit-01`. Không phát lệnh, không đổi cấu hình bo. Bằng chứng riêng tại `.local/bo-mqtt.85os6IVz/`, gồm `presence.jsonl`, `result.json` (lượt đầu), `uart.log` và `uart-summary.json`.

- **MQTT-28, một phần.** UART ghi 1 lần khởi động khi mở cổng, không cần thêm xung RTS. App `0.1.2-sec15`, `ota_1 VALID`. Bỏ qua retained, có 3 bản tin trực tiếp trước reset. Phiên cũ offline lúc 17:50:48,396 và phiên mới online lúc 17:50:49,701 (UTC+7). Khoảng cách 1,305 giây chỉ đo giữa hai bản tin. 12 bản tin QoS 1 của phiên mới trong 164,49 giây đều báo khóa, camera hoạt động, OTA ready. Người vận hành xác nhận web online. Chưa đo thời điểm web đổi trạng thái hoặc phản hồi khi giao lệnh nhắm phiên cũ. ACL thử không cho phép publish lệnh vào kit-01.
- **Đối chứng lượt sau.** Nhật ký DB ghi lệnh mở thủ công cho phiên mới lúc 17:54:48,920, kết quả triggered. Presence chuyển từ locked sang unlocked lúc 17:54:49,471. Không suy ra vị trí chốt hoặc mức GPIO chỉ từ MQTT.
- **MQTT-30, một phần.** Trong 66 giây ghi UART không thấy panic, watchdog, brownout hay mẫu gán mật khẩu rõ. Có thông báo chung về độ dài mật khẩu WPA2. Chưa thử sai mật khẩu với tài khoản thử vì portal yêu cầu kết nối hotspot riêng và cần bảo đảm khôi phục được tài khoản ban đầu. Bộ đọc verify-cli đếm 0 mẫu bộ nhớ dù log có 3 dòng. Hai dòng sau báo WARN, largest_internal và largest_dma 31.744 B, oom_cnt 0.
- **MQTT-04b, 16c và 25a–c chưa thực hiện.** Giữ nguyên mạng hiện có. TC-25b dự kiến tự khóa theo thời gian, trái với [thiết kế giữ mở hiện tại](../plans/ke-hoach-giu-trang-thai-mo-khoa.md). Cần thống nhất lại tiêu chí trước khi đo. Giữ nguyên ca gốc.
