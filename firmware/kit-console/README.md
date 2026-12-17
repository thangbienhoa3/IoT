# Firmware Kit Console

Firmware ESP32-S3 độc lập dựa trên pinout và cơ chế tham khảo từ kit XiaoZhi. Tự quản lý Wi-Fi và portal. Bản mặc định đăng ký/ghép nối qua WebSocket LAN. Bản thử D3.1 dùng MQTT/TLS. Profile Face B5.2 chạy camera và model để nhận diện cục bộ, ghi mẫu theo lệnh MQTT và gửi sự kiện về Backend. Profile MQTT và Face hỗ trợ `door.unlock` ở mức phần mềm. Chân khóa mặc định bị vô hiệu. Giữ chân loa nhưng chưa khởi tạo I2S/phát âm báo.

[Bản thảo bàn giao lịch sử ngày 12/11/2026](../../docs/archive/dac-ta-ban-giao-kit-console.md) giải thích từng hàm, luồng gọi, state machine, dữ liệu, API và giới hạn kiểm chứng tại mốc phân tích. Đối chiếu hash khi tra firmware; phần backend trong bản thảo không phải hướng dẫn vận hành hiện hành. Quy ước tài liệu của dự án ở [mục lục docs](../../docs/README.md).

## Bo Nấc 1

**Khi KEY0 đã được cấp cho Nấc 1, chỉ dùng profile `secure` cho cả USB và OTA.** Ảnh cũ có thể làm hỏng NVS mã hóa. Không chọn bản mặc định, MQTT, Face thường hay ảnh ký thử. Bootloader vẫn cho phép chạy ảnh chưa ký.

- Build sau chuyển đổi bằng `python3 scripts/firmware.py build kit_console --profile secure`, không đặt `KIT_NVS_MIGRATION_SHA256`. Kiểm tra bằng `python3 scripts/firmware.py verify kit_console --profile secure`. Dùng artifact trong `build-secure` theo metadata.
- Chỉ lần chuyển từ kho v1 đang có cả namespace `kit_console` và `face_sec` mới cần SHA-256 của NVS cũ. Xem [quy trình Nấc 1](../../docs/plans/ke-hoach-bao-mat-kit-va-thong-bao-tu-choi.md). Không dùng quy trình này cho bo trắng.
- Không cấp lại khóa khi lỗi. Giữ nguồn ổn định. Nếu bị gián đoạn khi ghi NVS, dừng và giữ bản sao để xử lý riêng. Không tự xóa NVS hoặc hạ phiên bản.

## Build và kiểm tra trên máy

```sh
./iot test host
./iot build kit_console
python3 scripts/verify-kit-console.py
```

Script mặc định dùng SDK/toolchain theo [cấu hình firmware](../../config/firmware.json). Có thể dùng `IOT_SDK_ROOT` hoặc `IDF_PATH`/`IDF_TOOLS_PATH` ngoài repository. Cần ESP-IDF 5.4.3 và toolchain ESP32-S3 đã cài; `export.sh` tự chọn Python environment. Build gọi CMake qua `idf.py -G Ninja`, xuất `compile_commands.json` và tự verify artifact. Component Manager tải `esp_websocket_client 1.6.1`, `lvgl 9.2.2`; lockfile có hash. Không có tùy chọn flash, không mở serial. Xem [hướng dẫn build và CI](../../docs/how-to/build-va-ci.md).

Artifacts, sdkconfig và log ở `.local/kit-console/`; verifier đọc tên file app trong `build/project_description.json`. `verification.json` ghi kích thước/hash, `image-info.txt` ghi kiểm tra cấu trúc. `.bin/.elf/.map` nằm ngoài Git. File app không phải ảnh flash gộp để ghi tại offset 0.

## B5.2 — Build profile MQTT và Face

```sh
python3 scripts/firmware.py build kit_console
python3 scripts/firmware.py build kit_console --profile mqtt
python3 scripts/firmware.py build kit_console --profile face
```

Bản mặc định dùng WebSocket. Profile `mqtt` thêm `sdkconfig.mqtt.defaults`. Profile `face` thêm tiếp `sdkconfig.face.defaults`, lấy ESP-DL ghim từ `.local/face-smoke-session/esp-dl` và dùng lại các component đã tải trong `firmware/face-ai/managed_components/` của Face AI. Nếu thiếu thư mục component, chuẩn bị SDK và chạy lệnh build `face_recognition` trong [hướng dẫn Face AI](../face-ai/README.md) để Component Manager tải đúng các phiên bản.

Hai profile tách riêng build, sdkconfig, log và báo cáo verify bằng hậu tố `-mqtt` hoặc `-face`. Script build lưu SHA-256 của tập defaults và `main/Kconfig*` theo profile. Script tái tạo sdkconfig tại cùng thư mục output khi đầu vào đổi hoặc khi cấu hình cũ chưa có dấu SHA-256. Đưa các tùy chọn cần giữ qua lần tái tạo vào defaults. Bản Face dùng lockfile riêng trong `build-face/`.

Lệnh `python3 scripts/firmware.py verify kit_console --profile face` kiểm tra Kconfig đã sinh và yêu cầu tổng IRAM trong SRAM (`used_iram + diram_text`, gồm vector) ≤ 86.016 B, DIRAM trống ≥ 195.000 B và Flash `ota_0` trống ≥ 450.000 B. `verification-face.json` ghi IRAM riêng, các ngưỡng và danh sách vi phạm cùng kết quả kiểm tra ảnh, phân vùng và model.

Task `kit_face` chạy ở Core 1. Sau khi bật Wi-Fi, Kit lấy hoặc tạo khóa HMAC trong namespace NVS `face_sec`. Nếu kho đã chuyển sang HMAC mà thiếu khóa, Kit khóa kho mẫu và vẫn kết nối MQTT. Kết quả ghi mẫu và các sự kiện Watch/thử được lưu trong KFEO. Trang đối soát `face.catalog` chỉ nằm trong RAM. Kit đóng camera trước khi OTA kiểm tra bộ nhớ. Khi đổi đích MQTT, log đang chờ chỉ được gửi về đích cũ để tránh lộ thông tin nhận diện. Hãy chờ các sự kiện ở đích cũ được xác nhận trước khi đổi đích.

Profile `face` dùng LED đơn trên IO2 để báo trạng thái. Đèn nháy chậm khi căn mặt, nháy nhanh khi giữ yên, sáng 150 ms sau lần quét Watch có khuôn mặt hợp lệ và 400 ms khi báo thành công. Đèn tắt khi nhàn rỗi, trong OTA và khi xác minh bản cập nhật. Đặt `CONFIG_KIT_FACE_STATUS_LED_GPIO=-1` để tắt tính năng, hoặc tắt `CONFIG_KIT_FACE_STATUS_LED_ACTIVE_HIGH` nếu dùng LED kích mức thấp. Vòng lặp chính cập nhật LED cùng màn hình, theo nhịp xử lý hiện có.

Khi màn hình báo khoảng cách phù hợp, nhả BOOT sau 50–800 ms để bắt đầu giữ yên 3 giây. Giữ BOOT từ 3 giây vẫn mở portal Wi-Fi. Màn hình ưu tiên OTA, ghi mẫu, tin nhắn từ Web rồi đến nhận diện. Hành vi, ngân sách heap động và hiển thị cần nghiệm thu trên bo ở B5.5. [Hợp đồng MQTT v1.1](../../docs/reference/kit-console-mqtt-protocol.md#b5--lệnh-và-sự-kiện-nhận-diện-khuôn-mặt)

### Kiểm tra bộ nhớ trên bo thật

Sau khi nạp app theo quy trình đã được phép, bắt đầu thu UART trước lần trích xuất embedding đầu tiên từ lúc boot. Giữ camera, Face AI, Wi-Fi và MQTT/TLS hoạt động trong phiên đo. Dùng Python của môi trường ESP-IDF để ghi log. Kích hoạt nhận diện sớm hoặc tăng thời lượng thu để còn đủ 10 phút sau khi MFN tải xong.

```bash
source scripts/idf-env.sh
python "$(python3 scripts/firmware.py path kit_console)/test/capture-uart.py" \
  --port "$KIT_SERIAL_PORT" --seconds 750 --no-reset
python3 scripts/verify-kit-memory-uart.py /duong/dan/tu-script-thu/uart.jsonl
```

Verifier nhận `uart.jsonl` hoặc log văn bản. Cửa sổ lấy từ mẫu đầu tiên cách `mfn_ready` ít nhất 30 giây đến mẫu cuối, dài ít nhất 600 giây và cách nhau tối đa 35 giây mỗi mẫu. Trong cửa sổ này, mức thấp nhất của `min_internal`, `largest_internal` và `largest_dma` phải đạt lần lượt 80, 50 và 36 KiB, `free_psram` phải từ 2,50 MiB, đồng thời mức nền 3 đoạn (`early_peak <= middle_peak <= late_peak`) và trung vị nửa sau (`late_median >= early_median`) không giảm, cú sụt tức thời theo đỉnh chạy `≤ 2.048 B`, tối đa 2 mẫu liên tiếp giữa phiên và tối đa 1 mẫu cuối phiên thấp hơn mức nền. `oom_cnt` tích lũy từ lúc app khởi động và mọi mẫu thu được đều phải bằng 0.

Dòng `kit_memory` của profile Face còn ghi `free_internal`, `min_psram`, `stack_face` (HWM task `kit_face`) và `pressure=NORMAL|WARN|CRIT` theo ngưỡng trong `core/memory_guard.hpp`. Verifier còn yêu cầu `stack_free`, `mqtt_stack_free` và `stack_face` trong cửa sổ đo đều từ 1.536 B và ghi `min_*` của chúng vào báo cáo. Khi có cấp phát lỗi, Kit ghi ngay `CẢNH BÁO OOM: oom_cnt=… last_size=… last_caps=0x…`. Ở mức `CRIT`, Kit không tự mở Portal; giữ `BOOT` để mở cứu hộ. Khi Portal đóng, Kit không dựng snapshot JSON trạng thái.

Giữ log thô trong `.local/`. Đo riêng các lượt đóng/mở Portal, nối lại Wi-Fi/MQTT và OTA vì các thao tác này đổi trạng thái cấp phát. Mẫu mỗi 30 giây có thể bỏ sót đỉnh phân mảnh ngắn, và drift đầu/cuối bằng 0 có thể che mất dao động giữa phiên. G4 vẫn cần đo dài và kiểm tra stack từng task.

## D3.1 — Bản thử MQTT/TLS

Từ thư mục gốc của dự án, build với một `sdkconfig` riêng để giữ cấu hình bản WebSocket mặc định.

```bash
bash -c '
  set -e
  source scripts/idf-env.sh
  kit_dir="$PWD/firmware/kit-console"
  out="$PWD/.local/kit-console-d31-mqtt"
  mkdir -p "$out"
  idf.py -G Ninja -C "$kit_dir" -B "$out/build" \
    -D "SDKCONFIG=$out/sdkconfig" \
    -D "SDKCONFIG_DEFAULTS=$kit_dir/sdkconfig.defaults;$kit_dir/sdkconfig.mqtt.defaults" \
    -D CMAKE_POLICY_VERSION_MINIMUM=3.5 build
'
```

Nếu Component Manager bị chặn truy vấn tiến trình trên macOS và đã có các component đúng phiên bản trong `firmware/kit-console/managed_components`, đặt `IDF_COMPONENT_MANAGER=0` trong phiên shell và thêm `-D "EXTRA_COMPONENT_DIRS=$kit_dir/managed_components"` vào lệnh build.

- Kết nối hotspot của Kit rồi mở `http://192.168.4.1`. Lưu Wi-Fi và cấu hình MQTT gồm hostname broker, mã Kit, username và mật khẩu. Nhập hostname thuần, ví dụ `broker.example.com`. Firmware dùng cổng TLS 8883 và kiểm tra chứng chỉ CA cùng hostname. Dùng tài khoản và mã `kit-01` đã được cấp quyền ở D2.2 cho lượt thử đó.
- Portal chế độ MQTT phục vụ qua địa chỉ hotspot. API ghi cấu hình yêu cầu token portal. Cấu hình MQTT lưu riêng tại khóa NVS `mqtt_v1`. API trạng thái chỉ hiển thị hostname, mã Kit, username và trạng thái đồng bộ giờ. Muốn lưu thay đổi, nhập lại mật khẩu MQTT.
- Khi có mạng, Kit chạy SNTP song song với MQTT/TLS. Bản build MQTT dùng `pool.ntp.org` và `time.google.com` dự phòng. Sau khi broker xác nhận đăng ký topic lệnh, Kit phát presence online. Trước khi SNTP xác nhận giờ, presence có `timestamp: null` và lệnh `display.set` hợp lệ trả `clock_unsynced`. Nếu dùng lại `sdkconfig` cũ, đặt `CONFIG_LWIP_SNTP_MAX_SERVERS=2` để bật server dự phòng.
- Client ID lấy từ mã Kit. `boot_id` giữ nguyên qua các lần kết nối lại. Khi lỗi kết nối hoặc đăng ký topic, Kit báo `MQTT_RETRY_WAIT` và tăng thời gian chờ có jitter từ 1 giây đến tối đa 30 giây. Tắt simulator dùng `kit-01` trước khi thử bo với cùng mã để tránh ghi đè presence.
- Hàng đợi giữ tối đa 8 lệnh. Lệnh vượt 1.024 byte, retained, sai topic, ghép mảnh lỗi hoặc nhận khi hàng đợi đã đầy sẽ bị bỏ. Tác vụ chính kiểm tra thời hạn ngay trước khi gọi `display_text()`. Bản tin kết quả dùng QoS 1 và tắt retain. Nếu DMA LCD timeout trong lúc chạy, Kit giữ vùng đệm SPI riêng và trả `display_error` cho đến lần khởi động tiếp theo.
- Host test kiểm tra logic giao thức, dữ liệu mô phỏng NVS và JavaScript portal. D3.2 cần kiểm tra trên bo thật, gồm TLS khi CA/hostname sai, đồng bộ giờ, NVS, LCD tiếng Việt, results và reconnect. Hợp đồng lệnh và kết quả nằm trong [đặc tả MQTT v1](../../docs/reference/kit-console-mqtt-protocol.md).

## Cấu hình bo cần xác minh

LCD ST7789, mặc định 240×240 RGB565 chỉ là cấu hình build thử. Các tùy chọn `KIT_LCD_*` trong `main/Kconfig.projbuild` cho kích thước, offset, mirror, swap và invert. Nếu panel thật không phải ST7789 phải thay driver rồi build lại. Pinout cố định trong `main/board.hpp`:

- LCD: BL38, MOSI20, CLK19, DC47, RST21, CS45.
- Loa: DOUT39, BCLK40, LRCK41; chưa phát âm thanh.
- BOOT0: giữ 3 giây mở portal, không xóa dữ liệu. Không dùng GPIO19/20 cho native USB.

Font Noto Sans 16px có bộ ký tự tiếng Việt và dấu kết hợp thông dụng; giữ giấy phép OFL ở `main/FONT-LICENSE.txt`. Font dùng bitmap nén, bắt buộc bật `CONFIG_LV_USE_FONT_COMPRESSED=y`; `display.cpp` chặn build nếu tắt decoder. Khi dùng sdkconfig cũ, cần cập nhật tùy chọn này trong sdkconfig thực tế, không chỉ thêm defaults. Regenerate sau `npm ci --prefix tools/kit-console` bằng `node scripts/kit-font.mjs`. Không hỗ trợ mọi emoji/chữ ngoài bộ font.

## Cách hoạt động

- Chưa có cấu hình: LCD hiện AP `Kit-XXXX`, mật khẩu ngẫu nhiên và `192.168.4.1`. Portal nhúng có scan và nhập SSID ẩn. Bản WebSocket cấu hình thêm server IPv4 LAN có port.
- Wi-Fi mới thử trong RAM tối đa 60 giây, có IP mới lưu namespace `kit_console`; lỗi khôi phục cấu hình đã lưu. Khởi tạo NVS lỗi thì dừng, không tự erase.
- AP+STA khi cấu hình. HTTP portal khóa khi AP đóng. Portal dùng token riêng và nhận cấu hình trực tiếp từ trình duyệt kết nối với Kit.
- Trong chế độ WebSocket, Kit đăng ký server, lưu token rồi mở kết nối, hiện mã ghép nối trên LCD. Nhập mã trên web quản lý; sau đó gửi chữ được.
- Trong chế độ WebSocket, token pending được nâng quyền khi ghép nối. Nếu gặp `AUTH_REJECTED`, xem mục phục hồi đăng ký/token bên dưới.
- Main task là chủ sở hữu state machine và LCD, nhận queue sự kiện từ các callback/task mạng. Chưa tách task LCD riêng; SPI flush có timeout, không dùng lại buffer DMA khi chưa hoàn tất.
- Bản WebSocket dùng bộ đệm LVGL 20 dòng trong RAM DMA. Bản MQTT dùng PSRAM cho bộ đệm render và RAM DMA cho SPI. Hàng đợi sự kiện nằm trong PSRAM. Portal status có heap hiện tại/tối thiểu, khối trống lớn nhất, PSRAM, stack và số sự kiện bị rơi.

## Trước khi nạp

Phiên 12/11/2026 đã sao lưu hai dump toàn flash 16 MiB trùng byte/hash, giữ bản sao ngoài repository, xác minh security/layout và chỉ nạp app ở `0x20000`. Bảng phân vùng trên bo này khớp CSV; bootloader/metadata/NVS được đọc đối chiếu trước/sau ghi app. Lỗi ký tự thành ô vuông do decoder font nén bị tắt đã được sửa và người dùng xác nhận đọc được tiếng Việt. Kết quả, hash và giới hạn ở [báo cáo phần cứng](../../docs/tests/kit-console-hardware-2026-11-12.md).

Trước các lần nạp tiếp theo vẫn phải đối chiếu đúng bo, trạng thái backup, layout/security và vùng ghi. Không full erase hay ghi bootloader/partition/NVS theo lệnh flash mặc định. Backup gốc chưa được thử restore; bản sao ngoài repository hiện nằm cùng ổ vật lý.

Build/host test không thay thế bằng chứng thiết bị thật. Các chức năng đã thử trên bo và phần chưa kiểm chứng như mất điện khi ghi NVS, mọi glyph/panel hoặc tải lâu dài được tách rõ trong báo cáo phần cứng; [báo cáo host](../../docs/tests/kit-console.md) giữ bằng chứng phần mềm trước khi nạp.


### Hotspot và mật khẩu

Hotspot chỉ tự mở khi Kit chưa có Wi-Fi đã lưu hoặc mất mạng từ 60 giây; khi đã có Wi-Fi, Kit không mở hotspot lúc boot và người dùng giữ BOOT 3 giây để mở. Đã mở thì hotspot giữ đến khi reboot, không tự đóng sau khi kit nhận IP router. Mật khẩu được tạo riêng một lần và lưu NVS. Trong portal `http://192.168.4.1`, có thể lưu mật khẩu mới (8–63 ký tự ASCII); mật khẩu chỉ áp dụng sau lần khởi động tiếp theo do người dùng thực hiện. Phiên hiện tại giữ mật khẩu cũ, không tự reboot. LCD hiển thị mật khẩu hiện hành khi mở portal bằng BOOT.

Không stop toàn Wi-Fi khi thay cấu hình STA; tuy nhiên APSTA dùng chung radio nên thay kênh router/quét mạng vẫn cần kiểm thử trên bo. Không bảo đảm macOS không tự đổi mạng. Xem [báo cáo debug](../../docs/tests/debug-hotspot-macbook-2026-11-14.md) cho trạng thái nghiệm thu và giới hạn.


### Phục hồi đăng ký/token

Lưu Wi-Fi hoặc đổi địa chỉ server giữ nguyên token. Portal không còn ô ghép nối lại gắn với nút lưu mạng; firmware bỏ qua trường `reset_auth` từ trang cũ. Khi chuyển sang một server khác thật sự, kiểm tra đích trước khi dùng token hiện có; dùng quy trình đăng ký lại có chủ đích.

- **Thử lại bằng token hiện có:** không thay token, không đổi Wi-Fi, không cần reboot.
- **Đăng ký lại sau khi thu hồi trên server:** thu hồi đúng kit trên web quản lý trước, rồi xác nhận nút này trong portal. Chỉ thay token khi backend trả HTTP 200 và token hợp lệ; lỗi giữ nguyên token cũ. Sau thành công nhập mã ghép nối mới.
- `ALREADY_REGISTERED`: server vẫn giữ đăng ký; không tự ghi đè. `AUTH_REJECTED`: token bị từ chối; kiểm tra server và chọn đúng thao tác trên. Lỗi mạng/server tạm thời được hiển thị riêng.

Kiểm tra portal không cần bo: `node firmware/kit-console/test/portal_test.mjs`. Toàn bộ host test firmware: `./iot test host`. Tích hợp backend cần MariaDB tạm: `bash scripts/test-kit-mariadb.sh`; không dùng database thật để chạy test.


## D4.2 — Sự kiện thử `device.test`

Bản MQTT thêm nút **Gửi sự kiện thử** trong portal hotspot, chỉ bật khi `MQTT_ONLINE`. Endpoint `POST /api/v1/test-event` dùng token portal và giới hạn truy cập AP như cấu hình MQTT; chỉ nhận body rỗng hoặc `{}`. HTTP chỉ xếp yêu cầu vào queue; main task tạo sự kiện khi còn online. Có khoảng chờ tối thiểu một giây giữa các yêu cầu được nhận, và giữa các sự kiện được tạo. Không sửa nút BOOT giữ 3 giây mở portal, không thêm GPIO hoặc hành vi mở khóa. Nút thử chỉ kiểm chứng đường truyền/lưu dữ liệu, không phải nhận diện hay cấp quyền.

- Event phát QoS 1, retain tắt trên `door/v1/devices/{device_id}/events`, source `portal`. `event_id` ghép boot ngẫu nhiên của phiên và seq tăng từ 1; timestamp có thể null trước đồng bộ giờ. Seq chỉ tăng khi sự kiện được thêm thành công, tối đa 2.147.483.647. Payload/ID/timestamp giữ nguyên khi retry.
- Outbox RAM tĩnh giữ tối đa 8 sự kiện (mỗi JSON được sinh tối đa 512 byte, nằm trong giới hạn wire 1.024 byte). Chỉ phát đầu FIFO; mỗi 5 giây thử enqueue lại, tối đa 10 lượt kể cả enqueue lỗi hoặc tuổi 120 giây. Giữ pending qua reconnect cùng đích, không đặt lại lịch retry; đổi hostname/device/username thì bỏ và tăng counter. Không có lưu bền NVS: mất nguồn mất outbox.
- PUBACK không xóa pending. Chỉ ACK ứng dụng hợp lệ <=512 byte, đúng topic/device/event ID, status `accepted` và UTC hợp lệ mới xóa đầu FIFO. Bỏ khóa lạ/trùng, retain/QoS sai và frame lỗi. ACK trùng không tăng accepted lần hai. MQTT QoS 1 vẫn có thể tạo bản trùng; backend phải dedup và chỉ ACK sau commit.
- Một SUBSCRIBE chứa `commands` và `event-acks`, bắt buộc SUBACK có đủ hai grant QoS 1; sau đó vẫn chờ presence PUBACK như D3 mới báo online. Nếu ACL cloud chưa cấp quyền `event-acks`, Kit sẽ retry và không online. Hai bộ ghép mảnh cùng hai queue PSRAM hữu hạn tách lệnh và ACK; callback không vẽ LCD hoặc sửa outbox sự kiện.
- Status có `mqtt_events_pending`, `mqtt_events_created`, `mqtt_events_accepted`, `mqtt_events_enqueue_failed`, `mqtt_events_expired`, `mqtt_events_exhausted`, `mqtt_events_overflow`, `mqtt_events_discarded`. Hết tuổi/lượt nghĩa là chưa nhận xác nhận, không chứng minh Backend chưa lưu nếu ACK bị mất. HTTP 202 chỉ xác nhận xếp yêu cầu, xem accepted và event feed Backend để xác minh lưu DB.

Host test bao phủ JSON/ACK, retry mất ACK, giới hạn queue/tuổi/lượt, SUBACK thiếu/hạ QoS, cooldown và ACK xen giữa mảnh lệnh; kiểm thử portal xác minh token/nút chỉ bật online. Chưa flash, mở serial hoặc kiểm chứng D4.2 trên EMQX/ESP32-S3 thật trong phiên triển khai.

## OTA qua Wi-Fi

Build MQTT dùng `sdkconfig.defaults;sdkconfig.mqtt.defaults`; mặc định có `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y` và giữ kích hoạt OTA tắt. Truyền `-D KIT_APP_VERSION=0.2.0` lúc build để đặt phiên bản nhúng, và dùng ảnh ứng dụng theo trường `app_bin` khi tạo release. Chỉ thêm `CONFIG_KIT_OTA_ALLOW_ACTIVATION=y` qua fragment cấu hình dành riêng cho bo đã xác minh bootloader đang cài và ô hiện hành `VALID`. Build mặc định không thay đổi trạng thái của bo, và cũng không cấp quyền ghi bootloader.

Task FreeRTOS kiểm tra HTTPS qua certificate bundle, không theo redirect. Kiểm tra `Content-Length`, header ESP32-S3, phiên bản ảnh, dấu tương thích MQTT/rollback, kích thước nhận và SHA-256 trước khi hoàn tất. Chỉ ghi ô OTA không hoạt động có đúng địa chỉ/kích thước trong layout hiện tại. Lỗi giữa chừng hủy handle OTA; ảnh xác minh thất bại không được chọn để boot. Chỉ các API OTA chính thức cập nhật `otadata`. Luồng OTA không cập nhật eFuse hay cấu hình Wi-Fi.

Log khởi động nêu ô đang chạy, phiên bản, mã trả về và trạng thái từ `esp_ota_get_state_partition`. Khi vào `PENDING_VERIFY`, app chỉ đánh dấu `VALID` sau khi LCD khởi tạo, Wi-Fi có IP và MQTT/TLS báo online; nếu quá 60 giây, yêu cầu rollback. Đây là rollback khi app mới lỗi. Xác minh hash ảnh là kiểm tra toàn vẹn, không cung cấp chữ ký phát hành hay anti-rollback eFuse.

Khi được phép nghiệm thu riêng trên phần cứng, ghi nhận log `PENDING_VERIFY → VALID` và presence từ boot ID mới, đúng ô/phiên bản. Trên bo thử, cho một lượt boot mới mất MQTT để xác minh về ô cũ, rồi đối chiếu cấu hình/pinout và hành vi sau mất điện. Không dùng tệp bootloader, bảng phân vùng, hay lệnh nạp tổng hợp do build in ra.

## Ngõ ra khóa cửa từ xa

Profile `mqtt` mặc định tắt ngõ ra (`GPIO=-1`). Profile `face` dùng GPIO14, `CONFIG_KIT_DOOR_LOCK_ACTIVE_HIGH=n`, giả định mạch fail-safe cấp điện giữ khóa ở mức cao. Mở khóa ở mức thấp. Mất nguồn khóa thì chốt nhả. Khi khởi động, kit đưa GPIO về mức khóa trước khi bật output. Phải đo lại bằng LED và xác minh cực tính mạch trước khi đấu tải.

`door.unlock` giữ mở kể cả khi mất mạng. `door.lock`, bắt đầu OTA hoặc đổi đích MQTT đưa ngõ ra về mức khóa. Sau khi khóa lại, kit nghỉ 2 giây trước khi cho mở. Portal và UART báo `door_state`, `door_triggers`. Đây là trạng thái điều khiển, chưa có cảm biến cánh cửa. [Kế hoạch và các bậc nghiệm thu](../../docs/plans/ke-hoach-door-unlock.md#6-kiểm-thử)
