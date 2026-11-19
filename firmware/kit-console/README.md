# Firmware Kit Console

Firmware ESP32-S3 độc lập dựa trên pinout và cơ chế tham khảo từ kit XiaoZhi. Tự quản lý Wi-Fi, portal, đăng ký/ghép nối và WebSocket; không có cloud XiaoZhi, OTA download, camera, nhận diện, microphone hay điều khiển khóa. Giữ chân loa nhưng chưa khởi tạo I2S/phát âm báo.

[Bản thảo bàn giao lịch sử ngày 12/11/2026](../../docs/archive/dac-ta-ban-giao-kit-console.md) giải thích từng hàm, luồng gọi, state machine, dữ liệu, API và giới hạn kiểm chứng tại mốc phân tích. Đối chiếu hash khi tra firmware; phần backend trong bản thảo không phải hướng dẫn vận hành hiện hành. Quy ước tài liệu của dự án ở [mục lục docs](../../docs/README.md).

## Build và kiểm tra trên máy

```sh
bash scripts/kit-console.sh test-core
bash scripts/kit-console.sh build
python3 scripts/verify-kit-console.py
```

Script mặc định dùng SDK/toolchain tại `.local/face-smoke-session/`, hoặc nhận `IDF_PATH`/`IDF_TOOLS_PATH` ngoài repository. Cần ESP-IDF 5.4.3 và toolchain ESP32-S3 đã cài; `export.sh` tự chọn Python environment. Build gọi CMake qua `idf.py -G Ninja`, xuất `compile_commands.json` và tự verify artifact. Component Manager tải `esp_websocket_client 1.6.1`, `lvgl 9.2.2`; lockfile có hash. Không có tùy chọn flash, không mở serial. Xem [hướng dẫn build và CI](../../docs/how-to/build-va-ci.md).

Artifacts, sdkconfig và log ở `.local/kit-console/`; file app là `build/kit_console.bin`. `verification.json` ghi kích thước/hash, `image-info.txt` ghi kiểm tra cấu trúc. `.bin/.elf/.map` nằm ngoài Git. File app không phải ảnh flash gộp để ghi tại offset 0.

## Cấu hình bo cần xác minh

LCD ST7789, mặc định 240×240 RGB565 chỉ là cấu hình build thử. Các tùy chọn `KIT_LCD_*` trong `main/Kconfig.projbuild` cho kích thước, offset, mirror, swap và invert. Nếu panel thật không phải ST7789 phải thay driver rồi build lại. Pinout cố định trong `main/board.hpp`:

- LCD: BL38, MOSI20, CLK19, DC47, RST21, CS45.
- Loa: DOUT39, BCLK40, LRCK41; chưa phát âm thanh.
- BOOT0: giữ 3 giây mở portal, không xóa dữ liệu. Không dùng GPIO19/20 cho native USB.

Font Noto Sans 16px có bộ ký tự tiếng Việt và dấu kết hợp thông dụng; giữ giấy phép OFL ở `main/FONT-LICENSE.txt`. Font dùng bitmap nén, bắt buộc bật `CONFIG_LV_USE_FONT_COMPRESSED=y`; `display.cpp` chặn build nếu tắt decoder. Khi dùng sdkconfig cũ, cần cập nhật tùy chọn này trong sdkconfig thực tế, không chỉ thêm defaults. Regenerate sau `npm ci --prefix tools/kit-console` bằng `node scripts/kit-font.mjs`. Không hỗ trợ mọi emoji/chữ ngoài bộ font.

## Cách hoạt động

- Chưa có cấu hình: LCD hiện AP `Kit-XXXX`, mật khẩu ngẫu nhiên và `192.168.4.1`. Portal nhúng có scan, nhập SSID ẩn, mật khẩu và server IPv4 LAN có port.
- Wi-Fi mới thử trong RAM tối đa 60 giây, có IP mới lưu namespace `kit_console`; lỗi khôi phục cấu hình đã lưu. Khởi tạo NVS lỗi thì dừng, không tự erase.
- AP+STA khi cấu hình, đóng AP sau 30 giây nhận IP. HTTP portal khóa khi đóng AP; token portal khác bearer token server. Không nhận cấu hình qua web quản lý.
- Kit đăng ký server, lưu token rồi mở WebSocket, hiện mã ghép nối trên LCD. Nhập mã trên web quản lý; sau đó gửi chữ được.
- Token pending được nâng quyền khi ghép nối (không đổi token trong lúc cấp quyền để tránh mất phản hồi). Token sai: `AUTH_REJECTED`, dừng retry auth và mở cửa sổ portal. Xóa đăng ký cũ trên web quản lý, mở portal, chọn “Ghép nối lại” và lưu cấu hình để đăng ký lại.
- Main task là chủ sở hữu state machine và LCD, nhận queue sự kiện từ các callback/task mạng. Chưa tách task LCD riêng; SPI flush có timeout, không dùng lại buffer DMA khi chưa hoàn tất.
- Bộ đệm LVGL 20 dòng nằm RAM DMA, queue sự kiện nằm PSRAM; LVGL dùng allocator libc thay pool tĩnh 64 KiB. Portal status có heap hiện tại/tối thiểu, khối trống lớn nhất, PSRAM, stack và số sự kiện bị rơi.

## Trước khi nạp

Phiên 12/11/2026 đã sao lưu hai dump toàn flash 16 MiB trùng byte/hash, giữ bản sao ngoài repository, xác minh security/layout và chỉ nạp app ở `0x20000`. Bảng phân vùng trên bo này khớp CSV; bootloader/metadata/NVS được đọc đối chiếu trước/sau ghi app. Lỗi ký tự thành ô vuông do decoder font nén bị tắt đã được sửa và người dùng xác nhận đọc được tiếng Việt. Kết quả, hash và giới hạn ở [báo cáo phần cứng](../../docs/tests/kit-console-hardware-2026-11-12.md).

Trước các lần nạp tiếp theo vẫn phải đối chiếu đúng bo, trạng thái backup, layout/security và vùng ghi. Không full erase hay ghi bootloader/partition/NVS theo lệnh flash mặc định. Backup gốc chưa được thử restore; bản sao ngoài repository hiện nằm cùng ổ vật lý.

Build/host test không thay thế bằng chứng thiết bị thật. Các chức năng đã thử trên bo và phần chưa kiểm chứng như mất điện khi ghi NVS, mọi glyph/panel hoặc tải lâu dài được tách rõ trong báo cáo phần cứng; [báo cáo host](../../docs/tests/kit-console.md) giữ bằng chứng phần mềm trước khi nạp.


### Hotspot và mật khẩu

Hotspot giữ mở đến khi reboot, không tự đóng sau khi kit nhận IP router. Mật khẩu được tạo riêng một lần và lưu NVS. Trong portal `http://192.168.4.1`, có thể lưu mật khẩu mới (8–63 ký tự ASCII); mật khẩu chỉ áp dụng sau lần khởi động tiếp theo do người dùng thực hiện. Phiên hiện tại giữ mật khẩu cũ, không tự reboot. LCD hiển thị mật khẩu hiện hành khi mở portal bằng BOOT.

Không stop toàn Wi-Fi khi thay cấu hình STA; tuy nhiên APSTA dùng chung radio nên thay kênh router/quét mạng vẫn cần kiểm thử trên bo. Không bảo đảm macOS không tự đổi mạng. Xem [báo cáo debug](../../docs/tests/debug-hotspot-macbook-2026-11-14.md) cho trạng thái nghiệm thu và giới hạn.


### Phục hồi đăng ký/token

Lưu Wi-Fi hoặc đổi địa chỉ server giữ nguyên token. Portal không còn ô ghép nối lại gắn với nút lưu mạng; firmware bỏ qua trường `reset_auth` từ trang cũ. Khi chuyển sang một server khác thật sự, kiểm tra đích trước khi dùng token hiện có; dùng quy trình đăng ký lại có chủ đích.

- **Thử lại bằng token hiện có:** không thay token, không đổi Wi-Fi, không cần reboot.
- **Đăng ký lại sau khi thu hồi trên server:** thu hồi đúng kit trên web quản lý trước, rồi xác nhận nút này trong portal. Chỉ thay token khi backend trả HTTP 200 và token hợp lệ; lỗi giữ nguyên token cũ. Sau thành công nhập mã ghép nối mới.
- `ALREADY_REGISTERED`: server vẫn giữ đăng ký; không tự ghi đè. `AUTH_REJECTED`: token bị từ chối; kiểm tra server và chọn đúng thao tác trên. Lỗi mạng/server tạm thời được hiển thị riêng.

Kiểm tra portal không cần bo: `node firmware/kit-console/test/portal_test.mjs`. Core: `bash scripts/kit-console.sh test-core`. Tích hợp backend cần MariaDB tạm: `bash scripts/test-kit-mariadb.sh`; không dùng database thật để chạy test.
