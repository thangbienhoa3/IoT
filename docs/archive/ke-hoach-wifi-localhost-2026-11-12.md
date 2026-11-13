# Kế hoạch Wi-Fi, localhost và LCD — 12/11/2026

> Phương án lịch sử: cấu hình UART trong kế hoạch này đã được thay bằng portal/WebSocket ở [kế hoạch server riêng](../plans/ke-hoach-ket-noi-server-rieng.md). Giữ làm căn cứ nghiên cứu, không dùng làm runbook hiện hành.

Trạng thái: đã nghiên cứu nguồn và lập kế hoạch; chưa sao lưu bo, chưa tạo web, chưa nạp firmware, chưa kiểm thử gói tin/LCD trong công việc này. Thời lượng dưới đây là ước lượng công việc, không phải lịch đã đặt.

## Mục tiêu hôm nay

1. Lưu toàn bộ flash đang có trên đúng ESP32-S3, kiểm tra tính toàn vẹn trước lần ghi đầu tiên.
2. Tạo web React chạy localhost: chọn thiết bị, quét/chọn Wi-Fi, nhập mật khẩu, xem trạng thái mạng.
3. Gửi nội dung từ web qua Wi-Fi đến ESP32, nhận xác nhận và kiểm chứng nội dung thực sự xuất hiện trên LCD.

Mốc hoàn thành chỉ đạt khi có bằng chứng trên thiết bị thật. Build thành công, dữ liệu mô phỏng và ACK nhận gói đơn thuần chưa đủ.

## Đã xác minh từ bộ kit

Đọc source ZIP Xiaozhi 2.2.4 đã tải từ trang nhà bán, có SHA-256 trong [manifest](../benchmarks/vendor-kit-files.json). Source chưa được chứng minh tạo đúng binary hiện đang chạy trên bo.

| Điểm tham khảo | Bằng chứng và giới hạn |
| --- | --- |
| Bộ quản lý Wi-Fi | `main/idf_component.yml` khai báo `78/esp-wifi-connect: ~3.1.1`; không có lockfile đi kèm để chốt chính xác phiên bản đã resolve lúc build. |
| Khởi động | `main/boards/common/wifi_board.cc`: có SSID thì StartStation; không có thì vào cấu hình. Timeout ban đầu 60 giây sẽ chuyển sang cấu hình. |
| Chế độ hotspot | Khi bật `CONFIG_USE_HOTSPOT_WIFI_PROVISIONING`, gọi StartConfigAp, LCD hiển thị tên AP và URL web. Có nhánh BLUFI và cấu hình âm thanh theo build option; chưa xác nhận option của binary thật. |
| Portal | README component 3.1.1 mô tả AP + web `http://192.168.4.1`, captive portal, nhiều SSID; cấu hình lưu flash namespace `wifi`, khóa `ssid[1..9]` và `password[1..9]`. Chưa tải/đọc implementation HTTP của component để xác minh từng endpoint hoặc bảo vệ phiên. |
| Xác thực cloud | `main/ota.cc` xử lý activation và cấu hình MQTT/WebSocket; WebSocket dùng Authorization và Device-Id/Client-Id, MQTT dùng tài khoản cấu hình. Đây là xác thực dịch vụ ứng dụng, không phải điều kiện kỹ thuật để ESP32 truy cập Internet. MAC/UUID riêng lẻ không phải bí mật xác thực. |
| LCD | `compact_wifi_board_s3cam.cc` dùng SPI3, mặc định nhánh ST7789 nếu không chọn driver khác. Pin từ config: BL38, MOSI20, CLK19, DC47, RST21, CS45. Kích thước/offset/hướng phải xác minh trên bo. |

Không chép toàn bộ firmware Xiaozhi: ứng dụng có âm thanh, cloud, OTA và camera upload ngoài phạm vi hôm nay. Chỉ học state machine Wi-Fi và cách khởi tạo LCD phù hợp kit. Nhánh cấu hình âm thanh có lệnh log SSID/password trong source; không đưa hành vi đó vào firmware mới.

Nguồn trực tuyến đã đối chiếu:

- [Component 78/esp-wifi-connect 3.1.1](https://components.espressif.com/components/78/esp-wifi-connect/versions/3.1.1/readme).
- [ESP32-S3 hỗ trợ Wi-Fi 2,4 GHz](https://www.espressif.com/products/socs/esp32-s3).
- [Sự kiện Wi-Fi/IP của ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/v5.3.5/esp32s3/api-guides/wifi.html): nhận IP mới là điều kiện bắt đầu socket, chưa chứng minh Internet hoạt động. Tên API cần đối chiếu SDK 5.4.3 cục bộ khi triển khai.
- [Provisioning chính thức](https://developer.espressif.com/blog/2026/05/simple-provisioning/): phân biệt SoftAP/BLE và bảo vệ protocomm; bài mới dùng network_provisioning, trong SDK 5.4.3 cục bộ đã có wifi_provisioning, không mặc định thay SDK.
- [HTTP server Espressif](https://docs.espressif.com/projects/esp-idf/en/v5.0/esp32s3/api-reference/protocols/esp_http_server.html).
- [Đọc flash bằng esptool](https://docs.espressif.com/projects/esptool/en/latest/esp32s3/esptool/basic-commands.html).
- [GPIO19/20 là USB D−/D+](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/schematic-checklist.html).

## Các module cần có

ESP32-S3 đã tích hợp Wi-Fi 2,4 GHz, không cần thêm module Wi-Fi ngoài cho bài này. Cần router/AP 2,4 GHz và đường USB–UART phù hợp để sao lưu/cấu hình.

| Lớp | Thành phần đề xuất | Vai trò |
| --- | --- | --- |
| Firmware nền | ESP-IDF 5.4.3, FreeRTOS, esp_event, esp_netif/lwIP | Task, sự kiện, TCP/IP, DHCP/DNS. Tận dụng SDK đang build được. |
| Wi-Fi | esp_wifi + state machine của đồ án | Scan, STA, WPA2/WPA3 theo cấu hình SDK, lý do lỗi và reconnect có backoff. |
| Lưu cấu hình | nvs_flash | SSID/password và phiên bản cấu hình; không erase NVS cũ khi init lỗi. NVS thường không tự có mã hóa bí mật. |
| Cấu hình lần đầu | UART driver + parser JSON có giới hạn | Nhận lệnh scan/set Wi-Fi trước khi thiết bị có mạng. |
| Giao tiếp LAN | esp_http_server, cJSON, mbedTLS HMAC | Status, echo và lệnh hiển thị có xác thực phiên. |
| Kiểm tra Internet | esp_http_client/esp-tls, CA bundle; đồng bộ giờ khi cần TLS | Phép thử từ chính ESP32 đến endpoint kiểm soát được, kiểm tra kết quả mong đợi và chứng chỉ. |
| Hiển thị | esp_lcd, SPI/GPIO, LVGL + esp_lvgl_port nếu dùng label/font | Task UI nhận message qua queue; hiển thị text, Wi-Fi/IP, request ID. Chốt phiên bản tương thích IDF 5.4.3 trước build. |
| Web | HTML/CSS, React JavaScript, Vite | Giao diện localhost; phụ thuộc được ghim bằng lockfile khi triển khai. |
| Bridge localhost | Node.js, Express, serialport, ws; kiểm tra schema | Độc quyền cổng serial, chuyển tiếp HTTP LAN, đẩy tiến độ về UI qua WebSocket. |
| MQTT sau này | esp-mqtt + broker/backend | Tích hợp với kiến trúc cửa sau khi đường truyền cơ bản đã đạt. |

Web chỉ chạy trên laptop; ESP32 chạy firmware C/C++, không chạy React/Node. Wi-Fi scan phải do ESP32 thực hiện, web nhận danh sách qua bridge; trình duyệt không tự cung cấp danh sách AP từ card Wi-Fi laptop.

## Tách rõ kết nối và xác thực

1. **Wi-Fi:** SSID + mật khẩu/WPA xác thực với AP. Demo dùng router riêng WPA2-Personal 2,4 GHz; mạng 5 GHz-only không phù hợp. Mạng trường dùng Enterprise/captive portal cần quy trình khác, không coi nhập mật khẩu Wi-Fi là đủ.
2. **Mạng IP:** association → DHCP có IP/gateway/DNS → có thể giao tiếp LAN. Địa chỉ IP không chứng minh Internet thông.
3. **Internet:** ESP32 tự thử DNS và HTTPS đến endpoint chỉ định, kiểm tra chứng chỉ/status/nội dung mong đợi. UI hiển thị kết quả riêng: chưa thử, đạt, lỗi DNS/TLS/timeout/response. Một endpoint lỗi không chứng minh mọi dịch vụ Internet đều lỗi; thời gian kiểm tra phải hiện rõ.
4. **Ứng dụng:** web/bridge được quyền gửi lệnh đến thiết bị qua phiên ghép nối; cloud/MQTT có thông tin xác thực riêng nếu bổ sung. Không cần activation Xiaozhi cho firmware của đồ án.

Trạng thái UI/LCD cần phân biệt: chưa cấu hình, đang quét, đang xác thực Wi-Fi, chờ DHCP, đã có LAN, kết quả kiểm tra Internet, bridge mất kết nối. Sai mật khẩu, không thấy AP và timeout phải có lỗi riêng.

## Kiến trúc chọn cho hôm nay

```text
Browser React tại localhost
           ↕ HTTP / WebSocket cùng origin
Node bridge trên laptop
   ├── USB–UART ↔ ESP32: hello, scan, nhập Wi-Fi, lấy IP/ghép nối
   └── HTTP qua LAN ↔ ESP32: status, echo, lệnh LCD, ACK
                                      ↓ queue
                                 Task UI → LCD
```

Hai chặng được ghi rõ trong UI và log: cấu hình qua UART; kiểm thử hiển thị cuối phải qua LAN. Dừng chuyển tiếp lệnh hiển thị qua UART khi kiểm thử LAN để tránh báo đạt nhầm đường truyền.

- Bridge chỉ listen loopback; kiểm tra Host/Origin, phiên UI và chỉ cho phép các lệnh/đích thiết bị đã ghép nối, không làm proxy tùy ý.
- ESP32 cần firmware mới hỗ trợ hợp đồng này. Trang React đơn thuần không làm firmware nhà bán hiểu JSON của đồ án.
- `localhost` trên laptop không phải địa chỉ laptop nhìn từ ESP32. Với thiết kế ESP32 là HTTP server, bridge gọi IP của ESP32; nếu đổi chiều kết nối thì phải dùng IP LAN laptop.
- Browser gọi bridge cùng origin; bridge gọi ESP32 để giảm vướng CORS/chính sách truy cập mạng nội bộ. Không mở CORS `*` trên thiết bị như một cách thay thế xác thực.
- Không cần Internet để trao đổi web–ESP32 trên cùng LAN. Router/AP có client isolation sẽ làm phép thử này thất bại dù cả hai thiết bị đều truy cập Internet được.
- Chọn USB–UART/TTL theo đường dây đã xác minh; không mặc định native USB vì GPIO19/20 đang dành cho LCD kit. Dùng mức logic phù hợp và GND chung; không đoán pin UART từ các chân LCD.

### Bảo vệ thông tin và lệnh

Mật khẩu Wi-Fi chỉ đi qua localhost và UART trong bước cấu hình; không ghi log, URL, localStorage, file cấu hình web hoặc repository. Firmware thử cấu hình mới trong RAM trước, chỉ lưu cấu hình đã kết nối thành công; giữ cấu hình tốt trước đó để phục hồi. Không yêu cầu Internet phải thông mới được lưu Wi-Fi vì LAN vẫn là chức năng hợp lệ.

Sau khi người dùng mở cửa sổ ghép nối vật lý, UART cấp khóa phiên ngẫu nhiên dùng trong RAM cho bridge và ESP32. Lệnh LAN và phản hồi được HMAC-SHA256 trên method/path/body cùng boot/session ID, sequence và request ID; từ chối chữ ký sai, phiên cũ và replay. Quy định chính xác byte ký trong hợp đồng trước khi viết hai đầu; không tự ký lại JSON theo thứ tự khóa khác nhau. Retry cùng request ID nhận kết quả đã lưu trong cache giới hạn thay vì thực thi lại. Sau reboot phải tạo phiên mới.

HMAC xác thực/toàn vẹn, không mã hóa nội dung HTTP; bản demo dùng text không nhạy cảm trên LAN thử nghiệm. Khi đưa dữ liệu nhạy cảm/lệnh quản trị thật qua mạng cần thiết kế TLS và quyền chi tiết. Không truyền mật khẩu Wi-Fi qua endpoint LAN của bản demo.

SoftAP/captive portal như hãng là nhánh tiếp theo cho cấu hình không cần dây: ESP32 mở AP có mật khẩu ngẫu nhiên hiển thị trên LCD, laptop chuyển mạng rồi truy cập portal. Có thể dùng wifi_provisioning/protocomm Security 1 với PoP hoặc Security 2 và client tương thích. Một form React POST JSON tùy ý không tự tương thích giao thức protocomm/protobuf. Không nhầm captive portal của ESP32 dùng để cấu hình với trang đăng nhập Internet của khách sạn/trường. Nhánh SoftAP chưa nằm trong tiêu chí tối thiểu hôm nay.

## Công việc và tiêu chí hoàn thành

### W1 — Sao lưu toàn bộ firmware/dữ liệu hiện có (45–75 phút)

- Xác định đúng bo/cổng USB–UART; đọc lại chip, dung lượng flash và trạng thái Secure Boot/Flash Encryption/download mode. Thông tin lần trước là 16 MiB flash, 8 MiB PSRAM, chưa bật Secure Boot/Flash Encryption; phải đối chiếu trạng thái hiện tại.
- Đưa bo vào download mode, giữ app không chạy giữa hai lần dump để tránh NVS/OTA thay đổi. Đọc toàn flash từ offset 0, không chỉ app đang boot. Nếu vẫn là 16 MiB, mỗi bản dump phải đủ **16.777.216 byte**.
- Môi trường hiện có esptool **4.13.0**, cú pháp `read_flash`, khác tài liệu v5 dùng `read-flash`. Dùng executable Python cục bộ và xem help trước khi chạy; kế hoạch không tự mở cổng hoặc chạy dump.
- Đọc hai lần sang hai file mới, so SHA-256 và toàn bộ byte; không ghi đè file backup cũ. Đọc partition table từ chính dump, kiểm tra bootloader/app header, bảng phân vùng và OTA selection. Không giả định bảng phân vùng nhà bán vẫn là bảng đang ở trên bo.
- Backup cần bao gồm bootloader, partition table, NVS, otadata, cả hai OTA slot, phy_init, assets/filesystem và phần đuôi flash. File nhà bán 9.604.767 byte không thay thế được dump toàn flash.
- Lưu bản chính trong thư mục backup cục bộ được bảo vệ ngoài Git, quyền file chỉ chủ sở hữu, thêm bản sao độc lập ngoài repository. Nội dung có thể chứa mật khẩu/token; chỉ đưa metadata đã lọc vào báo cáo.
- Ghi manifest: thời gian, chip/flash size, phiên bản công cụ, SHA-256, offset đọc, partition summary, security flags và hướng khôi phục cùng bo. Dump flash không chứa eFuse/khóa bị read-protect; không hứa clone đầy đủ định danh chip hoặc khôi phục eFuse. Nếu bảo vệ chặn đọc hoặc dump mã hóa không thể xác minh khả năng khôi phục, chưa qua cổng an toàn để ghi firmware mới.

**Đạt:** hai dump đủ dung lượng trùng nhau, có bản sao độc lập, phân tích được nội dung cần thiết và kế hoạch khôi phục. Chưa gọi đây là đã thử restore vì chưa ghi trả bo. Không erase, write flash hoặc đổi eFuse trong W1.

### W2 — Firmware thử Wi-Fi + LCD (90–150 phút)

- Tạo project độc lập `firmware/wifi-lcd-demo/`, dùng IDF 5.4.3 đang có; không sửa smoke harness mặt và không tích hợp camera/âm thanh/khóa trong mốc này.
- Chốt panel thực tế, độ phân giải, offset, hướng, màu và font từ kit. Build màn hình kiểm tra trước: nền màu, chữ, số đếm; sau đó tích hợp state machine Wi-Fi/UART/HTTP.
- Định nghĩa hợp đồng trước khi viết: protocol version, request ID, framing UART, tối đa payload, timeout, lỗi, phiên/chữ ký, ACK và retry. Đề xuất ban đầu giới hạn frame UART 4 KiB, danh sách scan phân trang, text LCD tối đa 128 byte UTF-8, chỉ chấp nhận schema xác định.
- Lệnh UART: hello, wifi.scan, wifi.configure, wifi.status, session.pair. Thiết bị không echo trường password. Tách log và frame giao thức bằng định dạng rõ; parser chịu được gói bị chia nhỏ/gộp nhiều frame.
- LAN: `GET /api/v1/status`, `POST /api/v1/echo`, `POST /api/v1/display`, phản hồi có request ID. Thao tác UI đi qua queue, không vẽ LCD trực tiếp từ callback mạng.
- Chốt cách nạp sau khi W1 đọc được bảng phân vùng/bootloader thật: ưu tiên giữ bố cục hiện có nếu app/SDK tương thích; nếu cần thay bootloader hoặc partition table phải ghi rõ vùng bị thay và đường khôi phục trước khi thực hiện. Không dùng lệnh full erase theo thói quen.

**Đạt:** build thành công, kiểm tra artifact phù hợp chip/phân vùng, LCD hiện đúng trên bo và firmware báo trạng thái qua UART. Nạp chỉ bắt đầu sau W1 đạt.

### W3 — Web localhost và bridge (90–120 phút; có thể chuẩn bị trước khi nạp)

- Tạo `tools/device-console/` gồm frontend React JavaScript và Node bridge, có lệnh chạy phát triển/localhost rõ ràng, lockfile và README. Sản phẩm chạy được với tài nguyên cục bộ, không phụ thuộc CDN khi laptop chuyển mạng.
- Giao diện tiếng Việt: chọn cổng/thiết bị, quét mạng, RSSI/bảo mật, SSID ẩn nhập tay, nhập mật khẩu có nút hiện/ẩn, nút kết nối, trạng thái từng lớp, ô gửi text LCD, lịch sử gửi/nhận đã lọc bí mật.
- Mọi danh sách scan/trạng thái phải có nguồn thật từ ESP32; nếu có mock phục vụ phát triển thì gắn nhãn rõ và không dùng làm bằng chứng phần cứng.
- Nút gửi hiển thị trạng thái riêng: đang gửi → thiết bị đã nhận → đã cập nhật UI, hoặc timeout/lỗi. Bridge giữ khóa phiên trong RAM, giới hạn đích LAN được phép và không trả khóa về frontend.

**Đạt:** trang mở được trên localhost, thao tác quét/cấu hình lấy dữ liệu thật; sai mật khẩu có lỗi, không chỉ toast thành công khi request HTTP hoàn tất.

### W4 — Kiểm chứng gói tin qua Wi-Fi và LCD (60–90 phút)

1. Laptop và ESP32 cùng router thử 2,4 GHz; cấu hình từ web qua UART, ESP32 nhận IP. Thử riêng DNS/HTTPS Internet từ ESP32; ghi rõ Internet đạt/chưa đạt nhưng không làm mất kết quả LAN.
2. Gửi `echo` qua LAN, đối chiếu request ID, số byte và payload/hash phản hồi. Sau đó gửi chuỗi ngẫu nhiên chưa xuất hiện trước trên LCD kèm số thứ tự để loại trừ dữ liệu cũ.
3. Lệnh display được validate, đưa vào queue, cập nhật label và chờ lần flush LCD hoàn tất mới phát ACK `display_flushed`; lỗi/time-out UI không được báo thành công. Callback flush chỉ chứng minh driver hoàn thành truyền, không chứng minh panel vật lý đã sáng/đúng chữ.
4. Quan sát LCD thật hoặc dùng ảnh/video do người dùng cung cấp để xác nhận cùng chuỗi/request ID. Nếu môi trường không quan sát được panel, báo riêng “đã ACK flush, chưa xác nhận hình ảnh”, không đánh dấu tiêu chí LCD đã đạt.
5. Gửi 100 gói text/echo có sequence, đo thành công/timeout, RTT p50/p95, số trùng và heap tối thiểu; retry phải dùng cùng request ID. Đây là kiểm thử smoke đường truyền, chưa phải độ tin cậy sản phẩm.
6. Thử chữ tiếng Việt với font đã chọn, payload quá giới hạn, JSON lỗi, chữ ký sai/replay, mất Wi-Fi rồi khôi phục, sai mật khẩu, AP không có Internet, ngắt bridge, reboot thiết bị và tự nối lại Wi-Fi đã lưu. Sau reboot ghép nối phiên điều khiển lại theo thiết kế.
7. Chặn đường lệnh display qua serial ở bridge, rồi thử lại LAN; có thể tháo đường data USB–UART nếu vẫn giữ nguồn đúng để chứng minh không chuyển tiếp nhầm qua dây.

**Đạt:** có log TX/RX đã lọc bí mật, gói trao đổi qua LAN và xác nhận vật lý LCD khớp nội dung; các lỗi cơ bản không crash/hang. Nếu thiếu thiết bị/quan sát thì chỉ báo phần đã kiểm chứng.

### W5 — Bàn giao kết quả (20–30 phút)

- Ghi phiên bản SDK/thư viện, sơ đồ nối dây, cách chạy web, build/nạp theo layout đã chốt và cách khôi phục từ backup.
- Báo rõ file đã thay, artifact cục bộ, các phép thử đạt/chưa đạt và giới hạn còn lại. Không commit/push nếu chưa được yêu cầu.

Tổng dự kiến khoảng **5–8 giờ làm việc**, tùy sao lưu, panel/font và mạng thực tế. Thứ tự bắt buộc: W1 đạt trước mọi lần ghi bo; LCD cơ bản đạt trước khi kết luận thử mạng–LCD. Nếu thiếu thời gian, giữ tiêu chí backup và chứng minh LAN/LCD; chuyển SoftAP/captive portal, BLE, MQTT và UI trang trí sang lượt sau.

## Tình trạng khi lập kế hoạch

Đã đọc README, tài liệu kết nối/kiến trúc, báo cáo kit, source Wi-Fi/LCD/activation và manifest; đối chiếu tài liệu chính thức, phiên bản esptool cục bộ. Chưa xác định cổng hiện đang cắm, panel đang dùng, khả năng truy cập router, chưa sao lưu/nạp/reset bo hay thử mạng trong phiên này. Các task W1–W5 đều chưa thực hiện; không suy ra đã được kiểm chứng từ kết quả nghiên cứu tĩnh.
