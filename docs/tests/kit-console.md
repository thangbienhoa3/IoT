# Bằng chứng kiểm thử Kit Console — 12/11/2026

Đây là báo cáo phần mềm trước lần nạp bo. Phiên sao lưu/nạp và kiểm thử phần cứng tiếp theo, gồm lỗi font đã sửa, được ghi riêng trong [báo cáo phần cứng](kit-console-hardware-2026-11-12.md); các hash và kết quả dưới đây giữ nguyên theo bản host ban đầu.

## Kết luận và phạm vi

Đã có source backend/web/portal/firmware cơ bản, build ESP32-S3 và kiểm thử trên máy. **15 ca backend + 9 ca native C++ đã thực thi thành công**. Web quản lý đã được thao tác qua trình duyệt với kit mô phỏng. Chưa sao lưu, mở serial, reset, nạp hoặc kiểm thử bo; chưa được xem đây là firmware đã nghiệm thu phần cứng hay chỉ cần nạp là chắc chắn hoạt động.

Áp dụng skill dự án `testing` và rà soát theo `code-review`. Không tìm thấy `writing-code`; người dùng đã chọn convention thay thế: TypeScript strict, C/C++ theo ESP-IDF, module nhỏ, test hành vi. C++ dùng clang-format (4 spaces, giới hạn 100 cột); TypeScript dùng Prettier. Có lockfile cho npm và component ESP-IDF.

Bằng chứng máy đọc được: [kit-console-evidence.json](kit-console-evidence.json), gồm đầu vào/kỳ vọng/đầu ra từ test, hash source và artifact. Raw log nằm ngoài Git trong `.local/kit-console/`. Metadata không chứa password/token thật.

## Môi trường và lệnh tái hiện

Host macOS, Node 22.23.3/npm 10.9.9, Apple clang, ESP-IDF 5.4.3, toolchain Xtensa GCC 14.2.0. Tests backend mở HTTP/WebSocket loopback ở port ngẫu nhiên, SQLite in-memory hoặc thư mục tạm mới; không dùng database demo đang chạy. Clock kiểm thử được điều khiển cho expiry/heartbeat, timeout ACK test dùng timer thật rút ngắn.

Từ gốc repository:

```sh
npm ci --prefix tools/kit-console
npm run build --prefix tools/kit-console
npm test --prefix tools/kit-console
bash scripts/kit-console.sh test-core
bash scripts/kit-console.sh build
python3 scripts/verify-kit-console.py
npm audit --prefix tools/kit-console --json
```

Lệnh đã thực thi và lưu output:

```sh
npm run build --prefix tools/kit-console > .local/kit-console/web-build.log 2>&1
npm test --prefix tools/kit-console > .local/kit-console/backend-test.log 2>&1
bash scripts/kit-console.sh test-core
bash scripts/kit-console.sh build > .local/kit-console/build-run.log 2>&1
python3 scripts/verify-kit-console.py
npm audit --prefix tools/kit-console --json > .local/kit-console/npm-audit.json
python3 scripts/collect-kit-evidence.py
```

`test-core` compile với `-Wall -Wextra -Werror -fsanitize=undefined -fno-sanitize-recover=all`, chạy cùng header core mà firmware sử dụng. Script tee output ra `core-test.log`. Lần thử AddressSanitizer trước đó trên host không kết thúc, đã dừng; không tính ASan là kiểm tra đạt. UBSan chạy xong, không có diagnostic. Sandbox ban đầu chặn DNS npm và sysctl của Component Manager; đã chạy lại ngoài sandbox sau phê duyệt, không thay thế lỗi bằng kết quả giả.

## Các ca backend đã chạy

Mã thực thi: `tools/kit-console/test/integration.test.ts`. Chạy riêng một ca bằng `cd tools/kit-console` rồi `node --import tsx --test --test-name-pattern=BE06 test/integration.test.ts` (thay ID tương ứng).

| ID | Cách thực thi/đầu vào | Kết quả mong đợi | Đầu ra đã quan sát |
| --- | --- | --- | --- |
| BE01 | Register qua HTTP; kit WS hello; admin ghép nối; gửi `Xin chào Việt Nam`; kit ACK hai bước. | Online sau ghép nối; sent→received→display_flushed; snapshot không lộ token/code. | Online=true, status=display_flushed; assertions không có token/code trong snapshot đạt. |
| BE02 | Tăng clock 300000ms; kit khác nhập sai 5 lần; kit thứ ba dùng lại mã đã ghép nối. | Mã hết hạn/khóa/dùng lại bị từ chối. | HTTP 400; `PAIR_UNAVAILABLE` sau khóa và dùng lại. |
| BE03 | Bỏ token admin; giả remote IP LAN; Origin ngoài; gửi `{bad` làm JSON. | 403, 403, 403, 400. | Đúng chuỗi HTTP `[403,403,403,400]`. |
| BE04 | Kit chưa ghép nối gửi lệnh; `ế`×43=129 byte; 128 ký tự ASCII; chuỗi NUL. | Unpaired bị chặn; quá byte/NUL bị chặn; đúng 128 byte được nhận. | OFFLINE; INVALID_TEXT; HTTP 200 ở biên 128; NUL HTTP 400. |
| BE05 | Cùng request ID/text hai lần, lần ba đổi text. | Chỉ một frame display.set; lần đổi text 409. | Đếm frame=1, lỗi ID_CONFLICT. |
| BE06 | Timeout rút xuống 40ms; ACK sau 70ms. | timeout giữ nguyên sau ACK muộn. | status=timeout. |
| BE07 | Mở phiên boot-2 thay boot-1; chờ close phiên cũ; tăng clock 30000ms rồi sweep. | Session mới khác; close cũ không làm phiên mới offline; heartbeat quá hạn làm offline. | Session khác nhau, online=true trước sweep, online=false sau sweep. |
| BE08 | Heartbeat dùng session_id cũ. | Đóng WS code 1008. | closeCode=1008. |
| BE09 | SQLite file tạm: đăng ký/ghép nối, đóng và mở lại store; dùng token đúng/sai. | Token đúng được phục hồi, sai bị chặn; DB không lưu token plaintext. | paired=1 sau restart; token_hash khác token; UNAUTHORIZED với token sai. |
| BE10 | 100 request ID tuần tự qua HTTP và WS; adapter kit giả lập ACK. | 100 kết quả flushed, không pending sót. | flushed=100, pending=0, physicalLCD=false. Không phải benchmark RTT/heap trên ESP32. |
| BE11 | Admin xóa đăng ký; dùng token cũ/sai thử upgrade WS. | Không còn xác thực được; handshake HTTP 401. | authenticate ném UNAUTHORIZED; WS HTTP 401. |
| BE12 | Gửi binary frame; mở lại rồi heartbeat version 2. | Đều close 1008. | binary=1008, version=1008. |
| BE13 | Host attacker.invalid với Origin khớp Host đó; gửi surrogate UTF-16 lẻ. | Chặn DNS rebinding và text không hợp lệ. | Host HTTP 403; text HTTP 400. |
| BE14 | Gửi 65 lệnh không ACK cùng kit. | 64 pending tối đa; không tạo lệnh thứ 65. | pending=64; QUEUE_FULL. |
| BE15 | Ghi lệnh sent vào DB tạm, restart Store. | Đánh dấu interrupted, không tự phát lại. | status=interrupted. |

Ví dụ output thực tế từ test runner:

```text
{"case":"BE05","input":"same ID twice; then changed body","expected":"1 delivery, conflict=409","actual":{"deliveries":1,"conflict":409}}
{"case":"BE06","input":"TTL=40ms, ACK after 70ms","expected":"timeout remains timeout","actual":{"status":"timeout"}}
{"case":"BE10","input":"100 commands with simulated device ACK","expected":"100 flushed; pending=0","actual":{"flushed":100,"pending":0,"physicalLCD":false}}
# tests 15
# pass 15
# fail 0
```

## Các ca native firmware đã chạy

Mã thực thi: `firmware/kit-console/test/state_test.cpp`; logic dùng chung ở `core/`. Đây là test C++ trên host, không phải chạy ESP-IDF/Wi-Fi driver trên emulator hoặc bo.

| ID | Đầu vào/thao tác | Mong đợi và kết quả thực tế |
| --- | --- | --- |
| FW01 | Boot không có config. | state=PROVISIONING, portal=true. |
| FW02 | Boot có config; associated; GOT_IP. | WAIT_IP sau associated, LAN_READY chỉ sau GOT_IP. |
| FW03 | Disconnect tại 200ms; tick1199/1200; GOT_IP từ generation cũ. | Chưa retry1199, retry1200; IP cũ bị bỏ, vẫn CONNECTING. |
| FW04 | Tick tới 61200 khi chưa nối lại. | Mở portal, RETRY_WAIT tiếp tục. |
| FW05 | 20 lần lỗi liên tiếp không jitter. | Backoff không vượt30000ms. Adapter thêm jitter tối đa250ms. |
| FW06 | Tiếng Việt, 128/129 byte ASCII, trắng, NUL, UTF-8 surrogate. | Nhận tiếng Việt/128; từ chối129/trắng/NUL/surrogate. |
| FW07 | Cùng ID cập nhật received→flushed; thêm65 ID; clear phiên. | Lấy kết quả mới, ID cũ bị đẩy khỏi cache64; clear bỏ hết. |
| FW08 | Chia `{}` thành hai chunk; sai offset; tổng1025 byte; sau lỗi gửi frame đúng. | Ghép đúng `{}`; từ chối quá giới hạn/sai thứ tự; phục hồi frame kế. |
| FW09 | WPA/open; password ngắn; SSID33 byte; localhost/loopback/path/IP sai. | Hai cấu hình đầu hợp lệ; các cấu hình còn lại bị chặn. Validator này được dùng trong portal firmware. |

Raw output có dòng FW01…FW09 mô tả trạng thái; assert sai hoặc UBSan diagnostic làm lệnh thất bại.

## Kiểm tra web trong trình duyệt

Đã chạy `npm start` và `npm run simulate`, mở `http://localhost:8080` bằng browser tool. Đầu tiên UI hiển thị chưa có kit; sau khi simulator đăng ký, chọn `sim-ed028ff8` với firmware `SIMULATOR-0.1`, nhập mã sinh tạm rồi ghép nối.

Sau đó nhập `Xin chào Việt Nam — UI01`, bấm gửi. Quan sát UI: online; bộ đếm **29/128 byte**; lịch sử có request ID **fb6ad608-9a85-4a2a-93d6-8f198492fcaf**, đúng nội dung và **display_flushed**. Đã quan sát ảnh giao diện trong phiên kiểm thử; không lưu screenshot thành file. Bằng chứng này là kiểm tra thủ công qua trình duyệt + adapter giả lập, không thay thế LCD thật. Portal HTML đã build nhúng và validator đã host-test; tương tác captive portal/HTTP server ESP32 chưa chạy thực tế.

## Build, bộ nhớ và rủi ro còn lại

- TypeScript strict typecheck và Vite production build hoàn tất; JS/CSS được đóng gói cục bộ.
- ESP-IDF build tạo app ESP32-S3, bootloader, partition table; `verify-kit-console.py` kiểm tra checksum hợp lệ, file tồn tại và app vừa slot0x3f0000.
- Kích thước và SHA-256 của **bản cuối** ở evidence JSON; raw số liệu linker tại `.local/kit-console/firmware-size.log`. Không lấy số linker còn lại làm heap runtime.
- Portal HTML khoảng4KiB, thấp hơn dự toán30–100KiB. Bộ đệm LVGL 20 dòng, chưa cấp cache ảnh2MiB; queue đặt PSRAM. Chưa đo min heap80KiB mục tiêu, phân mảnh, stack và PSRAM trên bo.
- `npm audit` bản cuối:0 advisory. Đây chỉ là kết quả registry tại lúc chạy, không chứng minh mọi dependency an toàn.
- Panel mặc định ST7789 240×240 là giả định build; màu/hướng/offset, sensor, flash thực tế và baud/cổng UART chưa xác minh. Loa giữ pinout, chưa phát âm.
- Chưa test DHCP, scan khi AP+STA đổi kênh, timer/event order của driver, frame WebSocket bị fragment ở cấp giao thức, NVS mất điện, captive portal trên điện thoại, panel flush vật lý, reboot/reconnect trên bo và heap lâu dài.
- TTL firmware tính từ lúc nhận frame; chưa có đồng hồ chung để bảo đảm deadline tuyệt đối đầu-cuối. Chưa dùng cho lệnh khóa.
- HTTP/WS và enrollment mở chỉ phù hợp LAN học cơ chế. Chưa triển khai TLS, quản trị từ xa hoặc OTA.

## Điều kiện bắt đầu phần cứng

1. Đọc chip/security/layout, dump toàn flash hai lần khi app không chạy, so byte/hash và có bản sao độc lập; chưa gọi restore là đã thử nếu chưa ghi trả.
2. Chốt panel, nguồn, USB–UART và vùng flash được ghi; không dùng app.bin để ghi tại offset0, không tự ghi đè NVS/bootloader/layout.
3. Nạp theo phương án đã xác minh rồi thử LCD pattern/chữ/font và pinout trước.
4. Chạy portal thật → router → backend → ghép nối → text LCD; quan sát đúng request/nội dung; thử sai Wi-Fi, mất WAN, mất router/server, reboot và khôi phục.
5. Đo100 gói, RTT p50/p95, min heap, largest block, stack, PSRAM và xác nhận không gọi dịch vụ XiaoZhi.
