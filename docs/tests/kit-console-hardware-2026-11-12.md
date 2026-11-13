# Kiểm thử Kit Console trên bo — 12/11/2026

Trạng thái: hoàn thành bộ kiểm thử smoke được ghi trong báo cáo. Đã sao lưu flash gốc, nạp app, xử lý lỗi font, kiểm thử portal/Wi-Fi/ghép nối/LCD và phục hồi kết nối trên thiết bị thật. Chưa nghiệm thu mọi chức năng hoặc độ tin cậy dài hạn. Áp dụng skill `testing` và `debug` của dự án. Không commit/push, không đổi eFuse.

Bằng chứng máy đọc được, đã lọc thông tin nhạy cảm: [evidence phần cứng](kit-console-hardware-2026-11-12-evidence.json). Báo cáo này tách biệt với [bằng chứng host trước khi nạp](kit-console.md).

## Thiết bị và môi trường

- ESP32-S3 QFN56 revision v0.2, flash Boya 16 MiB, PSRAM AP 8 MiB, crystal 40 MHz.
- Cổng USB–UART: `/dev/cu.usbmodem5C931537861`, USB VID/PID `1A86:55D3`.
- Secure Boot và Flash Encryption được đọc lại trước backup: đều tắt.
- Người dùng xác nhận màn hình vuông; bản ST7789 240×240 được dùng để thử, giữ nguyên GPIO LCD/loa.
- Công cụ: esptool 4.13.0, ESP-IDF 5.4.3; serial 115200, đọc/ghi flash 921600 baud.
- Backend riêng cho phiên kiểm thử, listen cổng 8080; database tại thư mục session, không ghi đè `console.sqlite` sẵn có. Không chạy simulator trong bộ phép thử phần cứng này.
- Session cục bộ: `.local/kit-console/hardware-20261112-174545/`. Raw log/dump giữ ngoài Git; không đưa mật khẩu, token hoặc nội dung NVS vào báo cáo.

## Sao lưu và phương án khôi phục

Giữ app dừng trong bootloader giữa hai lần đọc. Mỗi lần đọc từ offset 0 đủ **16.777.216 byte**, mất khoảng 220,1 giây. Hai dump được so SHA-256 và toàn bộ byte, kết quả trùng nhau:

```text
87b0bba11f14db57c28f7125540f2437c6ae6b0bfa1c830e24dbfd5648302407
```

Hai file gốc trong session là `flash-full-a.bin`, `flash-full-b.bin`. Bản sao độc lập ngoài repository tại `/Users/vuquangthang/IoT-backups/kit-console-20261112-174545/flash-original-16MiB.bin`; hash đã được đối chiếu. Thư mục quyền 0700, dump quyền 0600. Bản sao ngoài repository vẫn trên cùng ổ vật lý; chưa có bản sao trên ổ lưu trữ ngoài.

Manifest, phân tích partition và `RESTORE.md` được lưu kèm bản sao. Hướng khôi phục dành cho đúng bo này: đối chiếu chip/security/hash, ghi trả dump toàn flash tại offset 0 với thông số flash keep, verify trước khi reset. Chưa thực hiện restore thật; dump không bao gồm eFuse hoặc khóa read-protect.

Partition lấy từ dump có MD5 hợp lệ, khớp byte với partition table của bản build:

| Vùng | Offset | Dung lượng |
| --- | --- | --- |
| NVS | 0x9000 | 0x4000 |
| OTA metadata | 0xD000 | 0x2000 |
| PHY | 0xF000 | 0x1000 |
| ota_0 | 0x20000 | 0x3F0000 |
| ota_1 | 0x410000 | 0x3F0000 |
| Assets | 0x800000 | 0x800000 |

Bootloader gốc trích được và checksum hợp lệ. OTA entry 0 có sequence 1, state VALID, CRC hợp lệ, chọn ota_0; entry 1 rỗng. App gốc là `xiaozhi` 2.2.4, IDF v5.5.4, ảnh hợp lệ dài 2.851.632 byte; ota_1 không có ảnh app hợp lệ.

## Nạp và kiểm tra bảo toàn

Chỉ ghi app ở **0x20000**, không full erase và không nạp bootloader/partition/OTA metadata/assets mới. Vùng sector được ghi/erase: `0x20000–0x132FFF`. Bản build đầu dài 1.125.264 byte, SHA-256 `9c53bc2e6bd5d8a04ef32dbc07b0f749ddbccb7016587b3188c2d0a9faee962e`; verify_flash đạt. Đọc lại toàn vùng `0–0x1FFFF` trước lần boot đầu, so từng byte với dump gốc: trùng, gồm bootloader, partition và dữ liệu NVS/OTA.

Firmware sau đó có thể tự ghi dữ liệu hiệu chuẩn RF/cấu hình ứng dụng khi chạy; không diễn giải phép so sánh trước boot thành bảo đảm NVS không bao giờ thay đổi sau đó.

## Lỗi LCD đã phát hiện và sửa

Lần boot đầu không panic, nhưng người dùng quan sát các ô nhỏ thay từng ký tự. Source font có `bitmap_format=1` (font nén), trong khi sdkconfig tắt `LV_USE_FONT_COMPRESSED`. Implementation LVGL trả NULL khi gặp font nén mà bộ giải mã không bật.

Sửa:

- `firmware/kit-console/sdkconfig.defaults`: bật `CONFIG_LV_USE_FONT_COMPRESSED=y`.
- `firmware/kit-console/main/display.cpp`: thêm chốt compile-time từ chối build nếu bộ giải mã font nén bị tắt.
- Cập nhật sdkconfig build cục bộ, build lại và chỉ nạp app. Không đổi pinout, SPI mode, panel size/offset hoặc font bitmap.

Bản sửa dài **1.125.968 byte**, SHA-256 `a1c5854417d646155ee6e94242f308eddc91712f92b431546daadd7b2cdf803a`. Verify_flash đạt; vùng metadata `0–0x1FFFF` được đọc trước/sau lần nạp lại và trùng từng byte. Người dùng xác nhận sau sửa **đọc được chữ trên LCD**, gồm thông tin hotspot. Kiểm chứng chữ tiếng Việt qua lệnh mạng được thực hiện riêng bên dưới; chưa kiểm mọi glyph/màu của panel.

## Kết quả đã quan sát

| Phép kiểm | Đầu vào / cách kiểm tra | Kết quả |
| --- | --- | --- |
| Backup toàn flash | Hai lần đọc khi app dừng | Hai file 16 MiB trùng byte/hash; có bản sao ngoài repo |
| Build + core | Build ESP32-S3 và 9 ca native UBSan | Đạt; bản sửa font build lại đạt |
| Backend/web | Typecheck/Vite và 15 integration test | Đạt; test tích hợp dùng adapter giả lập, không thay bằng chứng bo |
| Boot ban đầu | UART 20 giây sau reset | kit_console 0.1.0, IDF 5.4.3; PSRAM 8 MiB, memory test OK; không panic/reset lặp |
| Boot bản sửa font | UART 15 giây sau reset | PSRAM 8 MiB, memory test OK; AP+STA/DHCP server 192.168.4.1; không panic/reset lặp |
| LCD vật lý | Người dùng quan sát trước/sau sửa | Trước: ô chữ nhật thay ký tự; sau: đọc được chữ |
| Hotspot/DHCP | Laptop kết nối Kit-9050 | Laptop nhận 192.168.4.2 |
| HTML portal | GET 192.168.4.1 | HTTP 200, no-store, token được nhúng nhưng không in/lưu trong evidence |
| Portal auth | GET status không token/token sai | Cả hai 403 |
| Status có token | GET status | PROVISIONING, WAIT_NETWORK, dropped_events 0 |
| Cấu hình lỗi | Payload synthetic với password ngắn/server localhost | HTTP 400 INVALID_CONFIG, không đổi cấu hình thật |
| Payload quá giới hạn | POST 1025 byte | HTTP 400 INVALID_LENGTH |
| Scan Wi-Fi thật | GET scan rồi poll status | HTTP 202, có 11 mạng; không công bố SSID trong evidence |
| DNS portal | UDP A/IN example.test tới kit | Trả 192.168.4.1, transaction ID khớp |
| Router/GOT_IP | Người dùng nhập Wi-Fi trực tiếp trong portal | Kit nhận 192.168.16.38; UART có auth→assoc→run và GOT_IP |
| Đăng ký/ghép nối | Backend session riêng, mã trên LCD nhập tại web quản lý | Kit thật paired=1, online=true; người dùng thấy “Kit trực tuyến” |
| Chữ tiếng Việt qua mạng | Gửi “Xin chào Việt Nam — HW01” qua API→WS→LCD | ACK display_flushed; thời gian quan sát 78,60 ms |
| Biên 128 byte | Gửi 128 ký tự ASCII | ACK display_flushed; thời gian quan sát 1478,47 ms |
| Biên 129 byte | Gửi 43 chữ “ế” từ API quản trị | HTTP 400 INVALID_TEXT tại backend; chưa kiểm validator firmware trực tiếp bằng ca này |
| Request trùng/conflict | Gọi lại cùng ID/text rồi đổi text | Kết quả đã lưu; 409 ID_CONFLICT tại backend; chưa kiểm cache firmware bằng WS injection |
| 100 lệnh trên bo | Lệnh có ID riêng, gửi tuần tự | 100 ACK display_flushed, 0 timeout; p50 56,15 ms, p95 61,15 ms, max 158,47 ms |
| LCD vật lý cuối phép thử | Gửi hai dòng “HOÀN TẤT 100/100” và “Xin chào Việt Nam” | Người dùng xác nhận đúng nội dung và rõ dấu; không khẳng định đã quan sát riêng từng lệnh trong 100 lệnh |
| Reboot kit đã ghép nối | Reset và UART 15 giây; kiểm backend | Tự nối saved Wi-Fi, giữ paired/token và trở lại online, không nhập lại thông tin |
| Backend dừng | Dừng đúng tiến trình server của session | Kit vẫn truy cập được qua LAN, HTTP 404 do portal đóng |
| Backend restart | Mở lại cùng database session | Kit tự online, giữ ghép nối; không chạy lại đăng ký thủ công |
| BOOT mở portal | Người dùng giữ BOOT khoảng 3 giây | Portal mở trong khi Wi-Fi/router và WebSocket vẫn ONLINE |
| Heap AP+STA+WS | 5 lệnh 128 byte, lấy 6 snapshot | min_internal 183607 byte, largest_internal thấp nhất trong mẫu 102400 byte, stack_free main 4104 byte, dropped_events 0 |
| Rollback mạng không tồn tại | POST cấu hình synthetic hợp lệ, không đọc/in mật khẩu thật | HTTP 202; kit offline ở 1,03 giây, tự online ở 62,45 giây, giữ ghép nối và IP cũ |

Snapshot portal trước cấu hình router: free_internal 212423 byte, min_internal 196687 byte, largest_internal 116736 byte, free_psram 8373048 byte, stack_free main 5992 byte, dropped_events 0. Đây là một thời điểm trước khi server hoạt động; chưa phải số liệu tải cao nhất hoặc benchmark dài hạn.

Thời gian p50/p95 ở trên đo từ lúc gửi HTTP quản trị đến khi script quan sát trạng thái terminal bằng polling 20 ms; không phải RTT thuần của sóng Wi-Fi. Mẫu bộ nhớ AP+STA+WS được lấy sau reboot trong phép thử 5 lệnh dài riêng, không phải số đo đồng thời xuyên suốt 100 lệnh trước đó. Heap nội tối thiểu 183607 byte tương đương khoảng 179,3 KiB, cao hơn mục tiêu 80 KiB trong các phép thử này; không khẳng định đã chạm mức tải cao nhất.

Portal được truy cập và lấy token qua IP STA khi AP đang mở; yêu cầu cấu hình synthetic từ phía LAN cũng được nhận. Điều này xác nhận giới hạn portal theo interface đã nêu trong rà soát; chưa sửa lỗi này trong phiên chỉ xử lý font.

## Giới hạn và bước tiếp theo

- Wi-Fi thật do người dùng nhập trong portal, mã ghép nối do người dùng nhập tại web quản lý; mật khẩu/token không được đưa vào chat hoặc báo cáo. Phép rollback dùng SSID synthetic không tồn tại, không phải thử sai mật khẩu của router thật.
- Chưa thử token bị thu hồi trên bo, thứ tự sự kiện driver cũ, queue đầy, WebSocket fragmentation ở cấp giao thức, deadline tuyệt đối hoặc soak test dài hạn. Heartbeat hoạt động trong phiên online, chưa có phép cưỡng bức mất ACK heartbeat riêng.
- Chưa tắt router/WAN vật lý; thử offline do candidate Wi-Fi giả và dừng backend là hai điều kiện khác với mất router/WAN.
- Chưa thử khôi phục dump, ngắt nguồn khi ghi NVS, cưỡng bức lỗi DMA hoặc kiểm tra mọi glyph/font/panel.
- HTTP/WS chưa mã hóa; các vấn đề portal qua STA, queue bị barrier rút bỏ, giao dịch NVS và LCD offline đã nêu trong bản đặc tả vẫn chưa được sửa trong phiên này.

Backend kiểm thử được giữ chạy để người dùng tiếp tục dùng web; sau restart backend cần tải lại trang để nhận phiên quản trị mới nếu tab cũ báo lỗi. Kit cuối phép rollback đã trở lại online/paired. Bước tiếp theo là giải quyết các giới hạn đã nêu rồi bổ sung ca lỗi/tải dài hạn, không tự mở rộng sang điều khiển khóa.

Để chạy lại đúng backend và database đã ghép nối trong phiên này sau khi tiến trình dừng:

```sh
cd /Users/vuquangthang/IoT/tools/kit-console
node --import tsx /Users/vuquangthang/IoT/.local/kit-console/hardware-20261112-174545/hardware-server.ts
```

Runner trên dùng `hardware-console.sqlite` của session. Lệnh `npm start` thông thường dùng `console.sqlite` khác; không tự sao chép/ghi đè database để chuyển ghép nối. Chỉ mở một server tại cổng 8080 cùng lúc.

Evidence cục bộ: manifest/analysis/flash result, serial summary/log, portal/display/memory/rollback/reconnect evidence trong session đã nêu. Chỉ đưa metadata đã lọc vào Git; không đưa raw flash/NVS/database/token.
