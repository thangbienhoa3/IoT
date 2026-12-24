# Kế hoạch kết nối server riêng dựa trên nền kit XiaoZhi

> **Kế hoạch triển khai đã được thay thế ngày 16/11/2026.** Đọc [kế hoạch MQTT, cloud và nhận diện](ke-hoach-mqtt-cloud-va-nhan-dien.md) để tiếp tục công việc. Giữ tài liệu này làm sổ tiến độ cũ, căn cứ pinout/backup và đích tương thích của các liên kết/AGENTS.md hiện có; không tiếp tục các bước cloud/WSS trực tiếp cũ. Báo cáo phần mềm/phần cứng lịch sử vẫn có giá trị theo đúng phạm vi đã thử.

Ngày chốt: 12/11/2026. Phần kế hoạch ban đầu được giữ làm căn cứ thiết kế; tiến độ phần mềm ở mục 8, tiến độ sao lưu/nạp/kiểm thử bo ở mục 9 và hợp nhất schema project ở mục 11, vận hành PostgreSQL local/kit thật ở mục 12 và chuyển MariaDB ở mục 13 (mục 10 ghi phương án PostgreSQL ban đầu, đã được thay thế). Các lựa chọn SQLite trong kế hoạch ban đầu là lịch sử, đã lần lượt được thay bằng PostgreSQL rồi MariaDB ở mã hiện tại. Việc lưu kế hoạch ban đầu không tự cấp quyền ghi flash; phiên phần cứng tiếp theo được người dùng yêu cầu rõ ràng.

## 1. Mục tiêu và quyết định đã chốt

Tự xây cơ chế kết nối để hiểu cách hoạt động của XiaoZhi: cấu hình Wi-Fi → kết nối server riêng → ghép nối thiết bị → quản lý online/offline → gửi chữ lên LCD. Không sử dụng dịch vụ cloud XiaoZhi.

- Tách firmware gọn dùng ESP-IDF 5.4.3 đang có; tham khảo pinout và cách khởi tạo phần cứng từ source kit. Không yêu cầu build nguyên source XiaoZhi 2.2.4 vốn khai báo IDF >=5.5.2.
- Tự viết state machine Wi-Fi và kết nối server, thay WifiManager, activation và giao thức ứng dụng XiaoZhi. Giữ ghi nhận nguồn và giấy phép của mã dùng lại.
- Server đầu tiên chạy trên laptop cùng Wi-Fi; chưa cần VPS/tên miền.
- Web cấu hình do kit phục vụ qua hotspot. Web quản lý chạy trên laptop.
- Bản đầu có ghép nối bằng mã, trạng thái thiết bị và gửi chữ LCD có xác nhận. Chưa tích hợp AI, hội thoại, camera, nhận diện khuôn mặt hoặc điều khiển khóa.
- Giữ chân loa; phát âm báo chưa được chốt vào bản đầu, không mang toàn bộ pipeline giọng nói sang.

```text
Trình duyệt → hotspot kit → web cấu hình trên ESP32
                              │ nhập Wi-Fi + địa chỉ server
                              ▼
ESP32 ↔ router Wi-Fi ↔ backend riêng trên laptop ↔ web quản lý
  ↓
 LCD: trạng thái, mã ghép nối, chữ nhận từ server
```

Nguồn tham khảo: [phân tích kit](../benchmarks/vendor-kit.md), [kế hoạch Wi-Fi trước đó](../archive/ke-hoach-wifi-localhost-2026-11-12.md), source cục bộ `.local/vendor-kit/source/xiaozhi-esp32-2.2.4/`. Source chưa được chứng minh tạo đúng binary đang chạy trên bo. Với mốc này, portal hotspot thay cho phương án cấu hình qua UART trong kế hoạch trước; vẫn giữ yêu cầu sao lưu và kiểm chứng LCD thật.

## 2. Cấu hình phần cứng phải giữ

| Thành phần | Tín hiệu | GPIO |
| --- | --- | ---: |
| Màn hình | Backlight | 38 |
| Màn hình | MOSI | 20 |
| Màn hình | Clock | 19 |
| Màn hình | DC | 47 |
| Màn hình | Reset | 21 |
| Màn hình | CS | 45 |
| Loa I2S | DOUT | 39 |
| Loa I2S | BCLK | 40 |
| Loa I2S | LRCK/WS | 41 |

Pinout lấy từ source board `bread-compact-wifi-s3cam`. Giữ trình tự khởi tạo phù hợp; driver panel, độ phân giải, offset, màu và hướng cần kiểm chứng trên bo. Không mặc định LCD thật là 240×240 chỉ từ một nhánh cấu hình. GPIO19/20 đã dành cho LCD; xác minh đường USB–UART thực tế để nạp/debug, không mặc định dùng native USB.

## 3. Firmware và state machine

Dùng `esp_wifi`, `esp_netif`, NVS và HTTP server của ESP-IDF. Các sự kiện đi qua queue tới task điều phối; task LCD có queue riêng, callback mạng không trực tiếp vẽ màn hình.

| Bộ điều khiển | Trạng thái chính |
| --- | --- |
| Wi-Fi | `BOOT → LOAD_CONFIG → PROVISIONING` nếu chưa có cấu hình; nếu có: `STA_CONNECTING → WAIT_IP → LAN_READY`. |
| Server | `WAIT_NETWORK → CONNECTING → REGISTERING → WAIT_PAIRING → ONLINE`; lỗi tạm thời sang `RETRY_WAIT`; kit đã ghép nối dùng token đã lưu để xác thực thay vì đăng ký lại. |
| Lệnh LCD | `RECEIVED → VALIDATED → QUEUED → DISPLAY_FLUSHED`, hoặc `FAILED`. |

### Wi-Fi

- Chỉ mở kết nối server sau `IP_EVENT_STA_GOT_IP`. Có IP/LAN không chứng minh Internet thông; server LAN không cần WAN.
- Mỗi lần thử cấu hình có tổng thời hạn 60 giây; phân biệt lỗi xác thực, không thấy AP và hết thời gian nhận IP theo sự kiện thực tế.
- Thử cấu hình mới trong RAM, chỉ lưu khi nhận IP; giữ cấu hình tốt trước đó cho đến khi cấu hình mới thành công. Server không hoạt động không ngăn lưu Wi-Fi.
- Mất Wi-Fi: đóng phiên server, thử lại theo khoảng chờ 1, 2, 4, 8, 16, tối đa 30 giây, có độ lệch ngẫu nhiên.
- Cấu hình đã lưu không phục hồi sau 60 giây: mở thêm portal, tiếp tục thử nối nền. Điều phối scan/reconnect và cấu hình mới, không để các lần thử chạy chồng nhau.
- Giữ BOOT 3 giây mở portal, không tự xóa dữ liệu. Timer/kết quả cũ không được tác động lên lần thử mới.

### Server

- Kit chủ động mở WebSocket tới backend; web quản lý gửi lệnh qua backend.
- Chỉ báo `ONLINE` sau khi backend xác thực và chấp nhận phiên, không dựa riêng vào việc socket đã mở.
- Server lỗi: giữ LAN, hiển thị lỗi và retry có backoff như Wi-Fi. Token bị từ chối: cần ghép nối lại, không đăng ký mới liên tục.
- Mỗi phiên có `boot_id`, `session_id`; bỏ phản hồi cũ sau reconnect.
- Namespace NVS riêng cho ứng dụng mới; không đọc cấu hình cloud XiaoZhi cũ, không erase toàn NVS theo thói quen.

## 4. Web cấu hình và web quản lý

### Portal trên kit

- AP `Kit-XXXX`, mật khẩu ngẫu nhiên hiển thị trên LCD; web `http://192.168.4.1`. Có captive portal và cách mở địa chỉ thủ công.
- HTML/CSS/JavaScript được nhúng trong firmware, không tải CDN. Trình duyệt chạy giao diện; ESP32 phục vụ tài nguyên và xử lý API.
- Quét AP, chọn mạng hoặc nhập SSID ẩn, nhập mật khẩu và địa chỉ backend `http://<IP-LAN-laptop>:8080`.
- Hiển thị tiến độ/lỗi, không trả lại mật khẩu đã lưu. Phiên portal có token chống yêu cầu giả; không ghi mật khẩu vào URL/log.
- AP+STA khi thử cấu hình; nhận IP thì hiện kết quả/IP, sau 30 giây đóng AP. Server chưa online vẫn báo riêng trạng thái, có thể mở lại portal bằng BOOT.

| API dự kiến | Chức năng |
| --- | --- |
| `GET /api/v1/wifi/scan` | Quét và lấy danh sách AP. |
| `POST /api/v1/provision` | Nhận Wi-Fi và địa chỉ server, trả ID lần thử. |
| `GET /api/v1/status` | Trạng thái lần thử và từng lớp kết nối. |

### Backend và web quản lý

- Node.js + TypeScript + Fastify + WebSocket + SQLite; React/Vite, tiếng Việt.
- Một tiến trình phục vụ API, bản build web và kênh thiết bị tại cổng 8080. Browser dùng localhost; kit dùng IP LAN laptop.
- Danh sách/chi tiết kit: ghép nối, online/offline, lần liên lạc cuối, IP, firmware, lỗi, lịch sử chuyển trạng thái và ô gửi chữ LCD.
- SQLite lưu đăng ký, thông tin xác thực đã băm và lịch sử lệnh có giới hạn; chưa tích hợp database kiểm soát cửa. Database/token thật không đưa vào Git.
- API backend tối thiểu: đăng ký, xác nhận ghép nối, danh sách/chi tiết kit, gửi lệnh LCD; WebSocket thiết bị `/api/v1/device-channel`, kênh riêng cập nhật UI.

### Ghép nối và thông điệp

1. Kit chưa ghép nối đăng ký với backend, nhận thông tin xác thực tạm và mã 8 chữ số.
2. Kit hiện mã trên LCD; người dùng nhập mã tại web quản lý. Mã dùng một lần, hạn 5 phút, tối đa 5 lần nhập sai.
3. Backend chấp thuận, cấp token riêng; kit lưu trong namespace NVS mới. Reboot dùng token đã lưu. MAC là định danh mô tả, không phải mật khẩu.

Thông điệp có phiên bản giao thức, loại, request ID và session ID. Các loại chính: `hello`, `welcome`, `heartbeat`, `status`, `display.set`, `command.result`.

- Heartbeat 10 giây/lần; quá 30 giây không nhận thì offline.
- Chữ tối đa 128 byte UTF-8; backend và kit cùng kiểm tra. Chốt framing/schema byte cụ thể trước khi viết hai đầu.
- Thời hạn lệnh 5 giây; không xếp hàng tự phát lại khi kit offline.
- Retry giữ request ID; cache 64 kết quả trong phiên để tránh thực thi trùng. Lệnh chờ quá hạn không được tự thực thi muộn.
- UI phân biệt đã nhận và driver đã flush. ACK flush không chứng minh panel vật lý hiển thị đúng; cần quan sát thật.

Bản học cơ chế dùng HTTP/WS trên LAN thử nghiệm: token chưa được bảo vệ khỏi nghe lén đường truyền. Trước khi mở ra Internet phải bổ sung HTTPS/WSS và xác thực quản trị. Bản đầu một người quản trị trên laptop.

## 5. Ngân sách bộ nhớ dự kiến

Giả định kit 16 MiB flash + 8 MiB PSRAM theo ghi nhận trước; xác minh lại trước triển khai. Đây là ước tính, không phải báo cáo đo/build; chưa tính tính năng phát âm thanh hay HTTPS/WSS.

| Thành phần | Flash dự kiến | Bộ nhớ khi chạy |
| --- | ---: | --- |
| ESP-IDF, Wi-Fi, TCP/IP, FreeRTOS | 0,9–1,4 MiB | 140–200 KiB RAM nội |
| Portal HTTP/DNS/quét Wi-Fi | 80–180 KiB | 25–50 KiB RAM nội |
| HTML/CSS/JS portal | 30–100 KiB | Khoảng 2–8 KiB bộ đệm gửi |
| State machine, WebSocket, JSON, ghép nối | 120–300 KiB | 25–50 KiB RAM nội |
| LCD, LVGL, font tiếng Việt gọn | 300–800 KiB | 10–25 KiB RAM nội + 0,2–0,8 MiB PSRAM |
| NVS | Dành phân vùng 24–64 KiB | Một phần nhỏ trong các mục trên |

Tổng dự trù làm tròn: 2–3 MiB flash, 220–340 KiB RAM nội, 0,2–0,8 MiB PSRAM. Các khoảng có phần dùng chung, không cộng cơ học. Web React/backend/SQLite chạy laptop không chiếm bộ nhớ ESP32.

Ví dụ LCD 240×240 RGB565: đệm 20 dòng ≈9,4 KiB; một khung ≈112,5 KiB; hai khung ≈225 KiB. Source LCD có cấu hình cache ảnh 2 MiB khi PSRAM >=8 MiB; bản chỉ hiện chữ nên bỏ cache ảnh/hoạt ảnh lớn. Giữ chân loa hầu như không tăng bộ nhớ; phát âm báo sẽ cần tính driver, buffer và asset riêng.

Bảng phân vùng vendor có hai ô app khoảng 3,94 MiB/ô; firmware 2–3 MiB có khả năng vừa, nhưng phải kiểm tra artifact và bảng phân vùng trên bo. Không thay layout dựa riêng vào dự toán. Mục tiêu còn ít nhất 80 KiB heap nội lúc tải cao nhất; đo thêm khối trống lớn nhất, stack và heap PSRAM, đặc biệt khi portal và server cùng chạy.

## 6. Thứ tự thực hiện và nghiệm thu

Ước lượng 3–5 ngày làm việc, tùy sao lưu, driver LCD và điều kiện kiểm thử thật; không phải lịch đã đặt.

| Bước | Công việc | Tiêu chí đạt |
| --- | --- | --- |
| 1 | Xác định bo/cổng/panel, đọc toàn flash hai lần, so byte/hash và giữ bản sao độc lập. | Backup đủ dung lượng, phân tích được layout và có hướng khôi phục trước khi ghi. Không tuyên bố đã thử restore nếu chưa ghi trả. |
| 2 | Firmware độc lập, LCD/nút, sau đó state machine Wi-Fi. | Build phù hợp chip/layout; LCD đúng trên bo, thử được Wi-Fi đúng/sai và nhận IP. |
| 3 | AP, portal, scan/config/status, lưu cấu hình. | Cấu hình bằng browser không cần cáp, reboot tự nối lại. |
| 4 | Backend, SQLite, ghép nối, WebSocket, heartbeat. | Mã ghép nối hoạt động, reboot nối lại bằng token. |
| 5 | Web quản lý, trạng thái trực tiếp, gửi chữ LCD. | Chữ từ web qua backend khớp request ID và quan sát LCD thật. |
| 6 | Thử lỗi, đo bộ nhớ, kiểm tra đích kết nối, hướng dẫn vận hành. | Chặn dịch vụ XiaoZhi/ngắt WAN nhưng demo LAN vẫn hoạt động. |

Trước mọi lần ghi: backup bước 1 đạt, chốt vùng flash sẽ thay và đường khôi phục. Không erase toàn flash theo thói quen. Bảo toàn thay đổi hiện có, không commit/push nếu chưa được yêu cầu.

### Kiểm thử cần có

- State machine với sự kiện giả lập: sai mật khẩu, không thấy AP, DHCP timeout, mất Wi-Fi, backend dừng, token bị thu hồi, timer/kết quả cũ.
- Mã hết hạn, vượt số lần nhập sai, dùng lại mã, kit chưa ghép nối gửi lệnh.
- JSON lỗi, quá giới hạn, chữ UTF-8/tiếng Việt, request trùng, ACK muộn, mất kết nối trong lúc gửi và hàng đợi đầy.
- Reboot kit, restart backend, đổi IP laptop rồi sửa qua portal; mất Wi-Fi và phục hồi.
- 100 lệnh LCD có sequence; thống kê thành công/timeout, RTT, heap tối thiểu, khối heap trống lớn nhất và stack. Quan sát panel thật để nghiệm thu LCD.
- Kiểm tra không gọi endpoint XiaoZhi, không dùng cấu hình cloud cũ hoặc tải assets bên ngoài. Ngắt WAN không được làm hỏng đường demo LAN.

## 7. Bàn giao giữa các chat

### Tiến độ tại thời điểm lưu

- Đã đọc tài liệu dự án và source Wi-Fi/activation/LCD của kit, đối chiếu tài liệu component và ESP-IDF.
- Đã chốt kiến trúc, phạm vi, pinout cần giữ, giao thức dự kiến và dự toán bộ nhớ.
- Chỉ lưu kế hoạch và chỉ dẫn đọc lại; chưa thực hiện các bước 1–6 trong kế hoạch này.
- Chưa đo bộ nhớ firmware mới hoặc kiểm chứng trên bo. Không suy ra backup hay phần cứng đã đạt từ kết quả phân tích tĩnh.

### Bước tiếp theo

Khi người dùng yêu cầu triển khai: kiểm tra lại trạng thái repository/tài liệu và điều kiện thiết bị, bắt đầu bước 1. Không ghi firmware khi chưa đạt yêu cầu backup. Sau mỗi phiên, cập nhật những gì thực sự đã làm, bằng chứng, giới hạn, quyết định thay đổi và bước tiếp theo tại đây; không đánh dấu hoàn tất chỉ từ mock hoặc build.

Prompt dùng trong chat sau:

> Đọc AGENTS.md và docs/plans/ke-hoach-ket-noi-server-rieng.md. Kiểm tra trạng thái repository, đối chiếu tiến độ rồi tiếp tục bước chưa hoàn thành đầu tiên. Giữ nguyên pinout màn hình và loa; không commit/push.

## 8. Tiến độ triển khai phần mềm — 12/11/2026

Người dùng đã yêu cầu triển khai mã nguồn và kiểm thử, loại trừ thao tác phần cứng; đã chấp thuận convention thay thế vì không có skill writing-code. Áp dụng testing và code-review của dự án. Không commit/push.

- Đã tạo firmware `firmware/kit-console/`, backend/web/simulator `tools/kit-console/`, script build/verify và hợp đồng `docs/reference/kit-console-protocol.md`.
- Đã build ESP32-S3 với IDF 5.4.3, typecheck/build web; chạy 15 ca backend và 9 ca native dùng chung core firmware. Bằng chứng đầu vào/kỳ vọng/đầu ra, môi trường, hash và giới hạn: [báo cáo kiểm thử](../tests/kit-console.md), [evidence JSON](../tests/kit-console-evidence.json).
- Đã kiểm thử web quản lý trong browser với kit mô phỏng; chưa chạy portal/Wi-Fi/LCD trên bo.
- Quyết định triển khai: token pending nâng quyền sau ghép nối thay vì đổi token; UI polling1,5giây thay kênh WebSocket riêng; main task sở hữu LCD qua queue sự kiện chung, chưa tách task LCD riêng. Frame/command cache và validator có giới hạn. HTTP/WS chỉ dùng LAN thử nghiệm.
- Panel ST7789 240×240 là mặc định build cần xác minh, pinout LCD/loa giữ đúng. Font Noto Sans tiếng Việt đã nhúng; loa chưa khởi tạo/phát âm.
- Bước1 phần cứng chưa làm. Các bước2–6 chỉ hoàn tất phần kiểm tra phần mềm được ghi rõ trong báo cáo; không đánh dấu nghiệm thu phần cứng.

Bước tiếp theo: người dùng thẩm định báo cáo/source; khi có phần cứng thì sao lưu flash đúng quy trình, xác minh panel/layout và phương án ghi, sau đó mới nạp và chạy checklist trên bo. Không kết luận chỉ cần nạp là chắc chắn chạy từ kết quả host test.

## 9. Phiên sao lưu, nạp và kiểm thử bo — 12/11/2026

Người dùng đã kết nối mạch và yêu cầu sao lưu firmware đang có, nạp code và bắt đầu kiểm thử. Áp dụng `testing`/`debug`, giữ pinout LCD/loa, không commit/push.

- Đọc lại ESP32-S3 rev0.2, flash 16 MiB, PSRAM 8 MiB; Secure Boot/Flash Encryption tắt. Hai lần đọc toàn flash khi app dừng trùng byte/hash; có bản sao ngoài repo cùng manifest và hướng khôi phục. Bản sao hiện cùng ổ vật lý, chưa restore thật.
- Dump cho thấy XiaoZhi 2.2.4, IDF 5.5.4, ota_0 đang được chọn; bảng phân vùng khớp bản build. Chỉ nạp app ở 0x20000, verify đạt, đọc vùng metadata trước/sau để kiểm tra bảo toàn; không full erase hoặc nạp bootloader/partition mới.
- Boot thật nhận PSRAM 8 MiB, memory test OK, AP+STA/DHCP portal hoạt động. Phát hiện LCD hiện ô chữ nhật thay ký tự; nguyên nhân font nén nhưng decoder tắt. Đã bật `CONFIG_LV_USE_FONT_COMPRESSED`, thêm compile guard và nạp lại app; người dùng xác nhận đọc được chữ và dấu tiếng Việt.
- Đã kiểm portal auth/validation/oversize, DNS và scan 11 mạng trên bo; cấu hình router, nhận IP, đăng ký/ghép nối thành công. 100/100 lệnh LCD nhận ACK flush; người dùng xác nhận chuỗi cuối đúng trên panel. Reboot kit và restart backend tự trở lại online, giữ ghép nối.
- Đã đo heap khi AP+STA+WS cùng chạy: min_internal 183607 byte, largest block thấp nhất trong mẫu 102400 byte, dropped_events 0. Cấu hình mạng giả làm kit offline rồi tự phục hồi saved Wi-Fi/ghép nối sau 62,45 giây. Báo cáo và evidence: [kiểm thử phần cứng](../tests/kit-console-hardware-2026-11-12.md).

Quyết định: giữ bootloader và layout thực tế, chỉ thay app; font bitmap nén phải đi kèm decoder ở mọi build. Không sửa các giới hạn bảo mật/giao dịch ngoài lỗi font trong phiên này. Bước tiếp theo là đối chiếu đầy đủ bằng chứng và tiếp tục các ca chưa thử (mất nguồn/NVS, frame fragmentation, thời hạn tuyệt đối, tải lâu dài); không coi bộ smoke test là nghiệm thu toàn bộ hệ thống cửa.


## 10. Chuyển server sang PostgreSQL — 13/11/2026

Phương án trung gian, chưa áp dụng database thật; đã được thay bằng mục 11 theo yêu cầu tiếp theo. Các số liệu 24 test dưới đây thuộc bản trung gian, báo cáo liên kết hiện phản ánh bản cuối.

Người dùng yêu cầu tạo nhánh mới trước rồi chuyển server sang PostgreSQL. Nhánh `features/kit-console-postgresql` được tạo từ `features/hardware-testing` trước khi sửa. Áp dụng `git-workflow` và `testing`; chưa commit/push thay đổi của phiên này.

- Server dùng driver `pg` và schema `kit_console` riêng, không thay schema `door`, firmware hoặc pinout LCD/loa. NVS vẫn giữ cấu hình Wi-Fi/token trên bo.
- Migration SQL tạo bảng và phiên bản trong transaction; tách owner/backend NOLOGIN và cấp quyền cụ thể. Server không chạy DDL; kết nối lấy từ cấu hình bên ngoài repository, không tự chọn database khi thiếu cấu hình.
- Truy vấn bất đồng bộ; thao tác HTTP/WS/timer tuần tự để giữ chống trùng request, giới hạn mã ghép nối và kết quả ACK. Session advisory lock chỉ cho một server/importer trên mỗi database. Sau restart, lệnh chưa kết thúc thành `interrupted`, không phát lại.
- Có importer SQLite read-only vào PostgreSQL trống, một transaction, giữ ID/ghép nối/hash token và lịch sử; lệnh đang chờ thành `interrupted`. Từ chối đích không trống mà không chạy startup recovery trên dữ liệu đó. Không tự đọc/chuyển database thật.
- Typecheck/Vite đạt; 24/24 test chạy trên PostgreSQL 16.15 tạm riêng, gồm 15 hồi quy và 9 ca chuyển đổi/concurrency/quyền/lỗi lưu trữ. [Báo cáo](../tests/kit-console-postgresql.md). Đây là kiểm thử server với adapter kit giả, chưa kiểm tra PostgreSQL đích hoặc LCD/bo thật sau chuyển đổi.
- Người dùng chọn PostgreSQL đã có, sẽ chỉ định cấu hình. Chưa áp dụng migration, chuyển SQLite ghép nối thật hoặc chuyển backend đang chạy khi chưa có cấu hình đích. Hướng dẫn tại [README Kit Console](../../tools/kit-console/README.md).

Quyết định: giữ schema demo độc lập `door`, giữ API/WS v1 và dữ liệu Wi-Fi trên NVS; dùng một kết nối PostgreSQL giữ session lock, không hỗ trợ nhiều replica hoặc transaction-pooling proxy. Khi mất kết nối PostgreSQL cần restart server sau phục hồi; không tự fallback SQLite. HTTP/WS trên LAN và các giới hạn phần cứng/portal trước đó vẫn còn.

Bước tiếp theo: nhận cấu hình PostgreSQL đích; xác minh database/role/schema hiện có, áp dụng migration tạo mới (không xóa dữ liệu), dừng đúng backend nguồn và sao lưu SQLite, nhập đúng database của kit đang ghép nối, khởi động server PostgreSQL cùng địa chỉ rồi kiểm reconnect/LCD trên bo. Chưa có phép thử phần cứng của phiên này.


## 11. Hợp nhất web server với schema project — 13/11/2026

Người dùng yêu cầu dùng ID kit trực tiếp, bỏ schema kiểm thử Wi-Fi/LCD và đưa command vào bảng `device_commands`. Tiếp tục trên nhánh `features/kit-console-postgresql`, áp dụng `git-workflow` và `testing`, không commit/push.

- Giữ migration 001; thêm `database/migrations/002_server_devices.sql` đổi `door.devices.id` cùng ba FK sang text, giữ ID cũ, không cần bảng ánh xạ. ID mới là ID kit gửi, không có default UUID. User, sự kiện và UUID hàng lệnh nghiệp vụ giữ nguyên.
- Server dùng `door.devices` (kèm hash token/mã, ghép nối, firmware/IP) và `door.device_commands`. Bỏ các file schema/roles riêng của kit trong phương án trung gian; không chạy DROP schema thật. Không tạo bảng riêng cho LCD; thêm loại `display_text` và request_id/payload có ràng buộc trong bảng lệnh chung.
- API/WS v1 giữ nguyên. ACK flush lưu acknowledged+timestamp, timeout lưu expired, mất phiên/restart lưu failed+error. Chỉ tác động lệnh kiểm thử; không phát/sửa lệnh nhận diện. Bỏ tự dọn lịch sử. Thu hồi token giữ hàng thiết bị, quyền và sự kiện; disabled chặn xác thực/đăng ký/lệnh mới.
- Dùng role project; backend không DELETE/TRUNCATE/DDL, reader không đọc hash. Import SQLite dùng migrator/owner riêng vì cần khóa bảng, nguồn read-only, target devices/commands phải trống, transaction rollback nếu dữ liệu sai/FK thiếu. Không tự gộp database có dữ liệu.
- TypeScript/Vite build đạt; 27/27 test server trên PostgreSQL 16.15 tạm và hai bộ SQL schema/server đạt. Có ca nâng cấp 001 chứa quyền/sự kiện/lệnh face, xác minh FK/dữ liệu giữ nguyên và server không đụng lệnh face. [Báo cáo](../tests/kit-console-postgresql.md), [hướng dẫn](../../tools/kit-console/README.md).
- Chưa có cấu hình PostgreSQL đích; chưa nâng cấp/chuyển dữ liệu thật hay thử kit thật. Firmware và pinout LCD/loa không đổi; NVS vẫn giữ Wi-Fi/token.

Bước tiếp theo: nhận cấu hình PostgreSQL đích, kiểm tra đã có 001 hay chưa và backup trước ALTER TYPE; áp dụng migration tương ứng rồi grants. Với SQLite, dừng đúng backend nguồn, sao lưu và đối soát (nhất là lịch sử không còn device) trước import vào đích phù hợp. Khởi động server mới, thử kit reconnect/LCD và sau đó mới triển khai adapter lệnh nhận diện/quyền. Không coi host test là phần cứng đã nghiệm thu.


## 12. Vận hành PostgreSQL local và kit thật — 13/11/2026

Người dùng kết nối kit, báo LCD giữ “Đang khởi động…” rồi chọn PostgreSQL local trên laptop. Áp dụng debug/testing, không flash/reset chủ động hoặc thay pinout. UART ghi nhận Wi-Fi chạy, lỗi transport khi backend 8080 chưa chạy; LCD khởi động có thể giữ nguyên cho tới welcome/portal, không phải bằng chứng boot treo.

- Thêm `scripts/kit-console-local.sh`: cụm PostgreSQL riêng trong `.local/kit-console/postgresql`, Unix socket 0700/port 55440, không mở TCP; database `door_local`, tài khoản ứng dụng `kit_console_local` thuộc door_backend. Instance khác không đổi. Local trust chỉ dùng trong thư mục của tài khoản OS; không phải cấu hình production.
- Đã tạo database mới, áp dụng 001→002→grants và giới hạn quyền. Đã backup logical SQLite đúng phiên bo, integrity_check đạt; import 1 kit paired và 113 lệnh (không orphan), giữ nguyên token hash/source. Không import SQLite mặc định khác. Backup hiện cùng ổ, chưa restore thử.
- Đã chạy web server mới 8080; kit thật tự online với paired=1 bằng token cũ. Lệnh “PostgreSQL local / Kết nối thành công” có ACK flushed và người dùng xác nhận đúng LCD. [Báo cáo](../tests/kit-console-postgresql-local-2026-11-13.md).
- Backend/DB được giữ chạy. Sau khi backend dừng, chạy `bash scripts/kit-console-local.sh start`, mở localhost:8080. Script không tự nâng cấp database cũ hoặc xóa dữ liệu. Chưa tự chạy khi đăng nhập/restart laptop.

Bước tiếp theo: tiếp tục thử web quản lý và thiết kế/triển khai adapter lệnh nhận diện/quyền theo schema chung. Chưa có nhận diện/điều khiển cửa tích hợp; chưa thử mất điện/restore/tải dài hạn. Không cần đổi firmware hay NVS cho lần chuyển server này. Chưa commit/push thay đổi phiên này.


## 13. Commit PostgreSQL, tạo nhánh và chuyển MariaDB — 13/11/2026

Người dùng yêu cầu commit nhánh hiện tại, tạo nhánh mới rồi chuyển MariaDB để phù hợp hosting Mắt Bão đã quan sát có MariaDB10.6.23. Áp dụng git-workflow/testing. Đã commit mốc PostgreSQL `1e0140a` trên `features/kit-console-postgresql`, sau đó tạo `features/kit-console-mariadb` trước sửa; chưa commit/push thay đổi MariaDB.

- Runtime dùng driver MariaDB3.5.5, giữ mô hình chung 5 bảng và schema_migrations=1; ID kit/request phân biệt hoa/thường, UUID và FK giữ nguyên. Không hardcode database door; hỗ trợ tên có prefix DirectAdmin. Migration MariaDB tạo vào database trống, không ALTER/xóa nguồn; DDL không có rollback toàn phần nên runner chặn đích không trống.
- Đổi placeholder/prepared query, epoch/Date UTC rõ ràng, GET_LOCK theo database; giữ API/WS1 và driver PostgreSQL chỉ cho importer dev. Tách quyền runtime/migrator/reader, không DELETE/TRUNCATE/DDL từ runtime, không đọc hash từ reader. Không tự phát lệnh nhận diện hoặc xóa lịch sử.
- Đã cài MariaDB10.6.28, khắc phục Node lỗi shared library sau Homebrew bằng reinstall Node22.23.5. Audit phát hiện driver cũ có advisory nên đã dùng3.5.5, npm audit cuối0. TypeScript/Vite đạt, 33/33 ca MariaDB tạm đạt; có ca UTC/collation/grants/FK/rollback/chuyển đủ5bảng. [Báo cáo](../tests/kit-console-mariadb.md), [hướng dẫn](../../tools/kit-console/README.md).
- Đã sao lưu pg_dump trước cutover, đọc được danh sách archive (chưa restore); dừng đúng backend local, nhập read-only snapshot PostgreSQL vào MariaDB mới:1 kit/116 lệnh, users/quyền/sự kiện0. Đối chiếu117 hàng nguồn không sai khác ngoài hai trường thời gian thiết bị đang heartbeat. Nguồn PostgreSQL/SQLite giữ nguyên; backup cùng ổ.
- Backend MariaDB local đang chạy8080, kit thật tự online bằng token cũ, ACK flushed cho “MariaDB local / Kết nối thành công”. Chưa có xác nhận panel trong phiên này. Không flash/reset NVS, pinout LCD/loa giữ nguyên.

Bước tiếp theo: xác nhận LCD thật; kiểm tra hosting có quyền/grant/runtime và WebSocket/WSS phù hợp rồi mới chuẩn bị deploy. Public cần đăng nhập quản trị, HTTPS/WSS/tên miền trong firmware, chứng chỉ và kiểm thử mạng. MariaDB10.6 là dòng ngoài hỗ trợ upstream; chưa test đúng patch10.6.23 của hosting. Chưa có nhận diện/điều khiển cửa tích hợp, restore/mất nguồn/soak test. Sau khi backend dừng, `bash scripts/kit-console-local.sh start` dùng MariaDB. Không chạy script/test PostgreSQL cũ với mã MariaDB; xem commitmốc nếu cần quay lại và đối soát dữ liệu phát sinh mới, không reset.

## 14. Tổ chức lại tài liệu — 13/11/2026

- Phân nhóm tài liệu theo nhu cầu đọc, thêm [mục lục và chính sách Git](../README.md). Kế hoạch này chuyển vào `docs/plans/`; README và AGENTS đã cập nhật liên kết.
- Giữ báo cáo và JSON bằng chứng trong Git, giữ nguyên hash của các phiên lịch sử. Log thô/backup/database/binary/model tiếp tục ngoài Git; bổ sung ignore cho output tài liệu và artifact/test-results.
- Chỉ thay đổi tài liệu và quy tắc ignore; không thay runtime, database, firmware, pinout LCD/loa hoặc trạng thái nghiệm thu phần cứng.
- Bước tiếp theo về phần mềm/phần cứng vẫn theo mục 13. Khi thêm tài liệu, dùng nhóm tương ứng và kiểm tra liên kết, nội dung nhạy cảm trước khi commit.

## 15. Gỡ SQLite/PostgreSQL cũ — 13/11/2026

Người dùng cho phép bỏ SQLite/PostgreSQL vì chưa có dữ liệu quan trọng. Chỉ duy trì MariaDB; không commit/push.

- Gỡ importer SQLite/PostgreSQL, dependency `pg`/`@types/pg`, lệnh import trong npm/script local, schema/migration/grants/test SQL và runner PostgreSQL cũ. Giữ báo cáo lịch sử, hash và commit mốc để tra cứu.
- Dừng rồi xóa cụm PostgreSQL riêng của dự án; xóa SQLite chạy local mặc định và của phiên phần cứng cũ cùng WAL/SHM. Giữ bản sao lưu SQLite và pg_dump lịch sử ngoài Git. Không thay dữ liệu MariaDB/ghép nối hiện tại hoặc gỡ phần mềm database trên máy.
- TypeScript/Vite đạt, 28/28 test MariaDB tạm đạt; giữ kiểm tra migration từ chối database có dữ liệu. [Báo cáo và giới hạn](../tests/kit-console-mariadb-cleanup-2026-11-13.md). Hướng dẫn hiện hành chỉ còn MariaDB.
- Không flash/reset NVS, thay firmware hay pinout LCD/loa; chưa kiểm tra lại bo/LCD thật trong phiên này. Backup vẫn chưa restore thử.

Bước tiếp theo vẫn theo mục 13: xác nhận LCD và kiểm tra điều kiện hosting trước triển khai; các lệnh/schema SQLite/PostgreSQL ở mục lịch sử không còn áp dụng cho bản hiện tại.

## 16. Trang quản trị MariaDB local — 13/11/2026

Người dùng yêu cầu làm trang quản trị local trước, dự kiến chuyển lên Mắt Bão ngày sau; chưa triển khai hosting trong phiên này. Không commit/push.

- Cài PHP 8.4.27 và phpMyAdmin 5.2.3 qua Homebrew; Homebrew có cài/nâng dependency của PHP. Không chạy Apache/PHP-FPM service toàn máy.
- Thêm `scripts/kit-console-db-admin.sh` và hai helper PHP tạo cấu hình/router. Chạy PHP development server chỉ tại 127.0.0.1:8081, chặn Host lạ/setup, kết nối đúng Unix socket MariaDB riêng. Cookie login dùng root local đang có, không thay mật khẩu hoặc quyền runtime. Bản sao phpMyAdmin/config/khóa/session đặt ngoài Git ở `.local/kit-console/phpmyadmin`, thư mục 0700.
- Đã mở browser, đăng nhập root mật khẩu trống, xác minh đúng MariaDB 10.6.28/database door_local và đủ 6 bảng: 1 thiết bị, giao diện ghi nhận 121 lệnh tại lúc kiểm tra. Không sửa/xóa dữ liệu nghiệp vụ; không tạo bảng mở rộng phpMyAdmin. Ảnh local `verified.png` trong thư mục phpMyAdmin.
- Bash/PHP syntax đạt; HTTP local trả 200, Host lạ và `/setup/` trả 403. Hướng dẫn khởi động lại tại [README server](../../tools/kit-console/README.md#quản-lý-mariadb-bằng-phpmyadmin-local). Chưa cài tự chạy khi đăng nhập, chưa kiểm tra import/restore hoặc bo/LCD thật. Không thay pinout màn hình/loa, firmware hoặc NVS.

Bước tiếp theo: dùng local để xem cấu trúc/dữ liệu; khi chuyển Mắt Bão cần xác minh database/quyền/WebSocket và cấu hình public theo mục 13. Không mang root mật khẩu trống/cấu hình development server lên hosting.


## 17. Sửa portal và đăng ký/token — 14/11/2026

Đã triển khai giữ hotspot đến reboot, mật khẩu AP bền vững và đổi ở boot sau (không tự ngắt phiên), giữ token khi lưu mạng/đổi IP, tách retry token và recover đăng ký. Chi tiết quyết định, nguyên nhân ứng viên và giới hạn ở [báo cáo debug](../tests/debug-hotspot-macbook-2026-11-14.md), mục 8–9. Giữ pinout LCD/loa, database thật và dữ liệu ghép nối; không commit/push.

Core 11 nhóm và kiểm tra portal JavaScript đạt; build firmware/web đạt. Test MariaDB mới bị chặn bind Unix socket; chưa nghiệm thu bo sau sửa auth. Bước tiếp: chạy test tích hợp ở môi trường cho phép socket, sao lưu/nạp riêng app và kiểm tra đổi mạng/IP không mất token, thu hồi và phục hồi có xác nhận. Không tự ghi đè đăng ký bằng ID; chưa có HTTPS/WSS/cloud.

## 18. Chuẩn hóa build và cấu hình CI — 15/11/2026

Người dùng yêu cầu thiết lập CMake/Ninja và luồng CI/CD, bắt đầu ngay; không commit/push/deploy/flash. Giữ ESP-IDF 5.4.3, từng project CMake, pinout LCD/loa và database thật.

- Script nhận SDK ngoài qua `IDF_PATH`/`IDF_TOOLS_PATH`, để IDF chọn Python; build Ninja tường minh, xuất compilation database, kiểm tra artifact và metadata phiên bản/config/dependency hash.
- Thêm workflow PR/push/thủ công: host/core/portal/web/MariaDB tạm và build hai firmware. Artifact chọn theo allowlist, face-smoke chỉ lưu metadata vì nhúng ảnh mẫu. Chưa push/chạy Actions, chưa cấu hình remote hoặc CD.
- Local đạt core 11 nhóm, portal, TypeScript/Vite và 29/29 test MariaDB tạm; đã chạy lại được phần test tích hợp từng bị chặn ở mục 17. Hai firmware build/verify đạt; kiểm tra clean output và giới hạn được ghi trong [báo cáo](../tests/cmake-ninja-ci-2026-11-15.md).

Quyết định và bước triển khai tiếp theo ở [kế hoạch CI/CD](ke-hoach-cmake-ninja-ci-cd.md), cách chạy ở [hướng dẫn build](../how-to/build-va-ci.md). Sau review và yêu cầu commit/push mới nghiệm thu runner GitHub, chốt image digest/required checks. CD/secrets/versioning là đề xuất; mọi nạp firmware và thử bo vẫn cần yêu cầu riêng. Các ca phần cứng/auth còn thiếu ở mục 17 vẫn chưa được nghiệm thu.

## 19. Kế hoạch cloud và nhận diện song song — 16/11/2026

Theo yêu cầu lập kế hoạch hai hạng mục, đã đối chiếu backend, giao thức, face-smoke, báo cáo database mẫu và partition; thêm [kế hoạch cloud và nhận diện](ke-hoach-cloud-va-nhan-dien-khuon-mat.md). Có phân công bạn/Codex, phạm vi hai tác vụ phần mềm, hợp đồng đề xuất, các cổng nghiệm thu và giới hạn một board.

Đây chỉ là kế hoạch: chưa triển khai auth/TLS/camera/matching, chưa deploy/flash/migration hoặc chạy lại kiểm thử. Model mới có bằng chứng build; lưu ý ID sau xóa của database ví dụ và layout face-smoke khác Kit Console. Giữ nguyên pinout LCD/loa, dữ liệu và mã hiện hành. Bước tiếp: xác định đích cloud, chốt hợp đồng chung; phần auth/backend và chuẩn bị face service có thể triển khai song song khi được tiếp tục, kiểm thử phần cứng xếp lần lượt.

Người dùng tiếp tục xác nhận Premium Cloud Hosting Mắt Bão và domain `vuquangthang.xyz`. Đã bổ sung mục 9 của kế hoạch mới: đề xuất `iot.vuquangthang.xyz`, kiểm tra Node.js/WSS/một instance, deploy theo panel và database tách biệt, firmware TLS, nghiệm thu từ mạng khác và phương án dự phòng nếu hosting không đáp ứng. Tài liệu chính thức xác nhận có Node.js trên Premium Hosting; quyền/runtime/WSS trên tài khoản thật chưa được kiểm tra. Chưa sửa DNS hoặc triển khai.

Kiểm tra trực tiếp tiếp theo cùng ngày: Terminal hoạt động; binary Node.js trả 22.18.0/24.6.0, selector CLI báo enabled, client MariaDB là 10.6.23 và thư mục domain tồn tại. Plugin Node.js App chưa có app, nút tạo disabled khi vào lại; nguyên nhân chưa rõ. Chi tiết và giới hạn bổ sung ở mục 9 kế hoạch cloud/face. Chưa tạo DB/app, chưa upload/deploy hay sửa cấu hình cloud; WSS/DB server/quota chưa nghiệm thu.

## 20. Thay kế hoạch theo kiến trúc MQTT — 16/11/2026

Người dùng yêu cầu bỏ hướng kế hoạch cũ, lập lại theo Web → Backend → MQTT Broker → ESP32. [Kế hoạch mới](ke-hoach-mqtt-cloud-va-nhan-dien.md) là nguồn triển khai chính, gồm cloud/MQTT và model khuôn mặt chạy song song, hợp đồng topic/ACK/expiry/identity, các cổng nghiệm thu và bước P0. Không còn yêu cầu Mắt Bão nhận WSS trực tiếp từ kit; cần worker MQTT/TLS outbound. Broker cloud chưa chọn; AWS IoT Core chỉ là ứng viên, không phải tài nguyên đã tạo.

Chỉ sửa tài liệu và đánh dấu kế hoạch cũ hết hiệu lực; không sửa firmware/backend/DB/secrets, deploy/flash/migration hoặc thao tác Git thay đổi repository. Giữ pinout và bằng chứng cũ. Bước tiếp theo là hợp đồng MQTT + face interface và simulator/broker local; không tiếp tục checklist cloud cũ phía trên.

## 21. Lưu kế hoạch MQTT/LCD 7 ngày vào dự án — 16/11/2026

Theo yêu cầu người dùng, chuyển kế hoạch đã chuẩn bị cho Notion thành [kế hoạch 7 ngày trong repository](ke-hoach-mqtt-cloud-7-ngay.md): lịch đề xuất 17–23/11, 14 task/26 giờ, phụ thuộc, đầu ra, trạng thái và ma trận nghiệm thu. Notion chưa tạo được nội dung do workspace hết block miễn phí; theo dõi tuần 1 tại tài liệu mới.

Ràng buộc hiện hành: broker free không nhập thẻ, không Azure IoT; đề xuất EMQX Serverless với Spend Limit = 0, kiểm tra account thực tế ở D1. Dùng domain Mắt Bão cho web/API; ưu tiên hosting hiện có, dự phòng backend/MariaDB local với domain qua named Tunnel nếu đáp ứng DNS/gói miễn phí. Tuần đầu MQTT/LCD là nền cho nhận diện cục bộ, quyền/PIN và khóa ở các mốc sau.

Chỉ thêm/cập nhật tài liệu và liên kết; giữ thay đổi sẵn có, pinout LCD/loa, dữ liệu và firmware. Chưa tạo tài nguyên broker, sửa DNS, deploy/migration/flash, chạy lại test runtime hoặc nghiệm thu phần cứng; không commit/push. Bước tiếp theo: D1.1/D1.2 và ghi bằng chứng tại kế hoạch 7 ngày.

## 22. Chốt đặc tả MQTT cho LCD — 19/11/2026

D2.1 đã chốt [giao thức MQTT v1 cho Kit Console](../reference/kit-console-mqtt-protocol.md) gồm topic, quyền Kit/Backend, lệnh `display.set`, kết quả theo ID và phiên khởi động. Bước tiếp theo là D2.2 kiểm thử simulator và ACL thực tế trên EMQX.

## 23. Simulator và đối chiếu ACL MQTT — 19/11/2026

D2.2 thêm bộ thử MQTT độc lập. Logic Kit đạt 31/31 ca local. Adapter đạt 10/10 vòng cùng các ca phủ định trên broker giả lập trong bộ nhớ. Deployment EMQX vẫn ở chế độ Blacklist mặc định và các bảng ACL trống. Lượt EMQX dừng trước khi kết nối vì chưa có rule và cấu hình cục bộ. Dùng lại tài khoản D1.1 bằng rule username cụ thể để giữ device ID `kit-01`. Bước tiếp theo là chốt ACL và chạy qua EMQX/TLS trước D3.1. [Báo cáo D2.2](../tests/mqtt-d2-2-2026-11-19.md)

Cập nhật cùng ngày. Đã lưu chín rule ACL trên `iot-mqtt-dev` và xác nhận tài khoản Kit-02, chỉ có quyền publish `door/v1/devices/kit-02/results`. Rule All Users chặn publish và subscribe ngoài các quyền đã cấp. Phép thử qua MQTTX/MQTT 5 đạt. EMQX chặn Kit-01 gửi lên topic kết quả của Kit-02 và Backend nhận đủ hai bản tin đối chứng từ Kit-02. Lượt chạy từ Terminal trên Mac mini sau đó đạt 10/10 vòng lệnh và kết thúc với `PASS cloud-suite` qua MQTT 3.1.1/TLS. D2.2 hoàn tất ở mức simulator và broker thật. Bước tiếp theo là D3.1 trên firmware ESP32-S3.

## 24. Kiểm tra trước nạp MQTT D3.2 — 20/11/2026

Đã kiểm tra ảnh app MQTT sau QA và đối chiếu bảng phân vùng bản build với bản sao lưu 16 MiB ngoài repository. Từ Terminal trên Mac, người dùng xác nhận ESP32-S3 v0.2, Secure Boot và Flash Encryption đều tắt, flash 16 MiB, bảng phân vùng khớp và OTA metadata chọn `ota_0` tại `0x20000`. Đã ghi SHA-256 vùng bảo vệ trước nạp. Bước tiếp theo là xác minh `kit-01` đang rảnh trên EMQX, nạp riêng app và so lại SHA-256 trước lần boot đầu. [Báo cáo D3.2](../tests/mqtt-d3-2-2026-11-20.md)

Cập nhật cùng ngày. Đã nạp riêng app vào `0x20000`, `verify_flash` đạt và SHA-256 vùng `0x00000–0x1FFFF` trùng trước/sau nạp. Bo còn ở flasher stub theo transcript. Bước tiếp theo là ghi UART 115200 từ lần boot đầu rồi cấu hình portal và kiểm thử MQTT/LCD. Chưa nhận bằng chứng trạng thái Client ID trên EMQX.

UART lần đầu ghi sáu lượt khởi động `POWERON` trong 45 giây, đều chạy đúng ELF bản QA và ba lượt nhận IP STA. Chưa xác định nguyên nhân reset. Cần quan sát lại UART khi giữ nguyên cáp và không bấm EN/RST trước khi cấu hình MQTT.

Lượt UART đối chứng ghi một boot tại 0,1 giây từ lúc mở UART, app đúng ELF, nhận IP STA và không ghi nhận boot lặp hay panic trong 45 giây. Bước tiếp theo là xác nhận `kit-01` đang rảnh và nhập cấu hình MQTT trong portal. Chưa nghiệm thu EMQX hay LCD.

Portal trên bo báo `LAN_READY`, `MQTT_ONLINE`, `clock_synced: true` và `mqtt_dropped: 0` sau khi lưu cấu hình MQTT. Bước tiếp theo là đợi heartbeat mới trên MQTTX và đối chiếu lệnh `lcd-001` với `results` và LCD thật.

MQTTX nhận heartbeat trực tiếp và `flushed` cho `lcd-001` trên tài khoản Backend. Người dùng xác nhận LCD hiển thị. Bộ D3.2 đạt 1/20 lệnh tiếng Việt, còn 19 lệnh, reconnect, `expired` và `clock_unsynced`.

Lượt tự động qua MQTTX khi người dùng vắng mặt hoàn thành đối chiếu `flushed` cho toàn bộ 20 lệnh. Lệnh quá hạn kiểm tra trên kết nối hiện tại trả `failed / expired`. Bằng chứng trực quan vẫn là 1/20. Chờ người dùng để đối chiếu phần LCD còn thiếu và thử reconnect Wi-Fi.


## 25. Xử lý lỗi và chuẩn bị số đo D3 — 23/11/2026

Đã bổ sung state machine chờ PUBACK đúng msg_id/generation cho presence, deadline 10 giây và heartbeat 15 giây; chỉ ACK hợp lệ reset backoff. Results được giữ đến PUBACK trong FIFO tĩnh 8 mục, retry tối đa 10 lần/60 giây, giữ payload qua reconnect cùng đích; khi đầy tạm ngừng lấy lệnh LCD mới. Hết tuổi/lượt/tràn/đổi đích có bộ đếm và log. Thêm log bộ nhớ mỗi 30 giây, stack MQTT trong status, công cụ ghi UART không chủ động reset và công cụ đo mốc client publish/result để tính RTT. Host test và build cả MQTT/TLS lẫn WebSocket mặc định với ESP-IDF 5.4.3 đạt; không flash hoặc chạy phép đo trên bo.

Đã đối chiếu hai log UART cũ: 6 POWERON ở lượt đầu, 1 ở lượt đối chứng; chưa có bằng chứng đo điện/DTR/RTS để kết luận nguyên nhân. [Cập nhật D3 và checklist thực nghiệm](../tests/mqtt-d3-2-2026-11-20.md#cập-nhật-xử-lý-d3-trên-mã-nguồn--23112026) phân tách phần đã kiểm chứng trên host và phần còn thiếu trên ESP32-S3. D3.2 vẫn PARTIAL. Bước tiếp theo: chuẩn bị nạp app-only qua quy trình bảo toàn vùng flash, ghi UART liên tục, đo baseline bộ nhớ/RTT, rồi thử reconnect/nghẽn outbox và cô lập nguồn/cáp/serial. Giữ nguyên pinout LCD/loa; không commit/push trong phiên.


## 26. Backend MQTT D4.1 — 23/11/2026

Trên nhánh `features/backend-mqtt-d4`, đã thêm adapter MQTT/TLS tùy chọn, heartbeat trực tiếp/stale 45 giây, transaction command/outbox và dispatcher một worker. Migration 002 chỉ thêm bảng/index, giữ schema 001 và các CHECK. API ánh xạ `flushed`↔`acknowledged`, `timed_out`↔`expired`; PUBACK chỉ là sent. Giữ guard admin loopback/token/claim, chưa có ownership nhiều người dùng (D5.2). WebSocket mặc định vẫn hoạt động với schema v1/v2, không đồng thời nhận điều khiển qua WS khi bật MQTT.

Đã build và test local qua broker TLS giả lập/simulator D2.2 cùng MariaDB thử riêng; [báo cáo D4.1](../tests/mqtt-d4-1-2026-11-23.md) ghi lệnh, phạm vi và rủi ro không replay khi crash giữa đánh dấu dispatched/publish. Chưa nâng DB đang dùng, chưa kết nối EMQX/ESP32-S3 thật, không flash/serial/commit/push. Bước tiếp theo: đối chiếu registry/claim và ACL thật trước nghiệm thu EMQX, rồi D4.2 cho sự kiện `device.test`; giữ toàn bộ pinout LCD/loa.


## 27. Sự kiện thử và xác nhận lưu DB D4.2 — 23/11/2026

Đã chốt wire contract trước khi hai worker song song sửa các thư mục riêng: events `device.test` và event-acks `accepted`, QoS 1/retain tắt; thêm migration 003 `device_events` append-only/dedup, không dùng access_events. Backend chỉ ACK sau transaction commit; lỗi DB/conflict không ACK, retry bản trùng đúng nội dung được ACK lại. Firmware chọn nút portal có token/AP guard và cooldown, không đổi BOOT giữ 3 giây; FIFO RAM 8 mục, retry 5 giây/tối đa 10 lần hoặc 120 giây, không bền qua mất nguồn. Firmware yêu cầu cả commands/event-acks SUBACK QoS1 và presence PUBACK trước online.

Cross-check chỉ đọc không tìm thấy P0/P1; Root sửa P2 ACK sát tuổi dựa vào thời điểm nhận frame thay vì thời điểm main xử lý và reviewer xác nhận lại. Root build TS/Vite, 47/47 test MariaDB tạm, host firmware và cross-wire C++/TypeScript đạt; hai build ESP-IDF 5.4.3 MQTT/WebSocket sau sửa đều đạt. Script local nhận schema v3 nhưng không tự nâng dữ liệu cũ. [Báo cáo D4.2 và checklist](../tests/mqtt-d4-2-2026-11-23.md), [giao thức và ACL cần thêm](../reference/kit-console-mqtt-protocol.md#d42--sự-kiện-thử-devicetest-và-ack-sau-commit) ghi rõ phần local và phần chưa thử.

Chưa sửa ACL EMQX thật, chưa chạy migration lên DB đang dùng, chưa flash hoặc mở serial; không commit/push. Bước tiếp theo: cấp bốn quyền ACL mới trong môi trường thử, đối chiếu registry/claim/schema v3, rồi nạp app-only bằng script bảo vệ để nghiệm thu sự kiện thật/DB lỗi/mất ACK và bộ nhớ trên bo. Giữ nguyên 001/002, partitions.csv và pinout LCD/loa.


## 28. Đăng nhập và Web Console hai chiều D5 — 24/11/2026

Đã triển khai Phần 1–3 D5. Migration 004 bổ sung tài khoản, phiên và ownership riêng với quyền cửa. Backend dùng cookie phiên, CSRF, origin cấu hình và giới hạn đăng nhập theo IP. CLI tạo tài khoản và gán/gỡ ownership khi backend dừng để dùng chung khóa MariaDB. React hiện hiển thị presence, lịch sử lệnh và sự kiện `device.test` theo tài khoản, với polling khoảng 1,5 giây. Cấu hình và cách dùng CLI nằm trong [README Kit Console](../../tools/kit-console/README.md#d5--đăng-nhập-và-quản-lý-kit-theo-tài-khoản).

TypeScript/Vite build đạt. Phiên này chỉ chuẩn bị mã và migration. Bước tiếp theo là Phần 4 do agent độc lập thực hiện trên MariaDB thử riêng, cập nhật fixture quản trị cũ và kiểm tra bảo mật, MQTT/WebSocket, sự kiện, LCD thật theo kế hoạch.


### Sửa hồi quy sau kiểm thử Phần 4

Bộ test chính thức dùng phiên web và ownership thay token quản trị cũ. Thêm tám ca D5 cho nâng v1/v2/v3, quyền SQL, CLI, cookie/CSRF, giới hạn đăng nhập, proxy và cô lập hai tài khoản. Build TypeScript/Vite đạt, MariaDB tạm và broker TLS giả lập đạt 55/55, không ca lỗi hoặc bỏ qua. Socket test đặt trực tiếp dưới `/tmp` để vừa giới hạn đường dẫn macOS.

Chế độ MQTT chặn đăng ký HTTP. Dùng WebSocket trong LAN để đăng ký và ghép nối kit trước khi chuyển sang MQTT. Login thành công xóa bộ đếm theo IP + username. Chỉ bật `KIT_TRUST_PROXY` sau proxy tin cậy. Web làm mới ngay sau thao tác và cho lọc sự kiện theo kit đã chọn. Bước tiếp theo là kiểm tra cấu hình proxy thực tế ở D6 và đối chiếu luồng web với LCD trên bộ kit thật. Phiên này chỉ dùng dịch vụ thử cục bộ.

## 29. OTA qua Wi-Fi — kiểm tra điều kiện kích hoạt

Layout hiện tại đặt `otadata` tại `0xD000–0xEFFF`, nằm trong vùng bảo vệ
`0x00000–0x1FFFF`. ESP-IDF 5.4.3 cập nhật vùng này khi chọn ô boot, xác nhận
app mới hoặc rollback. Bản build D4.2 được lưu cục bộ có tùy chọn rollback
tắt. Cấu hình đó không chứng minh bootloader nào đang chạy trên bo.

Đã chuẩn bị hợp đồng MQTT dự kiến và bộ kiểm tra header ESP32-S3, kích thước,
đối chiếu digest cho luồng tải thử qua host. Chờ quyết định có cho phép API
OTA chính thức cập nhật duy nhất `otadata` hay không, cùng bằng chứng khả
năng rollback của bootloader trên thiết bị đích. Chưa có luồng tải OTA,
endpoint, UI hoặc cơ chế kích hoạt. Không nạp flash hoặc truy cập database
đang vận hành trong bước chuẩn bị này.

### Triển khai sau khi chốt ngoại lệ otadata

Đã bổ sung task HTTPS/ghi ô không hoạt động, kiểm tra ảnh trước khi chọn ô, tự kiểm 60 giây và báo kết quả qua MQTT. Ngoại lệ chỉ áp dụng cho API OTA chính thức cập nhật `otadata`. Rollback bật trong cấu hình build MQTT; kích hoạt OTA mặc định tắt và yêu cầu bo có bootloader đang cài đã xác minh, ô hiện hành `VALID`. Không sửa bootloader đã cài, layout, NVS, phy_init hoặc pinout.

Backend có migration 005, kho release ngoài Git, token HTTPS một lần, ownership/CSRF và hàng đợi OTA qua MQTT. Web cho lưu ảnh, xem SHA-256, xác nhận kích hoạt và theo dõi boot/phiên bản. Bước tiếp theo là triển khai thử trên HTTPS và xác minh trên bo đủ điều kiện theo [hướng dẫn OTA](../../tools/kit-console/README.md#ota-qua-wi-fi). Phiên này không nạp firmware hay áp dụng migration cho database đang vận hành.

Kiểm tra phần mềm: 5 nhóm host OTA đạt, build MQTT/rollback bằng ESP-IDF
5.4.3 đạt với ảnh app 0.2.0 dung lượng 1.276.352 byte và dấu tương thích
MQTT/rollback đúng vị trí. TypeScript/Vite đạt. MariaDB tạm và broker TLS
giả lập đạt 59/59, gồm quyền upload/kích hoạt, hash/size, token một lần và
đối chiếu presence boot mới. Chưa xác minh OTA hoặc rollback trên bo.

## 30. Nghiệm thu phần cứng D4.2 và D5 trên bo thật — 24/11/2026

Người dùng đã cấu hình ACL `events`/`event-acks` trên EMQX, cung cấp cấu hình MQTT ngoài Git và yêu cầu nạp app-only bản `0.2.0` lên bo ESP32-S3 thật để nghiệm thu luồng hai chiều local. Không commit/push; giữ nguyên pinout LCD/loa, `partitions.csv` và database `door_local` cũ.

- Đã nạp app-only `0.2.0` (`1.276.352 byte`) vào `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh`; `verify_flash` đạt và SHA-256 vùng bảo vệ `0x00000–0x1FFFF` trùng khớp 100% trước/sau nạp.
- UART sau boot xác nhận `running_partition=ota_0`, `app_version=0.2.0`, `esp_ota_get_state_partition=ESP_OK`, `state=VALID (2)`, PSRAM 8 MiB OK, `min_internal=198.815 byte`, giữ nguyên Wi-Fi/EMQX trong NVS và xác thực TLS thành công.
- Đã tạo database riêng `door_mqtt_local` (schema v5, tài khoản runtime tối thiểu `kit_mqtt_local`), tạo tài khoản web `thang` và gán ownership cho `kit-01`. Backend D5 chạy local tại `http://localhost:8080` nối EMQX TLS nhận `kit-01` trực tuyến (`presence=online`, `ota_state=ready`).
- Đã xác minh thực tế 2/2 lệnh tiếng Việt từ Web Console đạt `pending → sent → flushed` và hiển thị đúng trên LCD thật; 1 sự kiện `device.test` phát từ portal trên bo đi qua EMQX vào `device_events`, trả `event-acks` và hiện trên Event Feed của Web Console. Chi tiết: [Báo cáo nghiệm thu 24/11/2026](../tests/mqtt-d5-hardware-2026-11-24.md).

Bước tiếp theo: triển khai D6 (`https://iot.vuquangthang.xyz` qua Mắt Bão + Cloudflare Named Tunnel) và nghiệm thu khác mạng 4G/5G, chạy đủ loạt 20 lệnh/video và 100 lệnh/soak 2 giờ ở D7, đồng thời thử OTA thật sang `ota_1` khi sẵn sàng.

## 31. Nghiệm thu D1.2 và D6 (Domain HTTPS + 4G/5G khác mạng) — 25/11/2026

- Đã kiểm tra Cloud Hosting Mắt Bão (`s88d124`, `103.138.88.124`): có Node.js App, MariaDB và SSL nhưng firewall outbound chặn cổng `8883` (`Connection refused`, `errno=111`). Chốt **Phương án B**: Backend Fastify + MariaDB local trên Mac + Cloudflare Named Tunnel (`kit-console-iot`, tạo bằng CLI Free không nhập thẻ). Đã sao lưu bản ghi DNS gốc Mắt Bão trước khi chuyển Nameserver sang Cloudflare.
- Đã cấu hình `https://iot.vuquangthang.xyz` cùng origin tới `127.0.0.1:8080` (`KIT_WEB_ORIGIN=https://iot.vuquangthang.xyz`, `KIT_TRUST_PROXY=1`), MariaDB chạy Unix socket `--skip-networking`, cấu hình tunnel lưu ngoài Git tại `.local/kit-console/cloudflared/config.yml` (`chmod 600`). Xác minh từ Internet: `GET /` `HTTP/2 200`, `GET /api/auth/me` `401` + `no-store`, sai `Origin` bị chặn `403 ORIGIN_INVALID`.
- Đã nghiệm thu điều khiển khác mạng từ điện thoại **4G/5G** (tắt Wi-Fi) sang bo **ESP32-S3 (`kit-01`)** trên Wi-Fi riêng: **10/10 lệnh** tiếng Việt đạt `acknowledged`/`flushed` (~1,1–1,2 s), **1/1 sự kiện `device.test`** (`d5ff742b2f5192e0de1b7ddcd39bd80d-1`) lưu vào `door_mqtt_local.device_events` và hiện trên Event Feed; kiểm tra dừng và khởi động lại cả backend và tunnel kết nối lại thành công (`HTTP/2 200`, heartbeat cập nhật, không replay lệnh cũ). Chi tiết và runbook: [Báo cáo nghiệm thu D6 ngày 25/11/2026](../tests/mqtt-d6-domain-4g-2026-11-25.md).
- Lưu ý vận hành: máy Mac và `cloudflared` phải đang bật khi truy cập domain công khai; giữ nguyên pinout LCD/loa, firmware và không commit/push khi chưa có yêu cầu.
- Bước tiếp theo: thực hiện **Ngày 7 (D7.1 & D7.2)** — chạy 100 lệnh / soak 2 giờ, kiểm tra các ca lỗi, tổng hợp video 3–5 phút và báo cáo tuần 1, lập backlog chuyển sang nhận diện khuôn mặt cục bộ / PIN / khóa (và thử OTA thật sang `ota_1` khi sẵn sàng).

## 32. Công cụ kiểm thử tự động và nghiệm thu OTA `0.2.1` trên bo thật — 27/11/2026

- Đã xây dựng công cụ kiểm thử tự động [verify-cli.ts](../../tools/kit-console/src/verify-cli.ts) và script điều phối [auto-test.sh](../../scripts/auto-test.sh) (3 chế độ `local`, `live`, `d7-full`) kèm bộ test [verify-cli.test.ts](../../tools/kit-console/test/verify-cli.test.ts). Chạy `--mode local` đạt trọn 5 bước: host C++ firmware (`state-test` 11 nhóm + `ota-image-test` 5 nhóm), simulator D2.2, build TypeScript/Vite, quét rò rỉ bundle và **62/62** test tích hợp MariaDB tạm + TLS MQTT + Auth + OTA + E2E `verify-cli`.
- Đã build ảnh app `0.2.1` (`1.276.352 byte`, SHA-256 `db4341ec...`) và nghiệm thu thành công **OTA qua Wi-Fi thật** trên bo ESP32-S3 (`kit-01`) qua `https://iot.vuquangthang.xyz` (`KIT_OTA_ORIGIN` bật, Cloudflare Named Tunnel): bo tự tải qua HTTPS một lần, xác minh, cập nhật `otadata`, tự khởi động lại lên bản `0.2.1` và tự online lại trên EMQX mà không mất NVS Wi-Fi/MQTT.
- Đã chạy `auto-test.sh --mode live` trực tiếp vào `https://iot.vuquangthang.xyz` sau OTA: đạt **17/17 ca** (bảo mật/CSRF/Origin/logout, biên payload/oversize/JSON lỗi, `"Xin chào Thắng"`, duplicate idempotent, `409 ID_CONFLICT`, Event Feed và 5/5 lệnh loạt ổn định với `p50=1.722 ms`, `p95=1.926 ms`). Chi tiết và giới hạn: [Báo cáo 27/11/2026](../tests/ota-and-live-verify-2026-11-27.md).
- Giới hạn còn lại: chưa thử kịch bản rollback thật bằng cách ngắt Wi-Fi > 60 s lúc boot, chưa kèm log UART ở phiên `0.2.1`, chưa chạy loạt 100 lệnh / soak 2 giờ (`--mode d7-full`) và quay video bàn giao D7.2. Bước tiếp theo: chạy D7.1 đầy đủ (100 lệnh / 2 giờ + các ca lỗi) hoặc chuyển sang Luồng B (camera và nhận diện khuôn mặt cục bộ).

## 33. Nâng cấp giao diện Web Console — 29/11/2026

- Đã thiết kế lại giao diện Web Console tại `tools/kit-console/web/` (`index.html`, `style.css`, `main.tsx`, thêm `icons.tsx`) theo hướng Dark Hardware Ops (design tokens CSS, không thêm dependency npm, không tải font/CDN ngoài để giữ tương thích LAN không cần WAN).
- Cải thiện bố cục và UX: màn hình đăng nhập căn giữa, thanh tiêu đề dính kèm trạng thái đồng bộ trực tiếp, dải KPI 4 chỉ số, không gian làm việc 2 cột (danh sách kit tự chọn kit đầu tiên bên trái + bảng điều khiển LCD có thanh đo tiến độ 128 byte UTF-8, khu vực nguy hiểm tách riêng và bảng OTA 2 bước có thanh tiến độ bên phải), bảng lịch sử lệnh và sự kiện có badge trạng thái kèm icon SVG (không chỉ dựa vào màu), skeleton/empty states, focus-visible và `prefers-reduced-motion`. Giữ nguyên toàn bộ hợp đồng API, CSRF, cookie phiên, polling 1,5 giây và xác nhận thao tác nguy hiểm; không sửa backend, database, firmware hay pinout LCD/loa.
- Kiểm tra phần mềm đạt: `npm run build --prefix tools/kit-console` (`tsc --noEmit` + Vite build `322ms`) và `bash scripts/auto-test.sh --mode local --skip-mariadb` đạt 4/4 bước (host C++ firmware, simulator MQTT D2.2, TypeScript/Vite build, quét rò rỉ bundle `dist`). Chưa chạy lại bộ test tích hợp MariaDB tạm hoặc kiểm tra trực quan trên trình duyệt/điện thoại thật và bo ESP32-S3 trong phiên này. Không commit/push.
- Đã bổ sung script gom 1 lệnh `scripts/kit-console-tunnel.sh` (`start|stop [--all]|restart|status|logs`, `umask 077`, PID/log dưới `.local/kit-console/tunnel-runtime/`) để khởi động trọn bộ MariaDB local + Backend MQTT/TLS + Cloudflare Named Tunnel cho `https://iot.vuquangthang.xyz`; đã kiểm tra cú pháp `bash -n` và chạy thật xác nhận cả 3 thành phần `RUNNING` (`HTTP 200`).
- Bước tiếp theo: khởi động backend/browser kiểm tra thực tế trên desktop và mobile (320px/768px/1024px/1440px), sau đó tiếp tục D7.1 hoặc Luồng B theo mục 32.

## 34. Cắt kernel ESP-DL (B0) và nghiệm thu `face-smoke` B1 trên bo thật — 30/11/2026

- Sau khi chốt B0 (Phương án 1: `FLASH_RODATA` giữ nguyên bảng phân vùng và OTA), đã trích xuất `firmware/face-smoke/main/face_models.compile_req.yml` (`6` ops, `10` kernels `tie728`) và bật `esp_dl_compile_add_yml()` trong `firmware/face-smoke/main/CMakeLists.txt`. Dung lượng `face_model_smoke.bin` giảm từ `3.321.584 B` xuống **`2.493.072 B`** (`-828.512 B` / `-24,94%`), kéo ước tính bản tích hợp với `kit-console` từ lố `68 KB` về **dư `~742 KiB` trong ô OTA `4.128.768 B`**.
- Đã chuyển ô boot của bo từ `ota_1` (`0.2.1`) về `ota_0` bằng 1 lượt OTA hợp lệ (`0.2.2`), nạp bản `face_model_smoke` đã cắt kernel vào `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh` (SHA-256 vùng bảo vệ `0x00000–0x1FFFF` trùng khớp 100% trước/sau nạp) và thu log UART thật tại `.local/face-smoke-session/b1-uart-trimmed.log`.
- **Kết quả B1 đạt `SMOKE_PASS`**: `detection p50 = 40,231 ms / p95 = 40,242 ms`, `feature (MFN_S8_V1) p50 = 250,731 ms / p95 = 250,734 ms`, tổng pipeline **`p50 = 290,963 ms / p95 = 290,966 ms`**, `free_internal = 283.811 B`, `min_internal = 235.747 B`, `free_psram = 4.478.512 B`. Chi tiết tại [esp-face-smoke.md](../benchmarks/esp-face-smoke.md). Sau đo đã nạp trả `kit-console 0.2.2` về `ota_0 (0x20000)`. Không sửa `partitions.csv`, pinout LCD/loa hay commit/push Git.
- Bước tiếp theo: **B2 — Tích hợp Camera OV3660** (xác minh pinout camera thật, sensor ID, hướng/màu, vòng đời framebuffer và thử 0/1/nhiều mặt).

## 35. Nghiệm thu Camera OV3660 + Phát hiện mặt trực tiếp (B2) — 01/12/2026

- Trên nhánh mới `features/camera-face-b2` (tách từ `main` sau PR #8), đã thêm module `firmware/face-smoke/main/camera_ov3660.hpp/.cpp` (pinout đúng datasheet `esp32-s3-cam-pinout.png` & vendor `bread-compact-wifi-s3cam`, `static_assert` chống trùng 9 chân LCD/loa, RAII `cam::Frame` chống rò framebuffer), Kconfig `CONFIG_FACE_SMOKE_CAMERA_B2` và lệnh `bash scripts/face-smoke.sh build-b2` (`espressif/esp32-camera 2.1.4`, QVGA `320×240` `RGB565`, `2` buffer trong PSRAM).
- Đã nạp app-only `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh` (SHA-256 vùng `0x00000–0x1FFFF` trùng khớp 100%) và đo trực tiếp trên bo ESP32-S3 thật (log lưu ngoài Git tại `.local/face-smoke-session/b2-camera-uart-4rot.log`):
  - Xác nhận sensor thật **`OV3660` (`PID = 0x3660`, I2C `0x3c`)**, định dạng màu **`DL_IMAGE_PIX_TYPE_RGB565BE`**, hướng gốc **`vflip = 0`, `hmirror = 0`, `rot = 0°`** (`13/13` khung bắt mặt ở góc `0°`, `score = 0.97–1.00`, `3/3` vector 512D `norm2 = 1.000`).
  - Đạt **`CAM_B2_PASS`**: `45/45` frame (`fail = 0`), `det_p50 = 35,40 ms`, `det_p95 = 41,98 ms`, `feat = 251,3 ms`, **`delta_psram = 0 B`**, `delta_int = +64 B` (không rò bộ nhớ), `min_internal = 193.207 B` (`~188,7 KiB`), `largest_dma = 131.072 B`, `free_psram = 4.297.460 B` (`~4,10 MiB`).
- Sau đo đã nạp trả `kit-console 0.2.2` về `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --require-mqtt`. Không sửa `kit-console/partitions.csv`, `board.hpp` hay pinout LCD/loa; chưa commit/push.
- Giới hạn & Bước tiếp theo: lượt đo thực tế mới ghi nhận 0 mặt và 1 mặt thật (`fmulti = 0`, sẽ kiểm tra thêm nhiều mặt cùng lúc ở B3). Mốc tiếp theo là **B3 — Face Service (Enroll / Match / Unknown + ánh xạ `template_id → user_id` an toàn sau xóa)**.

## 36. Tự phục hồi phiên MariaDB và kiểm tra DB của backend — 02/12/2026

- Kit Console kiểm tra phiên trước khi gửi truy vấn. Khi phiên mất, các yêu cầu dùng chung một lần nối lại. Phiên mới thiết lập UTC, lấy lại `GET_LOCK` và xác nhận schema đang dùng trước khi chạy SQL. Transaction giữ nguyên phiên từ đầu đến cuối. Câu lệnh đã gửi không tự phát lại khi kết quả chưa rõ.
- Thêm `GET /api/health` kiểm tra DB và hiển thị kết quả riêng trong `scripts/kit-console-tunnel.sh status`. Phản hồi không lưu cache và không đưa chi tiết kết nối ra ngoài. Hướng dẫn tại [README Kit Console](../../tools/kit-console/README.md#chạy-local).
- Build TypeScript/Vite và kiểm tra cú pháp Bash đạt. MariaDB tạm đạt 68/68 ca, gồm 6 ca mới về mất phiên, truy vấn đồng thời, rollback, tranh khóa, đóng Store và dừng/bật lại MariaDB. `auto-test.sh --mode local` đạt 5/5 bước.
- Bước tiếp theo là quan sát `status` khi máy Mac thức dậy trong phiên D7.1. Chưa thử sleep/wake thật hoặc kiểm tra qua domain và bo trong phiên sửa này.

## 37. Nghiệm thu FaceService B3.1 & B3.2 trên ESP32-S3 thật — 02/12/2026

- Trên nhánh `features/camera-face-b3` (tách từ `features/face-service-b3-1` có `kit::FaceService` C++17 B3.1), đã hoàn thiện harness B3.2 (`firmware/face-ai/main/face_b3_harness.hpp/.cpp`, `--profile b3`, task stack `16.384 B`, buffer embedding đặt vùng tĩnh ngoài stack, UART0 `115200` baud). Build `face_ai.bin` đạt **`2.616.352 / 4.128.768 B`** (dư ~`1,44 MiB`), `test_firmware_registry.py` đạt `10/10`, `auto-test.sh --mode local --skip-mariadb` đạt `6/6`.
- Đã kiểm tra chỉ-đọc `otadata` (`ota_0 seq=3 VALID`), nạp app-only `0x20000` qua `scripts/flash-kit-app-only.sh --confirm-app-only` (SHA-256 vùng `0x00000–0x1FFFF` khớp 100%: `6610a282...`) và đo trực tiếp trên bo ESP32-S3 thật (**đạt 5/6 ca**):
  - **Ca 1 (`selftest` + parser):** `B3_SELFTEST PASS`, giữ nguyên kho chính `count=0 next_id=1`.
  - **Ca 2 (`u01`):** Enroll `tid=1..5`, `match 5` đạt **5/5 `MATCHED user=u01`** (`best = 0.85–0.91`).
  - **Ca 3 (trống & người lạ):** `NO_FACE` (`feat_ran=0`) và **`UNKNOWN`** (`best = 0.10–0.13`), không tự enroll.
  - **Ca 4 (xóa/thêm không lệch ID + `AMBIGUOUS` / `USER_LIMIT`):** `u02 (tid=6)` → `del 1` → `u03 (tid=7)` tăng đơn điệu; `match u02` giữ đúng `tid=6` (`best = 0.81, margin = 0.69`); trùng mặt `u01/u03` trả **`AMBIGUOUS`**; quá 5 mẫu trả **`USER_LIMIT`**.
  - **Ca 6 (`match 100`, 5 lô, `errors = 0`):** Lô `f1 = 83/100` đạt **`delta_int = 0 B`, `delta_psram = 0 B`**, `min_int = 165.943 B`, `largest_dma = 104.448 B`, `stack_hwm = 10.912 / 16.384 B`, `det_p50 = 40,40 ms`, `det_p95 = 41,76 ms`, `feat_p50 = 253,74 ms`.
- Đã nạp trả `kit-console 0.2.2` về `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`. Không sửa `kit-console/partitions.csv`, `board.hpp` hay pinout LCD/loa.
- **Giới hạn & Bước tiếp theo:** Bỏ qua **Ca 5 (`fmulti` 2 mặt thật cùng lúc)** trên bo do chỉ có 1 người thử (logic nhiều mặt đã đạt host unit test B3.1). Mốc tiếp theo là **B4 — Kho mẫu bền vững (model version/checksum, không tự format khi hỏng, giữ mẫu qua reboot)**.

## 38. Kiểm tra mã nguồn và host sanitizer trong CI — 03/12/2026

- Thêm hai job CI kiểm tra mã nguồn/pinout và build Web Console/chạy host test OTA với ASan/UBSan. Cấu hình ClangFormat chỉ áp dụng cho file C/C++ thay đổi trong PR. Cách chạy local và phạm vi kiểm tra nằm trong [hướng dẫn build và CI](../how-to/build-va-ci.md).
- Trên máy local, build TypeScript/Vite, pinout (10 GPIO), 2 test pinout, 10 test registry và test OTA với ASan/UBSan đều đạt. Bước tiếp theo là xác nhận lượt chạy GitHub Actions, gồm Gitleaks và Cppcheck. Lượt này chưa build ESP-IDF hoặc thử trên bo.

## 39. B4 — Kho mẫu khuôn mặt bền vững (03/12/2026)

- Tách 256 KiB cuối flash thành phân vùng `face_store`. `FaceStore` dùng hai slot dữ liệu KFDB v1, hai sector metadata KFDM v1, ghi hai pha và khóa nhận diện khi phát hiện rollback, commit chưa rõ hoặc wipe dở. Harness B4 có UART0 115200 và mã tiêm lỗi riêng cho kiểm thử. [Hướng dẫn B4](../../firmware/face-ai/README.md#b4--kho-mẫu-khuôn-mặt-bền-vững)
- Kiểm thử host dùng ASan/UBSan, mô phỏng flash NOR và 2.048 đầu vào fuzz xác định. Build B4 đạt **2.632.048 / 4.128.768 B** trong `ota_0`, kiểm tra model nhúng và SHA-256 của schema đạt. Build B3 và Kit Console đạt, gồm kiểm tra T23 trên artifact Kit Console. Core và backend dùng C++17. Harness giữ chuẩn C++ của ESP-IDF 5.4.3 do các header ESP-DL đã ghim dùng cú pháp C++20 trở lên.
- Rà soát đã bổ sung phục hồi xóa slot cũ bị ngắt, khóa kho nếu có footer đã commit nhưng payload mới bị hỏng, và từ chối snapshot thiếu cả hai bản metadata.
- **Nghiệm thu phần cứng B4.0 & B4 trên ESP32-S3 thật (03/12/2026):**
  - Đã kiểm tra chỉ-đọc `otadata` (`ota_0 seq=3 VALID`), sao lưu toàn flash 16 MiB ngoài Git (SHA-256 `ddb7da47...`, xác nhận `0xFC0000–0xFFFFFF` trống 100% `0xFF`) và chạy `scripts/migrate-partition-table-face-store.sh` chỉ ghi `3.072 B` tại `0x8000` (`verify_flash` đạt, SHA-256 `0x0000–0x7FFF` và `0x9000–0x1FFFF` khớp 100%). Reset xác nhận `kit-console 0.2.2` vẫn boot bình thường (`state=VALID`, giữ nguyên NVS Wi-Fi, nhận IP STA `192.168.16.30`).
  - Đã nạp app-only `face_ai.bin` B4 (`2.632.048 B`, SHA-256 `51217c49...`) vào `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --confirm-app-only` (SHA-256 vùng bảo vệ `0x00000–0x1FFFF` khớp 100%: `d576406c...`).
  - Đạt **7/7 ca nghiệm thu trên bo thật** (log lưu ngoài Git tại `.local/nghiem-thu-bo/2026-12-03-b4-hw/b4-uart-session.log`, `0600`):
    - **Khởi động & `selftest`:** `B4_READY health=HEALTHY store=EMPTY epoch=1`, `B4_SELFTEST PASS`.
    - **Ca 1 (Reboot giữ mẫu + match):** `enroll u01` (`tid=1,2`, `gen=1,2`) → hard-reset RTS → giữ đúng `count=2 next_id=3 slot=B`, `match 3` đạt **3/3 `MATCHED user=u01`** (`epoch=5 gen=2`).
    - **Ca 2 (Xóa vật lý F09 + không lệch ID + reboot):** `del 1` và `deluser u01` đều xác nhận `slot=B state=EMPTY` (xóa vật lý slot cũ), `enroll u03` tăng đơn điệu `tid=3 next_id=4`, sau hard-reset `list` chỉ còn `u03 (tid=3)` và `match` trả **`MATCHED user=u03 tid=3 epoch=6 gen=5`**.
    - **Ca 3 (`UNCOMMITTED` Pha 1 + T11):** có dữ liệu (`gen=2 slot=B`) + `fault uncommitted A` → sau hard-reset giữ `health=HEALTHY gen=2 slot=B`; ở lần ghi đầu khi kho rỗng (`T11`), `fault uncommitted A` → sau 2 lần hard-reset giữ `health=CORRUPT match_allowed=0`, không tự format.
    - **Ca 4 (Chống rollback quyền F01):** có 2 generation (`slot=B gen=2`, `slot=A gen=3`) + `fault corrupt A` → sau 2 lần hard-reset đều khóa **`health=RECOVERED_UNTRUSTED match_allowed=0 reason=ROLLBACK_DETECTED`**, `match` trả `STORE_UNHEALTHY`, không tự format.
    - **Ca 5 (`MODEL_MISMATCH` CRC hợp lệ):** `fault model A` → sau hard-reset khóa **`health=MODEL_MISMATCH match_allowed=0`**, `match` trả `STORE_UNHEALTHY`.
    - **Ca 6 (`WIPE_PENDING` F06):** `fault wipe-pending` → sau hard-reset giữ **`health=WIPE_PENDING match_allowed=0`**, chặn `match`; chạy `wipe confirm` hoàn tất xóa sạch và tăng `epoch` (`3 → 4`).
    - **Ca 7 (Bộ nhớ & dọn sạch):** khi MFN đã nạp (`feat_loaded=1`), `free_int=205.559 B`, `min_internal=157.111 B`, `largest_dma=94.208 B`, `free_psram=4.284.952 B`, **`delta_int=0 B`, `delta_psram=0 B`**, `stack_hwm=9.496–9.720 / 16.384 B`; kho `face_store` đã được `wipe confirm` sạch (`epoch=7`).
  - Đã nạp trả `kit-console 0.2.2` (MQTT, `1.276.352 B`, SHA-256 `8b5255c9...`) về `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` (SHA-256 vùng bảo vệ `0x00000–0x1FFFF` khớp 100%: `d576406c...`). Không đổi pinout LCD/loa/camera; chưa commit/push Git.
  - **Giới hạn & Bước tiếp theo:** Chưa thực hiện rút cáp nguồn USB vật lý đúng thời điểm đang lập trình flash (`T22`); tích hợp chéo `FaceStore` + camera + MQTT + LCD trong cùng firmware `kit-console` cùng `HMAC-SHA256` thuộc **Mốc B5**.

## 40. B5.0 — Hợp đồng MQTT v1.1 và ngân sách build tích hợp (04/12/2026)

- Chốt wire format B5, giữ năm topic/12 rule ACL và khả năng đọc firmware `0.2.2`. Fixture JSON chung có mẫu ranh giới TTL, độ dài UTF-8, khóa trùng, kết quả và ACK. `result_expires_at` là hạn theo dõi ở Backend. [Giao thức MQTT v1.1](../reference/kit-console-mqtt-protocol.md#b5--lệnh-và-sự-kiện-nhận-diện-khuôn-mặt)
- Profile `face` liên kết thực OV3660, ESP-DL cắt còn 6 op và 10 kernel, cùng `FaceService` và `FaceStore`. Probe chỉ đọc chẩn đoán kho, chưa quảng bá capability hay xử lý lệnh Face. Bản mặc định và MQTT tắt Face. Bảng phân vùng B4.0 và chín chân LCD/loa giữ nguyên.
- Build/verify ESP-IDF 5.4.3 đạt cả ba bản. `ota_0` có **4.128.768 B**. Bản Face `-Os` dùng **3.543.984 B**, dư **584.784 B**. Bản MQTT dùng **1.262.784 B**, dư **2.865.984 B**. Bản mặc định dùng **1.134.624 B**, đúng bằng bản đối chứng trước thay đổi, dư **2.994.144 B**. T23, DIO và bảng phân vùng đạt cho cả ba. Ba model nhúng và SHA-256 `EmbeddingSchema` đạt ở bản Face.
- Thử riêng `-O2` đạt **3.688.000 B**, dư **440.768 B**, tăng **144.016 B** so với `-Os`. Giữ `-Os` cho profile Face. Bản này dùng **160.767/341.760 B DIRAM tĩnh** và **16.383/16.384 B IRAM** theo `idf.py size`. Phần DIRAM còn lại theo map là **180.993 B** trước cấp phát runtime.
- Pinout, registry, hai bộ host test, JSON, ClangFormat 18, Ruff, ShellCheck và build lại B4 đều đạt. Cppcheck 2.22 trả mã 1 với bốn cảnh báo khởi tạo có sẵn trong harness B3 và `mqtt_transport.hpp`. Lượt chạy trên HEAD cùng công cụ trả đúng bốn cảnh báo đó.
- B5.1 cần chốt cách giữ một trang `face.catalog` có thể dài hơn record KFEO 256 B, vẫn bảo toàn ID khi phát lại và dung lượng dành riêng cho kết quả lệnh. Heap nội, khối DMA, PSRAM, stack và thời gian chạy khi camera/model cùng hoạt động với MQTT/TLS, LCD/portal hoặc OTA cần đo trên bo ở B5.5. Phiên này chỉ build và kiểm tra trên máy.

## 41. B5.1 — Core xác thực kho, KFEO và MQTT Face v1.1 (04/12/2026)

- Core C++17 xác thực streaming KFDM/KFDB/KFCM/KFEO qua mbedTLS trên ESP32-S3 và OpenSSL EVP_MAC trên host. Kho B4 rỗng đã xác minh chuyển cả hai bản Meta sang HMAC, giữ epoch và tiếp tục được sau ngắt nguồn. Kho B4 còn dữ liệu khóa nhận diện đến khi wipe phục hồi có xác nhận. Harness B4 dùng CRC tường minh. [Golden vector nhị phân](../../tests/fixtures/face-store-v1-golden.hex)
- KFEO giữ 4 vị trí cho kết quả lệnh và 28 cho Watch/test. Bản sao được xác minh trước khi erase. ACK ứng dụng ghi marker riêng một lần. Quota 200 lượt ghi offline theo ngày UTC đi cùng record xác thực mới nhất. Catalog chỉ giữ một trang RAM. Core đã có kiểm khung enroll, đếm giữ yên 3 giây, đối chiếu cả ba cặp embedding, kiểm hợp đồng MQTT và cache lệnh từ lúc xếp hàng. [Giao thức MQTT v1.1](../reference/kit-console-mqtt-protocol.md#b5--lệnh-và-sự-kiện-nhận-diện-khuôn-mặt)
- ESP-IDF 5.4.3 build/verify cả bốn cấu hình. Kit Face dùng **3.545.328 B**, tăng **1.344 B** so với B5.0 và dư **583.440 B** trong ô OTA. MQTT dùng **1.263.536 B**, mặc định **1.134.624 B**, harness B4 **2.640.096 B**. Cả hai bộ host ASan/UBSan đạt, gồm 49 vector MQTT, 4 vector RFC 4231, 7 vector nhị phân và mô phỏng mất điện. Pinout, registry và lint đạt ngoại trừ Cppcheck main trả đúng bốn cảnh báo cũ trên HEAD.
- B5.2 nối worker Core 1, khóa `face_sec/hmac_k1` và dấu mốc HMAC bền bên ngoài `face_store`, lưu bộ đếm bỏ mục, dùng ID boot 16 hex, kiểm chỗ cho kết quả trước khi đổi kho rồi nối BOOT, OTA arbiter và `FaceIdIndicator`. Trường hợp hai sector cùng có mục sống và hết chỗ sao chép phải đợi ACK/hết hạn. Sau cold boot không thể biết tuổi tắt nguồn của bản tin trước SNTP. Build hiện tại liên kết HMAC của probe và biên dịch core mới. Đo heap/stack sau nối luồng đầy đủ và nghiệm thu flash trên thiết bị ở B5.5.

## 42. B5.2–B5.3 — Firmware runtime, MariaDB v6 và tích hợp MQTT (04/12/2026)

- B5.2 đã nối worker `kit_face` Core 1, khóa NVS `face_sec`, Watch, enroll hai pha bằng nút BOOT, Outbox KFEO, phân xử OTA và giao diện LVGL. Build/verify ESP-IDF 5.4.3 của bản Face dùng **3.718.656 B**, còn **410.112 B** trong `ota_0`, **185.569 B** DIRAM tĩnh và **1 B** IRAM. Bản mặc định, MQTT và harness B4 cũng đã build/verify ở B5.2.
- B5.3 thêm sáu bảng Face vào schema v6, danh bạ theo quyền sở hữu kit, khóa lệnh khi phát hiện thế hệ kho lùi hoặc có lệnh chưa xác nhận, và các API đọc/điều khiển Face. Dedup và ghi nghiệp vụ cùng transaction MariaDB, ACK ứng dụng sau COMMIT. Tài khoản runtime vẫn chỉ cập nhật trạng thái xóa mềm.
- Khi còn trang catalog, Backend hoàn tất lệnh hiện tại, phát ACK sau COMMIT và tự xếp lệnh `face.sync` cho cursor tiếp theo nếu kit còn online, hỗ trợ Face và tài khoản còn quyền. Đã kiểm thử hai lệnh MQTT với 10 mẫu. Parser `results` nhận thêm `outbox_full`, `cancelled`, `counter_exhausted`. Hai cột `user_id` của mẫu và sự kiện nhận đủ 64 ký tự ASCII, giữ nguyên khóa ngoại của danh bạ. DB đã từng áp bản v6 cũ cần nâng riêng hai cột bằng quyền quản trị trước khi nhận ID dài.
- MariaDB tạm **10.6.28** và broker TLS mô phỏng đạt **79/79 ca**, gồm nâng v5 lên v6, quyền cột, phân trang, ID 64 ký tự, và kiểm xác nhận xóa trắng. Chưa dùng DB hay bo sản xuất cho lượt kiểm này.

## 43. B5.4 — Web Console Face AI (04/12/2026)

- Web chỉ bật thao tác Face khi kit online và quảng bá v1.1. Bản 0.2.2 hoặc kit vừa rollback vẫn dùng được điều khiển LCD, sự kiện thử và OTA theo luồng hiện có. Panel dùng cùng thiết kế Light Hardware Ops và chỉ gọi API cùng nguồn.
- Panel hiển thị trạng thái kho, camera, outbox, danh bạ theo kit, mẫu đang lưu, tiến trình đăng ký và lịch sử lệnh. Cảnh báo lùi kho có xác minh trước khi mở khóa. Lệnh chưa xác nhận khóa các thao tác sửa kho đến khi đối soát. Khi gặp `409 STALE_STATE`, Web tải lại trạng thái để người vận hành kiểm tra và xác nhận lại. Xóa trắng cần mở khung xác nhận và gõ đúng mã kit. Nhật ký phân biệt thời điểm kit ghi sự kiện và thời điểm máy chủ nhận, kể cả khi kit chưa đồng bộ SNTP.
- TypeScript/Vite, kiểm URL ngoài, host C++17 ASan/UBSan, fixture JSON, cú pháp Bash và ShellCheck đều đạt. Ba nhóm kiểm thử trình duyệt với API mô phỏng đạt, gồm capability 0.2.2, tiến độ BOOT, đối soát, xác minh rollback và xóa trắng hai lớp.
- **B5.5** còn nghiệm thu G4 trên ESP32-S3 thật với model/camera/MQTT/LCD/OTA chạy cùng nhau, 100 lệnh LCD, phiên theo dõi 2 giờ và đo heap/DMA/stack. G5 cần thử mất điện, mất mạng/broker/Backend/DB, mất ACK, phát trùng, outbox đầy và khôi phục kho. Chưa mở serial hay nạp bo trong B5.2–B5.4.

## 44. B5 — Hiển thị tên trên LCD khi nhận diện thành công (05/12/2026)

- Kit lưu tên từ lần enroll thành công gần nhất cho từng người trong NVS `face_labels/table`, riêng khỏi `face_sec`. Blob phiên bản 1 tối đa **2.226 B** trong phân vùng NVS 16 KiB. Mỗi tên tham chiếu một mẫu đại diện, ghép lại với `user_id` khi nạp bảng. Khi xóa mẫu đại diện và còn mẫu khác của cùng người, Kit chọn lại mẫu đại diện. Xóa người dùng, mẫu cuối hoặc wipe dọn tên tương ứng. KFDB v1, HMAC, layout và MQTT v1.1 giữ nguyên.
- LCD hiển thị “Đã nhận diện” và “Tên: …”. Mẫu cũ, tên rỗng, lỗi NVS hoặc blob sai phiên bản, epoch hay generation dùng “ID: …”. Kit ưu tiên kho mẫu khi mất điện giữa hai lần ghi. Nếu hai mốc không khớp khi boot, Kit bỏ cả bảng tên và tiếp tục nhận diện theo ID. Tên dài được cắt tại ranh giới UTF-8 và đo với `kit_font_vi` để vừa tối đa ba dòng. Xóa bằng API NVS là xóa logic. Flash có thể còn bản cũ đến khi NVS thu hồi trang.
- ESP-IDF 5.4.3 build/verify đạt cả ba profile. Face tăng **2.640 B** lên **3.722.416 B** trong `ota_0`, còn **406.352 B**. IRAM tĩnh **16.383/16.384 B**, DIRAM tĩnh **156.191/341.760 B**. Bản mặc định và MQTT giữ nguyên số đo. Host ASan/UBSan, golden vector KFDB v1, pinout và registry đều đạt.
- Đổi tên trên Web chỉ cập nhật xuống Kit ở lần enroll thành công tiếp theo. Chưa thử trên bo thật. Khi được phép nạp app-only, kiểm tra tên có dấu và tên dài, giữ tên sau reboot, fallback với mẫu cũ, xóa mẫu cuối/xóa người dùng/wipe và ngắt nguồn giữa hai lần ghi. Đo dung lượng NVS còn lại, heap và stack trong phiên B5.5.

## 45. Chốt kế hoạch kho khuôn mặt trung tâm PA3 Hybrid qua EMQX (05/12/2026)

- Đã đánh giá và phản biện bài toán đồng bộ nhiều thiết bị giữa Local-only, Server-only và Hybrid; chốt **PA3 (Hybrid: Server là Source of Truth lưu mẫu mã hóa + phân quyền cửa, tự động đồng bộ delta xuống cache `FaceStore` trên từng ESP32)** qua **EMQX MQTT/TLS** hiện có (nâng trần payload gói mang embedding lên `4.096 B` đặt trong PSRAM, mã hóa **AES-256-GCM** tầng ứng dụng để EMQX không đọc được vector sinh trắc học và giữ lưu lượng `< 0,1%` hạn mức `1 GB/tháng`). Chi tiết tại [kế hoạch kho khuôn mặt trung tâm Hybrid](ke-hoach-kho-khuon-mat-trung-tam-hybrid.md).
- Thứ tự triển khai đã chốt: **Pha 0** (tối ưu RAM nội & IRAM theo [đặc tả quản lý bộ nhớ](../reference/dac-ta-quan-ly-bo-nho-esp32s3.md)) ngay trong tuần tới → **Kế hoạch tuần sau** ([`door.unlock` và đăng ký đa góc](ke-hoach-mo-khoa-va-dang-ky-da-goc.md)) → **PA3 Hybrid** (Pha 1 → Pha 5).
- Phiên này chỉ chốt kiến trúc và lưu tài liệu kế hoạch; chưa sửa mã nguồn, database, pinout LCD/loa/camera hay nạp phần cứng. Không commit/push Git.

## 46. Cổng bộ nhớ Kit Console Face (05/12/2026)

- Verifier kiểm tra Kconfig đã sinh và ngưỡng IRAM/DIRAM/Flash. Job `firmware-face` trong [workflow CI](../../.github/workflows/ci.yml) dùng ESP-IDF 5.4.3, cache component và ccache, ghi bảng vào Step Summary và đính kèm JSON khi đã đo được kích thước.
- Profile Face chuyển vùng ưu tiên cấp phát sang PSRAM theo đặc tả, giữ dự phòng nội 32 KiB, tắt tối ưu IRAM của Wi-Fi và chỉ build driver OV3660. MQTT tiếp tục dùng TLS trực tiếp. Cấu hình tích hợp chỉ build TLS client và bỏ transport WebSocket của ESP-MQTT.
- Build sạch đạt Kconfig. IRAM riêng còn **1 B**, DIRAM còn **205.597 B**, Flash `ota_0` còn **455.904 B**. Cổng chặn do ngưỡng IRAM riêng **8.192 B**. Phần `.iram0.text` đã giảm 16.736 B nhưng vẫn tràn sang vùng IRAM/DIRAM dùng chung.
- Firmware Face thêm `largest_dma`, `oom_cnt` và mốc `mfn_ready` cho [cổng UART local](../../firmware/kit-console/README.md#kiểm-tra-bộ-nhớ-trên-bo-thật). Parser đã kiểm thử bằng log giả. Bước tiếp theo là đối chiếu chỉ tiêu IRAM riêng với tổng mã thực thi trong SRAM và chạy nghiệm thu B5.5, gồm steady-state, tải biên, stack và OTA trên bo thật khi được phép.

## 47. B0.0 — Pha 0 tối ưu RAM nội và guardrail bộ nhớ Face (07/12/2026)

- Nhánh `features/kit-face-memory-b0-0`. Hoàn tất Tầng 1–3 của [đặc tả quản lý bộ nhớ](../reference/dac-ta-quan-ly-bo-nho-esp32s3.md) trên phần mềm. Tầng 4 giữ nguyên từ mục 46.
- Kconfig Face: Wi-Fi `STATIC_RX=6`, `STATIC_TX=10`, `DYNAMIC_RX=16`, tắt Enterprise và `SSL_KEEP_PEER_CERTIFICATE`, cắt LVGL examples, `MONTSERRAT_16` và 29 widget không dùng. Giữ theme LVGL mặc định. ESP-IDF buộc `RX_BA_WIN ≤ 2 × STATIC_RX` nên đặt thêm `RX_BA_WIN=12` (mặc định 16).
- Runtime: bộ đệm `mqtt_transport` cấp một lần trên PSRAM; `read_chunk` OTA ưu tiên PSRAM, stack `kit_ota` vẫn ở RAM nội; `cosine()` dùng `float`; `kit_face` bỏ `extract()` trong cooldown sự kiện nhưng vẫn giữ lần đầu để phát `mfn_ready`. `Event` không còn nằm trên stack `sys_evt`/`httpd` (pool 4 slot PSRAM cấp lúc boot, hết slot thì tăng `dropped_events`). Snapshot JSON trạng thái chỉ dựng mỗi 300 ms khi Portal mở.
- Guardrail: `core/memory_guard.hpp` (mức `NORMAL/WARN/CRIT`, `ota_memory_ready()`) có host test biên. Log `kit_memory` thêm `free_internal`, `min_psram`, `stack_face`, `pressure`; OOM ghi `last_size`/`last_caps`. Ở mức `CRIT`, Kit không tự mở Portal, chỉ mở bằng `BOOT`. `OTA_LOW_MEMORY` log heap nội lúc từ chối.
- Build tĩnh Face: DIRAM trống **205.597 → 217.341 B**, `ota_0` trống **455.904 → 519.552 B**, IRAM trong SRAM **82.898 → 82.922 B**; cổng ngân sách PASS. Build mặc định, MQTT, Face và `face_recognition --profile b4` đều đạt. Host ASan/UBSan, test registry, test cổng bộ nhớ và pinout đạt. `shellcheck` chưa chạy được trên máy local.
- Chưa nạp bo. Bước tiếp theo khi được phép nạp app-only `ota_0`: đo steady-state UART ≥ 10 phút bằng `verify-kit-memory-uart.py`, đóng/mở Portal lặp lại, ngắt/nối Wi-Fi và MQTT TLS, một lượt OTA qua Wi-Fi để xác nhận hết `OTA_LOW_MEMORY` và thông lượng với `RX_BA_WIN=12`, đọc `stack_face`.

## 48. B0.0 — Hoàn thiện Portal Cách B, cổng OTA hai bước, cửa sổ OOM 60 giây và cổng stack UART (07/12/2026)

- **Portal Cách B:** `WifiMachine::portal` khởi tạo `false` chung cho mọi profile (gồm cả `default` WebSocket). Kit chỉ tự mở AP khi chưa có Wi-Fi đã lưu, mất mạng từ 60 giây hoặc cấu hình thử hết hạn; giữ `BOOT` 3 giây để mở thủ công. Đã mở thì giữ đến reboot. `sync_portal()` luôn lấy mẫu áp lực mới ngay trước khi tự mở AP; nếu yêu cầu tự mở từng bị hoãn do `CRIT` và Wi-Fi hồi phục (`got_ip`) khi AP chưa mở (`!ap_on`) thì hủy `wifi.portal` để không mở muộn. `state_test` thêm FW10/FW12/FW13.
- **Cổng OTA Face & chống đếm nhầm OOM:** module `main/memory_monitor` giữ callback OOM (ghi nguyên tử `last_size`, `last_caps`, `last_oom_ms`, đọc theo thứ tự `count → last → now`) và tính `oom_recent` trong cửa sổ 60 giây gần nhất để không khóa vĩnh viễn OTA từ xa sau một sự cố tạm thời (`oom_cnt` tổng vẫn giữ cho telemetry và cổng UART). `psram_first()` và `mqtt_transport::init()` dùng `heap_caps_malloc_prefer` (PSRAM trước, RAM nội dự phòng); `read_chunk` OTA dùng `heap_caps_malloc_prefer` (RAM nội trước để `esp_ota_write` ghi nhanh, PSRAM dự phòng). `preflight()` từ chối khi `oom_recent` hoặc `free_psram < 1 MiB`; `start()` sau `pause_for_ota()` chỉ chạy khi áp lực `NORMAL` và đủ khối cho stack `kit_ota`. Profile MQTT không Face giữ kiểm tra cũ. `face_worker::refresh()` giảm chu kỳ đọc `uxTaskGetStackHighWaterMark` xuống 1 Hz.
- **Cổng UART:** `verify-kit-memory-uart.py` yêu cầu `stack_free`, `mqtt_stack_free`, `stack_face` từ 1.536 B (ghi `min_*` vào báo cáo) và FAIL ngay nếu thấy dòng `CẢNH BÁO OOM` kể cả sau mẫu 30 giây cuối cùng.
- Build tĩnh Face sau cùng: IRAM trong SRAM **82.950 B** (`≤ 86.016 B`), DIRAM trống **217.305 B** (`≥ 195.000 B`), `ota_0` trống **519.248 B** (`≥ 450.000 B`); cổng ngân sách PASS. Cả 4 build (`kit_console` default/mqtt/face, `face_recognition --profile b4`), host ASan/UBSan + `state_test`, 25/25 Python unit test, `clang-format`, `ruff` và `shellcheck` đều PASS.

## 49. B0.0 — Nghiệm thu thực tế trên ESP32-S3 & Ghi nhận nợ kỹ thuật OTA / phân mảnh RAM nội (07/12/2026)

- **Nạp phần cứng an toàn:** Bo ESP32-S3 QFN56 rev v0.2 (`8 MB PSRAM`, cổng `/dev/cu.usbmodem5C931537861`), đọc chỉ-đọc `otadata (0xD000)` xác nhận `ota_0` active (`VALID`). Đã nạp `kit_console --profile face` (`0.1.0`, commit `2713666`) vào `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` (`verify_flash` OK, SHA-256 vùng bảo vệ `0x00000–0x1FFFF` trùng khớp 100%).
- **Portal Cách B & LCD (PASS):**
  - P1: Boot với Wi-Fi đã lưu giữ chế độ `STA` (không phát AP); LCD hiển thị bình thường sau khi cắt 29 widget LVGL.
  - P2: Giữ `BOOT` 3 giây mở `STA + softAP`, client kết nối (`AID=1`), tải trang `192.168.4.1`, quét Wi-Fi bình thường (`free_internal = 111.219 B`, `min_internal = 88.955 B`, `oom_cnt = 0`); reboot quay lại `STA`.
  - P3: Mất Wi-Fi sau ~60 giây tự mở `STA + softAP` (`oom_cnt = 0`), kết nối lại khi mạng hồi phục.
- **Đo Steady-State 10 phút trên bo thật (21 mẫu / `600,4 s`, `mfn_ready` ở `2.857 ms`):**
  - **Đạt:** `min_internal = 88.879 B` (`≥ 81.920 B`), `free_internal ≈ 118,1 KiB`, `free_psram = 3.141.068 → 3.141.088 B` (`≥ 2.621.440 B`, phẳng suốt 8,5 phút cuối), `min_stack_free = 6.412 B`, `min_mqtt_stack_free = 3.024 B`, `min_stack_face = 8.572 B` (đều `≥ 1.536 B`), `oom_cnt = 0`, không crash/reboot.
  - **Chưa đạt cổng `verify-kit-memory-uart.py`:** `largest_internal = 31.744 B` (`< 51.200 B`), `largest_dma = 31.744 B` (`< 36.864 B`), `psram_drift_bytes = +20 B` (script đòi `== 0`).
- **Thử OTA thật qua Wi-Fi (`0.1.0-ota` → `0.1.1-b00` sang `ota_1`, build bật `CONFIG_KIT_OTA_ALLOW_ACTIVATION=y` ngoài Git):**
  - Sau `pause_for_ota()` (`CAM_DEINIT_OK` trả ~35,6 KiB RAM nội), tổng RAM nội trống lên `154.323 B`, `free_psram = 3.498.056 B`, `oom_cnt = 0`, nhưng `largest_internal = largest_dma = 31.744 B` khiến `evaluate_memory_pressure()` báo `WARN` → cổng `ota_postpause_ready()` từ chối an toàn ở `0%` với `OTA_LOW_MEMORY`, camera tự phục hồi (`CAM_INIT_OK`), bo giữ nguyên `ota_0 (VALID)`.
- **Nợ kỹ thuật tạm gác (Tech Debt — xử lý ở phiên sau khi cần bật lại OTA Face):**
  - **TD-B0-1 (Phân mảnh RAM nội `31.744 B` & `OTA_LOW_MEMORY`):** Khối liền lớn nhất bị cắt từ `79.872–94.208 B` lúc boot sớm (`1,2 s`) xuống cố định `31.744 B` (`0x7C00`) sau khi khởi tạo xong các task/buffer (kể cả khi đã tắt camera). Cần chẩn đoán bằng `heap_caps_print_heap_info` ở từng mốc boot, rà thứ tự khởi tạo hoặc chuyển `httpd`/`portal_dns` sang vòng đời động theo Portal (Bước 2 trong [đặc tả quản lý bộ nhớ](../reference/dac-ta-quan-ly-bo-nho-esp32s3.md)) để kéo `largest_internal ≥ 50 KiB`, `largest_dma ≥ 36 KiB` và chạy thông OTA `ota_0 ↔ ota_1`.
  - **TD-B0-2 (Cổng `psram_drift_bytes`):** Xem xét nới `verify-kit-memory-uart.py` từ `drift != 0` sang chỉ chặn rò rỉ (`drift < 0`) hoặc cho phép drift dương nhỏ khi bộ nhớ giải phóng thêm và đi ngang.

## 50. B0.0 — Cổng OTA Face không phụ thuộc ngưỡng phân mảnh (08/12/2026)

- **Thay đổi mã nguồn:**
  - `firmware/kit-console/core/memory_guard.hpp`: thêm `MemoryReason` bitmask và `memory_pressure_reasons()` (dùng nguyên ngưỡng `WARN` hiện có, không đổi định dạng dòng `kit_memory`); đổi `ota_postpause_ready()` thành chỉ chặn `CRIT` kèm `ota_memory_ready()`, cho phép mức `WARN` đi qua để `xTaskCreatePinnedToCore()` tự kiểm tra bằng cấp phát thật. Giữ nguyên `ota_memory_ready()` và `ota_prepause_ready()`.
  - `firmware/kit-console/test/memory_guard_test.cpp`: cập nhật ca `WARN` (`largest_dma = 32.767 B`) cho qua, bổ sung ca tái hiện bo thật 07/12 (`free_internal=154.323 B`, `largest_internal=largest_dma=31.744 B` → `WARN` và `ota_postpause_ready == true`) và kiểm thử `memory_pressure_reasons()`.
  - `firmware/kit-console/main/ota_updater.cpp`: trên profile Face (`CONFIG_KIT_FACE_AI`), đổi thứ tự `heap_caps_malloc_prefer` của `read_chunk` sang ưu tiên PSRAM trước (giữ RAM nội cho Wi-Fi, RAM nội dự phòng); bổ sung `reasons=0x%02x` vào log `OTA_LOW_MEMORY`; khi `stage()` trả lỗi sau khi task đã chạy trên profile Face, giữ `working=true` (tránh `app.cpp` gọi `resume_after_ota()` bật lại camera trên heap vụn) và đặt `restart_at`/`restart_ready` để tự khởi động lại sau `~3 s` về slot cũ (`otadata` chưa đổi). Profile MQTT không Face giữ nguyên thứ tự bộ đệm và hành vi không tự reboot khi lỗi.
  - Tài liệu & đối chiếu: cập nhật [đặc tả quản lý bộ nhớ](../reference/dac-ta-quan-ly-bo-nho-esp32s3.md) và [giao thức MQTT](../reference/kit-console-mqtt-protocol.md); đã đối chiếu `tools/kit-console/src/ota.ts` xác nhận `confirm()` chỉ cập nhật bản ghi ở trạng thái `rebooting`/active nên việc Kit offline vài giây rồi reboot về slot cũ sau `failed` không làm lệch trạng thái job.
- **Kết quả kiểm tra phần mềm (ESP-IDF v5.4.3, chưa chạm phần cứng):**
  - `bash tests/host/run.sh` (ASan/UBSan, gồm `memory_guard_test`) và `bash scripts/kit-console.sh test-core` (`state_test`, `ota_image_test`): **PASS**.
  - Build & verify đủ 4 cấu hình (`kit_console` default `1.135.200 B`, `mqtt` `1.260.448 B`, `face` `3.609.520 B`, `face_recognition --profile b4` `2.640.016 B`): **PASS**.
  - Cổng ngân sách bộ nhớ Face: `sram_iram_used_bytes = 82.950 B` (`≤ 86.016 B`), `diram_free_bytes = 217.305 B` (`≥ 195.000 B`), `app_free_bytes = 519.248 B` (`≥ 450.000 B`) — **PASS** (chênh lệch `0 B` cả 3 chỉ số so với mục 48).
  - `clang-format --dry-run --Werror` trên 3 tệp C++ đã sửa: **PASS**. `ruff` và `shellcheck` không có sẵn trong `PATH` trên máy local (không sửa script Python/Bash trong phiên này).
- **Nghiệm thu phần cứng trên ESP32-S3 thật (08/12/2026, cổng `/dev/cu.usbmodem5C931537861`, log UART lưu ngoài Git tại `.local/kit-console/lich-su/uart/uart-b0-0-ota2-20261208.log` với `umask 077`):**
  - **Đọc chỉ-đọc `otadata` & nạp app-only `ota_0`:** `otadata (0xD000)` xác nhận `ota_0` active (`seq=0x3, VALID`). Build ngoài Git 2 ảnh Face bật `CONFIG_KIT_OTA_ALLOW_ACTIVATION=y` (`0.1.0-ota2` SHA-256 `170b919e...`, `0.1.1-ota2` SHA-256 `fb8fd015...`, đều `3.624.128 B`). Nạp `0.1.0-ota2` vào `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` (`verify_flash` OK, SHA-256 vùng bảo vệ `0x00000–0x1FFFF` trùng khớp 100%: `e2dc0bcd...`). Baseline steady-state sau `mfn_ready` tái hiện đúng trạng thái 07/12: `free_internal = 118.207–118.311 B`, `min_internal = 88.907 B`, `largest_internal = largest_dma = 31.744 B`, `oom_cnt = 0`, `pressure = WARN`.
  - **Ca thành công 1 (`ota_0 → ota_1`, `0.1.0-ota2 → 0.1.1-ota2`):** Vượt qua cổng `ota_postpause_ready()` ở mức `WARN` (không còn `OTA_LOW_MEMORY`). Trong lúc tải (`read_chunk` ở PSRAM, `RX_BA_WIN=12`): `free_internal = 137.167 B` ổn định tuyệt đối, `min_internal = 88.907 B` không giảm thêm, `free_psram = 3.407.764–3.414.832 B`, `oom_cnt = 0`. Tổng thời gian tải + ghi flash + SHA-256 cho `3.624.128 B` qua HTTPS + Cloudflare Tunnel là **`~78,0 s`** (`~46,5 KiB/s`, dư > 100 s so với hạn `180 s`; mục 32 bản MQTT `0.2.1` không ghi số đo thời gian tải riêng). Boot `ota_1` vào `PENDING_VERIFY (1)` → tự kiểm `LCD, IP và MQTT/TLS` đạt lúc `8,1 s` (`mark_app_valid`), `CAM_INIT_OK`, `oom_cnt = 0`, job Web Console đạt `completed (100%)`.
  - **Ca thành công 2 (`ota_1 → ota_0`, `0.1.1-ota2 → 0.1.0-ota2`):** Tải + ghi `~75,0 s` (`~48,3 KiB/s`), `free_internal = 137.867 B`, `min_internal = 89.007 B`, `oom_cnt = 0`; boot `ota_0` đạt `PENDING_VERIFY → VALID` ở `6,5 s`, `CAM_INIT_OK`, đưa bo quay về `ota_0 (VALID)` (sẵn sàng nạp USB nếu cần).
  - **Ca lỗi giả lập (dừng `cloudflared` trả `HTTP 530` → lỗi `OTA_HTTP_ERROR` trong `stage()`):** Sau `CAM_DEINIT_OK` và TLS `Certificate validated`, Kit báo `accepted → failed (OTA_HTTP_ERROR)`, ghi `W kit_ota: OTA lỗi OTA_HTTP_ERROR, khởi động lại để làm sạch heap`, giữ `working=true` (không gọi `CAM_INIT_OK` trước reboot), tự khởi động lại sau đúng **`3,01 s`** (`rst:0xc RTC_SW_CPU_RST`), boot lại đúng slot cũ `ota_0 (0.1.0-ota2, VALID)`, `CAM_INIT_OK`, chạy tiếp > 7 phút sau reboot với `mfn_ready`, `free_internal = 118.311 B`, `min_internal = 88.707 B`, `oom_cnt = 0`. Job trên Web Console giữ nguyên `failed/OTA_HTTP_ERROR`, không bị `confirm()` đổi nhầm.
- **Phần còn mở & bước tiếp theo:** Đường OTA Face hai chiều `ota_0 ↔ ota_1` và đường lỗi tự phục hồi đã được nghiệm thu đạt trên bo thật (không còn bị chặn bởi `TD-B0-1`). Gốc phân mảnh RAM nội `TD-B0-1` (`largest_internal = largest_dma = 31.744 B`, giả thuyết vùng `SPIRAM_MALLOC_RESERVE_INTERNAL`) và `TD-B0-2` (`psram_drift_bytes`) vẫn mở theo đặc tả bộ nhớ. Mức `OTA_LOW_MEMORY` (log kèm `reasons=0x%02x`) chưa bị kích hoạt thực tế trên bo do cả 3 lượt đều đủ RAM vượt cổng; logic `memory_pressure_reasons()` đã được kiểm chứng qua host test ASan/UBSan.

## 51. Mở khóa cửa từ xa — Phần mềm (08/12/2026)

- **Đã triển khai:** MQTT `door.unlock` với TTL 10 giây, kết quả theo boot ID và presence `door`. Firmware khóa lại bằng timer một lần, có vòng lặp chính dự phòng sau 200 ms và ép khóa khi OTA bắt đầu. GPIO mặc định `-1`, giữ pinout LCD/loa/camera. MariaDB 007 thêm nhật ký riêng `door_commands`. API kiểm soát quyền, trạng thái và giới hạn tốc độ, chỉ publish sau COMMIT. Web Console có thẻ Cửa và simulator có luồng MQTT để thử phần mềm.
- **Kiểm thử:** `bash tests/host/run.sh` PASS với ASan/UBSan, 41 ca fixture Door và các ca máy trạng thái/dedup. `bash scripts/kit-console.sh test-core` PASS 18 ca. `npm test --prefix tools/kit-console` PASS 85/85 qua MariaDB 10.6 tạm và broker TLS loopback, chạy với hai tiến trình kiểm thử Node sau khi một lượt chạy song song gặp lỗi phân đoạn MariaDB. `npm run build --prefix tools/kit-console`, `clang-format --dry-run --Werror`, ShellCheck theo CI và Ruff trên `scripts/firmware.py` đều PASS.
- **Build và verify với ESP-IDF 5.4.3:** `kit_console` default 1.135.200 B, MQTT 1.270.112 B, Face 3.618.000 B và `face_recognition --profile b4` 2.640.016 B đều PASS. Biên dịch riêng driver với GPIO thử và cả hai cực tính đều PASS.
- **Bộ nhớ Face so với mục 50:** `sram_iram_used_bytes = 82.950 B` (delta 0 B, trần 86.016 B), `diram_free_bytes = 214.817 B` (delta −2.488 B, ngưỡng 195.000 B) và `app_free_bytes = 510.768 B` (delta −8.480 B, ngưỡng 450.000 B). Cả ba cổng PASS.
- **Bước kế tiếp:** Chưa kiểm chứng trên phần cứng. Khi có phiên nghiệm thu riêng, chọn GPIO/cực tính theo sơ đồ và chạy bậc A bằng LED, đo xung reset và độ dài xung, thử mất kết nối, lệnh trùng, lệnh hết hạn và sai boot. Chỉ lên bậc B/C sau khi bậc trước đạt. [Kế hoạch nghiệm thu `door.unlock`](ke-hoach-door-unlock.md#6-kiểm-thử)

## 52. Mở khóa cửa từ xa — Nghiệm thu Bậc A trên bo thật và sửa `gpio_config` (09/12/2026)

- **Chuẩn bị hệ thống & phát hiện lỗi thực tế:**
  - Nâng MariaDB local (`door_mqtt_local`) lên schema `7` (`007_door.sql`, thêm bảng `door_commands`) và cấp quyền cột tối thiểu cho `kit_mqtt_local@localhost`.
  - Phát hiện Node `v22.23.5` trên macOS lỗi `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` với chuỗi chứng chỉ DigiCert của EMQX Cloud khi không chỉ định CA hệ thống; truyền `KIT_MQTT_CA_FILE=/etc/ssl/cert.pem` khôi phục kết nối TLS `:8883` (`rejectUnauthorized: true`) bình thường.
  - Phát hiện lỗi khởi tạo GPIO thật trong `firmware/kit-console/main/door_output.cpp`: `gpio_set_direction()` trong ESP-IDF 5.4.3 không gọi `gpio_hal_func_sel(..., PIN_FUNC_GPIO)` và `rtc_gpio_deinit()`, nên chân `GPIO42` giữ chức năng JTAG `MTMS` sau reset và không xuất mức cao. Đã sửa sang `gpio_set_level(gpio, !active_level)` trước rồi gọi `gpio_config()` (kéo pull về phía mức khóa, bọc `if constexpr (pin < 0)` để không phát sinh cảnh báo `-Wshift-count-negative` khi tắt mặc định `-1`).
  - Đối chiếu `bread-compact-wifi-s3cam/config.h` và `compact_wifi_board_s3cam.cc` của nhà bán: trên PCB kit, `GPIO1/2/42` nối micro INMP441 (`WS/SCK/DIN`); **`GPIO14`** (`LAMP_GPIO` ví dụ, không nối linh kiện cố định) là chân trống duy nhất lộ sẵn ở hàng ngoài bên trái và được chọn cho Bậc A.
- **Nạp an toàn & kiểm tra phần mềm:**
  - Đọc chỉ-đọc `otadata (0xD000)` trên `/dev/cu.usbmodem5C931537861` (ESP32-S3 QFN56 rev v0.2): `ota_0` active (`seq=0x5, VALID`), `ota_1` (`seq=0x4, VALID`).
  - Build ảnh thử nghiệm Bậc A ngoài Git (`.local/nghiem-thu-bo/2026-12-09-kit-door-tier-a/build-face/kit_console.bin`, `3.618.832 B`, `CONFIG_KIT_DOOR_LOCK_GPIO=14`, `CONFIG_KIT_DOOR_LOCK_ACTIVE_HIGH=y`, giữ nguyên mặc định `-1` trong Git) và nạp app-only `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`: `verify_flash` OK, SHA-256 vùng bảo vệ `0x00000–0x1FFFF` trước/sau nạp trùng khớp 100% (`49a59376...`).
  - Log UART boot (`.local/nghiem-thu-bo/2026-12-09-kit-door-tier-a/uart-gpio14-boot-20261209.log`, `umask 077`): `GPIO[14]| InputEn: 0| OutputEn: 1| OpenDrain: 0| Pullup: 0| Pulldown: 1| Intr:0` ở `717 ms` (trước Wi-Fi/LCD/Camera), `door_state=locked door_triggers=0 door_late_lock=0`.
  - Kiểm tra sau sửa `door_output.cpp`: `bash tests/host/run.sh`, `bash scripts/kit-console.sh test-core`, `clang-format --dry-run --Werror`, build/verify cả 4 cấu hình (`default` `1.135.200 B`, `mqtt` `1.270.112 B`, `face` `3.618.000 B`, `face_recognition --profile b4` `2.640.016 B`, không cảnh báo) và cổng bộ nhớ Face (`sram_iram_used_bytes = 82.950 B`, `diram_free_bytes = 214.817 B`, `app_free_bytes = 510.768 B`, delta `0 B`) đều **PASS**.
- **Kết quả nghiệm thu Bậc A trên bo thật (`GPIO14`, LED + điện trở hạn dòng, `boot_id = 79a2c268189342da`):**
  - **A1 (Glitch boot/reset):** Không thấy LED nháy khi cấp nguồn hoặc nhấn `RST` *(kiểm tra bằng mắt trên LED; chưa đo xung µs bằng logic analyzer/oscilloscope)*.
  - **A2 (Mở & tự khóa):** Web Console (`MO-CUA`, `3 s`, `5 s`) và MQTT trực tiếp (`2 s`, `4 s`) bật LED đúng thời gian và tự tắt; presence chuyển `locked → unlocked → locked`; `door_commands` ghi `completed`.
  - **A3 (`DOOR_BUSY` / `DOOR_COOLDOWN`):** Lệnh mới khi đang mở (`4 s`) bị từ chối `DOOR_BUSY`; lệnh trong khoảng nghỉ `2 s` sau khi khóa bị từ chối `DOOR_COOLDOWN`.
  - **A4 (Chống phát lại & biên lệnh):** Từ chối đúng `wrong_boot_id`, `expired`, `invalid_command` (`duration_ms = 6000`); QoS 1 giao trùng 2 lần khi đang mở không kéo dài thời gian kích; đổi `duration_ms` cùng `command_id` trả `duplicate_conflict`; phát lại lệnh đã hoàn tất sau cooldown chỉ trả lại `completed` và không bật lại LED.
  - **A5 (Mất mạng giữa lúc mở):** Ngắt Wi-Fi/AP khi LED đang mở → LED vẫn tự tắt đúng hạn, không kẹt mở.
- **Chưa kiểm chứng & bước tiếp theo:** Chưa đo xung mức micro-giây bằng logic analyzer, chưa thử Bậc B (module relay cách ly quang 50 lần không brownout) và Bậc C (khóa điện từ nguồn 12 V riêng). Phần mềm đã sẵn sàng chuyển sang **Nhiệm vụ 2 (Đăng ký khuôn mặt đa góc có hướng dẫn)** hoặc chốt PR nhánh hiện tại.

## 53. Nhiệm vụ 2 — Đăng ký khuôn mặt 5 góc có hướng dẫn: Phần mềm (09/12/2026)

- **Đã triển khai** theo đặc tả (lưu cục bộ) và kế hoạch (lưu cục bộ):
  - Core C++17 `face_pose`: ước lượng yaw/pitch/roll từ 5 keypoint, khử roll trước, có hysteresis, `kYawSign = 1.0f` để hiệu chuẩn. Kèm `MultiAngleEnrollTracker` 5 bước all-or-nothing, giữ yên 1,2 s, 2 mẫu/góc, kiểm cùng người với mẫu `front`.
  - `FaceStore::enroll_batch()` ghi `KFDB v1` một lần, không đổi định dạng.
  - MQTT Face v1.2 (`proto_v: 2`, `enroll_mode: "multi_5"`, `template_ids`/`pose_tags`), `KFEO v1` cờ `kBatchCount`.
  - Firmware `face_worker`/`display`: 5 chấm tiến độ, mũi tên vector LVGL, chặn sớm `database_full`/`user_limit`, bộ đệm 5 embedding nằm trong `Worker` trên PSRAM.
  - MariaDB `008_face_multi_angle.sql`: chỉ thêm cột và nới CHECK timeout lên 90 s bằng `MODIFY COLUMN` cùng kiểu.
  - Backend fail-closed khi schema < 8, có API `enroll_mode` và simulator `KIT_SIM_FACE_PROTO`.
  - Web có bộ chọn 5 góc/1 góc và cột "Góc mặt".
- **Kiểm thử phần mềm (chưa chạm phần cứng):**
  - `bash firmware/kit-console/test/run-host.sh` (ASan/UBSan, gồm `face_pose_test`, fixture v1 49/49 + v2 21 vector) và `bash scripts/kit-console.sh test-core`: **PASS**.
  - `bash scripts/test-kit-mariadb.sh` (`npm test` với MariaDB 10.6 tạm): **91/91 PASS**.
  - `npm run build --prefix tools/kit-console`: **PASS**. Không có URL font/CDN ngoài trong `web/`.
  - `clang-format --dry-run --Werror`: **PASS**.
  - ShellCheck không có trong `PATH` máy local; `bash -n tests/host/run.sh` đạt.
- **Build và verify ESP-IDF 5.4.3:** `kit_console` default `1.135.200 B`, MQTT `1.270.144 B`, Face `3.630.384 B` (+12.384 B so với mục 51), `face_recognition --profile b4` `2.640.624 B`: **PASS**.
- **Cổng bộ nhớ Face (`verify-kit-console.py --profile face`):** **PASS** cả ba chỉ số.
  - `sram_iram_used_bytes = 82.950 B`: delta 0 B, không thêm `IRAM_ATTR`.
  - `diram_free_bytes = 214.785 B`: delta −32 B.
  - `app_free_bytes = 498.384 B`: delta −12.384 B.
- **Triển khai:** chạy `KIT_MIGRATION_UPGRADE=1 npm run db:migrate` (008), rồi `npm run db:grant-local`, rồi mới khởi động Backend mới. Thiếu 008 thì API Face trả `503 FACE_SCHEMA_REQUIRED`, còn LCD/OTA/`door.unlock` vẫn chạy.
- **Chưa kiểm chứng và bước tiếp theo:**
  - Chưa hiệu chuẩn dấu `kYawSign` và ngưỡng góc trên OV3660 (320×240, `hmirror=0`, `vflip=0`).
  - Chưa nạp app-only `ota_0`.
  - Chưa nghiệm thu luồng 5 góc, hết giờ giữa chừng và người khác chen vào bước 2.
  - Chưa đo A/B 1 góc/5 góc (`score`, `margin`, TAR, FAR, `ambiguous`).
  - Chưa chạy `kit_memory` ≥ 5 phút trên bo thật (`min_internal ≥ 80 KiB`, `largest_internal ≥ 50 KiB`, `oom_cnt = 0`).
  - Làm theo Bước 5 của kế hoạch khi được phép nạp.

## 54. Tiếng chuông báo kết quả trên loa kit — Phần mềm (11/12/2026)

- **Đã triển khai** theo đặc tả (lưu cục bộ): loa I2S (DOUT 39, BCLK 40, LRCK 41, giữ nguyên pinout) phát `success` khi `door.unlock` kích mở, `face.enroll` thành công hoặc `watch()` nhận diện đúng người (`face.recognized`), phát `fail` khi kit từ chối lệnh cửa hoặc đăng ký mặt thất bại. Lệnh cửa trùng (QoS 1), lúc khóa tự đóng lại và nhận diện người lạ/mơ hồ thì không phát.
  - Âm thanh lấy từ `success.ogg`/`exclamation.ogg` của Xiaozhi (MIT, kèm `main/sounds/LICENSE-xiaozhi.txt`), chuyển sang μ-law 8 bit 16 kHz, cắt khoảng lặng: 10.000 B + 11.985 B.
  - `core/ulaw.hpp` có host test `ulaw_test` (khớp `ffmpeg` 16.320/16.320 mẫu); `main/speaker.{hpp,cpp}` chỉ biên dịch khi có MQTT.
- **Kiểm thử phần mềm:** `bash firmware/kit-console/test/run-host.sh` (gồm `ulaw_test`) và `bash scripts/kit-console.sh test-core` PASS; `clang-format` 18.1.8 `--dry-run --Werror` PASS; `./iot build kit_console` cho default, `mqtt`, `face` đều PASS.
- **Bộ nhớ Face so với mục 53:** `app_free_bytes = 458.672 B` (−39.712 B, ngưỡng 450.000 B), `diram_free_bytes = 213.449 B` (−1.336 B), `sram_iram_used_bytes = 83.750 B` (+800 B, trần 86.016 B; do callback DMA của driver I2S ESP-IDF, không thêm `IRAM_ATTR`). Khoảng trống `ota_0` chỉ còn ≈ 8,7 KB trên ngưỡng — tính năng lớn tiếp theo cần ngân sách flash riêng.
- **Sửa lỗi chính sách chuông (11/12/2026):** lệnh Face trùng của entry đã thất bại từng kêu `fail` lại; `duplicate_conflict` của cả cửa lẫn Face từng im lặng; `speaker.cpp` dịch trái số âm (UB). Đã tách `ReserveOutcome`, gom chính sách vào `core/chime.hpp`, chuyển phép nhân âm lượng vào `core/ulaw.hpp`; test host viết trước và thấy đỏ rồi mới sửa. `tests/host/run.sh`, `scripts/kit-console.sh test-core` và `./iot build kit_console` (default/`mqtt`/`face`) PASS.
- **Chưa kiểm chứng trên bo thật:** loa kêu đúng, âm lượng (`kVolumeQ8`), kit có cần chân bật amp hay không, tiếng "bụp" đầu/cuối, ảnh hưởng camera/LCD và RAM nội lúc chạy (DMA I2S ≈ 1,5 KiB + stack tác vụ 2.560 B). Khi được phép nạp, dùng `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` rồi thử `door.unlock` (mở, `DOOR_BUSY`, `DOOR_COOLDOWN`) và `face.enroll` (thành công, hết giờ).

## 55. Chặn báo "Người lạ" sai khi đưa mặt lại gần và bắt buộc đăng ký 5 góc — Phần mềm (11/12/2026)

- **Cổng chất lượng trong `watch()`:** dùng lại `evaluate_enroll_frame` (cùng ngưỡng lúc đăng ký: cạnh mặt 70–180 px, cách mép ≥ 8 px, lệch tâm ≤ 30 %) và `estimate_pose(...).valid` (landmark hợp lệ). Khung không đạt thì **không gọi `extract()`**, không phát sự kiện, LCD chỉ nhắc căn chỉnh (`Đưa máy ra xa hơn`, `Đưa máy lại gần hơn`, `Giữ mặt vào giữa khung`). Hệ quả: mặt nhỏ hơn 70 px (đứng xa) không còn được nhận diện.
- **Xác nhận đa khung:** `UnmatchedConfirm` (`core/face_service.hpp`) chỉ cho phát `unknown`/`ambiguous` sau **3 khung liên tiếp** đều không khớp; mọi khung watch không tới bước so khớp (mất mặt, nhiều mặt, không đạt chất lượng, `extract()` lỗi, store chưa sẵn sàng, đang cooldown) tự đặt lại bộ đếm qua guard `UnmatchedConfirm::Frame`; bắt đầu `face.enroll` và `close_camera()` (gồm pause OTA) cũng đặt lại. Khung không khớp chưa đủ 3 lần không khóa cooldown `watch_gap_ms`, nên lần khớp tiếp theo vẫn báo ngay. `recognized` vẫn phát ngay ở 1 khung. Ngưỡng `match_threshold = 0.55`, `match_margin = 0.08` giữ nguyên.
- **Log chẩn đoán:** mỗi lần chạy MFN ghi `match st=<status> best= second= margin= tpl= w= h= yaw= pitch= roll=` (`st`: 0 khớp, 1 lạ, 2 mơ hồ; không in `user_id`). Đo TAR/FAR theo góc và khoảng cách từ log UART lưu dưới `.local/` (`umask 077`) trước khi đổi ngưỡng.
- **Bắt buộc 5 góc:** Backend trả `400 MULTI_5_REQUIRED` khi gửi `enroll_mode: "single"` cho kit `proto_v ≥ 2`; Web vô hiệu nút "1 góc nhanh" với kit đó. Kit `proto_v 1` vẫn chỉ dùng `single`. Muốn đo đối chứng A/B 1 góc trên kit mới thì phải tạm bỏ kiểm tra này. Chưa mở rộng ngân sách mẫu/người (giữ 5) cho tới khi có số đo.
- **Kiểm thử phần mềm:** `bash firmware/kit-console/test/run-host.sh` PASS (thêm `unmatched_confirm` trong `face_service_test`); `bash scripts/test-kit-mariadb.sh` 91/91 PASS; `npm run build --prefix tools/kit-console` PASS; `python3 scripts/firmware.py build --profile face kit_console` PASS (`app_free_bytes = 458.064 B`).
- **Chưa kiểm chứng trên bo thật:** ngưỡng 70–180 px có phù hợp khoảng cách đứng thực tế ở cửa hay không, độ trễ báo "Người lạ" (≈ 3 × (500 ms + 250 ms MFN)), phân bố `best`/`margin` thực đo.

## 56. Giảm tải hàng đợi database của Kit Console — Phần mềm (12/12/2026)

- **Vấn đề:** mọi thao tác database đi qua một hàng (`KitService.run()` + một kết nối MariaDB trong `Store`). Vòng sweep nền chạy 100 ms (khoảng 90 câu SQL/giây khi rảnh) và polling trình duyệt cùng chen vào; một câu SQL chậm làm cả giao diện đứng. Lần này chỉ **giảm lượng việc phải xếp hàng**, chưa tách luồng đọc/ghi.
- **Giới hạn 5 giây mỗi câu SQL:** `queryTimeout: 5000` đặt trong `Store.connect`, không đặt trong `databaseConfig`, vì `max_statement_time` của MariaDB cắt cả DDL và sẽ làm hỏng migrate/admin-cli/grant-runtime. Áp dụng cho cả `query` lẫn `execute`; câu quá hạn trả `StorageError`, kết nối vẫn dùng tiếp được.
- **Sweep 1000 ms và chạy ngay khi có việc:** chu kỳ chung 1000 ms; `POST /api/...` thành công gọi `sweepNow()` qua hook `onResponse`, đang sweep thì đặt cờ chạy thêm một lượt. Lệnh display/face/OTA mới vẫn được gửi gần như ngay; lệnh cửa vẫn publish trực tiếp. Lệnh đang chờ kit online được gửi chậm tối đa 1 giây.
- **Polling dừng khi tab ẩn:** `pollVisible` trong `web/api.ts` dùng cho 4 vòng (danh sách thiết bị/sự kiện, OTA, cửa, face): tab ẩn thì không gọi API, hiện lại thì tải ngay, không tạo vòng trùng.
- **GET face status chỉ đọc:** bỏ `expire()` khỏi `FaceService.getKitFaceStatus`; trạng thái hết hạn do sweep cập nhật, chậm tối đa một chu kỳ. `expire()` trong `enqueue*` và MQTT dispatch giữ nguyên.
- **Kiểm thử phần mềm:** mỗi việc có test viết trước và thấy đỏ: SLEEP qua `query`/`execute`, enroll gửi MQTT trong 500 ms khi không có sweep định kỳ, `test/polling.test.ts`, GET face không đổi `face_commands` trước sweep. `bash scripts/test-kit-mariadb.sh` 96/96 PASS; `npm run build --prefix tools/kit-console` PASS. Chromium headed (profile tạm, API giả, không dữ liệu thật) 3 lần liên tiếp: màn control/face/OTA không phát request `/api` khi ẩn (chờ quá chu kỳ, Face 8,1 giây), tải lại sau 17–61 ms khi hiện, không có request trùng trong 1,2 giây sau đó.
- **Còn mở:** `GET /api/kits/:id/door/commands` vẫn gọi `expire(device)` (`door.ts`), tức là đọc mà vẫn ghi. Nếu vẫn chậm sau đo thực tế, cân nhắc read pool + transaction `READ ONLY, WITH CONSISTENT SNAPSHOT` cho các GET, giữ mọi quyết định quyền và lệnh trên đường ghi.
- **Chưa kiểm chứng trên bo thật:** độ trễ gửi lệnh face/display tới ESP32-S3 sau khi giãn sweep, và tải MariaDB thực tế trên máy chủ.

## 57. Mở rộng CI cho Kit Console và MQTT (12/12/2026)

- CI chạy toàn bộ `test/*.test.ts` qua MariaDB tạm, hai file test MQTT D22 và `mqtt_test.cpp` với ASan/UBSan. Mỗi job có giới hạn thời gian. Dependabot kiểm tra GitHub Actions và cả hai dự án npm hằng tuần.
- Nâng `ws` từ 8.22.2 lên 8.23.2 sau khi audit báo lỗi mức cao. CI chặn lỗ hổng production từ mức cao của Kit Console.
- Kiểm tra local với Node 22 và MariaDB 10.6 đạt 96/96 ca Kit Console (11 file), 35/35 ca MQTT D22, build web, portal và host test. Audit còn 1 cảnh báo thấp và 3 trung bình.
- Bước tiếp theo là đối chiếu kết quả trên runner Ubuntu của PR và theo dõi Dependabot sau khi cấu hình vào nhánh mặc định. Chưa kiểm thử phần cứng trong phiên này.

## 58. Kiểm tra timeout MariaDB trên PR #24 (12/12/2026)

- Trên Ubuntu với MariaDB 10.11.14, ca `execute` vượt ngưỡng 6,5 giây. Đổi tải thử thành 80 lần chờ 100 ms trong cùng một câu SQL. Cả `query` và `execute` phải báo `StorageError` trong khoảng từ 4,5 đến dưới 6,5 giây rồi đọc lại được. Timeout ứng dụng vẫn là 5 giây.
- Build web và 96/96 test đạt trên macOS với MariaDB 10.6.28. Hai ca timeout chạy riêng đạt trên 10.11.20. Khi chạy cả bộ trên 10.11.20, MariaDB dừng với signal 11 ở truy vấn MQTT trước hai ca này. Đọc lại qua Store có thể dùng phiên mới.
- Cần xác nhận trên runner Ubuntu của PR và điều tra riêng sự cố MariaDB 10.11.20 trên macOS nếu tái diễn.

## 59. Tự mở cửa bằng khuôn mặt và bố cục web mới — Phần mềm (13/12/2026)

- **Migration 009** (`database/mariadb/009_face_auto_unlock.sql`): bảng `device_door_settings` (mặc định tắt, giữ mở 500–5000 ms). `door_commands` thêm `trigger_source` (`manual`/`face_auto`) và `face_event_id`; `account_id` cho phép NULL, ràng buộc CHECK theo nguồn. `access_events` thêm `face_event_id`, `door_command_id`, `deny_reason`. Không xóa hay đổi kiểu cột cũ; lệnh cũ thành `manual`.
- **Backend:** mỗi `face.recognized` mới (không phải bản gửi lại) đi qua `autoUnlockDeny` (`src/auto-unlock.ts`, 13 lý do từ chối). Mỗi lần đều ghi `access_events`; nếu cho phép thì ghi `door_commands` trong cùng transaction và publish `door.unlock` sau commit. Chỉ chạy khi máy chủ online, không có đường mở cửa offline. Không đổi giao thức MQTT trên dây.
- **API mới:** `GET/PUT /api/kits/:id/door/settings`, `GET /api/kits/:id/permissions`, `PUT /api/kits/:id/permissions/:userId`, `GET /api/kits/:id/access/history`, `GET /api/kits/:id/access/stats?range=today|7d|30d` (`src/access.ts`, gom nhóm theo giờ Việt Nam).
- **Web:** 6 tab: Tổng quan (KPI, biểu đồ cột chồng, người ra vào nhiều nhất, sự kiện gần nhất), Lịch sử ra vào (lọc ngày/loại/người, phân trang), Khuôn mặt, Cửa (cấu hình tự mở, cấp/thu hồi quyền theo khung giờ, mở từ xa), Cập nhật OTA, Thiết bị (ghép nối, đặt lại). Bỏ form gửi chữ LCD, bảng lệnh LCD và nhật ký `device.test`. Thống kê theo từng kit đang chọn.
- **Firmware:** `face_watch_chime(kind, door_enabled)`: khi có khóa cửa, nhận diện đúng không phát chuông, kết quả cửa phát chuông. `sdkconfig.face.defaults` đặt `CONFIG_KIT_DOOR_LOCK_GPIO=14`.
- **Kiểm chứng:** test MariaDB Kit Console đạt (gồm 29 ca bảng quyết định tự mở cửa và AU/AH), `tests/host/run.sh` đạt, build firmware profile `face` đạt (app trống 457.072 B). Chụp web 375/1440 px trên dữ liệu giả lập.
- **Chưa làm:** chạy migration 009 trên DB production, nạp firmware và nghiệm thu T1–T4 trên bo thật. Hai việc đầu cần người dùng cho phép.

## 60. Kiểm thử hồi quy tự mở cửa trước khi sửa lỗi (13/12/2026)

Chạy `./iot test face-security` từ gốc repository với Node 22.13+, dependencies Kit Console và MariaDB 10.6 (đặt `MARIADB_BIN` nếu cần). Script dùng MariaDB tạm qua socket Unix, tắt TCP, giữ log và dữ liệu thử ở thư mục tạm được in cuối lần chạy. Mỗi ca FS dùng DB riêng, MQTT mô phỏng trong tiến trình và đồng hồ điều khiển được. Không cần kit, tài khoản thật hay ảnh mặt.

Kết quả trước sửa trên MariaDB 10.6.28 là **41/50 đạt, 9 thất bại**, mã thoát 1. Cả 36 ca cũ trong nhóm đều đạt. Các ca mới trong `tools/kit-console/test/face-security.test.ts` đi qua bộ phân tích bản tin và hàng đợi KitService.

| Nhóm | Đạt/tổng | Hành vi cần bảo đảm |
|---|---:|---|
| FS01 | 1/1 | Cùng sự kiện gửi hai lần được ACK hai lần và chỉ phát một lệnh. |
| FS02 | 0/2 | Kho generation 4 phải từ chối cả 3 và 5 cùng epoch với FACE_STORE_UNTRUSTED. |
| FS03 | 2/5 | Sau truy vấn quyền, cho phép ở 999 ms, từ chối ở 1.000 và 1.500 ms khi quyền hết sau 1 giây. Với quyền vô hạn, cho phép sự kiện 10.000 ms và từ chối ở 10.001 ms. |
| FS04 | 0/1 | Ghi access_events lỗi thì chưa ACK, không lưu hay phát lệnh. Gửi lại ngay sau phục hồi phải xử lý đúng một lần. |
| FS05 | 0/1 | Sau triggered mà mất kết quả cuối, lịch sử phải giữ unconfirmed. Kiểm tra thêm nhãn Chưa xác nhận trên web sau khi sửa. |
| FS06 | 0/1 | Nếu quyền hết khi COMMIT trả về, không phát lệnh và kết thúc lệnh đã lưu để tránh treo cửa bận. |
| FS07 | 1/1 | Sự kiện đã bị từ chối vì thu hồi quyền không được mở lại khi quyền được cấp lại. |
| FS08 | 1/1 | Bỏ qua bản tin retained, sai kit hoặc cùng ID khác nội dung. |
| FS09 | 0/1 | Sau lỗi ghi nhật ký, gửi lại ở 10.001 ms phải ghi đúng một quyết định EVENT_STALE, không mở cửa. |

Bước tiếp theo là sửa kiểm tra kho và thời hạn trong `door.ts`, xử lý giao dịch và ACK trong `face.ts` cùng `mqtt-backend.ts`, sau đó sửa trạng thái lịch sử trong `access.ts` và web. Chạy lại bộ riêng đến khi đạt 50/50, không bỏ qua ca lỗi, rồi chạy `bash scripts/test-kit-mariadb.sh` và `npm run build --prefix tools/kit-console`. Bộ đầy đủ cũng tự lấy các ca FS. Chưa kiểm tra chống giả mạo ảnh/video, broker thật hoặc T1–T4. Chưa nâng DB vận hành hay nạp firmware.

## 61. Sửa lỗi hồi quy bảo mật tự mở cửa FS02–FS09 (13/12/2026)

Kết quả sau sửa: `bash scripts/test-face-security.sh` **50/50**, `bash scripts/test-kit-mariadb.sh` **147/147** (MariaDB 10.6.28), `npm run build --prefix tools/kit-console` thành công. Không sửa, bỏ hay skip ca nào trong `test/face-security.test.ts`.

| Ca | Nguyên nhân gốc | Cách sửa |
|---|---|---|
| FS02 | Điều kiện kho tin cậy chỉ so `store_epoch`; ghi chú cũ cố ý bỏ `generation` vì sợ presence cập nhật trễ. Sự kiện generation 3 (kho cũ) hay 5 (kho chưa xác nhận) vẫn mở cửa. | So cả `last_known_epoch` và `last_known_generation` với payload. Lệch thì từ chối `FACE_STORE_UNTRUSTED`. |
| FS03 | `now` lấy một lần ở đầu transaction. Truy vấn SQL chậm làm quyết định dùng giờ cũ: quyền đã hết hoặc sự kiện đã quá 10 giây vẫn được mở. | Đọc lại đồng hồ sau khi truy vấn xong dữ liệu rồi mới gọi `autoUnlockDeny`. |
| FS04 | Ghi `face_events` (transaction 1) rồi ACK, sau đó mới quyết định (transaction 2). Ghi `access_events` lỗi thì sự kiện đã lưu và ACK nhưng thiếu quyết định; gửi lại thành `duplicate`, không bao giờ được xét. | `FaceService.recordEvent` nhận hàm `decide` chạy trong cùng transaction. Lỗi thì rollback toàn bộ, không ACK. |
| FS09 | Cùng nguyên nhân FS04: lần gửi lại ở 10.001 ms bị coi là trùng, không ghi quyết định `EVENT_STALE`. | Như FS04. Lần gửi lại là sự kiện mới, bị chặn `EVENT_STALE`. |
| FS06 | Publish ngay sau COMMIT, không kiểm tra lại. Quyền hết trong lúc COMMIT vẫn phát lệnh. | `DoorService.dispatchFaceCommand` đọc lại quyền và đồng hồ trước publish. Không hợp lệ thì lệnh thành `failed` với lý do, không treo `pending`/`DOOR_BUSY`. |
| FS03 (3 ca từ chối) | Như FS03 ở trên. | Như trên. |
| FS05 | `access.ts` gộp `unconfirmed` vào `failed` nên lịch sử báo "Mở cửa lỗi" dù kit có thể đã mở. | Thêm kết quả `unconfirmed` ở backend và nhãn **Chưa xác nhận** trên web. Tab Cửa thêm lý do hủy trước khi gửi. |

- **Thứ tự mới trong `mqtt-backend.ts`:** COMMIT (sự kiện + quyết định + lệnh) → kiểm tra lại và publish `door.unlock` → gửi `event-acks`. Giao thức MQTT trên dây không đổi.
- **Đánh đổi:** nếu presence hoặc kết quả lệnh Face cập nhật generation trễ hơn sự kiện nhận diện, cửa từ chối (`FACE_STORE_UNTRUSTED`) thay vì mở. Đây là hướng an toàn. Cần quan sát trên bo thật xem có gây từ chối sai sau khi đăng ký mặt không.
- **Chưa kiểm chứng:** chống giả mạo ảnh/video, broker thật, T1–T4 trên bo thật. Chưa nâng DB vận hành, chưa nạp firmware.

### 61.1. Sửa 3 phát hiện review sau FS (13/12/2026)

Kết quả: `bash scripts/test-face-security.sh` **52/52** (50 ca FS + AU06, AU07 mới trong `test/access.test.ts`), `bash scripts/test-kit-mariadb.sh` **149/149**, build web thành công.

| Mã | Nguyên nhân gốc | Cách sửa |
|---|---|---|
| P1-01 | `insertCommand` luôn đặt hạn lệnh = giây phát + 10 s, không xét `valid_until`. Kit chỉ kiểm hạn lệnh (`door_output.cpp`, `time() >= expires`) nên vẫn mở khi quyền đã hết nếu lệnh đến trễ. | Hạn lệnh tự động = `floor_giây(min(issued + 10 s, valid_until))`. Sau làm tròn mà đã hết hạn thì ghi từ chối `PERMISSION_EXPIRED`, không tạo lệnh. Trước publish, nếu `valid_until` bị rút ngắn xuống dưới hạn lệnh đã tính thì hủy lệnh (`PERMISSION_EXPIRED`). |
| P1-02 | Bước kiểm tra lại trước publish chỉ đọc quyền và đồng hồ. Presence báo generation mới sau khi quyết định vẫn phát `door.unlock`. Quyết định cũng chỉ đọc `device_face_state` (cập nhật qua hàng đợi, có thể trễ hơn presence trong bộ nhớ). | Hàm chung `faceStoreTrusted` yêu cầu cả presence trong bộ nhớ và `device_face_state` khớp epoch/generation, healthy, không rollback, không lệnh Face chưa xác nhận. Dùng khi quyết định và trước publish; lệch thì `failed FACE_STORE_UNTRUSTED`. |
| P2-01 | `dispatched_at` ghi trong `insertCommand`, trước COMMIT và trước kiểm tra lại, nên lệnh bị hủy vẫn có mốc dispatch. | Lệnh tự động chỉ ghi `dispatched_at` sau khi qua kiểm tra lại; broker từ chối thì đặt lại `NULL`. Lệnh thủ công giữ ghi trong transaction để ca "DB rollback trước publish" vẫn không để lại dòng. |

- **Không cắt hạn lệnh theo hạn sự kiện:** FS03 yêu cầu sự kiện đúng 10 giây vẫn được mở; cắt theo `occurred_at + 10 s` sẽ cho lệnh sống 0 giây. Độ mới sự kiện vẫn được xét khi quyết định và trước publish; sau publish, lệnh sống tối đa 10 s theo TTL.
- **Đánh đổi mới:** kit đang dùng tính năng Face phải gửi `face` trong presence. Presence thiếu `face` thì không tự mở cửa (an toàn).

## 62. Mở rộng kiểm thử bảo mật trước khi gửi lệnh cửa (13/12/2026)

Chạy `./iot test face-security`. Bộ kiểm thử dùng MariaDB tạm, giả lập MQTT và điều khiển đồng hồ trong tiến trình. Bổ sung 48 ca AU08–AU16 trong `tools/kit-console/test/face-security.test.ts` bên cạnh 52 ca trước. Giữ nguyên mã ứng dụng và các điều kiện kiểm tra FS01–FS09.

| Nhóm | Số ca | Nội dung |
|---|---:|---|
| AU08 | 7 | Đổi generation, epoch, trạng thái kho hoặc bỏ trường face trong lúc ghi dispatched_at. |
| AU09 | 4 | Nhận diện đúng 10 giây, trễ thêm 1 hoặc 50 ms, quyền hết khi ghi xong. |
| AU10 | 10 | Callback lỗi, PUBACK trễ hoặc mất, kết quả từ kit đến trước callback hoặc sau timeout. |
| AU11 | 7 | Mất kết nối, khởi động lại, ngõ ra tắt, cửa bận, OTA và bản tin retained cũ. |
| AU12 | 2 | Kết quả sai boot, sai mã lệnh, retained và nhiều sự kiện đến liên tiếp. |
| AU13 | 5 | Khóa người dùng, khóa thành viên, quyền chưa bắt đầu, rollback và kho lỗi. |
| AU14 | 6 | Người lạ, mơ hồ, bản tin thiếu danh tính, sai template, seq hoặc generation. |
| AU15 | 4 | Hạn mức dùng chung với mở thủ công và biên thời gian 999/1.000 ms. |
| AU16 | 3 | Lỗi tạo lệnh, rollback và gửi lại, presence hết hiệu lực, boot cũ. |

AU08, AU09 và AU11 thay đổi trạng thái sau khi MariaDB xử lý câu UPDATE dispatched_at, trước khi trả quyền điều khiển cho luồng gửi. Nếu thay đổi cách ghi SQL, cần điều chỉnh điểm mô phỏng để vẫn kiểm tra được thay đổi trong lần chờ cuối. AU10 mô phỏng lỗi khi chưa biết kit đã nhận lệnh hay chưa. Giữ khả năng đối soát kết quả muộn và ghi nhận lỗi qua trạng thái, mã lỗi hoặc sự kiện vận hành.

Kết quả trên MariaDB 10.6.28 trước khi sửa ứng dụng là **90/100 đạt**, không bỏ qua ca nào. AU08 thất bại 7 ca vì vẫn gửi lệnh sau khi kho mặt đổi. AU09 thất bại 2 ca vì vẫn gửi sau khi trễ thêm 1 hoặc 50 ms. AU10 thất bại 1 ca vì callback lỗi không để lại dấu vết. Bước tiếp theo là kiểm tra đồng bộ presence và thời gian sau lần chờ cuối ngay trước publish, xử lý lỗi callback có ghi nhận và chạy lại cả bộ. Chưa nghiệm thu broker thật, T1–T4 hoặc chống giả mạo ảnh/video.

## 63. Sửa AU08–AU10: kiểm tra lại sau lần chờ cuối trước khi gửi lệnh cửa (13/12/2026)

Kết quả sau sửa trên MariaDB 10.6.28: `bash scripts/test-face-security.sh` **100/100**, `bash scripts/test-kit-mariadb.sh` **197/197**, `npm run build --prefix tools/kit-console` thành công. Không sửa assertion, không xóa hay skip ca nào. Giao thức MQTT trên dây không đổi. Không đổi schema, không chạy migration trên DB thật, không nạp firmware.

| Ca | Nguyên nhân gốc | Cách sửa |
|---|---|---|
| AU08 (7 ca) | `dispatchFaceCommand` kiểm tra quyền, kho mặt và đồng hồ, **rồi** mới `await` ghi `dispatched_at` và publish. Presence báo kho đổi (generation, epoch, health, mất `face`) trong lần chờ đó không được xét lại. `publishDoor` chỉ kiểm tra online, boot, ngõ ra và OTA, không kiểm tra kho mặt. | Tách phần presence trong RAM của `faceStoreTrusted` thành hàm đồng bộ `liveFaceTrusted`. Gom các điều kiện thành `recheck(now)` và gọi lại ngay sau `UPDATE dispatched_at`. Từ đó đến `publish` không còn `await`. Không đạt thì lệnh thành `failed` với lý do, `dispatched_at=NULL`, `finished_at`. |
| AU09 (2 ca) | Cùng nguyên nhân: đồng hồ đọc trước lần ghi. Sự kiện đúng 10 giây qua được kiểm tra, ghi DB thêm 1–50 ms đã quá hạn nhưng vẫn phát. | `recheck` đọc lại `now()` sau lần ghi, xét lại `EVENT_STALE`, hạn quyền và hạn lệnh. |
| AU10 (1 ca) | Callback `client.publish` gặp `error` thì `return` im lặng: không trạng thái, không mã lỗi, không sự kiện. | Ghi sự kiện vận hành `DOOR_PUBLISH_FAILED`. Giữ lệnh `pending` (không đánh `failed`, không suy đoán cửa đã đóng). Hết `result_expires_at` thì thành `unconfirmed`, và kết quả đến muộn vẫn đối soát được như trước. |

- **Không mở trùng:** không có cơ chế tự gửi lại lệnh. Gửi lại sự kiện là `duplicate`, nên không tạo hay phát lệnh mới. Lệnh đã hủy không sống lại (đã có ca kiểm tra trong AU08/AU09).
- **Phạm vi:** quyền và trạng thái DB của kho mặt vẫn đọc một lần trước khi ghi. Sau lần ghi chỉ xét lại phần đồng bộ (presence trong RAM, đồng hồ, quyền đã đọc). Thay đổi quyền trong DB đúng vào lúc ghi `dispatched_at` vẫn dựa vào hạn lệnh đã tính theo `valid_until`.
- **Chưa kiểm chứng:** broker thật, T1–T4 trên bo thật, chống giả mạo ảnh/video.

### 63.1. Sửa 3 phát hiện review sau AU08–AU10 (13/12/2026)

Kết quả trên MariaDB 10.6.28: `bash scripts/test-face-security.sh` **103/103** (thêm AU17 ×2, AU18; AU11 siết lại để kiểm tra đúng mã lỗi), `bash scripts/test-kit-mariadb.sh` **200/200**, `npm run build --prefix tools/kit-console` thành công. Trước khi sửa code, 9 ca mới hoặc siết lại đều thất bại. Không nới assertion cũ nào. Stub `MqttBackend` trong `test/access.test.ts` được cập nhật theo kiểu trả về mới (`publishDoor` trả lý do thay vì boolean, thêm `doorBlock`); assertion của AU05 giữ nguyên.

| Mã | Nguyên nhân gốc | Cách sửa |
|---|---|---|
| P2-01 | `dispatchFaceCommand` ném lỗi (SQL lỗi sau COMMIT) thì `mqtt-backend.ts` chỉ ghi `DOOR_AUTO_ERROR`. Lệnh còn `pending` chặn `DOOR_BUSY`, rồi `expire()` biến mọi lệnh `pending` thành `unconfirmed`, kể cả lệnh chưa từng gửi. | Bọc bước kiểm tra lại và publish: lỗi ném ra nghĩa là `publishDoor` chưa giao lệnh, nên đánh `failed DISPATCH_ERROR`, `dispatched_at=NULL`, `finished_at` ngay. Nếu DB vẫn lỗi, `expire()` đối soát: lệnh hết hạn mà `dispatched_at IS NULL` thành `failed DISPATCH_ERROR`, còn đã giao thì vẫn `unconfirmed`. |
| P2-02 | Callback `MqttBackend` chỉ nhận tên sự kiện, nên `KitService` ghi `device_id=null`. `snapshot()` lọc theo kit sở hữu nên chủ kit không thấy. | Callback nhận thêm `device`; `DOOR_PUBLISH_FAILED` và `DOOR_AUTO_ERROR` gắn mã kit. AU18 kiểm tra chủ kit thấy, tài khoản khác không thấy, và kết quả đến muộn vẫn đối soát được. |
| P3-01 | `publishDoor` trả `false` cho mọi lý do và `publish()` luôn ghi `MQTT_OFFLINE`. Ngoài ra bước kiểm tra lại xét kho mặt trước kết nối, nên kit mất kết nối bị ghi `FACE_STORE_UNTRUSTED`. | Thêm `MqttBackend.doorBlock()` (đồng bộ) trả đúng lý do: `MQTT_OFFLINE`, `BOOT_MISMATCH`, `COMMAND_EXPIRED`, `DOOR_DISABLED`, `DOOR_BUSY`, `OTA_BUSY`, `OTA_PENDING_VERIFY`. `publishDoor` và bước kiểm tra lại dùng chung hàm này, xét kết nối trước kho mặt. Mở thủ công trả đúng mã đó qua API. Thêm thông báo cho `BOOT_MISMATCH`, `COMMAND_EXPIRED` ở server và nhãn `DISPATCH_ERROR` trên tab Cửa. |

- **Đổi mã lỗi:** lệnh hết hạn trước publish ghi `COMMAND_EXPIRED` thay cho `expired` (mã `expired` do kit gửi về vẫn giữ nhãn cũ). Giao thức MQTT trên dây không đổi.
- **Còn lại:** nếu lần ghi `dispatched_at` đã áp dụng trong DB nhưng kết nối lỗi trước khi trả kết quả, và DB vẫn lỗi khi đánh `failed`, lệnh hết hạn thành `unconfirmed` dù chưa gửi. Đây là hướng an toàn (không báo sai là đã thất bại khi chưa chắc). Web chưa hiển thị danh sách `events` của snapshot; chủ kit hiện chỉ xem được qua API.
- **Chưa kiểm chứng:** broker thật, T1–T4 trên bo thật, chống giả mạo ảnh/video. Không commit, không migration DB thật, không nạp firmware.

### 13/12/2026 — Giao diện Kit Console trên desktop và điện thoại

- Thay danh sách bên trái bằng bộ chọn kit, chuyển thông số sang Thiết bị và thêm thanh điều hướng dưới ở màn hình ≤ 768 px có hỗ trợ Popover API. Tổng quan có bảng theo giờ/ngày dùng chung dữ liệu với biểu đồ. Theo lựa chọn của người dùng, đã khôi phục nền xám xanh, khung trắng, điểm nhấn xanh lá và phông hệ thống. Giữ viền ô nhập có độ tương phản cao và điều hướng bằng bàn phím.
- Đã chạy `npm run build --prefix tools/kit-console` và kiểm tra đăng nhập, sáu mục, đổi kit, ẩn OTA khi không áp dụng và mở bảng 24 giờ bằng Enter trên Chromium dùng API giả ở 320, 390, 768, 820 và 1440 px. Không thấy tràn ngang toàn trang. Tại 390 px, nội dung tab bắt đầu ở 139 px sau khi khôi phục kiểu cũ, so với khoảng 517 px khi còn danh sách kit riêng. Impeccable không báo lỗi khi quét mã trong `tools/kit-console/web`.
- Bước tiếp theo là kiểm tra trên điện thoại thật và trình đọc màn hình, thử với dữ liệu thực trong LAN khi mất WAN. Phiên này chưa kiểm tra phần cứng, không đổi API, firmware, pinout hay cơ sở dữ liệu.

### 13/12/2026 — Sửa ba lỗi sau audit giao diện

- Giảm số nhãn trục thời gian theo chiều rộng biểu đồ và cỡ chữ, giữ đủ cột và dòng dữ liệu. Mã kit đang chọn tự xuống dòng. Nút **Thêm** luôn giữ tên và có dấu mở menu.
- Build và quét Impeccable trên web thành công. Đã thử sáu mục, đổi kit và bảng 24 giờ, 7 ngày, 30 ngày trên Chromium với API giả ở 320, 390, 768, 820 và 1440 px. Khi tăng cỡ chữ gốc lên 200% ở 320 và 390 px, hai biểu đồ theo ngày không tràn ngang, các nhãn cách nhau ít nhất 20 px và mã kit thử nghiệm dài hiện đủ. Thử mở, đóng menu bằng Enter và Escape trên bố cục điện thoại.
- Bước tiếp theo là kiểm tra trên điện thoại thật và với trình đọc màn hình. Chưa kiểm chứng trên phần cứng hay hệ thống đang vận hành.

### 13/12/2026 — Lịch sử ra vào và Cập nhật OTA

- Bộ lọc có cùng chiều cao, tự chuyển thành một cột khi thiếu chỗ. Khi thiếu route Fastify, web ẩn đường dẫn, giữ bộ lọc và cho phép thử lại. Lỗi nghiệp vụ có mã 404 vẫn giữ thông báo của máy chủ.
- Hai cột OTA có cùng chiều rộng và căn đáy nút trên desktop. Web phân biệt đang tải, chưa có dữ liệu và lỗi. Có thể chuẩn bị tệp khi kit ngoại tuyến. Phần kích hoạt hiển thị lý do bị chặn và chờ lần tải danh sách phiên cập nhật đầu tiên thành công.
- Build web đạt, 2/2 kiểm thử polling và xử lý lỗi đạt, 103/103 kiểm thử bằng MariaDB tạm đạt. Chromium với API giả ở 320, 390, 768, 820 và 1440 px đã kiểm tra thử lại, giữ bộ lọc, trạng thái ngoại tuyến và hiển thị SHA-256. Tại 1440 px hai nút rộng 587 px và thẳng hàng.
- Tiến trình backend được kiểm tra khởi động trước khi thêm API lịch sử. Cần đối chiếu schema và phiên bản backend khi triển khai rồi kiểm tra lịch sử bằng tài khoản có quyền. Chưa khởi động lại dịch vụ, chạy migration trên dữ liệu thật hay kích hoạt OTA.

### 14/12/2026 — Kiểm thử hồi quy cấu hình cửa, lịch sử và quyền

- Thêm 5 ca API vào `bash scripts/test-kit-mariadb.sh` và 2 ca Chromium với API giả vào `npm run test:ui --prefix tools/kit-console`. Máy chưa có Chromium cho Playwright cần chạy `cd tools/kit-console && npx playwright install chromium` một lần.
- Cả 7 ca mới đều chưa đạt. Khi phát lại hai lần lưu toàn bộ cấu hình từ hai phiên của chủ kit trên MariaDB tạm, trạng thái chuyển từ tắt ở 3000 ms sang bật ở 1500 ms. API từ chối cập nhật từng trường. Lọc mở từ xa theo người trả HTTP 503. Thống kê đếm 7 lệnh dù chỉ 2 lệnh được xác nhận. Cả hai mốc quyền nhận 29/02/2026 thành 01/03/2026. Trên Chromium, nhãn vẫn hiện “Được mở cửa” sau khi hết hạn, bản nháp 1500 ms còn nguyên.
- Build đạt. Chưa sửa ứng dụng hay thử trên bo thật. Ưu tiên sửa thao tác lưu của hai phiên rồi chạy lại cả hai bộ kiểm thử.

### 14/12/2026 — Sửa bảy lỗi cấu hình cửa, lịch sử và quyền

- Web chỉ gửi trường đã sửa. Backend khóa dòng cấu hình trong giao dịch và giữ giá trị hiện tại của trường bị bỏ qua. Nếu hai phiên sửa cùng một trường, lần ghi sau có hiệu lực.
- Lọc mở từ xa theo người trả danh sách rỗng. Thống kê mở từ xa chỉ cộng `triggered` và `completed`. Cả hai mốc quyền từ chối ngày không tồn tại.
- Tab Cửa làm mới quyền và cấu hình mỗi 5 giây khi hiển thị, giữ riêng bản nháp. Khi lưu quyền, mốc không sửa giữ nguyên giây và mili giây.
- Trước khi sửa, 5 ca API và 2 ca Chromium mới đều thất bại. Sau khi sửa, build đạt, MariaDB tạm đạt 206/206 và Chromium với API giả đạt 2/2. Kiểm tra Chromium bổ sung xác nhận lưu quyền vẫn giữ mốc giờ chính xác và bản nháp 1.500 ms qua lần làm mới tiếp theo. SHA-256 của bộ test và hai tệp package không đổi.
- Bước tiếp theo khi triển khai là cập nhật backend trước web, tải lại các tab cũ và thử hai phiên trên LAN. Chưa triển khai, đổi dữ liệu thật hay thử trên bo.

### 14/12/2026 — Nâng database Kit Console đang chạy lên schema 9

- Xác nhận không có tác vụ đang xử lý, dừng backend và tunnel, sao lưu schema 8 của `door_mqtt_local` vào thư mục riêng dưới `.local/kit-console/backups/` (tệp SQL 0600, kiểm tra SHA-256). Chạy migration 009 và cấp lại quyền runtime. Giữ nguyên MariaDB 10.6.28 và database riêng `door_local` ở schema 1.
- Đã kiểm tra đủ phiên bản 1–9 và bốn ràng buộc mới có tên. Dữ liệu các cột cũ của hai bảng bị sửa có cùng SHA-256 trước và sau. Cả 5 lệnh cũ mang nguồn `manual`, chưa bật tự mở cửa cho kit nào.
- Sau khi khởi động lại, tunnel từng trả 502 khi phiên lệnh kết thúc. Đã chạy lại script trong phiên riêng và kiểm tra hai lần sau khi thoát. Trang công khai và health backend đều trả HTTP 200.
- Chưa thử khôi phục bản sao lưu hoặc điều khiển bo. Bước tiếp theo là kiểm tra lịch sử và quyền bằng tài khoản chủ kit, sau đó nghiệm thu trên bo khi được phép.

### 14/12/2026 — Mô phỏng cửa trên web khi kit tắt ngõ ra

- Quyền đang có hiệu lực. Ba lần nhận diện lúc 11 giờ 24 (giờ Việt Nam) bị từ chối với `DOOR_DISABLED`. Heartbeat MQTT trực tiếp xác nhận `door.enabled=false`. Lúc 11 giờ 28, tự mở cửa thật đã tắt (`AUTO_UNLOCK_DISABLED`).
- Tab Cửa hiển thị mô phỏng riêng khi kit báo tắt ngõ ra. Máy chủ kiểm tra quyền và độ mới của sự kiện, cập nhật RAM sau commit, giữ nguyên kết quả cửa thật. Không nạp bo, đổi GPIO, bật tự mở hay sửa quyền. Thời lượng đang lưu là 5 giây.
- Build web đạt, MariaDB tạm đạt 109/109 ca kiểm tra quyền và khuôn mặt, Chromium dùng API giả đạt 3/3. Đã khởi động lại bằng script tunnel, kiểm tra backend và trang công khai HTTP 200, đúng bản JS mới.
- Bước tiếp theo là thử nhận diện trực tiếp với tab Cửa đang mở, kiểm tra trạng thái Đang mở → Đã khóa và mốc giờ mô phỏng. Chưa xác minh lượt nhận diện mới trên bo sau triển khai.

### 14/12/2026 — Rút gọn tab Cửa và phân trang lịch sử

- Bỏ ô mô phỏng, thông báo cấp/thu hồi và biểu mẫu khung giờ. Trạng thái quyền hiển thị cạnh tên. Cấp mới không giới hạn thời gian. Giữ nguyên quyền đã lưu và logic máy chủ, kể cả mô phỏng trong RAM.
- Bảng Lịch sử ra vào mặc định 5 dòng, chọn được 5 hoặc 10 dòng mỗi trang. Đổi số dòng giữ bộ lọc và quay về trang đầu.
- Build đạt, 4/4 ca Chromium với API giả đạt, gồm kiểm tra chiều rộng 375 px. Trang công khai trả HTTP 200, SHA-256 của JS khớp bản build. Chưa thao tác trên quyền thật hay bo. Khi nghiệm thu trực tiếp, tải lại trang để dùng giao diện mới.

### 14/12/2026 — Nạp lại Kit Console bật GPIO14

- Trước khi nạp, heartbeat trực tiếp báo `door.enabled=false`, không có lệnh cửa hay OTA đang chạy. Đọc riêng otadata cho hai seq 5 và 4, CRC hợp lệ, ô đang chạy là `ota_0` VALID.
- Build `kit_console --profile face` (MQTT, Face AI, DIO, GPIO14 active-high), 3.671.696 byte, SHA-256 `3676c4c62772f271697bec38cc3a0c6ddeef89b1f7c9032dbdb0a8a8b70bcee3`. Nạp qua script app-only có kiểm tra MQTT tại 0x20000. verify_flash đạt, SHA-256 vùng bảo vệ 0x00000–0x1FFFF trùng trước/sau. Bản sao riêng trong `.local/kit-console/flash-guard-rwH6qLLV/`.
- Sau nạp lần kiểm tra đầu chỉ nhận bản tin lưu cũ. Reset qua RTS để thu UART, GPIO14 OutputEn=1, Pulldown=1, door_triggers=0. Heartbeat trực tiếp sau đó báo `ota_0` valid, Face healthy, `door.enabled=true`, `state=locked`. Backend đã nhận heartbeat. Giữ tự mở cửa tắt. Chưa gửi lệnh mở cửa hoặc đo ngõ ra. Bước tiếp theo khi được phép là thử mở từ xa với LED và xác nhận tự khóa lại.

### 14/12/2026 — Gộp người dùng và mẫu khuôn mặt

- Trong **Khuôn mặt → Quản lý người dùng**, bấm **Danh sách người dùng** để xem mẫu theo từng người. Danh sách tự mở sau khi thêm người. Nhóm theo ID, giữ nhóm riêng cho mẫu chưa liên kết. Không thay đổi API, dữ liệu hoặc điều kiện xóa.
- Build đạt, Chromium với API giả đạt 5/5, gồm trường hợp trùng tên, chưa có mẫu, mẫu khác epoch và màn hình 375 px. Trang công khai HTTP 200, SHA-256 của JS trùng bản build. Chưa đăng ký hay xóa mẫu trên bo. Bước tiếp theo khi nghiệm thu là đối chiếu danh sách với số mẫu trên kit.

### 14/12/2026 — Danh sách mẫu và lịch sử Face AI trên web

- Trong **Quản lý người dùng**, tìm theo tên hoặc lọc người thiếu góc. Mỗi người có một dòng mở rộng theo ID. Chỉ đếm góc khác nhau trong chu kỳ kho hiện tại. Mẫu chưa gắn góc dùng thời điểm ghi nhận. Dòng khác chu kỳ chờ đối soát và không tính vào số mẫu cần xóa. Hộp thoại chặn xác nhận nếu kho đổi epoch hoặc generation.
- Trong **Lịch sử nhận diện & lệnh**, hai bảng dùng giờ địa phương đến giây. Tra góc theo mã mẫu, người dùng và chu kỳ kho. Khi kit chưa đồng bộ giờ, hiển thị giờ máy chủ nhận. Lệnh đăng ký nhiều góc hiển thị số mẫu đã lưu.
- Build đạt. Chạy npm test qua `bash scripts/test-kit-mariadb.sh` với MariaDB tạm đạt 213/213. Chromium với API giả đạt 6/6. Đã kiểm tra ảnh ở 375 và 1440 px, trạng thái sau khi làm mới và tiêu đề khi đủ 50 sự kiện, 30 lệnh. Chưa thử trên bo. Bước tiếp theo là đối chiếu góc và thời điểm với lịch sử thực tế của kit.

### 14/12/2026 — Trang Cửa trên Kit Console

- Đưa Mở cửa từ xa lên đầu trang. Trạng thái ngõ ra lấy từ tín hiệu mới của kit. Lịch sử ghi “Hoàn tất” khi lệnh kết thúc, không xác nhận vị trí cửa vật lý. Giữ bước nhập `MO-CUA`.
- Cấu hình tự mở bằng khuôn mặt báo khi chưa lưu. Cấp và thu hồi quyền vẫn có hiệu lực ngay khi máy chủ chấp nhận.
- Build đạt. Chromium với API giả đạt 7/7. Đã xem trang ở 375 và 1100 px, kiểm tra tên dài và quyền hết hạn. Chưa thử khóa thật. Khi nghiệm thu, đối chiếu tín hiệu ngõ ra và lịch sử trong một chu kỳ mở khóa trên kit.

### 14/12/2026 — Bảng quyền và phân trang lịch sử

- Trang Cửa hiển thị tên, quyền hiện tại và thao tác theo từng người. Người chưa được cấp quyền hoặc đã bị thu hồi đều hiện “Không có quyền”. Bỏ dòng mô tả ngõ ra khi ở mức khóa, giữ thông báo khi chưa thể gửi lệnh.
- Dùng chung bộ chọn 5/10 dòng và mũi tên ở cuối bảng lịch sử lệnh mở khóa, lịch sử ra vào và hai bảng lịch sử Face AI. Face AI phân trang trong dữ liệu gần nhất đã tải. API lệnh mở khóa nhận thêm `offset`, trả `has_more` và kiểm tra thời gian chờ độc lập với trang đang xem.
- Build đạt, MariaDB tạm đạt 213/213, Chromium với API giả đạt 9/9. Đã xem ảnh trang Cửa ở 375 và 1100 px. Chưa triển khai hay thử trên bo. Khi triển khai, cập nhật backend trước web rồi đối chiếu các trang lịch sử lệnh trên kit.

### 14/12/2026 — Sự kiện gần nhất trong Tổng quan

- Đặt sự kiện cạnh bảng xếp hạng trên màn hình rộng, xếp dọc trên điện thoại. Hiển thị tối đa 5 dòng từ 20 sự kiện mới nhất. Gộp các lần mở thành công bằng khuôn mặt liên tiếp cùng ID và thời lượng trong 30 giây cùng ngày. Lịch sử chi tiết vẫn giữ từng lượt.
- API lịch sử trả thêm `duration_ms` từ lệnh. Khi chưa xác nhận, giao diện ghi thời lượng yêu cầu. Thời điểm hiển thị theo giờ địa phương, thêm ngày nếu khác hôm nay.
- Build đạt. Lần kiểm thử đầu MariaDB tạm dừng với signal 11, chạy lại trên cụm tạm mới đạt 213/213. Chromium đạt 10/10. Kiểm tra riêng danh sách với API giả trên Chromium, Firefox và WebKit ở 320, 375, 820 và 1440 px đều đạt. Chưa triển khai hay thử trên bo. Bước tiếp theo là đối chiếu thời lượng và số lượt với lịch sử thực sau khi cập nhật backend và web.

### 14/12/2026 — Công tắc quyền mở cửa

- Bảng còn hai cột Tên và Quyền mở cửa. Công tắc gửi thay đổi ngay, hiển thị theo phản hồi máy chủ. Giữ thao tác hủy lịch cho quyền chưa có hiệu lực hoặc đã hết hạn. Bật lại sẽ cấp quyền không giới hạn thời gian như thao tác cấp quyền cũ.
- Build đạt, Chromium với API giả đạt 10/10, gồm chuột, phím Space và lỗi lưu. Đã xem hai trạng thái ở 375 px. Chưa thay đổi quyền trên kit thật. Khi nghiệm thu, đối chiếu quyền sau khi tải lại trang.

### 14/12/2026 — Kết quả xét quyền trên kit và kho v2 thử nghiệm

- Cập nhật backend trước kit. Heartbeat trực tiếp có `face.access_notice: 1` cho phép gửi kết quả cuối trong ACK. Đối chiếu ID của sự kiện với lệnh tự mở. Khi ngõ ra tắt nhưng tự mở bật, web vẫn mô phỏng, kit báo “Chưa mở được cửa”. Từ mốc 3 giây bỏ qua kết quả hiển thị trễ. Web báo “Cần đăng ký lại” cho mẫu cũ khi epoch tăng và kho mới khỏe, rỗng.
- [Kết quả kiểm thử](../tests/kich-ban-kiem-thu-bao-mat-va-tu-choi.md) gồm MariaDB 225/225, Chromium 11/11, host, build và TLS giả lập. Chưa triển khai backend, chưa nạp bo. Giữ nguyên pinout, NVS và bảng phân vùng. Bước tiếp theo là nghiệm thu LCD/chuông/LED với firmware Face thông thường khi được phép nạp. Thử bảo mật phần cứng riêng trên bo dự phòng sau khi có quy trình được duyệt.

### 14/12/2026 — Nạp Face thường có thông báo quyền

- Đã khôi phục MariaDB local và khởi động lại backend qua script tunnel. Trước khi nạp không có lệnh cửa hay OTA đang hoạt động. Tự mở đang bật, giữ nguyên. Bảng phân vùng khớp bản build, hai seq 5 và 4 có CRC hợp lệ, `ota_0` valid.
- Nạp app-only bằng script bảo vệ có kiểm tra MQTT tại `0x20000`. Ảnh 3.676.544 byte, SHA-256 `2728499e280e9f3aad384a4632d228eff848ad4c6130c0f38faedd38d34b087a`. Verify đạt, SHA-256 vùng bảo vệ trùng trước/sau. Sao lưu riêng `.local/kit-console/flash-guard-Ur4YUUEf/`.
- Lần đầu không có heartbeat trực tiếp trong 29 giây. Sau reset RTS, UART báo `door_triggers=0`, heartbeat trực tiếp báo `online`, `ota_0 valid`, `face.health=healthy`, `face.access_notice=1` và `door.enabled=true`, `locked`. Backend HTTP 200, trạng thái Face cập nhật cách 12 giây. Không gửi lệnh mở cửa. Chưa nghiệm thu tình huống người thật, LCD, chuông và LED. Kho v1 giữ nguyên, chưa thử mức 2.

### 14/12/2026 — Giữ mở đến khi có lệnh khóa, giao thức cửa v2

- [Kế hoạch và bảng nghiệm thu](ke-hoach-giu-trang-thai-mo-khoa.md). Cả mở từ xa và mở bằng khuôn mặt đều giữ mở khi mất mạng. Sau khi có mạng, phải gửi lệnh khóa. Kit yêu cầu khóa khi khởi động, bắt đầu OTA hoặc đổi đích MQTT. Không lưu trạng thái mở vào NVS. Không thêm dòng LCD và sự kiện tự khóa.
- Chọn fail-safe, giả định GPIO14 cao cấp điện giữ khóa, thấp nhả khóa. Mất nguồn khóa thì nhả. Giữ nguyên pinout màn hình và loa. Web lấy trạng thái từ heartbeat, tra nguồn và giờ phát lệnh bằng `open_command_id`, cảnh báo khi mở quá 10 phút. Giới hạn 6 lệnh mỗi loại mỗi phút để các lượt mở không dùng hết hạn mức khóa.
- Host đạt, gồm 41 trường hợp MQTT cửa. Build và verify Kit Console mặc định, MQTT, Face và Face Recognition B4 đạt. Kiểm tra bộ nhớ tĩnh Face đạt, ô OTA còn 452.624 byte. MariaDB tạm đạt 224/224, gồm nâng schema, giữ thời lượng lệnh cũ, kiểm tra quyền, ACK và MQTT. Web build đạt, Chromium với API giả đạt 12/12. Ảnh 375 và 1440 px ở `.local/tai-lieu/ke-hoach-giu-trang-thai-mo-khoa/door-*.png`.
- Chưa nâng DB đang dùng, triển khai dịch vụ hay nạp bo. Bước tiếp theo khi được phép là dừng backend, sao lưu, nâng schema 10, cấp lại quyền runtime và cập nhật backend/web trước firmware. Kit v1 sẽ tạm ngừng nhận lệnh cửa. Nghiệm thu lại Bậc A với LED theo cực tính mới, gồm 10 phút giữ mở, mất mạng, reset và OTA. Chưa kiểm chứng relay, khóa thật hay bộ nhớ khi chạy trên bo.

### 14/12/2026 — Nâng DB và nạp bo cho giao thức cửa v2

- Dừng backend và tunnel khi không có tác vụ cửa, Face hay OTA đang chạy. Sao lưu schema 9 ngoài Git ở `.local/kit-console/backups/latch-v9.guR4ARQs/` (0600, kiểm tra SHA-256 đạt). Nâng `door_mqtt_local` lên schema 10, cấp lại quyền runtime. Đối chiếu ID, trạng thái và thời lượng của 31 lệnh cũ trùng khớp, đều có `action=unlock`. Giữ nguyên tự mở đang bật.
- Bảng phân vùng khớp bản build. Hai bản ghi otadata có seq 5 và 4, CRC hợp lệ, `ota_0 valid`. Nạp Face MQTT qua script app-only tại `0x20000`, 3.676.144 byte, SHA-256 `8761d03dd3ef944d44e49729b8e6785cbe8ec09c29901a5d30076e5a10b241fc`. Verify đạt, SHA-256 vùng bảo vệ trước/sau giống nhau. Bản sao lưu ở `.local/kit-console/flash-guard-YH3QtB5i/`.
- Sau 42 giây chưa thấy heartbeat trực tiếp, reset RTS một lần. UART báo khóa với 0 lần kích rồi mở với 1 lần kích. Heartbeat xác nhận `ota_0 valid`, Face khỏe, giao thức cửa v2. DB có thêm một lệnh `face_auto` đã `triggered`, sau 84 giây kit vẫn báo `unlocked`. Không gửi lệnh thử cửa. Tunnel từng trả 530/502 khi shell đóng, đã chạy lại script start trong phiên tách riêng và kiểm tra nhiều lần HTTP 200, DB sẵn sàng.
- Cần nghiệm thu LED theo cực tính mới, khóa từ web, giữ mở 10 phút, mất mạng và OTA. Chưa xác minh trạng thái vật lý của chốt.

### 14/12/2026 — Chuyển Nấc 1 trên kit thật

- Đã cấp HMAC_UP KEY0 một lần, xác minh khóa đọc/ghi và mục đích. Nạp profile secure vào ota_0 bằng script app-only có MQTT, giữ pinout và bảng phân vùng. Firmware đã chuyển NVS sang AES-XTS và xóa 5 mẫu v1 theo xác nhận. Kho mặt v2 dùng AES-256-GCM. Secure Boot và Flash Encryption vẫn tắt.
- UART mở lại NVS và v2 qua 5/5 reset. MQTT trực tiếp báo healthy, camera OK, 0 mẫu, epoch 8, generation 0 và locked. Xem [bằng chứng và giới hạn](../tests/kich-ban-kiem-thu-bao-mat-va-tu-choi.md).
- Từ nay chỉ nạp hoặc OTA profile secure, không đặt biến digest chuyển đổi. Bước tiếp theo là đăng ký lại, thử nhận diện sau reset và kiểm tra trạng thái vật lý của chốt. Bảo vệ các bản sao cũ vì NVS trong đó chưa mã hóa.

### 15/12/2026 — Kiểm tra phân quyền và giới hạn HTTP của Web Console

- Dùng hai tài khoản và hai kit trên MariaDB tạm. Cả 19 route GET/POST/PUT dưới `/api/kits/:id` trả `403 FORBIDDEN` khi A dùng phiên và CSRF hợp lệ để truy cập kit của B. Kiểm tra CSP, các header bảo vệ và phản hồi lỗi không kèm stack.
- Test trước khi sửa cho thấy server tính sai IP với chuỗi chuyển tiếp, áp giới hạn OTA cho dữ liệu nhị phân ngoài OTA và trả nhầm mã lỗi khi body quá lớn. Khi bật `KIT_TRUST_PROXY`, chỉ tin proxy trên loopback theo cấu hình tunnel cùng máy. Giữ mức 4 KiB mặc định, 8 KiB cho đăng nhập và giới hạn riêng cho tải firmware.
- Build Kit Console đạt. Một lượt MariaDB tạm dừng với signal 11. Chạy lại riêng `bash scripts/test-kit-mariadb.sh` đạt 250/250. Chưa triển khai lên backend đang chạy. Bước tiếp theo là xác nhận hai mạng khách có bộ đếm đăng nhập riêng qua Cloudflare Tunnel sau khi triển khai.

- Cập nhật triển khai 15/12/2026 sau [CI xanh của PR #41](https://github.com/thangbienhoa3/IoT/actions/runs/49498399979). Mã backend local trùng commit `bc09bad`. MariaDB vận hành đã dừng với signal 11 cùng giây với MariaDB tạm lúc 15:24:58, chưa rõ nguyên nhân. Khởi động lại từ dữ liệu hiện có, xác nhận không có lệnh đang chạy trước khi restart. Chạy script tunnel trong phiên tách riêng để giữ MariaDB và tunnel khi shell đóng. Kiểm tra từ phiên khác đạt HTTP 200 cho backend, health và domain. Hoãn thử đăng nhập từ hai mạng.

### 15/12/2026 — Hợp nhất lệnh kiểm thử và vận hành

- Giảm từ 16 xuống 11 script Bash. `./iot server` dùng lại script tunnel, `./iot db` gọi MariaDB local hoặc phpMyAdmin. Xem [bảng lệnh](../how-to/build-va-ci.md).
- `./iot test host` và `./iot test --skip-mariadb` đạt. Giữ cả hai bài OTA và log cho công cụ thu thập bằng chứng. Đã kiểm tra cách chuyển tham số và mã thoát bằng script giả lập.
- Chưa tác động server, database vận hành hay bo. Bước tiếp theo là chạy nhóm MariaDB trên môi trường tách biệt do sự cố signal 11 đã ghi ở trên, sau đó kiểm tra trọn bộ L1–L4.

### 15/12/2026 — Kiểm thử tích hợp, USB và OTA trên kit Nấc 1

- Dùng backend đang chạy và MariaDB 10.6.28 của tunnel. Bộ tích hợp dùng MariaDB 10.11.20 tạm qua socket riêng, đạt 250/250. Chromium đạt 12/12, 14 mã từ chối khớp. Secure Boot ký thử trên máy đạt, bootloader 28.672/32.768 B, từ chối cả ảnh thiếu chữ ký và ảnh bị sửa. Không bật Secure Boot hoặc Flash Encryption trên bo.
- Xác minh đúng bo, bản app Nấc 1 ban đầu và ota_0 VALID (seq 5). Sao lưu hai ô app và kho mặt mã hóa. Dùng profile secure bật OTA riêng, không đặt digest chuyển NVS. Script app-only có MQTT nạp 0.1.1-sec15 vào ota_0, verify thành công, SHA-256 vùng bảo vệ giống nhau trước và sau nạp USB.
- Backend kích hoạt OTA qua Wi-Fi sang 0.1.2-sec15 (3.640.640 B), verified sau 106,5 giây và completed sau 136,6 giây tính từ phản hồi tạo job. Sau reset, **ota_1 VALID (seq 6)**, MQTT online, OTA ready, camera OK, khóa báo locked. Kho mặt mã hóa 262.144 B khớp từng byte, 5 mẫu, epoch 8, generation 1. Không thử tác động chốt hoặc xác thực bằng mặt thật. Không nạp USB đè ota_0 khi ota_1 đang chạy. Muốn quay lại ota_0 cần OTA chính thức với ảnh secure tương thích.
- `./iot test live` qua HTTPS đạt 18/18, LCD 5/5 flushed, p50 1.312 ms, p95 1.341 ms. Bằng chứng local trong `.local/nghiem-thu-bo/2026-12-15-ota-secure/ota-secure.vCcVTduB/`, log UART sau reset `.local/logs/2026-12-15-integration/integration-uart-hketl3t7`. Không đưa log, bản sao hay firmware vào Git.
- Riêng UART-01 báo 0 mẫu bộ nhớ. Log ngắn trước và sau OTA cùng báo WARN với largest_internal và largest_dma 31.744 B, không ghi nhận OOM. Sau OTA min_internal 82.043 B. Cổng riêng `verify-kit-memory-uart.py` không đạt do thiếu mốc mfn_ready. Bước tiếp theo là chỉnh bộ đọc UART của verify-cli và đo tối thiểu 600 giây sau khi mô hình trích xuất embedding lần đầu.

### 15-12-2026 — Rà soát MQTT trên host và simulator

Đã chạy `./iot test local` theo biên bản MQTT-01..32 (lưu cục bộ). Bản v2 đạt 7/7 bước, D2.2 đạt 35/35, MariaDB tạm đạt 259/259. Sau hai sửa đổi test đã duyệt, 48/48 tệp giữ nguyên SHA-256 trong lần chạy cuối. Không cần đổi mã triển khai. Bằng chứng ở `.local/kit-console/auto-test-2026-12-15T10-00-30Z/`.

Bước tiếp theo là kiểm tra ACL và phiên lưu trên EMQX bằng tài khoản thử riêng, sau đó đo mất Wi-Fi, reset và UART trên bo thử dùng LED. Chưa thực hiện các thao tác này hoặc thay đổi broker trong phiên U/S.

### 15-12-2026 — ACL cho ba tài khoản thử trên EMQX Cloud

Trên `iot-mqtt-dev`, đã nhập 17 quyền theo username và đối chiếu từng quyền trên Console. Giữ quy tắc chung từ chối publish và subscribe trên `#`. Mỗi kit thử dùng device ID trùng username (`kit-test-a`, `kit-test-b`), chỉ subscribe `commands`, `event-acks` và publish `events`, `results`, `presence` trên nhánh của mình trong `door/v1/devices/`. Theo phạm vi P12 đã duyệt, `backend-test` được subscribe ba loại bản tin này với `+` cho cả kit thật, chỉ được publish lệnh và ACK cho hai kit thử.

Chưa chạy P1–P14 trên broker. Cần tách mật khẩu thử để tránh dùng chéo danh tính và xác nhận kit thử không gắn chốt thật trước khi đo. Sau kiểm thử nên thu hồi quyền đọc dữ liệu thật của backend thử.

### 15-12-2026 — Kiểm tra ACL trên broker thật

Đã thêm `./iot test mqtt-cloud` qua Bash, dùng lại kết nối TLS và kiểm tra giao nhận của D2.2. P1–P14 (lưu cục bộ) đạt 27/27 trên EMQX Serverless, log `.local/mqtt-cloud.e7hrzXZo/acl.log`. Không thay đổi ACL, Wi-Fi hoặc firmware trong lượt chạy này. Các ca xác thực, lưu phiên và bo thật ngoài ma trận ACL vẫn chưa được nghiệm thu. Bước tiếp theo là tách mật khẩu thử, thu hồi quyền đọc rộng khi kết thúc P12 và lên lịch các ca còn lại phù hợp điều kiện mạng.

### 15-12-2026 — Đo reset trên kit-01

MQTT-28 và MQTT-30 (lưu cục bộ) có bằng chứng một phần tại `.local/bo-mqtt.85os6IVz/`. Sau một lần khởi động, boot ID đổi, app secure 0.1.2-sec15 trên ota_1 VALID, 12 presence trực tiếp đều báo locked. Lượt sau ghi nhận lệnh mở thủ công đúng phiên mới. UART có cảnh báo bộ nhớ, không ghi nhận OOM. Không đổi Wi-Fi, MQTT, ACL hay firmware. Cần portal thử và phương án khôi phục để đo lỗi đăng nhập, kiểm tra lệnh của phiên cũ trên ID thử và chốt lại kỳ vọng TC-25b trước khi ngắt mạng thử.

### 16/12/2026 — Hoàn thiện giao diện Kit Console và báo cáo

Đã thống nhất giờ Việt Nam giữa bộ lọc, biểu đồ và sự kiện. Tổng quan cảnh báo khi thiếu kết nối và có nút thử lại. Lịch sử báo lỗi danh sách người dùng. Đã bỏ tiêu đề phụ Khuôn mặt trên điện thoại. Build đạt, Chromium đạt 12/12 với API giả, kiểm tra 34 ảnh ở 375 và 1440 px. Hai trang [thiết kế](../reports/tong-ket/03-thiet-ke-chi-tiet.html) và [triển khai](../reports/tong-ket/04-trien-khai.html) mở được offline ở cả hai kích thước.

Trên Mac, test MQTT ưu tiên OpenSSL Homebrew. MariaDB tạm 10.6 và 10.11 từng dừng với signal 11 trong hai lượt chạy song song. Script chạy tuần tự trên macOS. Cả 10.11.20 và 10.6.28 mặc định đều đạt 259/259 với cách chạy này. Xem [bảng lỗi và kết quả kiểm tra](../tests/kit-console-2026-12-16.md).

Chưa có cổng USB-UART trong phiên này. Không nạp firmware hay điều khiển cửa. Bước tiếp theo là xác nhận trạng thái bo, thử loa, năm góc, ba khung, tự mở với ngõ ra thử và đo ít nhất 600 giây sau mốc mfn_ready. Rà các cảnh báo phụ thuộc và thử lại tình huống mất mạng theo kế hoạch cửa v2.

### 16/12/2026 — Nghiệm thu trên bo sau khi kết nối USB

[Biên bản đo](../tests/nghiem-thu-kit-2026-12-16.md) ghi nhận chuông khi mở, lệnh tự mở và khóa lại trên ngõ ra thử. Kho có hai ID đủ năm góc, không đăng ký lại. Đã quan sát ba khung không khớp và sự kiện người lạ khi người đã đăng ký nghiêng mặt. Chưa thử người khác hoặc quyền thu hồi.

Sau lần ngắt USB, đo lại 601,41 giây với 21 mẫu. Không OOM nhưng cổng bộ nhớ không đạt vì khối RAM nội và DMA đều 31.744 B, PSRAM trống tăng 40 B. Cần đo theo giai đoạn cấp phát và khi nhận diện liên tục. Kết thúc ở trạng thái locked. Không thay firmware hay quyền.

### 16/12/2026 — Chẩn đoán phân mảnh RAM nội (`31.744 B`), `ALWAYSINTERNAL=0` và bật/tắt Portal động

- Đã thêm `heap_caps_print_heap_info(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)` ở 6 mốc boot và ngay sau `mfn_ready`, thêm `largest_main` vào `memory_monitor::sample()` và đo thời gian nhận diện (`detect_ms`, `extract_ms`, `total_ms`) trong `face_worker.cpp`.
- Kiểm tra chỉ-đọc `otadata` xác nhận `ota_1 VALID (seq 6)` đang active (`0.1.2-sec15`). Đã đưa ảnh `secure` chẩn đoán qua 1 lượt OTA chính thức (`212,8 s`) để chuyển ô boot về **`ota_0 VALID`** (kho 10 mẫu `epoch 8, generation 2` giữ nguyên). Log `after_mfn_ready` chứng minh gốc `TD-B0-1`: do `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=2048`, hàng nghìn đối tượng C++ nhỏ của ESP-DL (`+1.738` khối, `228` lỗ phân mảnh) ép vào vùng chính `0x3fca6180`, kéo khối liền lớn nhất xuống chỉ còn `18.944 B`; `httpd` + `portal_dns` chiếm thêm `14.292 B`; vùng dự phòng 32 KiB `0x3fcad318` gánh `30.720 B` DMA camera nên `largest_*` rơi sang vùng DRAM phụ `0x3fcf0000` cố định ở `31.744 B`.
- Đã triển khai cả hai hướng tối ưu: hạ `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=0` trong `firmware/kit-console/sdkconfig.face.defaults` và chuyển `httpd` + `portal_dns` sang vòng đời động theo `portal(bool enabled)` (`dns_stop()` / `http_stop()`). Giữ nguyên toàn bộ pinout màn hình/loa (`test_pinout.py` 2/2). Host (`./iot test host`, `test_kit_memory.py` 8/8), `clang-format` và build/verify cả 4 profile (`default`, `mqtt`, `face`, `secure`) đều đạt.
- Nạp bản `secure` mới (`3.628.016 B`, SHA-256 `3891856a35eba4b22543ff4c41d8ffc3644df1ab53c08b157217532b56759c1e`) vào `ota_0 (0x20000)` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` (verify OK, SHA-256 vùng bảo vệ `0x00000–0x1FFFF` trùng khớp 100%, sao lưu `.local/kit-console/flash-guard-Hdi0UgLq/`).
- Đo thực tế trên bo (`.local/logs/2026-12-16-heapdiag/after-opt-mfn.log`, `uart-10min-opt-2.log`, 21 mẫu / `601,34 s` sau `mfn_ready` ở `9,14 s`):
  - **Giải quyết dứt điểm `TD-B0-1`:** `min_internal = 182.371 B` (`+100 KiB`), `free_internal = 183.007 B`, **`largest_internal = largest_dma = largest_main = 88.064 B`** (vượt xa ngưỡng 50 KiB / 36 KiB), `0x3fca61e0` giảm từ `228` xuống `3` lỗ phân mảnh, vùng dự phòng DMA 32 KiB còn trống `0 B` allocated, `pressure = NORMAL`, `oom_cnt = 0`, stack HWM các task `5.740 / 3.024 / 6.352 B` (đều `≥ 1.536 B`).
  - **Tốc độ nhận diện khuôn mặt:** `detect_ms = 51–62 ms`, `extract_ms = 397–438 ms`, tổng **`total_ms = 453–498 ms/khung`** (khung đầu kèm lazy-load `555–556 ms`), gần như không đổi so với trước (`490–500 ms`).
  - **Lưu ý `TD-B0-2`:** `free_psram` dao động phẳng giữa `3.069.264 B` (rỗi) và `3.069.004 B` (`−260 B` tức thời khi có gói MQTT đang bay, tự hồi về `3.069.264 B` sau PUBACK — không rò rỉ), nhưng `verify-kit-memory-uart.py` báo FAIL vì kiểm tra tuyệt đối `drift == 0` (`−228 B` giữa mẫu đầu và mẫu cuối).
- Đã kiểm chứng trên bo thật: giữ `BOOT` 3 giây mở Portal động (`Kit-xxxx` / `192.168.4.1`), truy cập được trang cấu hình và gửi biểu mẫu MQTT qua `httpd` + `portal_dns` (Portal giữ mở đến khi reboot theo Cách B). Chưa kiểm thử đóng/mở lặp lại nhiều vòng trong cùng một lần boot và chưa chỉnh ngưỡng dao động tức thời `TD-B0-2` trong `verify-kit-memory-uart.py`. Bước tiếp theo là rà lại quy tắc `psram_drift_bytes` (`TD-B0-2`).

### 16/12/2026 — Đối chiếu số liệu sau tối ưu và kiểm thử cuối ngày

Đã cập nhật [biên bản trên bo](../tests/nghiem-thu-kit-2026-12-16.md) và [bảng so sánh RAM](../reports/tong-ket/02-thiet-ke-phan-cung.html#ram-1612). Bản secure 0.1.0 đạt ngưỡng RAM nội và DMA. Chạy lại bộ kiểm tra trên log 601,34 giây vẫn báo không đạt do PSRAM lệch −228 B. Giữ nguyên tiêu chí, chưa xử lý TD-B0-2. Hai ảnh LED đã bỏ metadata và không hiển thị tên.

Bộ local đạt 7/7 bước, gồm 259/259 ca MariaDB và 35/35 ca MQTT. Chromium đạt 12/12. Build Face và kiểm tra ngân sách tĩnh đạt. Log ở `.local/kit-console/auto-test-2026-12-16T09-18-14Z/`. Cần phân biệt kết quả này với CI GitHub trên commit cũ. Trước khi tạo PR, kiểm tra lại định dạng C++ và cảnh báo khởi tạo trường `Ack::door`.

### 17/12/2026 — Xử lý `TD-B0-2` trong bộ kiểm tra bộ nhớ UART

- Đã cập nhật `scripts/verify-kit-memory-uart.py` (`analyze_psram()`) để phân biệt dao động PSRAM tức thời do gói MQTT QoS 1 đang chờ `PUBACK` (`−260 B`, đồng pha `heartbeat_ms = 15 s` với chu kỳ log `30 s`) khỏi rò rỉ bộ nhớ thật: yêu cầu đỉnh 3 đoạn và trung vị nửa sau không giảm, cú sụt tức thời theo đỉnh chạy `≤ 2.048 B`, tối đa `2` mẫu liên tiếp giữa cửa sổ và tối đa `1` mẫu cuối phiên thấp hơn mức nền.
- Mở rộng `scripts/test_kit_memory.py` lên `10/10` test đạt (gồm mẫu hình `uart-10min-opt-2.log`, giải phóng sớm `+20/+40 B`, rò rỉ tuyến tính chậm `−10 B/mẫu`, rò rỉ bước `−1 B`, tụt trung vị, sụt `> 2.048 B`, chuỗi sụt `3` mẫu giữa phiên và `2` mẫu cuối phiên) và `scripts/check_repository.py` đạt `PASS`.
- Chạy lại verifier trên các log UART đã lưu (không sửa firmware C++, không nạp bo và chưa chạy thêm lượt đo phần cứng mới): `.local/logs/2026-12-16-heapdiag/uart-10min-opt-2.log` đạt **`Cổng UART PASS`** (`psram_drift_bytes = -228`, `psram_baseline_drift_bytes = 0`, `psram_median_drift_bytes = 0`, `psram_max_transient_dip_bytes = 260`, `psram_max_dip_streak = 2`, `psram_trailing_dip_samples = 1`); hai log trước tối ưu (`uart-b0-0-steady-20261207.log` và `2026-12-16/retry/uart.log`) không còn báo lỗi PSRAM mà chỉ giữ đúng 2 lỗi `largest_internal` / `largest_dma` (`31.744 B`) của `TD-B0-1` cũ.
- Đã cài `ruff==0.11.13` khớp phiên bản CI và xác nhận `ruff check scripts/` đạt `All checks passed!`.
- **Nạp lại và đo trên bo ESP32-S3 thật (`/dev/cu.usbmodem5C931537861`, bản `kit_console --profile secure`):**
  - Build & verify `kit_console --profile secure` đạt (`3.628.016 B`, SHA-256 `85f8ba456cd005d324c362971328d98331b47dfda9c9fac3100929ac7d8eaacc`, `sram_iram_used_bytes = 79.982 B`, `diram_free_bytes = 218.549 B`, `app_free_bytes = 500.752 B`, đủ cờ Nấc 1 `NVS_ENCRYPTION` + `HMAC_UP KEY0` + `FACE_STORE_V2` + `ALWAYSINTERNAL=0` + `DIO`).
  - Đọc chỉ-đọc `otadata (0xD000)` xác nhận `ota_0` active (`seq=7, VALID`), nạp app-only vào `0x20000` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` (`verify_flash` OK, SHA-256 vùng bảo vệ `0x00000–0x1FFFF` trùng khớp 100%, sao lưu `.local/kit-console/flash-guard-mBu2aoQs`).
  - Thu UART `700 s` liên tục ở trạng thái rỗi sau warm-up (`.local/kit-console/d3-uart-g1qzl1j3/uart.jsonl`, `mfn_ready` tại `4.942 ms`, `heap_stage=after_mfn_ready: free_internal=183.095 B, largest_internal=largest_main=88.064 B`, suy luận sau warm-up `detect_ms=52–61 ms`, `extract_ms=397–432 ms`, `total_ms=453–494 ms`, không brownout/panic). Chạy `scripts/verify-kit-memory-uart.py` đạt **`Cổng UART PASS`**: `22` mẫu / `631,50 s`, `min_internal = 182.443 B`, `largest_internal = largest_dma = 88.064 B`, `free_psram = 3.068.968 B`, `oom_cnt = 0`, `psram_drift_bytes = +24`, `psram_baseline_drift_bytes = 0`, `psram_median_drift_bytes = 0`, `psram_max_transient_dip_bytes = 260` (2 mẫu liên tiếp tại `332,8 s` và `362,9 s` rồi hồi nguyên vẹn về `3.069.228 B` suốt 11 mẫu cuối), `psram_trailing_dip_samples = 0`, stack HWM `5.916 / 3.024 / 6.352 B`.
  - Thu UART `700 s` dưới **tải nhận diện khuôn mặt thật** (`.local/kit-console/d3-uart-pupqefjs/uart.jsonl`, `mfn_ready` tại `5.492 ms`, `155` lượt `kit_face: match` tổng cộng / `143` lượt trong `635,22 s` steady-state, đỉnh `50 lượt/phút`, trung vị `detect_ms = 54 ms`, `extract_ms = 419 ms`, `total_ms = 478 ms`, không brownout/panic, `oom_cnt = 0`, `enqueue_lỗi = 0`): RAM nội và stack đạt toàn bộ ngưỡng (`min_internal = 178.907 B`, `free_internal = 182.971–183.007 B`, `largest_internal = largest_dma = 88.064 B`, stack HWM `5.916 / 3.024 / 6.352 B`); `free_psram` tụt tạm xuống `3.066.804 B` (`−2.260 B` khi đang suy luận 5 khung liên tiếp) rồi hồi phẳng tuyệt đối ở `3.069.064 B` suốt `13` mẫu cuối (`6,5` phút cuối, kể cả sau 6 lượt match thêm — không rò rỉ liên tục). Giữ nguyên ngưỡng hiện tại trong `scripts/verify-kit-memory-uart.py` (không nới ngưỡng cho tải active, nên cổng tự động báo `FAIL` trên log này do chênh một lần `−68 B` sau mẫu steady đầu `3.069.132 → 3.069.064 B` và cú tụt tức thời `2.328 B > 2.048 B` lúc đang inference).
- Bước tiếp theo: đo ổn định dài hạn mốc `G4` (2 giờ) trên phần cứng thật và kiểm thử đóng/mở Portal động nhiều vòng trong cùng một phiên boot.

### 17/12/2026 — Rà soát C++ và CI trước PR

Bản làm việc đã có `Ack::door = false`. Cả hai đường gọi đều truyền đúng cờ qua `face_worker::ack`. Kiểm tra riêng `face_worker.cpp` với trình biên dịch Xtensa của bản Face và `-Werror=missing-field-initializers` đạt. Cả 9 tệp C++ thay đổi so với điểm tách từ `origin/main` đạt clang-format 18.1.8.

Cppcheck, Ruff, ShellCheck, kiểm tra repo, pinout, registry, bộ nhớ, host, Portal, build web, quét bundle, MQTT (35/35), build Face và ngân sách bộ nhớ tĩnh đều đạt. Sandbox chặn socket Unix ở lượt đầu. Chạy lại riêng MariaDB tạm đạt 259/259. npm audit production đạt ngưỡng CI, còn 1 cảnh báo thấp và 3 trung bình.

[CI #84](https://github.com/thangbienhoa3/IoT/actions/runs/49276538019) đạt trên `865f4f6`. Cần kiểm tra GitHub Actions trên phiên bản mới sau khi đưa thay đổi lên PR.

### 19/12/2026 — Audit bảo mật IoT (OWASP I1–I10), OTA Nấc 1 và 2FA TOTP (phần mềm)

- **Firmware OTA Nấc 1 (build/host test, chưa nạp bo):** thêm `Descriptor` v2 (`KITOTA2\0`, `profile`, `KIT_OTA_SECURITY_FLOOR=1`), `compatible()` trước `esp_ota_begin()`, cooldown 5 phút (`RTC_NOINIT_ATTR`), presence báo `profile` & `security_floor`, bật 4 cờ ký app ESP-IDF không cần Secure Boot và ánh xạ `OTA_IMAGE_VALIDATION_FAILED`. `./iot test host`, `./iot build` & `./iot verify` cả 3 profile (`mqtt`, `face`, `secure`), bản `KIT_NVS_MIGRATION_SHA256` xác nhận không gắn `KITOTA2`, `scripts/sign-kit-ota.sh` (test khóa tạm `/tmp` OK rồi xóa) và `test_kit_memory.py` (10/10) đạt. Do đệm MMU 64 KiB của ký app + dự phòng 4 KiB sector chữ ký, ngưỡng `app_free_bytes` trong `scripts/verify-kit-console.py` điều chỉnh `450.000` → `380.000 B` (`face` đã ký `3.739.648 B`, dư `389.120 B`).
- **Server, Web & 2FA TOTP:** thêm migration `011_ota_signing.sql` & `012_admin_totp.sql` (chỉ `ADD COLUMN`), kiểm SBv2 block 0 & digest khóa trong `src/ota.ts`, cooldown 5 phút & precheck presence (`KIT_OTA_SKIP_PRESENCE_PRECHECK=1` bị từ chối khi `NODE_ENV=production`), `src/totp.ts` (RFC 6238/4648, AES-256-GCM), `grant-runtime.ts` (thêm `update: "totp_last_step"`), CLI `totp-enroll`/`totp-reset` (`qrcode@1.5.4`), cập nhật form đăng nhập (ảnh Playwright 375px/1440px) và OTA UI.
- **Tài liệu & Audit:** tạo audit-bao-mat-iot-2026-12-19.md (lưu cục bộ) (baseline A-I1…A-I10 + T2.2 P0 + bảng T0.1/T0.3 + ma trận tuân thủ), [ky-firmware-ota.md](../how-to/ky-firmware-ota.md), [bat-2fa-quan-tri.md](../how-to/bat-2fa-quan-tri.md), cập nhật [kit-console-mqtt-protocol.md](../reference/kit-console-mqtt-protocol.md), [dac-ta-quan-ly-bo-nho-esp32s3.md](../reference/dac-ta-quan-ly-bo-nho-esp32s3.md), `AGENTS.md` và `SKILL.md`.
- **Bước tiếp theo (cần người dùng phối hợp):** sinh khóa RSA-3072 thật ngoài repo và điền `config/ota-signing.json`; nạp/nghiệm thu phần cứng `T0.2`, `T0.4`, stack `kit_ota` (`T1.4`), `T1.9`; nghiệm thu điện thoại thật `T1B.6`; kiểm cloud thật `MQTT-05/06/07b/22b/01b` (`T2.2-B1`) và 2FA EMQX/Cloudflare (`T2.6-B1`); chạy `shellcheck` và `npm audit --omit=dev` trên môi trường có mạng/CI.

### 19/12/2026 — Đăng ký Google Authenticator trên web và kiểm tra lại OTA

- Web hiển thị QR lần đầu sau khi kiểm tra mật khẩu. Xác nhận mã trong 5 phút mới cấp phiên. Dùng view `admin_totp_enrollment` để giới hạn quyền đặt khóa, giữ reset qua CLI. Backend dừng khi khóa không giải mã được dữ liệu. Verify và soak hỏi mã trên TTY.
- Kiểm tra lại signer khi xếp hàng, gửi lệnh và tải OTA. Verify kiểm tra cờ ký, descriptor và dự trù chữ ký. Cả ba artifact đều tắt kích hoạt.
- Đã đạt host, MariaDB tạm 273/273, Playwright 13/13, build web, kiểm thử bộ nhớ 11/11, verify ba profile, Ruff và ShellCheck. npm audit production còn 1 thấp và 3 trung bình.
- Chưa triển khai trên máy chủ thật. Khi triển khai cần schema 12, chạy lại db:grant-local, cấu hình KIT_TOTP_KEY ngoài repo và kiểm tra [đăng ký trên điện thoại](../how-to/bat-2fa-quan-tri.md). Còn chờ nghiệm thu phần cứng, khóa phát hành và cloud.

### 21/12/2026 — Chuẩn bị demo trên LED

Build và verify secure 0.1.0, host, pinout 2/2, bộ nhớ 11/11 và build web đạt. Giữ tắt kích hoạt OTA, không chuyển đổi NVS. Chưa thấy cổng kit, danh sách khóa trống, backend và tunnel đang dừng. Chưa ký, nạp hoặc nghiệm thu bản mới. Xem [phiếu kiểm tra](../tests/chot-kit-2026-12-21.md) và [kịch bản demo](../reports/tong-ket/on-demo.html).

Tiếp theo cần kiểm tra đúng bo và ô khởi động, chuẩn bị khóa phát hành cùng bản sao mã hóa, ký rồi nạp qua UART. Xác minh schema 12, quyền và TOTP trước khi thử lại web với kit.

### 23/12/2026 — Nạp bản secure đã ký, bật sẵn OTA

- Nạp thử ảnh secure **chưa ký** làm kit khởi động lại liên tục: khi bật `CONFIG_SECURE_SIGNED_ON_UPDATE_NO_SECURE_BOOT`, ESP-IDF gọi `abort()` nếu app đang chạy không có chữ ký. Đã nạp lại bản 17/12 (SHA-256 `85f8ba45…`), kit chạy bình thường. Đã thêm `scripts/check_signed_image.py` để script nạp từ chối ảnh chưa ký hoặc chữ ký hỏng trước khi chạm vào bo.
- Đã sinh khóa RSA-3072 trên ổ APFS mã hóa ngoài repository, thêm digest công khai `kit-ota-prod-v1` vào `config/ota-signing.json`.
- Build riêng profile secure 0.1.0 với `CONFIG_KIT_OTA_ALLOW_ACTIVATION=y`, verify đạt (`ota_activation: true`, `nvs_migration: false`). Ảnh đã ký 3.674.112 B, SHA-256 `ac4d42072d94580fcca751c9a594fdf79e85cd589d20a3d6ee4c3b84af446ef3`, nạp app-only vào `ota_0` đang VALID. `verify_flash` đạt, SHA-256 vùng bảo vệ giữ nguyên.
- UART 60 giây: khởi động một lần, camera và Wi-Fi hoạt động, `oom_cnt=0`, `largest_internal=88.064 B`, cửa báo locked. Chưa đối chiếu presence trên máy chủ, chưa thử OTA ảnh đã ký, rollback, nhận diện hay ngõ ra.
- Bước tiếp theo: xác nhận bản sao lưu USB của khóa, đưa Kit Console schema 12 lên máy chủ, kiểm tra presence báo `ready`, rồi thử một lượt OTA với phiên bản khác 0.1.0.

### 23/12/2026 — Nâng schema 12 trên máy chủ và OTA đầu tiên có chữ ký

- Sao lưu rồi nâng `door_mqtt_local` từ schema 10 lên 12, cấp lại quyền. Số dòng dữ liệu không đổi. Trước đó đã thử nâng trên bản sao, chạy riêng ở localhost. Tài khoản quản trị đã bật 2FA bằng Google Authenticator trên web thật. `KIT_TOTP_KEY` nằm ngoài repository, phải nạp vào môi trường trước khi chạy `./iot server start`.
- Lệnh mở, khóa từ web và tự mở bằng khuôn mặt được kit xác nhận trên bản 0.1.0 đã ký.
- OTA qua Wi-Fi từ 0.1.0 (`ota_0`) sang 0.1.1 (`ota_1`), chỉ khác số phiên bản. Ảnh 3.674.112 B, SHA-256 `1377ccfb4a252b505bd496f0db3fbc42e8e665dbf502aa9cea69cd87acb9cc66`. UART ghi `app key digest == trusted key digest` và `Signature verified successfully`, khởi động `PENDING_VERIFY`, tự kiểm đạt sau 10,6 giây. Máy chủ báo completed sau 111 giây, kho mặt giữ 10 mẫu, epoch 8, generation 2.
- Ô đang chạy là `ota_1`: không nạp UART vào `ota_0` để cập nhật cho đến khi OTA quay về `ota_0`.
- Chưa thử trên bo: từ chối ảnh sai khóa hoặc hỏng chữ ký ở phía kit, rollback khi bản mới lỗi, chờ 5 phút sau lỗi OTA, mất điện khi đang ghi. Đã bật Always Use HTTPS trên Cloudflare, HTTP trả 301 sang HTTPS.

### 24/12/2026 — Giao diện mới của Kit Console và xuất Excel

- Viết lại `tools/kit-console/web/` bằng Tailwind 4 và Radix theo mẫu "Bảng quản trị" đã duyệt. Máy tính dùng menu dọc, dưới 1024px dùng thanh điều hướng dưới. API, luật mở cửa, 2FA và firmware giữ nguyên.
- Thêm "Xuất Excel" ở Lịch sử ra vào: lấy mọi trang theo bộ lọc, giờ Việt Nam, tối đa khoảng 100.000 sự kiện mỗi lần. File tạo trong trình duyệt, máy chủ không lưu.
- Kích hoạt OTA, xóa đăng ký kit và xác minh lùi kho dùng hộp thoại của trang.
- Đã đạt: 15 kiểm thử giao diện, 275 kiểm thử backend với MariaDB tạm, ảnh 27 trạng thái ở 375px và 1440px dưới đúng CSP. Các kiểm thử giao diện dùng API giả lập.
- Đã build vào `dist/` và chạy trên `iot.vuquangthang.xyz`. Bản cũ giữ tại `.local/kit-console-dist-truoc-giao-dien-moi-2026-12-24/`.
- CSP chặn một thẻ `<style>` của Radix khi mở hộp thoại nên console có một dòng cảnh báo; khóa cuộn đã làm bằng CSS riêng.
- Bước tiếp theo: đăng nhập trên trang thật, thử mở và khóa cửa, đăng ký khuôn mặt và OTA với kit.
