# Kế hoạch 7 ngày: MQTT cloud, ESP32-S3 và LCD

Ngày lập và lưu vào dự án: 16/11/2026. Phạm vi: tuần đầu của [kế hoạch MQTT, cloud và nhận diện](ke-hoach-mqtt-cloud-va-nhan-dien.md). Mục tiêu tổng thể về nhận diện, quyền truy cập, PIN và điều khiển khóa vẫn giữ nguyên; tuần này tập trung nền MQTT/LCD.

> Mục tiêu tuần: ESP32-S3 kết nối broker cloud miễn phí, nhận lệnh từ Web Console và hiển thị LCD; gửi kết quả/sự kiện qua broker về backend và web. Đây là nền kết nối cho đồ án kiểm soát cửa bằng nhận diện khuôn mặt cục bộ + PIN.


**Trạng thái:** Kế hoạch đề xuất, chưa triển khai/nghiệm thu. Người thực hiện: Vũ Quang Thắng. Lịch đề xuất: 2026-11-17 đến 2026-11-23 (giờ Việt Nam). Dự trù 3–4 giờ/ngày, khoảng 26 giờ; có thể dời cả tuần.

**Việc đầu tiên:** xác nhận tạo được EMQX Serverless không nhập thẻ, Spend Limit = 0; thử MQTTX hai chiều. Kiểm tra khả năng Node.js worker/outbound của Mắt Bão trong cùng ngày.

## Kết quả bắt buộc cuối tuần

- [ ] Web → API → broker → ESP32 → LCD thật hiển thị “Xin chào Thắng”.
- [ ] ESP32 → broker → backend → MariaDB → web hiện kết quả đúng command_id và sự kiện thử do board phát.
- [x] Truy cập web/API cùng origin bằng `https://iot.vuquangthang.xyz`, domain đã có tại Mắt Bão; broker dùng hostname chính thức EMQX.
- [x] Thử từ điện thoại 4G/5G khi kit dùng Wi-Fi khác; không yêu cầu cùng LAN.
- [ ] Có video quan sát LCD, log đã che bí mật, báo cáo 100 lệnh/2 giờ và các lỗi reconnect, lệnh trùng, quá hạn.
- [ ] Không nhập thẻ, không dùng Azure IoT, không mua dịch vụ mới; không mở khóa thật trong tuần này.

## Lộ trình 7 ngày

Bảng này là bản tóm tắt. Cập nhật trạng thái và bằng chứng tại từng task trong phần chi tiết bên dưới.

| Ngày đề xuất | Trọng tâm | Đầu ra phải có |
| --- | --- | --- |
| 17/11 — Ngày 1 | Broker và lựa chọn hosting | EMQX free hoạt động; MQTTX pub/sub; bằng chứng hạn mức; quyết định cách dùng domain |
| 18/11 — Ngày 2 | Hợp đồng MQTT và simulator | Topic/JSON/ACL; mô phỏng hai chiều; từ chối sai quyền/trùng/quá hạn |
| 19/11 — Ngày 3 | MQTT trên ESP32 và LCD | Firmware build; board kết nối TLS; nhận chữ và trả kết quả; UART + LCD thật |
| 20/11 — Ngày 4 | Backend MQTT và MariaDB | API → broker; results/events → DB; trạng thái lệnh và chống ghi trùng |
| 21/11 — Ngày 5 | Web Console hai chiều | UI gửi LCD, hiển thị kết quả/sự kiện/trạng thái; đăng nhập |
| 22/11 — Ngày 6 | Domain và demo khác mạng | HTTPS cùng origin cho web/API; kiểm tra từ 4G/5G; hướng dẫn chạy |
| 23/11 — Ngày 7 | Kiểm thử và bàn giao | 100 lệnh, soak 2 giờ, video, báo cáo và backlog nhận diện/PIN/quyền |

## Kiến trúc tuần này

`Browser ⇄ HTTPS / REST (polling 1–2 s) ⇄ Backend Fastify ⇄ MQTT/TLS ⇄ EMQX Serverless ⇄ MQTT/TLS ⇄ ESP32-S3 + LCD`

Backend ghi MariaDB. Broker chuyển thông điệp cho backend; backend đưa dữ liệu lên web. Broker không tự gọi giao diện trình duyệt. Browser không chứa credential MQTT.

**Broker đề xuất:** EMQX Serverless, đăng ký trực tiếp tại EMQX, Spend Limit = 0; 1 triệu session-minutes + 1 GB/tháng. Không chọn marketplace AWS/Azure. Hai client backend + kit online cả 7 ngày dùng 2 × 7 × 24 × 60 = 20.160 session-minutes; chưa tính MQTTX/simulator. Kiểm tra traffic thực tế; không gửi ảnh mặt qua MQTT.

**Domain:** dùng `iot.vuquangthang.xyz` cho cả web và `/api`. Domain mua ở Mắt Bão không bắt buộc backend đặt ở Mắt Bão. Ưu tiên hosting hiện có nếu Node worker, MQTT outbound, DB và HTTPS đạt. Nếu không đạt, tuần này chạy backend/MariaDB trên Mac và chọn một trong hai mức:
1. Demo Internet với Cloudflare named Tunnel + domain nếu quyền quản lý DNS/Cloudflare Free đáp ứng; sao chép đủ DNS website/email trước mọi thay đổi nameserver. Không tự thay DNS trong phiên lập kế hoạch.
2. Nếu chưa thể dùng tunnel/domain công khai: dùng DNS nội bộ hoặc hosts + reverse proxy/TLS cho subdomain trên máy thử. Mức này chỉ đạt demo local; tiêu chí domain công khai/4G còn **bị chặn**, không báo hoàn tất tuần.

Không trỏ DNS A vào IP private rồi coi là truy cập Internet. Không dùng URL Quick Tunnel ngẫu nhiên thay cho domain bắt buộc. Dùng hostname EMQX cấp để bảo toàn TLS/SNI; không CNAME broker sang domain Mắt Bão.

## Giữ đúng hướng đồ án

Tuần này hoàn thành nền truyền thông và trạng thái tin cậy. Sau đó tích hợp camera → phát hiện/embedding/matching cục bộ → kiểm tra quyền → PIN dự phòng → điều khiển khóa có kiểm thử. Nhận diện thành công chưa đồng nghĩa được mở cửa; chưa có chống giả mạo. Không đưa ảnh/embedding/PIN/token thật vào tài liệu hoặc Git.

Hiện trạng đối chiếu repository 2026-11-16: Kit Console có Wi-Fi/portal/NVS, LCD tiếng Việt, React/Vite/Fastify và MariaDB, nhưng dùng WebSocket LAN. MQTT và nhận diện tích hợp chưa có. Face-smoke có bằng chứng build, chưa chứng minh runtime trên board. Mục tiêu khóa/PIN là mốc sau.

## Cách sử dụng

Mở công việc của ngày → đọc phụ thuộc → làm checklist → đính kèm bằng chứng đã che bí mật → chỉ đổi sang Hoàn tất khi đạt tiêu chí. Nếu chưa đạt, ghi rõ phần mềm/simulator/board thật và lý do bị chặn. Đặc tả đề xuất và ma trận nghiệm thu nằm cuối tài liệu. Đây là nguồn theo dõi tuần 1 trong repository; không phụ thuộc Notion. Dùng các trạng thái Chưa bắt đầu / Đang làm / Bị chặn / Hoàn tất và ghi bằng chứng cạnh từng task.

## Nguồn và giới hạn

Nguồn nội bộ đã đọc: `README.md`, `docs/plans/ke-hoach-mqtt-cloud-va-nhan-dien.md` (kế hoạch chính), `docs/plans/ke-hoach-ket-noi-server-rieng.md` (lịch sử/pinout), README backend/firmware Kit Console. Phiên chuyển đổi này chỉ thêm/cập nhật tài liệu, giữ nguyên các thay đổi chưa commit đã có; không thay mã nguồn, database hoặc firmware.

Nguồn dịch vụ kiểm tra ngày 2026-11-16:
- [EMQX Serverless: miễn phí và không cần thẻ](https://www.emqx.com/en/cloud/serverless-mqtt)
- [Spend Limit = 0, hết quota thì dừng](https://docs.emqx.com/en/cloud/latest/deployments/spend_limit.html)
- [TLS/SNI, cổng 8883/8084 và không hỗ trợ CNAME broker](https://docs.emqx.com/en/cloud/latest/deployments/port_guide_serverless.html)
- [ACL Serverless và deny-all fallback](https://docs.emqx.com/en/cloud/latest/deployments/default_authz.html)
- [Cloudflare Tunnel với domain](https://developers.cloudflare.com/tunnel/get-started/)
- [Domain vẫn ở nhà đăng ký cũ khi dùng DNS Cloudflare](https://developers.cloudflare.com/dns/faq/)
- [HiveMQ Serverless ngừng dịch vụ 31/12/2026, không tạo cluster mới](https://docs.hivemq.com/hivemq-cloud/serverless-end-of-life.html): loại khỏi phương án tuần này.

Các dịch vụ, hosting, DNS và phần cứng chưa được cấu hình trong phiên lập kế hoạch. Hạn mức thực tế và quyền tài khoản phải xác nhận ở Ngày 1.

## Chi tiết công việc 7 ngày

Lịch đề xuất 17–23/11/2026, giờ Việt Nam. Trạng thái ban đầu: Chưa bắt đầu. Người thực hiện: Vũ Quang Thắng. Tổng 26 giờ. Chưa có task triển khai nào được thực hiện trong phiên lập kế hoạch này.

### 2026-11-17 — Chốt broker miễn phí và đường triển khai domain

Thời lượng: 3.5 giờ. Phụ thuộc: Không có.

#### D1.1 — Tạo EMQX Serverless và thử hai client

- Trạng thái: Đã xác minh pub/sub TLS 10/10. Chưa đối chiếu ảnh quota/Spend Limit.
- Dự trù: 1.5 giờ
- Thực hiện: Đăng ký trực tiếp EMQX; tạo deployment gần Việt Nam trong vùng miễn phí khả dụng; Spend Limit = 0, không thêm phương thức thanh toán. Tạo credential riêng backend/kit, client ID riêng. MQTTX kiểm tra publish/subscribe hai chiều qua TLS 8883. Lưu hostname/CA và bí mật ngoài Git/Notion.
- Đầu ra và tiêu chí hoàn tất: Hai client kết nối TLS, trao đổi được 10 thông điệp mỗi chiều. Có ảnh quota/Spend Limit đã che thông tin nhạy cảm. Nếu luồng đăng ký thực tế buộc nhập thẻ: dừng, đánh dấu chặn, dùng Mosquitto local để làm phần mềm; chưa đạt broker cloud.
- Bằng chứng: [Lịch sử MQTTX ngày 19/11/2026](../tests/mqttx-d1-1-2026-11-19.md).

#### D1.2 — Kiểm tra Mắt Bão và chốt cách dùng domain

- Trạng thái ngày 25/11/2026: **Hoàn tất — Chốt Phương án B (Mac local + Cloudflare Named Tunnel).** Cloud Hosting Mắt Bão (`s88d124`, `103.138.88.124`) có Node.js/SSL/MariaDB nhưng firewall outbound chặn cổng `8883` (`Connection refused`, `errno=111`). Đã sao lưu toàn bộ bản ghi DNS gốc trước khi chuyển Nameserver sang Cloudflare Free.
- Dự trù: 2 giờ
- Thực hiện: Kiểm tra quyền DNS subdomain iot.vuquangthang.xyz, SSL, Node App có tạo được không, một worker MQTT liên tục, outbound 8883 (hoặc WSS 8084 nếu cả hai client hỗ trợ), DB/grants và restart/idle. Thử backend tối thiểu kết nối broker 30 phút. Nếu không đạt, chọn backend/MariaDB local + Cloudflare named Tunnel với domain; xác minh tài khoản miễn phí/quyền DNS trước khi chọn. Không thay domain gốc/email tùy tiện.
- Đầu ra và tiêu chí hoàn tất: Có bảng đạt/chưa đạt từng điều kiện và quyết định A: hosting hoặc B: local + tunnel. Ghi rõ ai cần thao tác panel. Nếu cả A/B bị chặn, chuẩn bị local với hostname nội bộ và để tiêu chí truy cập public ở trạng thái chặn; không mua VPS.
- Bằng chứng: [Báo cáo D1.2, D6.1 và D6.2 ngày 25/11/2026](../tests/mqtt-d6-domain-4g-2026-11-25.md#1-quyết-định-phương-án-hosting-và-domain-d12).

### 2026-11-18 — Chốt giao thức, ACL và simulator

Thời lượng: 3.5 giờ. Phụ thuộc: D1.1.

#### D2.1 — Viết hợp đồng MQTT v1 và phân quyền

- Trạng thái: Đã chốt đặc tả ngày 19/11/2026.
- Đầu ra: [Giao thức MQTT v1 cho Kit Console](../reference/kit-console-mqtt-protocol.md) quy định topic, ACL, schema lệnh và kết quả cho `display.set`, cùng giới hạn 128 byte UTF-8.
- Bước tiếp theo: D2.2 dùng đặc tả để chạy simulator và kiểm tra ACL trên EMQX.

#### D2.2 — Chạy simulator và kiểm tra ACL thực tế

- Trạng thái ngày 19/11/2026. **D2.2 đạt.** Logic Kit local đạt 31/31. Trên `iot-mqtt-dev`, simulator chạy MQTT 3.1.1 qua TLS, đạt 10/10 vòng và toàn bộ suite. Các ca ACL, lệnh không hợp lệ, LWT và kết nối lại đều đạt.
- Dự trù: 2 giờ
- Thực hiện: Tạo adapter/simulator trên máy, phát lệnh và ACK có `command_id`. Áp dụng [ACL 8 rule trên EMQX Serverless](../reference/kit-console-mqtt-protocol.md#acl-8-rule-trên-emqx-serverless-d22). Thử sai mật khẩu, subscribe/publish khác Kit, subscribe wildcard, gửi `commands` bằng tài khoản Kit, JSON lỗi, trùng ID, quá hạn và sai `boot_id`.
- Đầu ra và tiêu chí hoàn tất: 10 vòng trao đổi hai chiều đạt; mọi thử sai quyền bị từ chối; simulator không thực thi lệnh quá hạn/trùng/sai phiên. Có transcript đã che credential. Không dùng broker public cho dữ liệu đồ án.
- Bằng chứng: [Báo cáo D2.2 và rule theo tài khoản hiện có](../tests/mqtt-d2-2-2026-11-19.md) và [transcript đã che bí mật](../tests/mqtt-d2-2-transcript-2026-11-19.md).
- Bước tiếp theo là D3.1, triển khai MQTT và luồng lệnh hiển thị trong firmware ESP32-S3.

### 2026-11-19 — ESP32-S3 nhận MQTT và hiển thị LCD thật

Thời lượng: 4 giờ. Phụ thuộc: D2.1, D2.2.

#### D3.1 — Bổ sung MQTT/TLS vào firmware hiện có

- Trạng thái: Chưa bắt đầu
- Dự trù: 2.5 giờ
- Thực hiện: Dùng ESP-IDF 5.4.3 và Wi-Fi/portal/NVS/LCD sẵn có; thêm esp-mqtt, CA/hostname/SNI, SNTP trước lệnh có deadline. Cấu hình credential riêng ngoài source; không dùng token WS làm password broker. Callback chỉ kiểm tra/enqueue, main task sở hữu LCD. Kiểm tra payload nhiều phần của MQTT, queue có giới hạn. Chọn MQTT thay WS cho phiên thử, không nhận lệnh qua hai transport cùng lúc.
- Đầu ra và tiêu chí hoàn tất: Core/portal test và build/verify firmware đạt. TLS sai CA/hostname bị từ chối. Pinout LCD BL38/MOSI20/CLK19/DC47/RST21/CS45 và loa DOUT39/BCLK40/LRCK41 giữ nguyên; không khởi tạo thêm camera/loa.
- Bằng chứng: Chưa có. Điền đường dẫn báo cáo/video/log sau khi thực hiện.

#### D3.2 — Nạp app và thử MQTTX → LCD → results

- Trạng thái ngày 20/11/2026: **Đã nạp app và đạt `lcd-001` trên màn hình thật.** `verify_flash` tại `0x20000` và SHA-256 vùng bảo vệ đạt. Lượt UART đối chứng 45 giây không ghi nhận boot lặp hay panic. Portal báo `LAN_READY`, `MQTT_ONLINE` và `clock_synced: true`. MQTTX nhận heartbeat của Kit và `flushed` cho `lcd-001`. Người dùng xác nhận LCD đã hiển thị. Chưa xác định nguyên nhân sáu lượt `POWERON` trong phép thử đầu.
- Dự trù: 1.5 giờ
- Thực hiện: Trước nạp: đối chiếu bo/partition/backup và security state, chỉ nạp app vào offset đã kiểm chứng của bo; không ghi layout face-smoke, không erase NVS. Gửi 20 lệnh tiếng Việt, quan sát LCD; board phát results sau render/flush thành công. Tắt Wi-Fi rồi khôi phục, ghi thời gian reconnect.
- Đầu ra và tiêu chí hoàn tất: Video/ảnh LCD thật + UART + 20 command_id khớp. Sau reconnect không hiện lại chữ quá hạn. Đồng hồ chưa sync thì từ chối lệnh deadline. Build thành công hoặc ACK flushed đơn lẻ không thay cho quan sát panel.
- Bằng chứng: [Báo cáo D3.2 ngày 20/11/2026](../tests/mqtt-d3-2-2026-11-20.md). MQTTX nhận đủ 20/20 kết quả `flushed`. LCD được xác nhận trực tiếp 1/20. Đã nhận `failed / expired` trên kết nối hiện tại. Còn đối chiếu trực quan 19 nội dung, reconnect Wi-Fi, `expired` sau reconnect và `clock_unsynced`.

### 2026-11-20 — Backend MQTT và lưu kết quả MariaDB

Thời lượng: 4 giờ. Phụ thuộc: D2.2; nghiệm thu board dùng D3.2.

#### D4.1 — Thêm MQTT adapter và trạng thái lệnh

- Trạng thái ngày 23/11/2026: **Đã triển khai và kiểm chứng local** với broker TLS giả lập, simulator D2.2 và MariaDB tạm; chưa nghiệm thu EMQX/bo thật.
- Dự trù: 2.5 giờ
- Thực hiện: Fastify nhận API có auth/ownership, kiểm tra kit online mới/boot_id rồi tạo lệnh + outbox trong transaction, dispatcher publish theo deadline. Subscribe results/presence; match topic, kit, command_id, boot_id và payload. Dùng command_id duy nhất; deadline LCD đề xuất 10 s, không replay sau restart. Chạy một worker trước.
- Đầu ra và tiêu chí hoàn tất: API → broker → simulator/board → DB cập nhật pending/sent/flushed/failed/timed_out theo ánh xạ schema đã chốt. PUBACK không làm lệnh thành công. Restart dispatcher không gửi lại lệnh hết hạn. Migration chỉ chạy DB thử riêng sau kiểm tra và backup.
- Bằng chứng: [Báo cáo D4.1 và giới hạn nghiệm thu](../tests/mqtt-d4-1-2026-11-23.md). Ánh xạ API `flushed`/`timed_out` sang DB `acknowledged`/`expired`; migration 002 thêm outbox, giữ nguyên 001. Giữ quản trị loopback và claim hiện có; ownership nhiều người dùng thuộc D5.2.

#### D4.2 — Nhận sự kiện do board phát và kiểm tra lỗi DB

- Trạng thái ngày 24/11/2026: **Đạt trên phần mềm và đã xác minh sự kiện thật trên bo ESP32-S3 + EMQX.** Đã bổ sung ACL `events`/`event-acks` trên EMQX, nạp app-only `0.2.0`, phát sự kiện `device.test` từ portal trên bo vào bảng `device_events` (`door_mqtt_local`) và hiển thị trên Web Console.
- Dự trù: 1.5 giờ
- Thực hiện: Board phát device.test thủ công qua thao tác thử được chọn không xung đột nút BOOT/portal, hoặc UART test command; backend dedup event_id, commit DB rồi event-acks. Không giả là face recognized/access granted. Nếu schema access_events không hợp, thêm bảng/kiểu sự kiện riêng qua migration thử. Queue event hữu hạn, ghi chính sách retry/outbox.
- Đầu ra và tiêu chí hoàn tất: Một sự kiện thật từ board hiện trong DB; gửi trùng 3 lần chỉ lưu một bản. DB lỗi không ACK lưu thành công; commit xong mất ACK rồi retry vẫn không ghi trùng. Nêu rõ outbox RAM chỉ retry trong phiên; bảo toàn qua mất nguồn là mốc sau nếu chưa làm.
- Bằng chứng: [Báo cáo D4.2](../tests/mqtt-d4-2-2026-11-23.md) (local/host) và [Báo cáo nghiệm thu bo thật 24/11/2026](../tests/mqtt-d5-hardware-2026-11-24.md) (`event_id: e6247c06cb18d1955b52beafa6368abe-1`, `{"source":"portal","seq":1}`).

### 2026-11-21 — Web Console gửi lệnh và nhận kết quả

Thời lượng: 3.5 giờ. Phụ thuộc: D4.1, D4.2.

#### D5.1 — Làm luồng gửi chữ và trạng thái trên web

- Trạng thái ngày 24/11/2026: **Đã thông tuyến trên bo thật (2/2 lệnh hiển thị LCD thật + 1 sự kiện `device.test`).** Còn chạy đủ loạt 20 lệnh kèm video nghiệm thu.
- Dự trù: 2 giờ
- Thực hiện: Dùng React/Vite hiện có; form chọn kit đã claim, nhập tối đa 128 byte UTF-8; hiển thị command_id, pending/sent/flushed/failed/timed_out. Poll API 1–2 s, chặn gửi khi offline/presence cũ. Nút thử phát từ board đi qua broker/backend và xuất hiện ở event feed, không browser subscribe MQTT trực tiếp.
- Đầu ra và tiêu chí hoàn tất: 20 lệnh từ web hiển thị LCD; kết quả và sự kiện cập nhật trên web. UI phân biệt đang gửi và đã hiển thị. Không có credential broker trong bundle, localStorage hoặc response API.
- Bằng chứng: [Báo cáo nghiệm thu D5 & bo thật 24/11/2026](../tests/mqtt-d5-hardware-2026-11-24.md); build TS/Vite sạch, bộ test MariaDB tạm đạt 59/59.

#### D5.2 — Hoàn thiện auth và kiểm thử web local

- Trạng thái ngày 24/11/2026: **Đạt kiểm thử tự động và đăng nhập/điều khiển thực tế trên trình duyệt local.** Còn video local Web → LCD → Web để khép trọn gói.
- Dự trù: 1.5 giờ
- Thực hiện: Chuẩn bị login/session/expiry/logout, hash password, cookie Secure/HttpOnly khi HTTPS, SameSite + CSRF/origin/rate limit; ownership kit. Không public chế độ admin loopback, không rewrite Host để vượt guard. Chạy TypeScript/Vite, core/portal và MariaDB test tạm phù hợp thay đổi.
- Đầu ra và tiêu chí hoàn tất: Đăng nhập hợp lệ mới gửi lệnh; chưa đăng nhập/sai ownership bị chặn; logout vô hiệu phiên. Có video local Web → LCD → Web, báo cáo test và danh sách lỗi còn mở.
- Bằng chứng: [Báo cáo nghiệm thu D5 & bo thật 24/11/2026](../tests/mqtt-d5-hardware-2026-11-24.md) và [ghi chú sau Phần 4](ke-hoach-ket-noi-server-rieng.md#sửa-hồi-quy-sau-kiểm-thử-phần-4).

### 2026-11-22 — Đưa web/API lên domain và thử khác mạng

Thời lượng: 3.5 giờ. Phụ thuộc: D1.2, D5.1, D5.2.

#### D6.1 — Cấu hình HTTPS cùng origin theo phương án đã chọn

- Trạng thái ngày 25/11/2026: **Hoàn tất theo Phương án B.** `https://iot.vuquangthang.xyz` tải Web Console (`HTTP/2 200`), `/api/auth/me` trả `401` + `no-store`, chặn sai `Origin` (`403 ORIGIN_INVALID`), chạy qua Cloudflare Named Tunnel `kit-console-iot` (`cloudflared` CLI Free không nhập thẻ) tới Backend `127.0.0.1:8080` (`KIT_TRUST_PROXY=1`) và MariaDB Unix socket `--skip-networking`. Máy Mac và `cloudflared` phải đang bật khi demo (không phải backend cloud 24/7).
- Dự trù: 2 giờ
- Thực hiện: A: deploy frontend + /api + worker một instance trên Mắt Bão nếu đã qua kiểm tra; DB quyền tối thiểu. B: backend/MariaDB local + named Tunnel, public hostname iot.vuquangthang.xyz trỏ service local; kiểm tra Free không yêu cầu thẻ. Domain vẫn đăng ký Mắt Bão; nếu đổi nameserver, chép đầy đủ DNS và kiểm tra website/MX trước/sau. Có kế hoạch quay lại. Nếu chưa thể công khai domain thì chỉ chạy thử local và ghi bị chặn.
- Đầu ra và tiêu chí hoàn tất: https://iot.vuquangthang.xyz tải console, /api dùng cùng origin và HTTPS hợp lệ. Không public MariaDB/phpMyAdmin/portal/debug. Nếu local: ghi rõ Mac/tunnel phải bật; không gọi là backend cloud 24/7.
- Bằng chứng: [Báo cáo D1.2, D6.1 và D6.2 ngày 25/11/2026](../tests/mqtt-d6-domain-4g-2026-11-25.md#3-kiểm-tra-https-cùng-origin-và-bảo-mật-d61).

#### D6.2 — Nghiệm thu điều khiển qua Internet

- Trạng thái ngày 25/11/2026: **Đạt nghiệm thu 10/10 lệnh 4G/5G + 1 sự kiện `device.test` + kiểm tra restart/reconnect.** Điện thoại 4G/5G (tắt Wi-Fi) gửi 10/10 lệnh tiếng Việt qua `https://iot.vuquangthang.xyz` tới bo ESP32-S3 (`kit-01`) trên Wi-Fi khác đều đạt `acknowledged`/`flushed` (~1,1–1,2 s); sự kiện `device.test` (`d5ff742b2f5192e0de1b7ddcd39bd80d-1`) hiện trên Event Feed; đã kiểm tra restart cả backend và tunnel không replay lệnh cũ. Đã ghi sơ đồ mạng và runbook khởi động/dừng/rollback. Lưu video đối chứng điện thoại 4G/5G + LCD ngoài Git để gắn cùng gói bàn giao D7.2.
- Dự trù: 1.5 giờ
- Thực hiện: Điện thoại tắt Wi-Fi dùng 4G/5G truy cập domain, kit ở Wi-Fi khác; backend nhận sự kiện MQTT và UI cập nhật. Kiểm tra worker restart/tunnel restart và reconnect. Lệnh LCD không retain, từ chối hết hạn/sai phiên. Ghi runbook khởi động/dừng/rollback và cấu hình mẫu không chứa bí mật.
- Đầu ra và tiêu chí hoàn tất: 10 lệnh khác mạng hiển thị LCD, đúng ACK và event feed; có video cùng màn hình điện thoại/LCD, timestamp và sơ đồ mạng. Nếu chỉ localhost/hosts thành công, không đánh dấu tiêu chí Internet/domain đạt.
- Bằng chứng: [Báo cáo D1.2, D6.1 và D6.2 ngày 25/11/2026](../tests/mqtt-d6-domain-4g-2026-11-25.md#4-nghiệm-thu-điều-khiển-khác-mạng-4g5g-d62).

### 2026-11-23 — Đo ổn định, nghiệm thu tuần và nối sang nhận diện

Thời lượng: 4 giờ. Phụ thuộc: D3.2, D4.2, D6.2; nếu bị chặn thì báo nghiệm thu một phần.

#### D7.1 — Chạy 100 lệnh, soak 2 giờ và ca lỗi

- Trạng thái: Chưa bắt đầu
- Dự trù: 3 giờ
- Thực hiện: Chạy 100 lệnh LCD trong phiên 2 giờ, tần suất thấp, không kèm lệnh mở khóa; quan sát panel đầu/giữa/cuối và video các lần đổi chữ. Đo web submit→ACK p50/p95, timeout, reconnect, heap nội/PSRAM tối thiểu. Thử Wi-Fi ngắt 30 s, broker mất kết nối, backend/DB restart, duplicate, expiry, ACK muộn/sai boot, JSON quá cỡ, credential sai/thu hồi.
- Đầu ra và tiêu chí hoàn tất: Có bảng 100 command_id và số flushed/failed/timeout, không mất lệnh im lặng; mục tiêu đường mạng bình thường 100/100 hoàn tất trong deadline 10 s, p95 ≤5 s là ngưỡng thử đề xuất. Soak không reboot/watchdog; bộ nhớ không có xu hướng giảm liên tục. Lỗi kiểm thử phải được hiển thị đúng, không phát lại lệnh cũ. Báo số thực đo, không tự ghi PASS.
- Bằng chứng: Chưa có. Điền đường dẫn báo cáo/video/log sau khi thực hiện.

#### D7.2 — Bàn giao báo cáo và backlog đồ án

- Trạng thái: Chưa bắt đầu
- Dự trù: 1 giờ
- Thực hiện: Tổng hợp hướng dẫn chạy bằng domain, cấu hình mẫu, video 3–5 phút, test matrix và rủi ro. Đánh dấu từng tiêu chí bắt buộc đạt/chưa đạt với link bằng chứng. Cập nhật tiến độ kế hoạch MQTT chính và ghi nối ở kế hoạch server cũ, giữ lịch sử. Lập bước tiếp theo camera/face-smoke runtime, enroll/xóa mẫu/matching, template_id→user_id, quyền/PIN và khóa.
- Đầu ra và tiêu chí hoàn tất: Có báo cáo tuần 1 và backlog ưu tiên. Không ghi nhận diện, chống giả mạo, PIN hoặc khóa thật là đã có. Không commit/push khi chưa có yêu cầu. Nếu domain/broker/board còn chặn, nêu người phụ trách và bước gỡ cụ thể.
- Bằng chứng: Chưa có. Điền đường dẫn báo cáo/video/log sau khi thực hiện.

## Đặc tả tuần 1 và nghiệm thu

Đặc tả D2.1 cho `display.set` được chốt tại [Giao thức MQTT v1](../reference/kit-console-mqtt-protocol.md). Phần dưới lưu đề xuất cho các mốc tiếp theo. Giữ giao thức WS cũ làm căn cứ khôi phục, không bật hai transport nhận lệnh cùng lúc.

### Topic và quyền tối thiểu

Prefix: door/v1/devices/{device_id}. MQTT 3.1.1; phiên kit clean session; commands không retained. Backend dùng một worker, reconnect có backoff. Không lưu password/token trong tài liệu này.

| Suffix | Kit | Backend | QoS | Retain |
| --- | --- | --- | --- | --- |
| commands | Subscribe | Publish | 1 | Không |
| results | Publish | Subscribe | 1 | Không |
| events | Publish | Subscribe | 1 | Không |
| event-acks | Subscribe | Publish | 1 | Không |
| presence | Publish | Subscribe | 1 | Có |
| telemetry | Publish | Subscribe | 0 | Không |

ACL ràng buộc username được xác thực với đúng device_id; client ID tự khai báo không thay cho danh tính xác thực. Kit không truy cập topic kit khác hoặc publish commands. EMQX Serverless mặc định không nên coi là deny-all: đặt allow cụ thể theo username trước, All Users deny # làm fallback; thử lại bằng client sai quyền. Browser không có credential MQTT.

### Lệnh và kết quả

Ví dụ giả; phải thay issued_at/expires_at/target_boot_id theo phiên thật, không gửi nguyên ví dụ cũ:

```json
{
  "v": 1,
  "command_id": "lcd-demo-001",
  "device_id": "kit-demo",
  "type": "display.set",
  "target_boot_id": "boot-demo-001",
  "issued_at": "2026-11-19T09:00:00Z",
  "expires_at": "2026-11-19T09:00:10Z",
  "payload": {"text": "Xin chào Thắng"}
}
```

Áp dụng [giới hạn dữ liệu và thời hạn của MQTT v1](../reference/kit-console-mqtt-protocol.md). Payload lệnh tối đa 1.024 byte trước parse, text tối đa 128 byte sau giải mã. TTL tối đa 30 giây, dung sai giờ phát 2 giây, hạn thực thi giữ nguyên. D2.2 kiểm tra các giá trị biên và D3 kiểm tra ghép chunk, bộ đệm trên ESP32-S3.

Kit kiểm tra đúng topic/device_id, boot_id, giờ đã sync, deadline, command_id/payload hash trước khi enqueue. Cùng ID/cùng nội dung: trả kết quả đã biết, không thực thi lần hai. Cùng ID/khác nội dung: từ chối. Cache dedup tuần này có thể nằm RAM; reboot thay boot_id để lệnh phiên cũ bị từ chối. Cần thiết kế lưu bền khi mở rộng enrollment/quyền/khóa.

Result có v, device_id, command_id, boot_id, status, error_code và timestamp. Backend match đủ trường và trạng thái. PUBACK chỉ là broker nhận packet. Chỉ khi board báo flushed hợp lệ mới hiển thị đã hiển thị; nghiệm thu panel vẫn cần quan sát. Lệnh timeout không chuyển thành thành công bằng ACK muộn.

Presence và LWT theo [đặc tả MQTT v1](../reference/kit-console-mqtt-protocol.md). D2 gửi heartbeat online mỗi 15 s, chuyển sang stale sau 45 s không nhận heartbeat trực tiếp. LWT offline retained có timestamp null. Retained online khi Backend kết nối lại chỉ dùng để hiển thị trạng thái lần cuối. Khi triển khai telemetry, có thể chuyển heartbeat sang QoS 0 và tắt retain. Kit từ chối lệnh có hạn khi đồng hồ chưa đáng tin.

Sự kiện device.test: v, event_id, device_id, boot_id, type, timestamp, payload. Đây là sự kiện thử, không phải nhận diện hay cấp quyền. Backend commit DB trước event-acks; event_id unique. Retry hữu hạn và dedup. Ghi rõ queue nằm RAM hay NVS và giới hạn; RAM chưa bảo đảm sự kiện qua mất nguồn.

### Trạng thái và lưu trữ

pending → sent → flushed hoặc failed/timed_out; tên lưu DB phải được ánh xạ sau khi đọc constraints hiện có. Tạo lệnh/outbox trong transaction. Không sửa bảng dữ liệu thật tại chỗ hoặc xóa dữ liệu cũ. Chạy migration/test trong DB tạm riêng, đọc kiểm tra DROP/TRUNCATE/DELETE/đổi kiểu trước thực hiện. Giữ MariaDB.

Kit đã claim mới được điều khiển. Claim backend và credential broker là hai lớp riêng; thu hồi kit phải chặn cả backend và broker, không chỉ thu token WS. Không đưa config database/admin phát triển ra Internet.

### Ma trận nghiệm thu

| Ca | Cách thực hiện | Kết quả mong đợi | Bằng chứng |
| --- | --- | --- | --- |
| Hai chiều cloud | MQTTX/backend ⇄ kit | Đúng topic và correlation | MQTT transcript + UART |
| LCD thật | Web gửi chữ tiếng Việt | Panel đúng chữ, web hiện kết quả | Video panel và web |
| Sự kiện từ kit | Phát device.test trên board | DB và feed có đúng một event | UART + hàng DB đã che dữ liệu |
| Sai password/CA/hostname | Client thử riêng | Kết nối bị từ chối | Log đã che secret |
| ACL kit khác/giả commands | Credential kit thử sai topic | Pub/sub bị chặn | Transcript thử quyền |
| Duplicate | Gửi lại ID/payload | Không thực thi/ghi DB hai lần | ID và count DB |
| ID trùng khác nội dung | Giữ ID đổi text | Từ chối rõ lỗi | Log/result |
| Expiry/sai boot/giờ chưa sync | Gửi payload lỗi có chủ đích | Không hiển thị lệnh đó | UART + panel |
| Mất Wi-Fi/broker | Ngắt 30 s rồi phục hồi | Reconnect, không replay lệnh cũ | Timeline |
| Backend/DB mất kết nối | Dừng dịch vụ thử riêng | UI lỗi đúng; DB chưa commit không event-ack | Log + DB |
| Mất event-ack | Commit rồi ngăn ACK, retry | Chỉ một bản ghi | DB count |
| Thu hồi credential | Thu hồi credential thử | Reconnect và gửi lệnh không còn được phép | Log + UI |
| JSON/quá cỡ/queue đầy | Gửi thử có giới hạn | Không crash; lỗi có mã; queue hữu hạn | UART, heap |
| Khác LAN + domain | Điện thoại 4G/5G, kit Wi-Fi | HTTPS domain → LCD → web | Video và sơ đồ mạng |
| 100 lệnh/2 giờ | Kit thật, tải thấp | Báo đủ kết quả, không watchdog/leak rõ | CSV đo + heap + video |

Đề xuất mục tiêu điều kiện mạng bình thường: 100/100 lệnh hoàn tất trong deadline 10 s; p95 web→ACK ≤5 s. Phép đo không thay cho xác nhận panel mọi lệnh; ghi rõ phạm vi quan sát và không suy độ tin cậy khóa/nhận diện từ lệnh LCD. Nếu không đạt, báo số thực tế và nguyên nhân.

### Đi tiếp tới mục tiêu cao nhất

1. Chạy face-smoke runtime trên bo, xác nhận model/heap/latency trước tích hợp.
2. Camera → detection/alignment → embedding/matching cục bộ; không gửi ảnh/mẫu lên cloud.
3. Enroll/xóa mẫu có xác nhận, mapping template_id→user_id ổn định sau xóa/reboot; kho mẫu không tự format khi lỗi.
4. Quyền truy cập có version/ACK và chính sách ngoại tuyến/thu hồi.
5. PIN dự phòng với rate limit/khóa tạm; thử mất mạng/mất nguồn.
6. Khóa thật sau khi xác định mạch công suất, trạng thái điện và kiểm thử quyền; nhận diện không tự là quyền mở cửa.

Đây là backlog sau tuần MQTT/LCD, không cam kết hoàn thành cùng tuần.

## Nhật ký tiến độ

- **16/11/2026 — Lập và lưu kế hoạch:** chuyển kế hoạch đã chuẩn bị cho Notion thành tài liệu Markdown trong dự án; 7 ngày, 14 task, 26 giờ. Notion chưa tạo được nội dung do hết block miễn phí; tài liệu này là nơi theo dõi chính cho tuần 1. Toàn bộ task triển khai đang Chưa bắt đầu; chưa tạo broker, đổi DNS, deploy, migration, nạp firmware hoặc kiểm thử board trong phiên này.
- **25/11/2026 — Hoàn tất D1.2, D6.1 và D6.2:** kiểm tra Cloud Hosting Mắt Bão (`s88d124`) xác nhận outbound `8883` bị chặn (`errno=111`), chốt Phương án B (Mac local + Cloudflare Named Tunnel `kit-console-iot`, không nhập thẻ). Đã cấu hình `https://iot.vuquangthang.xyz` cùng origin (`KIT_TRUST_PROXY=1`), nghiệm thu 10/10 lệnh tiếng Việt từ điện thoại 4G/5G sang bo ESP32-S3 trên Wi-Fi khác (~1,1–1,2 s), 1 sự kiện `device.test` về Event Feed, kiểm tra restart backend + tunnel reconnect không replay lệnh cũ và lập runbook tại [mqtt-d6-domain-4g-2026-11-25.md](../tests/mqtt-d6-domain-4g-2026-11-25.md).
- **27/11/2026 — Công cụ kiểm thử tự động và nghiệm thu OTA `0.2.1` + live smoke:** thêm `scripts/auto-test.sh` & `tools/kit-console/src/verify-cli.ts`, đạt 62/62 test MariaDB tạm ở chế độ `local`; nghiệm thu OTA qua Wi-Fi thật lên `0.2.1` trên `kit-01` và chạy `live` đạt 17/17 ca (gồm `"Xin chào Thắng"`, bảo mật/CSRF/Origin, duplicate, `409 ID_CONFLICT`, 5/5 lệnh với `p95=1.926 ms`). Chi tiết tại [ota-and-live-verify-2026-11-27.md](../tests/ota-and-live-verify-2026-11-27.md).
- **Bước tiếp theo:** chạy đủ **D7.1 (`--mode d7-full`: 100 lệnh / soak 2 giờ + UART + ca lỗi vật lý/dịch vụ)**, quay/tổng hợp video bàn giao D7.2 (và thử rollback OTA thật nếu cần), sau đó chuyển sang Luồng B (camera, nhận diện khuôn mặt cục bộ, quyền, PIN và khóa).
