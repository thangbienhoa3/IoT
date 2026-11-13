# Kế hoạch kết nối server riêng dựa trên nền kit XiaoZhi

Ngày chốt: 12/11/2026. Phần kế hoạch ban đầu được giữ làm căn cứ thiết kế; tiến độ phần mềm ở mục 8, tiến độ sao lưu/nạp/kiểm thử bo ở mục 9. Việc lưu kế hoạch ban đầu không tự cấp quyền ghi flash; phiên phần cứng tiếp theo được người dùng yêu cầu rõ ràng.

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

Nguồn tham khảo: [phân tích kit](benchmarks/vendor-kit.md), [kế hoạch Wi-Fi trước đó](ke-hoach-wifi-localhost-2026-11-12.md), source cục bộ `.local/vendor-kit/source/xiaozhi-esp32-2.2.4/`. Source chưa được chứng minh tạo đúng binary đang chạy trên bo. Với mốc này, portal hotspot thay cho phương án cấu hình qua UART trong kế hoạch trước; vẫn giữ yêu cầu sao lưu và kiểm chứng LCD thật.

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

> Đọc AGENTS.md và docs/ke-hoach-ket-noi-server-rieng.md. Kiểm tra trạng thái repository, đối chiếu tiến độ rồi tiếp tục bước chưa hoàn thành đầu tiên. Giữ nguyên pinout màn hình và loa; không commit/push.

## 8. Tiến độ triển khai phần mềm — 12/11/2026

Người dùng đã yêu cầu triển khai mã nguồn và kiểm thử, loại trừ thao tác phần cứng; đã chấp thuận convention thay thế vì không có skill writing-code. Áp dụng testing và code-review của dự án. Không commit/push.

- Đã tạo firmware `firmware/kit-console/`, backend/web/simulator `tools/kit-console/`, script build/verify và hợp đồng `docs/kit-console-protocol.md`.
- Đã build ESP32-S3 với IDF 5.4.3, typecheck/build web; chạy 15 ca backend và 9 ca native dùng chung core firmware. Bằng chứng đầu vào/kỳ vọng/đầu ra, môi trường, hash và giới hạn: [báo cáo kiểm thử](tests/kit-console.md), [evidence JSON](tests/kit-console-evidence.json).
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
- Đã đo heap khi AP+STA+WS cùng chạy: min_internal 183607 byte, largest block thấp nhất trong mẫu 102400 byte, dropped_events 0. Cấu hình mạng giả làm kit offline rồi tự phục hồi saved Wi-Fi/ghép nối sau 62,45 giây. Báo cáo và evidence: [kiểm thử phần cứng](tests/kit-console-hardware-2026-11-12.md).

Quyết định: giữ bootloader và layout thực tế, chỉ thay app; font bitmap nén phải đi kèm decoder ở mọi build. Không sửa các giới hạn bảo mật/giao dịch ngoài lỗi font trong phiên này. Bước tiếp theo là đối chiếu đầy đủ bằng chứng và tiếp tục các ca chưa thử (mất nguồn/NVS, frame fragmentation, thời hạn tuyệt đối, tải lâu dài); không coi bộ smoke test là nghiệm thu toàn bộ hệ thống cửa.
