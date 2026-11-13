# Đặc tả bàn giao mã nguồn Firmware Kit Console

> Tài liệu lịch sử: snapshot bàn giao ngày 12/11/2026; xem [mục lục archive](README.md) để chọn nguồn hiện hành. Các cập nhật chuyển database bên dưới là ghi chú theo thời gian.

> Cập nhật MariaDB: server hiện dùng driver/schema MariaDB theo [README hiện hành](../../tools/kit-console/README.md) và [báo cáo](../tests/kit-console-mariadb.md). Các mô tả SQLite/PostgreSQL bên dưới là lịch sử; firmware/API v1 giữ nguyên.
> Bản đặc tả chi tiết bên dưới ghi mốc SQLite ngày 12/11/2026. Từ 13/11, server đã chuyển sang PostgreSQL dùng schema project `door`, ID kit trực tiếp, command trong `device_commands` và các phương thức service/store truy vấn bất đồng bộ. Cấu hình, migration, quyền, importer và cách chạy hiện hành ở [README Kit Console](../../tools/kit-console/README.md); kết quả mới ở [báo cáo PostgreSQL](../tests/kit-console-postgresql.md). Firmware và hợp đồng HTTP/WS giữ nguyên. Không dùng hướng dẫn runner SQLite cũ để vận hành server PostgreSQL.

## 0. Thông tin kiểm soát tài liệu

| Thuộc tính | Giá trị |
| --- | --- |
| Phạm vi | Mã do dự án viết trong `firmware/kit-console/`; mô tả giao tiếp backend ở mức cần để hiểu firmware |
| Đối tượng | Người mới đọc ESP-IDF, FreeRTOS, Wi-Fi và LCD |
| Ngày phân tích | 12/11/2026, giờ Việt Nam |
| Phiên bản bản thảo | 0.1 |
| Trạng thái | Bản thảo phân tích hiện trạng; chờ convention/template đặc tả của tổ chức |
| Cơ sở mô tả | Source trong workspace tại thời điểm phân tích; source hash ở phụ lục A |
| Tình trạng phần cứng | Đã có phiên sao lưu/nạp/smoke test trên bo sau bản phân tích; xem báo cáo phần cứng liên kết dưới đây |
| Người phê duyệt/chủ sở hữu tài liệu | Chưa được cung cấp |
| Chuẩn tổ chức, mã biểu mẫu, quy trình phê duyệt | Chưa được cung cấp; chưa xác nhận tuân thủ |

Tài liệu này mô tả **code đang làm gì**. Những đoạn có nhãn **Yêu cầu kế hoạch**, **Giới hạn** hoặc **Đề xuất** không khẳng định code đã đáp ứng yêu cầu. Cấu trúc và mã tham chiếu trong bản thảo phục vụ tra cứu nội bộ tài liệu, chưa phải quy ước định danh của tổ chức.

Không đồng nhất ba loại bằng chứng: đọc source xác định hành vi dự kiến của chương trình; host test kiểm tra logic trên máy tính; thử trên bo mới kiểm chứng driver, mạng, panel và điều kiện vật lý.

### 0.1. Nguồn và thứ tự đối chiếu

1. [Kế hoạch Wi-Fi ban đầu](ke-hoach-wifi-localhost-2026-11-12.md): nền tảng yêu cầu backup, Wi-Fi và xác nhận LCD.
2. [Kế hoạch server riêng](../plans/ke-hoach-ket-noi-server-rieng.md): quyết định kiến trúc tiếp theo, portal hotspot và WebSocket thay UART bridge.
3. [Hợp đồng Kit Console v1](../reference/kit-console-protocol.md): hợp đồng trao đổi giữa firmware và backend.
4. [README firmware](../../firmware/kit-console/README.md): build, pinout, cách hoạt động và giới hạn.
5. [Báo cáo kiểm thử](../tests/kit-console.md), [evidence](../tests/kit-console-evidence.json): kết quả đã ghi nhận trước phiên bàn giao.
6. Mã nguồn firmware là căn cứ xác định hành vi đã triển khai; khi khác tài liệu, ghi nhận chênh lệch thay vì tự coi kế hoạch đã hoàn thành.

Cập nhật sau kiểm thử bo: [báo cáo phần cứng](../tests/kit-console-hardware-2026-11-12.md) và [evidence](../tests/kit-console-hardware-2026-11-12-evidence.json) ghi nhận backup, app thực nạp, sửa decoder font nén, Wi-Fi/ghép nối/LCD và phục hồi. Những giới hạn phần cứng trong bảng truy vết ban đầu bên dưới được bổ sung bởi báo cáo này; không suy ra các ca chưa thử đã đạt.

### 0.2. Cách đọc cho người mới

Lần đầu đọc mục 1–3 để biết từng thành phần chạy ở đâu, sau đó mục 5–6 để hiểu luồng chính. Khi muốn sửa một chức năng, tra hàm ở mục 7–11 và đối chiếu mục 12–15. Phụ lục A giúp xác định tài liệu có còn khớp phiên bản source hay không.

### 0.3. Mục lục

- [1. Bài toán và ranh giới](#1-bài-toán-và-ranh-giới-hệ-thống)
- [2. Từ vựng](#2-từ-vựng-cần-biết)
- [3. Bản đồ file và cấu hình](#3-bản-đồ-file-và-cấu-hình-nền)
- [4. Dữ liệu và task](#4-dữ-liệu-quyền-sở-hữu-và-thời-gian-sống)
- [5. State machine và thời gian](#5-state-machine-và-giới-hạn-thời-gian)
- [6. Luồng gọi hàm](#6-luồng-gọi-hàm-từ-đầu-đến-cuối)
- [7. Hàm app.cpp](#7-đặc-tả-hàm-trong-mainappcpp)
- [8. Hàm display.cpp](#8-đặc-tả-hàm-trong-maindisplaycpp)
- [9. Hàm dns.cpp](#9-đặc-tả-hàm-trong-maindnscpp)
- [10. Hàm core](#10-đặc-tả-core-có-thể-kiểm-thử-trên-host)
- [11. JavaScript, font và native test](#11-đặc-tả-javascript-portal-font-và-native-test)
- [12. API và mã lỗi](#12-hợp-đồng-giao-tiếp-và-mã-lỗi)
- [13. Chênh lệch kế hoạch/source](#13-chênh-lệch-giữa-kế-hoạch-và-implementation)
- [14. Vận hành và bảo trì](#14-quy-trình-vận-hành-và-bảo-trì-cho-người-nhận)
- [15. Truy vết và kiểm chứng](#15-ma-trận-truy-vết-chức-năng-và-kiểm-chứng)
- [Phụ lục A. Dấu vết source](#phụ-lục-a-dấu-vết-source)

## 1. Bài toán và ranh giới hệ thống

Firmware biến ESP32-S3 thành một kit có thể mở hotspot để nhận cấu hình Wi-Fi/server, kết nối backend riêng, ghép nối qua mã và nhận chữ để vẽ lên LCD. Kit chủ động kết nối backend sau khi đã nhận IP từ router.

Hai trang web có vai trò khác nhau:

| Thành phần | Chạy ở đâu | Mục đích |
| --- | --- | --- |
| Portal `main/portal.html` | Trình duyệt tải HTML do ESP32 phục vụ | Quét mạng, nhập SSID/mật khẩu Wi-Fi, địa chỉ backend và yêu cầu ghép nối lại |
| Web quản lý `tools/kit-console/web/` | Trình duyệt tải web từ backend trên laptop | Ghép nối bằng mã, xem thiết bị, gửi chữ và xem kết quả lệnh |
| Backend `tools/kit-console/src/` | Node.js trên laptop | Đăng ký, xác thực, quản lý phiên, chuyển lệnh và lưu lịch sử SQLite |
| Firmware | ESP32-S3 | Wi-Fi, HTTP portal, DNS cấu hình, HTTP client đăng ký, WebSocket và LCD |

Firmware này chưa có nhận diện khuôn mặt, camera, PIN, MQTT, điều khiển khóa, phát âm thanh, tải OTA hoặc kiểm tra Internet bằng DNS/HTTPS. Việc có chân loa, hai app slot hay bật CA bundle trong sdkconfig không có nghĩa các chức năng tương ứng đã được triển khai.

```mermaid
flowchart LR
    P[Trình duyệt cấu hình] -->|HTTP qua hotspot| H[HTTP server trên kit]
    H -->|Sự kiện configure| M[Main task ESP32]
    M -->|STA kết nối| R[Router Wi-Fi]
    M -->|HTTP đăng ký và WebSocket| B[Backend laptop]
    W[Web quản lý] -->|API quản trị| B
    B -->|display.set qua WebSocket| M
    M --> L[LVGL và driver SPI]
    L --> D[LCD]
```

Sơ đồ thể hiện luồng logic; kết nối kit–backend đi qua router. `localhost` trong trình duyệt laptop là laptop; cấu hình server trên kit phải dùng IPv4 LAN của laptop.

## 2. Từ vựng cần biết

| Thuật ngữ | Giải thích gắn với code |
| --- | --- |
| Firmware | Chương trình chạy trên ESP32, được build thành app `.bin` |
| ESP-IDF | SDK cung cấp driver, mạng, hệ điều hành và hệ thống build |
| Task | Luồng công việc được FreeRTOS lập lịch; nhiều task có thể chạy xen kẽ |
| Callback | Hàm được thư viện gọi khi có sự kiện; không phải lúc nào cũng do `app_main()` gọi trực tiếp |
| Queue | Hàng đợi sao chép các `Event`, đưa công việc từ task mạng về main task |
| AP/SoftAP | ESP32 phát hotspot cho người dùng cấu hình |
| STA | ESP32 tham gia Wi-Fi của router |
| AP+STA | Kit vừa phát hotspot, vừa thử kết nối router |
| Association | Đã kết nối ở lớp Wi-Fi; chưa chắc đã có IP |
| DHCP/GOT_IP | Router cấp IP; sự kiện GOT_IP cho phép firmware bắt đầu kết nối backend |
| NVS | Vùng lưu key/value trên flash; dữ liệu còn sau reboot |
| RAM/PSRAM | Bộ nhớ tạm; PSRAM là bộ nhớ ngoài mà bản build này yêu cầu để chứa queue |
| WebSocket | Kết nối hai chiều duy trì giữa kit và backend |
| Session | Phiên ứng dụng do backend cấp, dùng để loại thông điệp của phiên khác |
| Generation/epoch | Bộ đếm lần thử nội bộ firmware; dùng để lọc sự kiện cũ |
| Request ID | Mã một lệnh hiển thị, dùng đối chiếu kết quả và chống thực hiện trùng trong phạm vi cache |
| Backoff/jitter | Chờ tăng dần sau lỗi và cộng độ lệch ngẫu nhiên để tránh retry dồn dập |
| TTL | Thời gian lệnh còn được phép bắt đầu xử lý; firmware tính từ lúc nhận đủ message và tạo sự kiện |
| LVGL | Thư viện bố trí chữ và tạo vùng pixel cần vẽ |
| Flush | Truyền vùng pixel từ bộ đệm đến driver LCD |
| DMA | Phần cứng chuyển dữ liệu SPI; buffer phải còn hợp lệ trong lúc đang truyền |
| ISR | Ngữ cảnh xử lý ngắt; phải dùng API FreeRTOS phù hợp như `xSemaphoreGiveFromISR()` |
| Semaphore | Cơ chế báo hiệu; ở đây dùng chờ event-loop barrier và chờ truyền SPI hoàn tất |
| Mutex/atomic | Công cụ phối hợp dữ liệu giữa task; không tự bảo đảm mọi biến toàn cục đều an toàn |

## 3. Bản đồ file và cấu hình nền

### 3.1. Trách nhiệm từng file

| File trong `firmware/kit-console/` | Trách nhiệm |
| --- | --- |
| `main/app.cpp` | Điều phối chính; NVS, Wi-Fi, portal API, đăng ký, WebSocket, message và snapshot |
| `main/display.cpp` | Khởi tạo ST7789/LVGL, vẽ chữ, chờ DMA và báo kết quả flush |
| `main/dns.cpp` | DNS UDP phục vụ điều hướng tới portal |
| `main/board.hpp` | Hằng số GPIO; khai báo `display_init`, `display_text`, `dns_start` |
| `main/portal.html` | HTML/CSS/JavaScript nhúng; không phải ứng dụng React |
| `main/kit_font_vi.c` | Dữ liệu font được sinh; không chứa luồng nghiệp vụ do dự án tự viết |
| `main/FONT-LICENSE.txt` | Giấy phép font |
| `core/state.hpp` | State machine Wi-Fi, validator UTF-8 và cache 64 kết quả |
| `core/config.hpp` | Kiểm tra SSID/password/server trước khi thử cấu hình |
| `core/frame.hpp` | Ghép các chunk của một payload WebSocket tối đa 1024 byte |
| `test/state_test.cpp` | Chương trình native kiểm tra core, chạy trên máy tính |
| `main/Kconfig.projbuild` | Tùy chọn kích thước/hướng/màu panel |
| `main/idf_component.yml`, `dependencies.lock` | Khai báo và khóa dependency |
| `sdkconfig.defaults` | Giá trị cấu hình build mặc định |
| `partitions.csv` | Layout tham khảo để build, chưa xác nhận trùng layout bo thật |
| Hai file `CMakeLists.txt` | Tạo project/component, chọn source và nhúng portal |

Các hàm thư viện ESP-IDF/LVGL được giải thích tại điểm dùng; tài liệu không đặc tả lại toàn bộ implementation của dependency. Font dùng callback do LVGL cung cấp; không có chức năng mạng hoặc điều khiển trạng thái riêng trong dữ liệu font.

### 3.2. Phiên bản và giả định build

| Thuộc tính | Giá trị trong source |
| --- | --- |
| Project/version | `kit_console`, `0.1.0` |
| Chip | ESP32-S3 |
| ESP-IDF | `5.4.3` |
| WebSocket client | `1.6.1` |
| LVGL | `9.2.2` |
| Flash cấu hình | 16 MiB, DIO |
| PSRAM | Octal, 80 MHz, bắt buộc cấp phát queue thành công |
| Stack main task | 12288 byte theo defaults |
| Stack HTTP server / WebSocket task | 6144 / 6144 byte theo code |
| Stack DNS task | 3072 theo tham số `xTaskCreate()` của ESP-IDF |
| Wi-Fi storage | RAM; cấu hình ứng dụng tự ghi NVS sau GOT_IP |

### 3.3. GPIO phải bảo toàn

| Chức năng | GPIO |
| --- | ---: |
| LCD backlight | 38 |
| LCD MOSI / clock | 20 / 19 |
| LCD DC / reset / CS | 47 / 21 / 45 |
| Loa DOUT / BCLK / LRCK | 39 / 40 / 41 |
| Nút BOOT | 0, input pull-up, nhấn đọc mức thấp |

LCD mặc định ST7789 240×240, RGB565, SPI3 40 MHz, offset X/Y bằng 0, invert bật, swap/mirror tắt. Width cho phép 128–320, height 128–480. Các giá trị này phục vụ build; panel thật phải được xác minh. GPIO19/20 đã dùng cho LCD.

## 4. Dữ liệu, quyền sở hữu và thời gian sống

### 4.1. Cấu trúc dữ liệu

| Kiểu | Thành phần | Ý nghĩa và giới hạn |
| --- | --- | --- |
| `Config` | `ssid[33]`, `password[64]`, `server[128]` | Chuỗi kết thúc NUL; giới hạn đầu vào SSID 32 byte, password tối đa 63 byte |
| `Event` | `kind`, `generation`, `reason`, `data[1025]`, `received` | Bản sao sự kiện; `received` là ms từ boot khi tạo event; payload tối đa 1024 byte cộng NUL |
| `WifiMachine` | state, generation, deadline, outage_started, failures, portal | Logic Wi-Fi không gọi driver, không ghi flash |
| `CommandCache::Entry` | id, text, result | Kết quả cho một request; cache vòng 64 entry, chỉ trong RAM |
| `FrameAssembler` | `buffer_`, `expected_` | Bộ ghép chunk; lưu đệm trong RAM giữa các callback |

`Config` được ghi dưới dạng blob thô với `sizeof(Config)`. Chưa có trường schema version/migration; thay đổi layout struct sẽ ảnh hưởng cách đọc cấu hình cũ.

### 4.2. Biến trạng thái chính

| Biến | Ai cập nhật | Khi nào mất/được thay |
| --- | --- | --- |
| `saved` | `load()`, `set_config()` | Cấu hình đã lưu; bản RAM tải lại từ NVS sau reboot |
| `candidate` | `process(configure)` | Cấu hình đang thử; không ghi NVS trước GOT_IP |
| `trial`, `reset_auth` | Main task | Cờ thử cấu hình và yêu cầu xóa thông tin xác thực khi thử thành công |
| `wifi` | Main task | State machine Wi-Fi trong RAM |
| `wifi_generation` | Main task; callback đọc | Bản atomic của lần thử hiện tại |
| `server_generation` | Main task; callback giữ bản epoch lúc đăng ký | Tăng khi tạo/dừng client để lọc sự kiện WebSocket cũ |
| `ap_on` | `portal()` trong main task | Trạng thái AP mà ứng dụng đã áp dụng |
| `portal_open` | `portal()` ghi; HTTP task đọc | Atomic cho phép/từ chối portal API |
| `paired`, `session`, `server_state` | Main task | Xóa paired/session khi `stop_server()`; paired lấy lại từ welcome |
| `rejected` | Main task | Chặn retry tự động sau HTTP handshake 401/403; xóa khi một trial nhận IP thành công |
| `token` | `load()`, `set_token()` | RAM + NVS, dùng Bearer xác thực backend |
| `portal_token` | `app_main()` | 24 byte được mã hóa thành 48 ký tự hex, tạo lại mỗi boot; không lưu NVS |
| `ap_password` | `app_main()` | 8 byte thành 16 ký tự hex, tạo lại mỗi boot; hiển thị trên LCD |
| `boot_id` | `app_main()` | 16 byte thành 32 ký tự hex, dùng trong hello |
| `device_id` | `app_main()` | `kit-` + MAC 12 ký tự hex; định danh mô tả, không phải bí mật |
| `ip`, `last_error` | Main task | Địa chỉ IP và lỗi hiện tại; `ip` chưa được xóa ngay ở mọi đường đổi cấu hình |
| `snapshot` | Main task ghi; HTTP task đọc | Chuỗi JSON được bảo vệ bằng `snapshot_mutex` |
| `networks` | Main task | Danh sách quét gần nhất, có thể cũ; chưa có timestamp/scan ID |
| `dropped_events` | Các producer tăng | Atomic; số lần enqueue thất bại, không bao gồm event bị barrier chủ động rút bỏ |
| `client`, `cache` | Main task | Client và cache kết quả hiện tại; `stop_server()` hủy/xóa |
| Các mốc `server_retry`, `heartbeat_at`, `server_seen`, `button_at` | Main task | Mốc ms tương đối từ boot; không phải giờ UTC |

### 4.3. NVS

Namespace riêng `kit_console` có hai key: `config` chứa blob `Config`, `token` chứa chuỗi. `load()` không đọc namespace cấu hình XiaoZhi. `nvs_flash_init()` lỗi làm chương trình đi vào xử lý lỗi của `ESP_ERROR_CHECK`, không tự erase NVS.

Token và mật khẩu Wi-Fi là dữ liệu nhạy cảm; source không đưa chúng vào snapshot. Bản này chưa cấu hình mã hóa NVS. Không thu thập dump NVS/token thật để đưa vào tài liệu hoặc Git.

### 4.4. Task và đồng bộ

| Ngữ cảnh | Công việc | Cách giao tiếp |
| --- | --- | --- |
| Main task | State machine, NVS, driver Wi-Fi, kết nối server và vẽ LCD | Đọc queue `events`; sở hữu phần lớn trạng thái |
| Event-loop task | Nhận Wi-Fi/IP; callback barrier | `wifi_event()` enqueue; callback barrier give semaphore |
| HTTP server task | Trang/API portal | Đọc snapshot dưới mutex; enqueue configure/scan |
| WebSocket task | Kết nối, đọc frame và phát callback | `ws_event()` ghép chunk, enqueue sự kiện |
| DNS task | Nhận UDP và trả lời DNS | Socket riêng; không qua queue và không đọc `portal_open` |
| Callback hoàn tất SPI | Báo DMA hoàn tất | Give semaphore từ ISR; không vẽ UI |
| JavaScript portal | Đọc form/poll trạng thái trong trình duyệt | HTTP, không gọi C++ trực tiếp |

Queue chứa 12 `Event`, vùng storage nằm PSRAM, control block tĩnh. Producer thường enqueue với thời gian chờ 0 nên queue đầy có thể làm rơi sự kiện. Không có task LCD riêng trong implementation hiện tại; comment trong `board.hpp` nhắc “LCD/LVGL thread” phải hiểu theo thực tế: main task gọi các hàm trong `display.cpp`.

## 5. State machine và giới hạn thời gian

### 5.1. Wi-Fi

| Trạng thái nội bộ | Chuỗi status | Ý nghĩa |
| --- | --- | --- |
| `provisioning` | `PROVISIONING` | Chưa có cấu hình để kết nối |
| `connecting` | `STA_CONNECTING` | Đã yêu cầu driver kết nối |
| `wait_ip` | `WAIT_IP` | Đã association, chờ IP |
| `lan_ready` | `LAN_READY` | Đã nhận GOT_IP hợp lệ cho generation |
| `retry_wait` | `RETRY_WAIT` | Đợi mốc retry |

```mermaid
stateDiagram-v2
    [*] --> PROVISIONING: Không có cấu hình
    [*] --> STA_CONNECTING: Có cấu hình
    PROVISIONING --> STA_CONNECTING: Nhận configure
    STA_CONNECTING --> WAIT_IP: associated đúng generation
    STA_CONNECTING --> LAN_READY: GOT_IP đúng generation
    WAIT_IP --> LAN_READY: GOT_IP đúng generation
    STA_CONNECTING --> RETRY_WAIT: Disconnect hoặc hết hạn
    WAIT_IP --> RETRY_WAIT: Disconnect hoặc hết hạn
    LAN_READY --> RETRY_WAIT: Disconnect
    RETRY_WAIT --> STA_CONNECTING: Đến hạn retry
```

`portal` là cờ song song, không phải một state độc lập. Trong LAN_READY, `deadline` dùng cho thời điểm đóng portal; trong connecting/wait_ip nó dùng cho timeout; trong retry_wait dùng cho retry. Vì một biến phục vụ nhiều mục đích, không đổi `deadline` tùy ý mà bỏ qua state.

### 5.2. Server

`server_state` là chuỗi do `app.cpp` gán, chưa có class state machine riêng.

| Trạng thái | Cách đi vào | Bước tiếp theo |
| --- | --- | --- |
| `WAIT_NETWORK` | Boot hoặc `stop_server()` | Chờ Wi-Fi LAN_READY |
| `CONNECTING` | GOT_IP hoặc bắt đầu client | Chờ socket và welcome; đăng ký nếu chưa có token |
| `WAIT_PAIRING` | Welcome `paired:false` | Hiện mã, giữ heartbeat, chờ welcome `paired:true` |
| `ONLINE` | Welcome `paired:true` | Nhận lệnh display |
| `RETRY_WAIT` | WebSocket lỗi thường hoặc timeout không thấy server | Chờ backoff, tạo kết nối mới |
| `AUTH_REJECTED` | Handshake HTTP 401/403 | Dừng retry; người dùng xử lý ghép nối lại qua portal |

Các state `REGISTERING`/`VALIDATED`/`QUEUED` trong kế hoạch không được xuất thành trạng thái riêng tương ứng trong firmware. Socket mở chưa đủ để `ONLINE`.

### 5.3. Các mốc thời gian và kích thước

| Hạng mục | Giá trị/hành vi |
| --- | --- |
| Chờ queue mỗi vòng main | Tối đa 50 ms nếu chưa có event; không phải chu kỳ cứng 50 ms |
| Một trial cấu hình mới | Tổng 60000 ms trước fallback, tính từ `outage_started` |
| Một lần connect/wait IP | Deadline 60000 ms |
| Backoff Wi-Fi | 1000, 2000, 4000, 8000, 16000, 30000 ms + jitter 0–250 ms |
| Mở portal khi không phục hồi mạng | Sau 60000 ms outage; tiếp tục retry nền |
| Đóng portal sau GOT_IP | Sau 30000 ms ở LAN_READY; BOOT/lỗi auth có thể đặt lại mốc |
| Giữ BOOT | 3000 ms; giữ tiếp có thể gia hạn cửa sổ theo mỗi lần đạt ngưỡng |
| Timeout đăng ký HTTP | 5000 ms theo cấu hình client |
| Retry khi đăng ký/init thất bại mà chưa có client | Lập lịch lại sau 5000 ms ở vòng main |
| Retry sau ws_down thường | Backoff tăng dần đến 30000 ms + jitter |
| Network timeout WebSocket | 3000 ms theo cấu hình client |
| Heartbeat | Mỗi 10000 ms khi có session |
| Không thấy thông điệp server hợp lệ | Lớn hơn 30000 ms thì firmware tạo ws_down |
| Gửi WebSocket | Mỗi lời gọi cho phép chờ tối đa 1000 ms; code không kiểm tra giá trị trả về |
| Chờ barrier | 5000 ms; quá hạn `abort()` |
| Chờ một flush SPI | 2000 ms; quá hạn `abort()` |
| Display TTL | Số dương, tối đa 5000 ms; kiểm tra trước bước gửi received/vẽ |
| Text | 1–128 byte UTF-8, có điều kiện nội dung ở mục 10 |
| WebSocket payload firmware | Tối đa 1024 byte; khác giới hạn 4096 byte của backend |
| Quét AP | Lấy tối đa 20 bản ghi; scan đồng bộ trong main task |
| Poll portal | Mỗi 2000 ms, gọi thêm một lần khi mở trang |

Các thao tác đồng bộ như đăng ký, scan, gửi WS, barrier và flush có thể kéo dài một vòng main. Không dùng những mốc trên như bảo đảm deadline thời gian thực tuyệt đối.

## 6. Luồng gọi hàm từ đầu đến cuối

### 6.1. Khởi động

```text
ESP-IDF gọi app_main()
  → nvs_flash_init()
  → cấp storage PSRAM và tạo events queue
  → đọc MAC, tạo device_id
  → random_hex(): boot_id, portal_token, ap_password
  → load(): đọc config và token từ NVS
  → display_init() → display_text("Đang khởi động...")
  → cấu hình GPIO BOOT
  → khởi tạo netif, default event loop, barrier semaphore/callback
  → tạo STA/AP netif, khởi tạo Wi-Fi, chọn storage RAM
  → đăng ký wifi_event() cho Wi-Fi và GOT_IP
  → bật Wi-Fi ở chế độ STA
  → wifi.start(..., có saved.ssid hay không)
  → nếu có cấu hình: connect_station(saved)
  → portal(wifi.portal)
  → http_start(), dns_start()
  → chạy vòng lặp điều phối vô hạn
```

Trong vòng lặp: nhận tối đa một event → `process()` → kiểm tra trial timeout/fallback → `wifi.tick()` và reconnect → đồng bộ AP → đọc BOOT → scan nếu được phép → điều phối server/heartbeat → `update_snapshot()`. Nếu queue còn nhiều event, chúng được xử lý qua các vòng tiếp theo.

### 6.2. Cấu hình Wi-Fi lần đầu hoặc đổi cấu hình

```mermaid
sequenceDiagram
    participant U as Người dùng
    participant P as Portal JS
    participant H as HTTP task
    participant M as Main task
    participant W as Wi-Fi và event loop
    participant N as NVS
    U->>P: Nhập SSID/password/server
    P->>H: POST provision + X-Portal-Token
    H->>H: portal_auth và valid_config
    H->>M: Enqueue configure
    H-->>P: 202 attempt_id=queued
    M->>M: stop_server và station_barrier
    M->>M: candidate, trial=true, wifi.start
    M->>W: start và connect_station(candidate)
    W-->>M: associated qua queue
    W-->>M: GOT_IP qua queue
    M->>M: wifi.got_ip và cập nhật ip
    opt Đổi server hoặc reset_auth
        M->>N: set_token rỗng
    end
    M->>N: set_config(candidate)
    M->>M: trial=false, cho phép kết nối backend
    P->>H: GET status mỗi 2 giây
    H-->>P: Snapshot mới nhất
```

HTTP 202 xác nhận đã enqueue, không xác nhận Wi-Fi đã thành công. Phản hồi hiện là chuỗi `queued`; generation số chỉ xuất ở status, chưa có liên kết attempt ID duy nhất từ request ban đầu.

Nếu trial chưa đạt LAN_READY sau 60 giây: `trial=false` → lỗi `CONFIG_TIMEOUT` → barrier dừng Wi-Fi và dọn queue → `wifi.start()` với cấu hình saved → mở portal → bật lại Wi-Fi → thử saved nếu có. Candidate không được ghi NVS trong đường thất bại này.

### 6.3. Quét Wi-Fi

`scan.onclick` → `api("wifi/scan")` → `scan_handler()` → `post(scan)` → `process(scan)` đặt `scan_pending=true`. Vòng main chỉ quét khi không ở connecting/wait_ip. `esp_wifi_scan_start(..., true)` chờ đồng bộ; thành công lấy tối đa 20 AP rồi chuyển thành JSON `networks`. `poll()` đọc danh sách từ status để dựng `<option>`.

Scan có thể bị trì hoãn trong thời gian đang kết nối. HTTP 202 hiện không báo được queue đầy vì `post()` không trả kết quả cho handler. Không có scan ID, trạng thái hoàn tất hoặc timestamp danh sách trong source.

### 6.4. Đăng ký, mở WebSocket và ghép nối

1. Vòng main chỉ chạy khối server khi Wi-Fi LAN_READY và `rejected=false`.
2. Chưa có client, đến hạn retry: `start_server()`.
3. Token rỗng: `register_device()` gửi HTTP POST đến `<saved.server>/api/v1/register`; token dài 64 ký tự được lưu qua `set_token()`.
4. `start_server()` đổi tiền tố `http` thành `ws`, thêm device ID vào URL, thêm Bearer token vào header, tạo client và đăng ký `ws_event()` với epoch.
5. Socket mở: callback enqueue `ws_connected`; main gọi `process()` → `send("hello")` kèm boot ID, firmware version và IP.
6. Backend gửi welcome: callback ghép chunk/enqueue `ws_data`; main gọi `handle_message()`.
7. Welcome `paired:false`: lưu session, state WAIT_PAIRING, LCD hiện code. Mã mới nhất dùng từ welcome, không từ register.
8. Người dùng nhập code ở web quản lý. Backend kiểm tra rồi gửi welcome `paired:true` trên cùng session; firmware chuyển ONLINE, LCD hiện “Kit trực tuyến”.

Quy tắc mã 8 số, hạn 5 phút và 5 lần nhập sai do backend thực thi; firmware không tự kiểm tra mã này. Token giữ nguyên sau ghép nối, backend nâng quyền bản ghi. Reboot kit tải lại token, nhưng vẫn phải mở socket và nhận welcome mới để xác lập paired/session trong RAM.

### 6.5. Gửi chữ và ACK LCD

```mermaid
sequenceDiagram
    participant B as Backend
    participant W as WebSocket task
    participant M as Main task
    participant L as LVGL
    participant S as SPI và LCD
    B->>W: display.set
    W->>W: FrameAssembler.feed
    W->>M: Enqueue ws_data kèm received
    M->>M: Kiểm tra epoch, JSON, session, paired, ID
    alt ID đã có trong cache
        M-->>B: Kết quả đã lưu hoặc failed khi text khác
    else Lệnh mới còn TTL và text hợp lệ
        M-->>B: command.result received
        M->>L: display_text và lv_refr_now
        L->>S: flush → draw_bitmap
        S-->>L: transfer_callback give semaphore
        L-->>M: display_text trả true hoặc false
        M->>M: cache.put kết quả
        M-->>B: display_flushed hoặc failed
    else Không hợp lệ hoặc hết TTL
        M-->>B: failed
    end
```

ACK cuối chỉ xác nhận đường driver trả thành công. Panel chưa được quan sát thì chưa thể khẳng định chữ đúng, màu đúng hoặc backlight sáng. Một chuỗi hợp lệ vẫn có thể chứa ký tự ngoài font hoặc dài quá diện tích panel. `received` hiện phát sau kiểm tra hợp lệ/TTL; không phải ACK ngay khi byte vừa tới socket.

### 6.6. Mất Wi-Fi và tự phục hồi

Driver phát disconnected → `wifi_event()` → `post(lost_ip, reason)` → main lọc generation → xóa `ip`, `stop_server()`, đặt lỗi tương ứng → `wifi.disconnected()` vào RETRY_WAIT. Đến hạn, `wifi.tick()` tăng generation và trả true; main cập nhật atomic rồi `connect_station()` với candidate nếu còn trial, ngược lại saved. Outage kéo dài 60 giây làm cờ portal bật; phần `portal()` áp dụng AP+STA.

Core không gọi driver. Lọc generation trong core chỉ có hiệu lực với generation do adapter gắn vào event. Callback Wi-Fi lấy generation tại thời điểm callback chạy; native test chưa chứng minh toàn bộ thứ tự sự kiện driver thực tế.

### 6.7. Mất server, backend restart và token bị từ chối

Lỗi socket/disconnected → `ws_event()` enqueue ws_down → main lọc epoch. Lỗi thường: stop client/session/cache → RETRY_WAIT → backoff → tạo socket mới. Backend restart giữ token trong SQLite thì kit có thể xác thực lại bằng token đã lưu.

Handshake 401/403: `rejected=true`, stop client, state/error AUTH_REJECTED, mở portal và đặt cửa sổ 30 giây nếu đang LAN_READY. Vòng main không retry server khi rejected còn true. Quy trình vận hành hiện tại: xóa đăng ký cũ ở web quản lý, mở portal, nhập cấu hình và chọn ghép nối lại. Trial thành công xóa token khi `reset_auth=true`, xóa rejected rồi đăng ký lại.

### 6.8. BOOT và vòng đời portal

Giữ GPIO0 thấp ít nhất 3 giây → main đặt `wifi.portal=true`, gọi `portal(true)` và đặt lại deadline. `portal()` chỉ làm việc khi `enabled != ap_on`; nếu AP đã bật thì không vẽ lại hướng dẫn. Sau GOT_IP, đến deadline 30 giây ở LAN_READY, `wifi.tick()` tắt cờ portal → `portal(false)` đổi sang STA. HTTP server và DNS task vẫn tồn tại; handler HTTP từ chối khi portal đóng, còn DNS task chưa có kiểm tra tương tự.

## 7. Đặc tả hàm trong `main/app.cpp`

Mỗi mục mô tả đầu vào/đầu ra, nơi gọi, xử lý, thay đổi dữ liệu và lỗi. Tên hàm là khóa tra cứu ổn định hơn số dòng khi code thay đổi.

### APP-01 — `now_ms()`

- **Hợp đồng:** không tham số → `uint64_t`, thời gian từ boot theo ms (`esp_timer_get_time()/1000`).
- **Nơi gọi:** tạo event, đặt timeout/retry, xử lý message và vòng main.
- **Tác động/lỗi:** không sửa state; không cung cấp ngày giờ thật và không đồng bộ với clock backend.

### APP-02 — `random_hex(size_t bytes)`

- **Hợp đồng:** số byte cần biểu diễn → chuỗi hex thường dài `2*bytes`.
- **Nơi gọi:** `app_main()` để tạo boot ID, portal token, AP password.
- **Xử lý:** lặp `bytes` lần, lấy 8 bit thấp của `esp_random()`, format hai ký tự hex, nối chuỗi.
- **Tác động/lỗi:** cấp phát `std::string`; code không có nhánh phục hồi khi cấp phát thất bại. Chất lượng entropy runtime không được kiểm chứng bằng tài liệu này.

### APP-03 — `field(cJSON *root, const char *key)`

- **Hợp đồng:** JSON và tên trường → bản sao chuỗi nếu trường có kiểu string; thiếu/sai kiểu trả chuỗi rỗng.
- **Nơi gọi:** provision handler, register, handle_message, process(configure).
- **Giới hạn:** dùng so tên phân biệt hoa/thường; không tự trả lỗi schema, không phân biệt thiếu với chuỗi rỗng. Chuỗi C không bảo toàn phần sau NUL nhúng.

### APP-04 — `json_string(cJSON *root)`

- **Hợp đồng:** nhận quyền sở hữu cây JSON → chuỗi JSON không format; in thất bại trả `"{}"`.
- **Nơi gọi:** send, register_device, update_snapshot và khối scan trong main.
- **Xử lý/tác động:** gọi `cJSON_PrintUnformatted()`, sao vào string, `free()` buffer và `cJSON_Delete(root)`.
- **Điều kiện:** caller không dùng hoặc delete root lần nữa sau lời gọi. Hàm vẫn xóa root nếu serialize thất bại.

### APP-05 — `post(int kind, const char *data="", int reason=0)`

- **Hợp đồng:** loại event/payload/reason → `void`.
- **Nơi gọi:** wifi_event và scan_handler; producer chạy ngoài main task.
- **Xử lý:** zero-init Event, gắn generation Wi-Fi hiện tại, timestamp, sao payload bằng snprintf; enqueue không chờ.
- **Tác động/lỗi:** payload dài bị cắt; queue đầy tăng dropped_events, không thông báo thành công/thất bại cho caller. Không dùng hàm này để gắn epoch WebSocket.

### APP-06 — `set_token(const std::string &value)`

- **Hợp đồng:** token mới hoặc chuỗi rỗng để xóa giá trị hiệu dụng → `void`.
- **Nơi gọi:** register_device và process(got_ip) khi cần reset auth.
- **Xử lý:** mở namespace read/write → set string `token` → commit → close → cập nhật token RAM.
- **Tác động/lỗi:** ghi flash; dùng ESP_ERROR_CHECK nên lỗi NVS không trả về cho UI mà đi vào luồng lỗi nghiêm trọng. Không xóa bản ghi đăng ký trên backend.

### APP-07 — `set_config(const Config &cfg)`

- **Hợp đồng:** Config đã thử có IP → `void`.
- **Nơi gọi:** process(got_ip) khi trial=true.
- **Xử lý:** ghi blob config và commit, đóng handle, cập nhật saved.
- **Tác động/lỗi:** ghi flash; ESP_ERROR_CHECK trên lỗi. Không xác minh backend đã online; điều kiện lưu chỉ là Wi-Fi có IP. Commit độc lập với set_token.

### APP-08 — `load()`

- **Hợp đồng:** không tham số → `void`, nạp saved và token.
- **Nơi gọi:** app_main trước khởi tạo Wi-Fi.
- **Xử lý:** mở NVS read-only; không mở được thì giữ giá trị mặc định. Đọc blob đúng sizeof(Config), sai thì reset saved rỗng; ép byte cuối mỗi mảng về NUL; đọc token qua buffer 65 byte.
- **Giới hạn:** không gọi valid_config để kiểm tra lại nội dung đã lưu; không migrate schema; lỗi đọc token không cung cấp mã lỗi cho người dùng.

### APP-09 — `stop_server()`

- **Hợp đồng:** không tham số → `void`; dừng và bỏ trạng thái phiên server.
- **Nơi gọi:** process(configure/lost_ip/ws_down).
- **Xử lý:** tăng server_generation trước; nếu có client thì stop/destroy và đặt null; xóa session, paired, cache; state WAIT_NETWORK.
- **Giới hạn:** không xóa token/NVS, không xóa rejected, không cập nhật LCD. Giá trị trả về stop/destroy chưa được kiểm tra. Callback của client cũ có epoch cũ và bị main bỏ qua.

### APP-10 — `send(const char *type, cJSON *payload=nullptr)`

- **Hợp đồng:** type và JSON bổ sung → `void`.
- **Nơi gọi:** result, process(ws_connected), vòng heartbeat.
- **Xử lý:** tạo object nếu chưa có; thêm v=1, type, session_id; json_string serialize và giải phóng object; có client thì send_text với thời gian chờ 1000 ms.
- **Giới hạn:** bỏ qua số byte/kết quả gửi; caller không biết gửi lỗi. Nhận quyền sở hữu payload, không dùng lại sau hàm. Client không null cũng chưa bảo đảm socket gửi thành công.

### APP-11 — `result(const std::string &id, const char *status)`

- **Hợp đồng:** request ID và received/display_flushed/failed → `void`.
- **Nơi gọi:** handle_message nhánh display.set.
- **Xử lý:** tạo payload request_id/status → send("command.result").
- **Giới hạn:** không tự cache, không xác minh backend đã nhận; phụ thuộc send.

### APP-12 — `wifi_event(void *, esp_event_base_t base, int32_t id, void *data)`

- **Hợp đồng:** callback SDK → `void`; không chạy trên main task.
- **Đăng ký bởi:** app_main với WIFI_EVENT/ANY_ID và IP_EVENT/STA_GOT_IP.
- **Xử lý:** connected → post(associated); disconnected → post(lost_ip, reason); GOT_IP → format IP rồi post(got_ip).
- **Giới hạn:** không xử lý IP_EVENT_STA_LOST_IP; tên event nội bộ lost_ip ở đây xuất phát từ Wi-Fi disconnected. Không tự vẽ LCD hoặc gọi kết nối backend.

### APP-13 — `station_barrier()` và callback barrier

- **Hợp đồng:** không tham số → `void`; dừng Wi-Fi và đợi default event loop đi qua điểm đồng bộ.
- **Nơi gọi:** process(configure) và khối trial timeout trong main.
- **Xử lý:** esp_wifi_stop → post KIT_BARRIER → đợi semaphore tối đa 5 giây → rút hết events đang chờ. Callback lambda được app_main đăng ký chỉ give semaphore khi KIT_BARRIER tới.
- **Tác động/lỗi:** Wi-Fi tạm dừng, gồm AP; lỗi stop/post dùng ESP_ERROR_CHECK, chờ quá hạn abort. Việc dọn queue hiện không chọn loại/generation nên có thể bỏ cả configure/scan đã nhận. Đây là hành vi hiện tại cần sửa, không phải yêu cầu an toàn đã đạt.

### APP-14 — `connect_station(const Config &config)`

- **Hợp đồng:** Config saved/candidate → `void`, yêu cầu driver bắt đầu kết nối.
- **Nơi gọi:** boot, xử lý configure, retry và fallback.
- **Xử lý:** zero-init wifi_config_t, copy SSID/password, set config STA rồi esp_wifi_connect.
- **Tác động/lỗi:** set_config lỗi dùng ESP_ERROR_CHECK; connect trả lỗi đặt last_error WIFI_CONNECT_ERROR. Hàm không chờ association/IP, không chuyển state machine; caller phải đặt state/generation trước.

### APP-15 — `portal(bool enabled)`

- **Hợp đồng:** mong muốn bật/tắt → `void`.
- **Nơi gọi:** boot, mỗi vòng main và khi giữ BOOT đủ lâu.
- **Xử lý:** không đổi trạng thái thì return. Bật: tạo SSID Kit- cùng 4 ký tự hex cuối device ID, dùng ap_password, WPA2-PSK, tối đa 2 client; set APSTA, set AP config, display_text hướng dẫn. Tắt: set mode STA. Cuối cùng cập nhật ap_on/portal_open.
- **Giới hạn:** không đổi portal_token hoặc mật khẩu mỗi lần mở; chúng đổi khi reboot. Không khởi động/dừng HTTP/DNS tại đây; không giới hạn HTTP theo interface. Không xử lý lỗi display_text; lỗi Wi-Fi dùng ESP_ERROR_CHECK.

### APP-16 — `portal_auth(httpd_req_t *req)`

- **Hợp đồng:** request HTTP hợp lệ → bool.
- **Nơi gọi:** status_handler, scan_handler, provision_handler.
- **Xử lý:** yêu cầu portal_open và header X-Portal-Token đúng portal_token; header đọc vào buffer 80 byte.
- **Giới hạn:** không kiểm tra socket đến từ AP, Host hoặc Origin. Trang HTML tự cung cấp token khi portal_open. Token này khác token backend.

### APP-17 — `respond(httpd_req_t *req, const std::string &body, const char *status="200 OK")`

- **Hợp đồng:** request/body/status → esp_err_t từ httpd_resp_send.
- **Nơi gọi:** ba API handler.
- **Xử lý:** đặt HTTP status, Content-Type application/json và Cache-Control no-store, gửi đúng body.size byte.
- **Giới hạn:** caller chịu trách nhiệm tạo JSON hợp lệ; không tự serialize body hoặc sửa state.

### APP-18 — `status_handler(httpd_req_t *req)`

- **Hợp đồng:** GET status → snapshot JSON hoặc 403 PORTAL_REQUIRED.
- **Được gọi bởi:** HTTP server qua route đã đăng ký.
- **Xử lý:** portal_auth; lock snapshot_mutex; respond(snapshot).
- **Giới hạn:** snapshot là lần main cập nhật gần nhất, không đọc driver trực tiếp. Giữ mutex trong lúc gửi HTTP nên kết nối chậm có thể làm main chờ ở update_snapshot.

### APP-19 — `scan_handler(httpd_req_t *req)`

- **Hợp đồng:** GET scan → 202 scan_requested hoặc 403.
- **Xử lý:** auth → post(scan) → respond 202.
- **Giới hạn:** không scan trong HTTP task, không đợi kết quả, không phát hiện enqueue thất bại; không có ID lần quét.

### APP-20 — `provision_handler(httpd_req_t *req)`

- **Hợp đồng:** POST JSON cấu hình → 202 queued, 400, 403 hoặc 503.
- **Xử lý:** auth → kiểm tra content_len 1–1024 → đọc đủ body theo nhiều recv → parse JSON → field/valid_config → chặn literal escape `\\u0000` trong body → enqueue configure với timestamp.
- **Lỗi:** độ dài sai → INVALID_LENGTH; cấu hình sai → INVALID_CONFIG; queue đầy → BUSY; recv <=0 trả ESP_FAIL thay vì JSON lỗi riêng.
- **Giới hạn:** reset_auth chỉ có tác dụng khi xử lý configure; chưa trả attempt ID duy nhất. Không echo password. Schema chưa strict toàn bộ field/type/trailing content; field thiếu/sai kiểu có thể trở thành chuỗi rỗng trước validator.

### APP-21 — `page_handler(httpd_req_t *req)`

- **Hợp đồng:** GET wildcard → trang HTML hoặc 404 khi portal đóng.
- **Xử lý:** copy portal_html nhúng, tìm __TOKEN__, thay bằng portal_token; trả text/html UTF-8, no-store.
- **Điều kiện:** artifact HTML phải có marker __TOKEN__; code không kiểm tra trường hợp find trả npos. Không yêu cầu token để tải trang; route wildcard cũng nhận các đường GET không khớp route cụ thể.

### APP-22 — `http_start()`

- **Hợp đồng:** không tham số → void; khởi động HTTP server.
- **Nơi gọi:** app_main sau cấu hình Wi-Fi ban đầu.
- **Xử lý:** HTTPD_DEFAULT_CONFIG, stack 6144, wildcard matcher; đăng ký GET status, GET scan, POST provision, GET /*.
- **Lỗi/giới hạn:** lỗi start/register dùng ESP_ERROR_CHECK; handle chỉ giữ trong hàm, không có đường dừng server khi tắt AP. Không cấu hình bind riêng cho AP.

### APP-23 — `ws_event(void *context, esp_event_base_t, int32_t id, void *value)` và lambda `enqueue`

- **Hợp đồng:** callback WebSocket và context epoch → void.
- **Đăng ký bởi:** start_server, trên WebSocket task.
- **Xử lý:** context được đổi về epoch; lambda tạo Event gắn epoch/reason/time, copy payload và enqueue không chờ. CONNECTED → ws_connected. DATA opcode text/continuation → FrameAssembler.feed; invalid → ws_down; complete → ws_data. DISCONNECTED/ERROR → ws_down với HTTP handshake status nếu có.
- **Giới hạn:** opcode khác bị bỏ qua, không phải lúc nào cũng đóng socket. FrameAssembler là static; logic ghép chunk khác với ghép các WebSocket frame fragment theo FIN. Queue đầy tăng dropped_events; trạng thái frame không được main truy cập trực tiếp.

### APP-24 — `register_device()`

- **Hợp đồng:** không tham số → true nếu lấy được token dài 64 ký tự và lưu NVS; còn lại false.
- **Nơi gọi:** start_server khi token rỗng.
- **Xử lý:** tạo JSON device_id; khởi tạo HTTP client đến saved.server + /api/v1/register, timeout 5 giây; POST body, fetch headers, đọc tối đa 1023 byte response; HTTP 200 và token đúng độ dài → set_token. Dọn HTTP client trước return.
- **Giới hạn:** không xác minh token là hex; không dùng code trả về để hiển thị; không phân biệt các lỗi HTTP trong last_error; ID trùng/lost response có thể cần quản trị xóa đăng ký cũ. Lưu token lỗi NVS đi vào ESP_ERROR_CHECK.

### APP-25 — `start_server()`

- **Hợp đồng:** không tham số → void; bắt đầu một lần kết nối.
- **Nơi gọi:** vòng main khi LAN_READY, chưa rejected, chưa có client, đến hạn retry.
- **Xử lý:** đăng ký nếu token rỗng; đổi http:// sang ws://; thêm device_id query và Bearer header; cấu hình disable_auto_reconnect, timeout 3 giây, stack 6144, buffer 1024; tạo client; tăng epoch, đăng ký callback, start; đặt CONNECTING/server_seen.
- **Lỗi:** đăng ký thất bại → REGISTER_FAILED; init client thất bại → WS_INIT_FAILED. Kết quả register_events/start chưa được kiểm tra. Không chuyển ONLINE tại đây; không nên gọi lặp khi client còn tồn tại.

### APP-26 — `handle_message(const Event &e)`

- **Hợp đồng:** ws_data đã qua lọc epoch ở process → void.
- **Xử lý chung:** parse e.data; parse lỗi đặt INVALID_SERVER_JSON. Yêu cầu v là number với valueint=1, session không rỗng và dài <=64; sai thì bỏ message.
- **Welcome:** session đang rỗng hoặc trùng incoming mới được nhận; cập nhật session/paired/state, reset server_failures, server_seen và heartbeat_at; hiển thị code hoặc trực tuyến.
- **Message đúng session khác welcome:** cập nhật server_seen. Với display.set và paired=true: validate ID; tra cache; nếu chưa có thì validate text/ttl/thời gian chờ; gửi failed hoặc received → display_text → cache.put → result cuối.
- **Giới hạn:** ID sai bị bỏ không ACK; type lạ đúng session vẫn cập nhật server_seen rồi bỏ; message sai version/session không chủ động đóng socket. Firmware kiểm tra schema ít nghiêm hơn hợp đồng mô tả. Không kiểm tra lại TTL sau send(received) hoặc trong thời gian flush; không bảo đảm deadline tuyệt đối đầu-cuối.

### APP-27 — `update_snapshot()`

- **Hợp đồng:** trạng thái hiện tại trong main → chuỗi snapshot toàn cục.
- **Nơi gọi:** cuối mỗi vòng main.
- **Xử lý:** tạo JSON wifi/server/ip/error/attempt_id/dropped_events; thêm thông số heap/PSRAM/stack và networks; serialize; lock mutex để thay snapshot.
- **Giới hạn:** stack_free là high-water mark của main task, không phải tất cả task; heap là số đo thời điểm API, không bảo đảm đạt ngân sách. Không có password/token/code; chưa có thời điểm kiểm tra Internet hay lịch sử attempt. Sai serialize có thể thành {} qua json_string.

### APP-28 — `process(const Event &e)`

- **Hợp đồng:** một Event → void; dispatcher chạy trên main task.
- **Lọc trước xử lý:** associated/lost_ip sai wifi_generation bị bỏ; ws_data/ws_down/ws_connected sai server_generation bị bỏ. got_ip do WifiMachine.got_ip tự kiểm tra generation.
- **associated:** wifi.associated.
- **got_ip:** nếu core chấp nhận thì cập nhật ip; nếu trial thì reset token khi cần, lưu candidate, bỏ trial/rejected; xóa lỗi, cho server retry ngay và đặt CONNECTING.
- **lost_ip:** xóa ip; stop_server; ánh xạ reason sang WIFI_AUTH_FAILED/AP_NOT_FOUND/WIFI_DISCONNECTED; gọi wifi.disconnected có jitter.
- **configure:** parse body/cờ reset_auth; stop_server; station_barrier; tạo candidate; start trial và generation mới, buộc portal=true; start Wi-Fi, connect candidate; xóa lỗi.
- **scan:** chỉ đặt scan_pending.
- **ws_data:** handle_message.
- **ws_connected:** tạo hello gồm boot_id, firmware từ esp_app_get_description()->version, ip; send bổ sung v/type/session.
- **ws_down:** 401/403 → rejected, AUTH_REJECTED, mở portal; lỗi thường → stop_server, RETRY_WAIT, lỗi SERVER_DISCONNECTED, lập lịch backoff.
- **Giới hạn:** enum thứ tự được dùng trong điều kiện `e.kind >= ws_data`; thêm kind mới cần rà lại điều kiện này. Không có nhánh default báo lỗi event lạ.

### APP-29 — `app_main()`

- **Hợp đồng:** entry point do ESP-IDF gọi, liên kết C → không trả về trong hoạt động bình thường.
- **Trình tự:** khởi tạo ở mục 6.1; vòng lặp chịu trách nhiệm event, timer, nút, scan, server và snapshot.
- **Tác động:** tạo tài nguyên sống suốt ứng dụng; không có đường teardown tổng thể; queue/PSRAM cấp phát lỗi abort, các bước nền tảng dùng ESP_ERROR_CHECK.
- **Giới hạn:** main vừa điều phối vừa làm tác vụ đồng bộ; không bảo đảm xử lý mọi event ngay khi nhận. Không tự flash, backup, erase hoặc mở cổng UART từ đoạn mã này.

## 8. Đặc tả hàm trong `main/display.cpp`

### LCD-01 — `transfer_callback(...)`

- **Đăng ký:** display_init gán io.on_color_trans_done.
- **Đầu vào/ra:** tham số callback driver không dùng; trả bool có task ưu tiên cao hơn được đánh thức hay không.
- **Xử lý:** xSemaphoreGiveFromISR(transfer_done, &wake), return wake==pdTRUE.
- **Tác động:** giải phóng bước flush đang đợi. Không cập nhật text, JSON hoặc trạng thái lệnh; semaphore phải được tạo trước khi truyền.

### LCD-02 — `flush(lv_display_t *display, const lv_area_t *area, uint8_t *pixels)`

- **Đăng ký:** display_init gán lv_display_set_flush_cb; LVGL gọi trong lv_refr_now.
- **Đầu vào/ra:** vùng vẽ tọa độ bao gồm x2/y2 và buffer pixel → void.
- **Xử lý:** swap byte RGB565 tại chỗ; gọi draw_bitmap với x2+1/y2+1 theo quy ước vùng driver. Gửi lỗi → flush_ok=false. Gửi được → đợi semaphore tối đa 2 giây; sau hoàn tất gọi lv_display_flush_ready.
- **Lỗi:** chờ DMA quá hạn abort để không tái dùng buffer có thể còn thuộc DMA. Đường này không trở về với bool false để gửi failed; chương trình đi vào luồng panic/abort.

### LCD-03 — `ticks()`

- **Đăng ký:** lv_tick_set_cb trong display_init.
- **Hợp đồng:** không tham số → uint32_t ms từ esp_timer.
- **Giới hạn:** kiểu thời gian của LVGL là 32 bit ở đây; khác now_ms uint64_t trong app. Không dùng làm timestamp UTC.

### LCD-04 — `display_init()`

- **Nơi gọi/hợp đồng:** app_main gọi một lần → true nếu khởi tạo và lần vẽ đầu trả thành công; false với các lỗi được xử lý bằng return.
- **Điều kiện build:** font kit_font_vi là bitmap nén; CONFIG_LV_USE_FONT_COMPRESSED phải bật. Compile guard chặn cấu hình thiếu decoder trước khi nạp bo.
- **Trình tự:** tạo binary semaphore → init SPI3 DMA → panel IO SPI có callback → tạo ST7789 → reset/init/gap/swap/mirror/invert/on → bật backlight → lv_init/tick/display RGB565 → cấp buffer DMA/internal 20 dòng → set buffers/flush callback → tạo screen/label/font → display_text thông báo khởi động.
- **Tài nguyên:** buffer `width*20*2` byte; width=240 cần 9600 byte. Font kit_font_vi, label giữa màn hình, width=panel width−24, nền #102627, chữ #c2ebcf.
- **Lỗi:** semaphore/SPI IO/panel/buffer có thể trả false; nhiều thao tác panel dùng ESP_ERROR_CHECK; không giải phóng tài nguyên đã cấp nếu bước sau lỗi. Chưa kiểm tra riêng mọi allocation LVGL.

### LCD-05 — `display_text(const char *text)`

- **Nơi gọi:** display_init, portal, handle_message(welcome/display.set), tất cả từ main task theo thiết kế hiện tại.
- **Hợp đồng:** text là chuỗi C hợp lệ → bool; label chưa có trả false.
- **Xử lý:** reset flush_ok=true; lv_label_set_text; lv_refr_now để cập nhật ngay; return flush_ok.
- **Giới hạn:** không tự valid_text; welcome/hướng dẫn portal có thể dài khác giới hạn display.set. Không có mutex cho gọi từ task khác; không chuyển việc sang task LCD riêng. True không chứng minh panel vật lý đúng hoặc mọi glyph có trong font.

## 9. Đặc tả hàm trong `main/dns.cpp`

### DNS-01 — `dns_start()`

- **Nơi gọi/hợp đồng:** app_main → void; tạo task portal_dns với stack 3072, priority 3.
- **Gọi tiếp:** xTaskCreate với dns_task, không giữ task handle.
- **Giới hạn:** không kiểm tra kết quả tạo task, không có đường dừng theo portal_open.

### DNS-02 — `dns_task(void *)`

- **Hợp đồng:** entry task, tham số bỏ qua → vòng nhận UDP vô hạn.
- **Trình tự:** socket UDP IPv4 → bind INADDR_ANY port 53 → recv tối đa 496 byte trong buffer 512 → kiểm tra query, đúng một question → duyệt nhãn DNS có giới hạn → chỉ nhận A/IN → chỉnh header response và thêm answer 16 byte trỏ 192.168.4.1 → sendto về peer.
- **Lỗi:** socket lỗi tự xóa task; bind lỗi close socket rồi xóa task; query không hỗ trợ/sai format bị bỏ qua; không có response lỗi DNS riêng. Return value sendto chưa được kiểm tra.
- **Giới hạn:** không phân giải Internet, không hỗ trợ AAAA/mọi kiểu query, không bảo đảm OS tự bật captive portal. Vì bind mọi interface và không kiểm tra trạng thái AP, task còn trả địa chỉ portal trên STA nếu gói UDP tới được sau khi AP đóng.

## 10. Đặc tả core có thể kiểm thử trên host

### CORE-01 — `valid_server_url(const std::string &url)` — `config.hpp`

- **Nơi gọi:** valid_config; native test.
- **Hợp đồng:** chuỗi → bool, không sửa dữ liệu và không thực hiện kết nối.
- **Thuật toán:** sscanf theo http://a.b.c.d:port, yêu cầu parse đủ 5 số và dùng hết chuỗi; octet đầu >0, <224, khác 127; các octet còn lại <256; port 1–65535.
- **Giới hạn:** không kiểm tra máy đích tồn tại/có backend; không bắt buộc dải IPv4 private; parser số không phải bộ chuẩn hóa URL đầy đủ. HTTPS, hostname, localhost, path/query/credentials không phải định dạng hợp đồng của bản này.

### CORE-02 — `valid_config(ssid, password, server)` — `config.hpp`

- **Nơi gọi:** provision_handler; native test.
- **Hợp đồng:** ba string → bool.
- **Điều kiện:** SSID không rỗng, <=32 byte, không NUL; password không NUL, rỗng hoặc dài 8–63 byte; server qua valid_server_url.
- **Giới hạn:** không biết AP thật dùng bảo mật nào; mật khẩu đủ dài chưa chứng minh đúng. Không hỗ trợ password 64 hex trong validator; không có username/chứng chỉ Enterprise. Byte count khác số ký tự nhìn thấy với tiếng Việt.

### CORE-03 — `WifiMachine::start(uint64_t now, bool has_config)` — `state.hpp`

- **Nơi gọi:** boot, process(configure), fallback.
- **Hợp đồng:** thời điểm và có cấu hình → void.
- **Tác động:** generation++; failures=0; outage_started=now; portal=!has_config; state connecting hoặc provisioning; deadline=now+60000.
- **Giới hạn:** không reset adapter/driver; không tự mở AP/kết nối Wi-Fi. Caller có thể chủ động đặt portal=true sau start.

### CORE-04 — `WifiMachine::associated(uint32_t attempt)`

- **Nơi gọi:** process(associated).
- **Hợp đồng:** generation event → void.
- **Tác động:** chỉ khi attempt==generation và state connecting thì sang wait_ip; trường hợp khác giữ nguyên. Không đặt lại deadline nên association không được thêm 60 giây mới.

### CORE-05 — `WifiMachine::got_ip(uint32_t attempt, uint64_t now)`

- **Nơi gọi:** process(got_ip).
- **Hợp đồng:** generation/thời điểm → bool chấp nhận hay bỏ qua.
- **Tác động:** đúng generation và state connecting/wait_ip → lan_ready, failures=0, deadline=now+30000, return true. Còn lại return false.
- **Giới hạn:** không tự lưu IP/config hoặc tắt AP ngay. GOT_IP khi đã lan_ready không được xử lý như cập nhật địa chỉ trong class này.

### CORE-06 — `WifiMachine::disconnected(uint64_t now, unsigned jitter=0)`

- **Nơi gọi:** process(lost_ip) và tick khi connect/wait_ip hết hạn.
- **Hợp đồng:** thời gian/jitter → void.
- **Xử lý:** provisioning/retry_wait thì bỏ; từ lan_ready thì bắt đầu outage mới; tính min(30000,1000<<min(failures++,5)); sang retry_wait; deadline=now+delay+jitter%251.
- **Giới hạn:** không esp_wifi_disconnect; jitter mặc định 0 trong core timeout, adapter thêm ngẫu nhiên cho disconnect event.

### CORE-07 — `WifiMachine::tick(uint64_t now)`

- **Nơi gọi:** mỗi vòng main sau xử lý trial timeout.
- **Hợp đồng:** thời gian → bool cần phát lệnh connect mới.
- **Nhánh:** lan_ready đến deadline → portal=false, false; outage>=60 giây → portal=true; retry_wait đến hạn → generation++, connecting, deadline+60 giây, true; connecting/wait_ip hết hạn → disconnected(now), false.
- **Giới hạn:** true không có nghĩa đã kết nối; main mới là nơi gọi driver. Khi tick chuyển sang retry_wait, main phát esp_wifi_disconnect.

### CORE-08 — `WifiMachine::name() const`

- **Nơi gọi:** update_snapshot.
- **Hợp đồng:** không tham số → con trỏ chuỗi literal trạng thái; không cấp phát, không đổi state.
- **Ánh xạ:** connecting→STA_CONNECTING, wait_ip→WAIT_IP, lan_ready→LAN_READY, retry_wait→RETRY_WAIT, còn lại→PROVISIONING.

### CORE-09 — `valid_text(const std::string &s)`

- **Nơi gọi:** handle_message(display.set); native test.
- **Hợp đồng:** string UTF-8 → bool.
- **Thuật toán:** chặn rỗng, >128 byte, NUL; giải mã từng code point dài 1–4 byte; kiểm tra byte continuation, dạng quá dài, surrogate, vượt U+10FFFF; yêu cầu có ít nhất một byte đầu code point >32.
- **Giới hạn:** “có nội dung” dùng kiểm tra byte, không phải trim Unicode. Ví dụ khoảng trắng Unicode có thể qua firmware trong khi backend dùng trim sẽ từ chối. Không chuẩn hóa Unicode, không lọc mọi ký tự điều khiển, không kiểm tra font có glyph.

### CORE-10 — `CommandCache::find(const std::string &id) const`

- **Nơi gọi:** handle_message trước thực hiện lệnh mới.
- **Hợp đồng:** ID → con trỏ const Entry nếu entry ID không rỗng và trùng; không có trả nullptr.
- **Thuật toán:** duyệt tuyến tính 64 entry.
- **Điều kiện:** con trỏ trỏ vào storage của cache; không giữ qua put/clear có thể thay nội dung. Không tra backend hoặc NVS.

### CORE-11 — `CommandCache::put(std::string id, std::string text, std::string result)`

- **Nơi gọi:** handle_message sau display_text; native test.
- **Hợp đồng:** ID/text/result → void.
- **Thuật toán:** ID đã có thì cập nhật text/result tại entry đó; ID mới ghi entries[next++%64].
- **Giới hạn:** cache không tự validate ID/text hoặc phát hiện conflict; caller làm việc đó. Sau đủ 64 ID mới, entry cũ có thể bị thay; không bảo đảm chống trùng xuyên reconnect/reboot.

### CORE-12 — `CommandCache::clear()`

- **Nơi gọi:** stop_server; native test.
- **Hợp đồng:** không tham số → void, đặt mọi entry rỗng và next=0.
- **Ý nghĩa:** bỏ toàn bộ cache cho phiên cũ; không xóa lịch sử backend.

### CORE-13 — `FrameAssembler::feed(const char *data, size_t length, size_t offset, size_t total)` — `frame.hpp`

- **Nơi gọi:** ws_event DATA; native test.
- **Hợp đồng:** chunk và vị trí trong payload → incomplete/complete/invalid.
- **Thuật toán:** offset 0 bắt đầu lại buffer và expected=total; chặn data null, total 0 hoặc >1024, total không khớp, offset không nối đúng buffer, length vượt phần còn lại; sai thì clear/reset expected và invalid. Đúng thì append; đạt total trả complete, chưa đủ trả incomplete.
- **Giới hạn:** không parse JSON/UTF-8, không kiểm tra opcode/FIN/session; offset 0 mới có thể thay buffer chưa xong. Việc ghép chunk do thư viện chia buffer không đồng nghĩa đã hỗ trợ trọn vẹn WebSocket fragmentation ở cấp giao thức.

### CORE-14 — `FrameAssembler::value() const`

- **Nơi gọi:** ws_event sau feed complete; native test.
- **Hợp đồng:** không tham số → const reference tới buffer string.
- **Điều kiện:** chỉ dùng sau complete; reference nội bộ thay đổi khi feed tiếp theo. ws_event copy vào Event nên không giữ reference qua các task.

## 11. Đặc tả JavaScript portal, font và native test

### WEB-01 — `$(id)`

Hàm mũi tên gọi document.getElementById, trả element/null. Các handler/api UI dùng để lấy form, input, select, status; giả định HTML có đủ ID. Không có dữ liệu gửi mạng ở hàm này.

### WEB-02 — `api(path, body)`

- **Nơi gọi:** handler scan, submit, poll.
- **Hợp đồng:** đoạn path dưới /api/v1/ và body tùy chọn → Promise JSON hoặc reject Error.
- **Xử lý:** body truthy chọn POST, còn lại GET; thêm Content-Type và X-Portal-Token; stringify body; fetch cùng origin; đọc r.json; HTTP không ok thì throw Error(data.error).
- **Giới hạn:** không có AbortController/timeout riêng; lỗi mạng hoặc JSON parse cũng reject. Không tự retry hoặc xóa password.

### WEB-03 — `scan.onclick` callback

Người dùng bấm nút → await api(wifi/scan) → status “Đã yêu cầu quét…”; catch hiện e.message. Danh sách AP không có trong response này; poll cập nhật sau. Không disable nút trong lúc chờ.

### WEB-04 — `networks.onchange` callback

Khi đổi lựa chọn, copy value SSID vào input ssid. Không đổi mật khẩu/server, không gọi mạng; SSID ẩn vẫn nhập tay.

### WEB-05 — `form.onsubmit` callback

- **Hợp đồng:** submit event → tác vụ async cập nhật status.
- **Xử lý:** preventDefault → lấy ssid/password/server/reset_auth → api(provision) → thành công HTTP thì xóa input password và hiện attempt_id; catch hiện lỗi.
- **Giới hạn:** xóa ô password không xóa các bản sao đã có trong RAM firmware/trình duyệt; 202 chưa phải Wi-Fi thành công. Form chưa tự khóa chống submit liên tiếp.

### WEB-06 — `poll()` và lịch gọi

- **Hợp đồng:** không tham số → Promise hoàn tất cập nhật UI.
- **Xử lý:** api(status), đưa JSON toàn bộ vào pre bằng textContent; lưu selected, replaceChildren các Option từ networks rồi khôi phục selected. Catch hiện thông báo không đọc được kit và gợi ý trở về Wi-Fi router.
- **Gọi:** một lần ngay khi tải script; setInterval(poll,2000) sau đó.
- **Giới hạn:** nếu một fetch kéo dài hơn interval có thể có nhiều poll đang chờ; không giữ lịch sử/trạng thái attempt riêng; UI chỉ hiển thị SSID/RSSI, chưa diễn giải auth; không chèn SSID qua innerHTML.

### FONT-01 — `kit_font_vi.c`

File dữ liệu font LVGL được sinh từ công cụ của dự án; `LV_FONT_DECLARE(kit_font_vi)` và style text font dùng đối tượng font này. Các callback tra glyph là hàm của LVGL, không phải state machine do dự án viết. Muốn đổi font dùng script `scripts/kit-font.mjs`, giữ giấy phép. Không thêm dữ liệu sinh trắc học hoặc ảnh mặt vào font/asset.

### TEST-01 — `int main()` trong `test/state_test.cpp`

Entry point của executable native trên host, không phải app_main của ESP32. Hàm chạy tuần tự assert và in FW01–FW09; kết thúc bình thường trả 0 theo quy tắc C++. Assert thất bại làm test dừng. Không tạo Wi-Fi driver, HTTP server, LCD, NVS hay WebSocket task; không nạp firmware. Nội dung test ánh xạ ở mục 15.

## 12. Hợp đồng giao tiếp và mã lỗi

### 12.1. API do ESP32 phục vụ

| Method/path | Điều kiện | Thành công | Lỗi chính |
| --- | --- | --- | --- |
| GET `/*` | Portal mở; route cụ thể được đăng ký trước | HTML nhúng token | Portal đóng:404 |
| GET `/api/v1/status` | Portal mở + X-Portal-Token | JSON snapshot | 403 PORTAL_REQUIRED |
| GET `/api/v1/wifi/scan` | Như trên | 202 scan_requested | 403; queue đầy hiện vẫn có thể 202 |
| POST `/api/v1/provision` | Như trên, body 1–1024 byte | 202 attempt_id=queued | 400 INVALID_LENGTH/INVALID_CONFIG;503 BUSY;403 |

Body provision: ssid string, password string (rỗng cho mạng mở), server HTTP IPv4 có port; reset_auth tùy chọn, chỉ true boolean mới kích hoạt. Các giới hạn chuỗi là byte trong firmware, không phải maxlength ký tự của HTML.

Snapshot có wifi, server, ip, error, attempt_id (generation số), dropped_events, largest_internal, free_psram, stack_free, free_internal, min_internal, networks. Mỗi mạng có ssid/rssi/auth (auth là enum số từ SDK). Các số heap tính bằng byte từ API; stack_free tính bằng byte theo port Xtensa dùng StackType_t uint8_t của SDK cục bộ, là lượng stack trống tối thiểu từng ghi nhận của main task; không phải lượng trống tức thời hay stack của mọi task.

### 12.2. API kit gọi ở backend

| Kênh | Nội dung |
| --- | --- |
| POST `/api/v1/register` | Request device_id; firmware chỉ dùng token từ response HTTP 200 |
| WS `/api/v1/device-channel?device_id=...` | Header Authorization Bearer token; token không đặt trong query |
| hello | v1, type, session_id ban đầu rỗng, boot_id, firmware, ip |
| welcome | session_id do backend cấp; paired; code khi pending |
| heartbeat | Firmware gửi v/type/session; backend trả heartbeat tương ứng |
| display.set | v/type/session, request_id, text, ttl_ms |
| command.result | v/type/session, request_id, status |

Ví dụ display.set dùng định danh minh họa, không chứa token:

```json
{"v":1,"type":"display.set","session_id":"session-example","request_id":"demo-001","text":"Xin chào Việt Nam","ttl_ms":5000}
```

Hai kết quả khi lệnh mới hợp lệ:

```json
{"v":1,"type":"command.result","session_id":"session-example","request_id":"demo-001","status":"received"}
{"v":1,"type":"command.result","session_id":"session-example","request_id":"demo-001","status":"display_flushed"}
```

Giá trị session-example chỉ minh họa schema. Session thực tế do backend sinh. Không dùng payload minh họa như bằng chứng đã chạy trên bo.

### 12.3. Lỗi và biểu hiện

| Mã/điều kiện | Nơi phát | Ý nghĩa và hướng điều tra |
| --- | --- | --- |
| WIFI_CONNECT_ERROR | connect_station | esp_wifi_connect trả lỗi ngay; xem trạng thái driver/scan/kết nối |
| WIFI_AUTH_FAILED | process(lost_ip) | Reason AUTH_FAIL hoặc HANDSHAKE_TIMEOUT; không khẳng định mọi lỗi mật khẩu đều ánh xạ đúng mã này |
| AP_NOT_FOUND | process(lost_ip) | Reason NO_AP_FOUND; kiểm tra SSID/băng tần/phạm vi |
| WIFI_DISCONNECTED | process(lost_ip) | Các reason khác; reason số chưa xuất trong snapshot |
| CONFIG_TIMEOUT | Main trial fallback | Cấu hình mới chưa có IP sau 60 giây; thử quay lại saved |
| WIFI_CONNECT_TIMEOUT | Main sau wifi.tick | Một lần connecting/wait_ip hết deadline; disconnect rồi retry |
| REGISTER_FAILED | start_server | Đăng ký không nhận/lưu token hợp lệ; chưa phân biệt lỗi HTTP cụ thể |
| WS_INIT_FAILED | start_server | Không tạo được client |
| SERVER_DISCONNECTED | process(ws_down) | Socket lỗi hoặc watchdog server; retry |
| AUTH_REJECTED | process(ws_down) | Handshake 401/403; dừng retry auth, cần phục hồi ghép nối |
| INVALID_SERVER_JSON | handle_message | Không parse được message JSON |
| `failed` | command.result | Lệnh sai text/TTL/hết hạn/conflict cache hoặc display_text false; chưa có reason chi tiết |
| ESP_ERROR_CHECK/abort | NVS, Wi-Fi, init, barrier, DMA | Luồng lỗi nghiêm trọng; không tương đương một phản hồi failed an toàn tới backend |

`last_error` là một chuỗi hiện tại, không phải lịch sử lỗi. Một số đường xóa lỗi sau connect_station nên lỗi trả ngay có thể không còn hiện ở snapshot. Khi chẩn đoán phải xét cả state, dropped_events và log đã lọc bí mật.

## 13. Chênh lệch giữa kế hoạch và implementation

| Hạng mục | Kế hoạch/ý định | Hiện trạng cần hiểu khi bàn giao |
| --- | --- | --- |
| Cấu hình ban đầu | UART bridge trong kế hoạch Wi-Fi đầu | Kế hoạch server riêng thay bằng hotspot/portal; code đi theo quyết định mới |
| Kênh lệnh | HTTP echo/display và HMAC ở kế hoạch đầu | WebSocket Bearer token qua backend, HTTP/WS chưa mã hóa |
| Task LCD | Queue/task riêng trong kế hoạch server | Main task sở hữu LCD; mạng enqueue vào queue chung |
| Web quản lý cập nhật | Kênh UI riêng dự kiến | Polling 1,5 giây ở web quản lý; portal polling 2 giây |
| Ghép nối | Token riêng sau chấp thuận | Token pending giữ nguyên, nâng quyền tại server |
| Wi-Fi thử RAM/lưu khi có IP | Yêu cầu giữ cấu hình tốt | Có candidate/saved; rollback sau timeout; mất điện giữa các commit chưa giải quyết đầy đủ |
| Trạng thái LCD | Hiển thị tiến độ/lỗi mạng | Hiện boot/AP/welcome/text; chưa vẽ lại đầy đủ khi offline hoặc lỗi |
| Deadline lệnh | Không thực thi muộn | Kiểm tra TTL từ lúc enqueue đủ message, trước send/vẽ; không phải deadline tuyệt đối đầu-cuối |
| Frame/schema | Giao thức version/session và kiểm tra rõ | Core có giới hạn chunk; validation firmware còn nhẹ hơn mô tả hợp đồng |
| Kiểm tra Internet | DNS/HTTPS riêng trong kế hoạch đầu | Chưa có chức năng; LAN_READY không khẳng định Internet |
| Nghiệm thu | Backup, LCD thật,100 gói và đo heap | Có báo cáo build/host/simulator; chưa có nghiệm thu bo |

### 13.1. Vấn đề cần theo dõi từ rà soát source

Các mục dưới giữ phân tích điều kiện lỗi từ review. GAP-01 đã được kiểm chứng truy cập qua STA khi AP mở trong phiên phần cứng; các GAP còn lại chưa có phép tái hiện riêng trên thiết bị.

| Mã | Điều kiện và tác động | Hướng xử lý đề xuất |
| --- | --- | --- |
| GAP-01 | Portal mở; máy cùng LAN lấy HTML/token qua IP STA rồi POST đổi Wi-Fi/server mà không vào hotspot | Giới hạn giao diện AP hoặc xác thực cấu hình độc lập; kiểm thử truy cập từ AP và STA |
| GAP-02 | Hai configure/scan được enqueue; station_barrier của lần đầu rút cả event sau dù HTTP đã 202 | Chỉ lọc event cũ cần loại; giữ request người dùng; thêm attempt ID/cancel state rõ |
| GAP-03 | Đổi server: set_token rỗng đã commit, mất điện trước commit config | Bản ghi cấu hình/auth nhất quán hoặc cơ chế phục hồi giao dịch; thử ngắt nguồn có kiểm soát |
| GAP-04 | Sau welcome ONLINE, Wi-Fi/server mất; nhánh lỗi chưa vẽ LCD | Cập nhật màn hình theo chuyển trạng thái; tránh để trạng thái trực tuyến cũ |

Chưa sửa code trong phiên đặc tả. Ngoài bốn mục trên, các giới hạn ghi tại từng hàm vẫn cần được xem khi mở rộng sản phẩm; đặc biệt queue đầy, thao tác đồng bộ, frame fragmentation và sự kiện driver cũ.

## 14. Quy trình vận hành và bảo trì cho người nhận

### 14.1. Kiểm tra trên máy tính

Từ gốc repository:

```sh
bash scripts/kit-console.sh test-core
bash scripts/kit-console.sh build
python3 scripts/verify-kit-console.py
```

Test-core compile C++17 với warnings-as-errors và UBSan; build dùng SDK/toolchain ở `.local/face-smoke-session/`; output ở `.local/kit-console/`. Các lệnh trên không có bước flash. Việc verify app vừa slot và checksum hợp lệ chỉ xác minh artifact, chưa xác minh bo thật.

Backend/web có README riêng tại `tools/kit-console/README.md`. Phân tích hàm chi tiết backend/web quản lý không nằm trong phạm vi bản firmware này; nếu bàn giao toàn bộ sản phẩm phải có đặc tả riêng cho chúng và liên kết API tại mục 12.

### 14.2. Điều kiện trước khi nạp

Phải có hai dump toàn flash khi app không chạy, so byte/hash, bản sao độc lập, phân tích partition/security, xác minh panel/cổng UART và vùng sẽ ghi. Layout tham khảo có NVS 0x9000/0x4000, otadata 0xd000/0x2000, phy_init 0xf000/0x1000, ota_0 0x20000/0x3f0000, ota_1 0x410000/0x3f0000, assets 0x800000/0x800000. Không dùng bảng này như lệnh cho phép ghi lên bo chưa đối chiếu dump.

App `.bin` không phải dump toàn flash; không tự ghi offset 0, không full erase theo thói quen. Hai OTA slot không có nghĩa code đã triển khai cập nhật OTA. Mọi backup có thể chứa bí mật phải giữ ngoài Git.

### 14.3. Kịch bản sử dụng mong đợi trên bo sau khi đủ điều kiện nạp

1. Khởi động, đọc AP/mật khẩu/URL trên LCD; kết nối hotspot kit.
2. Mở 192.168.4.1 nếu hệ điều hành không tự hiện portal; quét hoặc nhập SSID router.
3. Nhập mật khẩu Wi-Fi và HTTP IPv4 LAN/port backend laptop; gửi cấu hình và theo dõi status.
4. Khi kit có IP, laptop trở về router để mở web quản lý localhost. Đường router phải cho kit và laptop giao tiếp được.
5. Dùng mã welcome đang hiện trên LCD để ghép nối; không lấy mã từ log/response register cũ.
6. Gửi chuỗi demo có request ID/nội dung mới; đối chiếu received/flushed và quan sát panel thật.
7. Khi đổi địa chỉ backend hoặc cần ghép nối lại, mở portal bằng BOOT; thực hiện quy trình reset auth đã mô tả.

Đây là hướng dẫn thực hiện khi có phần cứng, không ghi nhận rằng các bước đã chạy thành công.

### 14.4. Khi sửa chức năng

| Muốn sửa | Đọc trước | Phần dễ ảnh hưởng |
| --- | --- | --- |
| Wi-Fi retry/timeout | WifiMachine và vòng main | Generation, trial tổng 60 giây, mở/đóng portal |
| Cấu hình mới/lưu NVS | provision_handler, process(configure/got_ip), set_config/set_token | Rollback, power loss, bí mật, schema blob |
| Thêm message | Hợp đồng, ws_event, handle_message, send | Tối đa 1024 byte, session/paired, phân loại lỗi |
| Đổi font/panel | display.cpp, Kconfig, board.hpp, script font | Pinout, DMA buffer, glyph, màu/hướng, giấy phép |
| Tách LCD task | Tất cả caller display_text, flush, result/cache | Quyền sở hữu LVGL, deadline, gửi ACK sau flush thật |
| Đổi Event enum | post/ws_event/process | Điều kiện so thứ tự e.kind>=ws_data, queue capacity |
| Đổi portal | portal.html, handlers/auth, DNS | Token, byte-length, polling, AP/STA và error handling |

## 15. Ma trận truy vết chức năng và kiểm chứng

### 15.1. Chức năng → hàm → bằng chứng

| Chức năng | Hàm chính | Bằng chứng hiện có / phần còn thiếu |
| --- | --- | --- |
| Boot không config | app_main, load, start, portal | FW01 kiểm core; phiên phần cứng đã boot/AP/DHCP/LCD, có sửa decoder font |
| Association và có IP | wifi_event, process, associated, got_ip | FW02 và UART/GOT_IP thực tế trong báo cáo phần cứng |
| Retry và event cũ | tick, disconnected, process | FW03–05 kiểm core; chưa thứ tự callback driver/barrier thật |
| Validation cấu hình | provision_handler, valid_config/server_url | FW09 kiểm validator; chưa HTTP portal trên ESP |
| Thử RAM/lưu/rollback | process, set_config, set_token, vòng main | Đã thử reboot dùng cấu hình lưu và rollback mạng không tồn tại; chưa power loss/NVS transaction |
| Quét Wi-Fi | scan_handler, process, scan block | Scan thật trả 11 AP; xem báo cáo phần cứng |
| Ghép nối/token | register_device, start_server, handle_message | BE01/02/09/11; kit thật đã ghép nối và tự nối lại sau reboot/server restart; chưa thử mọi lỗi auth trên bo |
| Text UTF-8 | valid_text, handle_message | FW06/BE04/13 và người dùng xác nhận chuỗi tiếng Việt trên panel thật; chưa mọi glyph |
| Cache chống trùng | CommandCache, handle_message | FW07 kiểm cache; BE05 kiểm backend; chưa mất ACK thật |
| Ghép chunk | FrameAssembler, ws_event | FW08 kiểm chunk; chưa WS protocol fragmentation trên bo |
| TTL/ACK | handle_message, result, display_text/flush | BE06/10/14 và 100/100 ACK từ kit thật; chưa deadline tuyệt đối/expiry cưỡng bức trên bo |
| Mất/restart server | ws_event, process, stop/start_server | BE07/08/15; đã thử backend restart và reboot kit, giữ ghép nối |
| Portal auth | portal_auth/page_handler/http_start | Thiếu/sai token bị403 trên bo; GAP-01 đã quan sát portal qua STA khi AP bật |
| LCD/DMA | display_init/text/flush/callback | Đã quan sát chữ và dấu tiếng Việt sau sửa font; chưa cưỡng bức lỗi DMA |
| Bộ nhớ | update_snapshot, allocation/build config | Đã lấy mẫu runtime AP+STA+WS; min_internal183607 byte, stack main4104 byte; chưa soak test |

Các BE/FW được giải thích chi tiết trong báo cáo kiểm thử liên kết ở mục 0. Nguồn báo cáo ghi 15 ca backend và 9 ca native đạt; không tự coi báo cáo cũ là kết quả chạy lại trên mọi phiên bản source mới.

### 15.2. Các ca cần bổ sung để nghiệm thu firmware

| Ca đề xuất | Đầu vào/thao tác | Tiêu chí cần quan sát |
| --- | --- | --- |
| HW-01 | Boot không config, mở portal | AP/password/URL đọc được; API chỉ cho phép đúng phạm vi cấu hình đã chốt |
| HW-02 | Sai password, SSID không có, association nhưng không có DHCP | Lỗi phân biệt, tổng trial 60 giây, phục hồi saved, không ghi candidate hỏng |
| HW-03 | Router/WAN/backend lần lượt bị ngắt | LAN/Internet/server được hiểu riêng; retry và LCD phản ánh đúng |
| HW-04 | Hai submit gần nhau và queue đầy | Mọi request được nhận có kết quả/cancel rõ; không mất âm thầm |
| HW-05 | Token bị thu hồi, reboot backend/kit | Auth rejected dừng retry, ghép nối lại được, token không lộ |
| HW-06 | Chuỗi 128 byte/129 byte, tiếng Việt, glyph ngoài font, newline | Validate đúng; quan sát nội dung thực tế; không coi flushed là toàn bộ chữ đều nhìn thấy |
| HW-07 | Frame chia buffer, frame fragment, JSON sai, phiên cũ | Hành vi từ chối/ghép đúng theo hợp đồng đã chốt |
| HW-08 | Lệnh đợi queue hết TTL, ACK muộn, mất mạng lúc gửi | Không báo thành công giả; định nghĩa deadline và kết quả nhất quán |
| HW-09 | Gửi 100 lệnh có ID/sequence | Đối chiếu LCD thật, tỷ lệ timeout, RTT p50/p95, min heap, largest block và stack |
| HW-10 | Scan khi AP+STA và backend đang có lệnh | Không làm mất event/lệnh quá hạn ngoài chính sách đã xác định |
| HW-11 | Ngắt nguồn tại các điểm đổi config/token trên thiết bị thử có backup | Bản cấu hình/auth sau reboot phục hồi nhất quán; không thử tùy tiện trên dữ liệu đang dùng |
| HW-12 | Dừng hoàn tất DMA hoặc gây lỗi driver có kiểm soát | Hiểu và ghi nhận luồng abort/reset; không tái dùng DMA buffer sai |

Danh sách này là checklist nghiệm thu được lập từ source; các mục đã thực hiện và phần còn lại phải đối chiếu với báo cáo phần cứng mới nhất liên kết tại mục 0. Tài liệu chỉ được chuyển sang trạng thái đáp ứng convention tổ chức khi có nguồn quy định để đối chiếu; việc nghiệm thu phần cứng cần bộ bằng chứng riêng.

## Phụ lục A. Dấu vết source

Danh sách hash và vị trí định nghĩa được tạo sau khi soạn bản thảo. Hash dùng xác định source mà tài liệu mô tả, không phải chữ ký phê duyệt. Không đưa build artifact, token, database hoặc NVS dump vào phụ lục này.

### A.1. Vị trí định nghĩa hàm C/C++

| File | Hàm | Dòng định nghĩa tại baseline |
| --- | --- | ---: |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `now_ms()` | 63 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `random_hex()` | 64 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `field()` | 73 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `json_string()` | 77 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `post()` | 84 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `set_token()` | 94 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `set_config()` | 102 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `load()` | 110 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `stop_server()` | 126 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `send()` | 138 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `result()` | 148 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `wifi_event()` | 154 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `station_barrier()` | 166 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `connect_station()` | 175 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `portal()` | 184 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `portal_auth()` | 204 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `respond()` | 211 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `status_handler()` | 217 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `scan_handler()` | 223 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `provision_handler()` | 229 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `page_handler()` | 260 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `http_start()` | 272 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `ws_event()` | 287 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `register_device()` | 317 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `start_server()` | 350 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `handle_message()` | 379 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `update_snapshot()` | 432 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `process()` | 452 |
| [main/app.cpp](../../firmware/kit-console/main/app.cpp) | `app_main()` | 541 |
| [main/display.cpp](../../firmware/kit-console/main/display.cpp) | `transfer_callback()` | 21 |
| [main/display.cpp](../../firmware/kit-console/main/display.cpp) | `flush()` | 26 |
| [main/display.cpp](../../firmware/kit-console/main/display.cpp) | `ticks()` | 37 |
| [main/display.cpp](../../firmware/kit-console/main/display.cpp) | `display_init()` | 38 |
| [main/display.cpp](../../firmware/kit-console/main/display.cpp) | `display_text()` | 109 |
| [main/dns.cpp](../../firmware/kit-console/main/dns.cpp) | `dns_task()` | 8 |
| [main/dns.cpp](../../firmware/kit-console/main/dns.cpp) | `dns_start()` | 54 |
| [core/config.hpp](../../firmware/kit-console/core/config.hpp) | `valid_server_url()` | 5 |
| [core/config.hpp](../../firmware/kit-console/core/config.hpp) | `valid_config()` | 12 |
| [core/frame.hpp](../../firmware/kit-console/core/frame.hpp) | `feed()` | 10 |
| [core/frame.hpp](../../firmware/kit-console/core/frame.hpp) | `value()` | 24 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `start()` | 15 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `associated()` | 23 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `got_ip()` | 27 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `disconnected()` | 36 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `tick()` | 46 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `name()` | 64 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `valid_text()` | 79 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `find()` | 124 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `put()` | 130 |
| [core/state.hpp](../../firmware/kit-console/core/state.hpp) | `clear()` | 139 |
| [test/state_test.cpp](../../firmware/kit-console/test/state_test.cpp) | `main()` | 6 |

Tổng: **51 hàm C/C++ có tên do dự án viết**, gồm entry point native test; thêm hai callback lambda trong app.cpp và sáu hàm/handler JavaScript được giải thích tại mục 7/11. Không tính các hàm của thư viện dependency.

### A.2. SHA-256 các file firmware tại thời điểm bàn giao

| File | SHA-256 |
| --- | --- |
| `CMakeLists.txt` | `a316e4446e780457e6460bef19bc888e6aa18ffb8a71c4266d00d5bcc83e93b8` |
| `core/config.hpp` | `cff72544a8d1c99ecdebaad46469fa3e2ee7a9838ebbe025f044ad804f67e8b9` |
| `core/frame.hpp` | `4e66bbdbac14bc46da83cafc6c4e1161528f9341807ed3206fd916d7446de4bd` |
| `core/state.hpp` | `a337b1551c475bcdf2d61b348ffc084c15bd5c84031f1fca3e1abc27eec7a202` |
| `dependencies.lock` | `af2b5037cc3d91b26b11efcdbfd1a31230c2ced4d729cd5d4a349ebcb3d57b12` |
| `main/CMakeLists.txt` | `5deff043e29dade79665873870690df66b13e34c27b3cf0405e65b6b6c944bec` |
| `main/FONT-LICENSE.txt` | `18aabf190848725e2576eefb5c29ba06aac1029d02132252a7f312eac2e50cf3` |
| `main/app.cpp` | `ecb9a0e8d972e68b01ed691891f73dcc999aa1b18c1029f2160cf5037594148f` |
| `main/board.hpp` | `2e65dbe7bf4c9d58528f387e746bdd79c583f2eb9d2852693d7f9fef22c1f793` |
| `main/display.cpp` | `be3c406848ace66fa235a740e162b8f9b85e1d8dab37fd8974ecbf4ab52ee2f3` |
| `main/dns.cpp` | `5a361a47383df30d05a3190705fb24b07fb8a8656b4e213e3a20463516847865` |
| `main/idf_component.yml` | `3e182df69065cec57a7822deb7cd12a1d3d7958bad58971169646023ccb69ec9` |
| `main/kit_font_vi.c` | `7ea34ff0a7069726ad273f1b0014532ecfb42d1f82d07afa6b099f9b3836787a` |
| `main/portal.html` | `9b06fd411e0f98f9b6ee953e2aaebac6f9e6f89f67f6f8de52740282d3ac3cac` |
| `partitions.csv` | `ac9052cf40008a78eb7aa8e447652561619f77ed694f3b6511da86f687ffaaea` |
| `sdkconfig.defaults` | `5bee1e5858d8774a7909cb186453c348a39b84c80f9d35eca65cca9d0f31d7c5` |
| `test/state_test.cpp` | `f8bcf176c56700d9ebba90bc21ce00dfbc87b23413eb5ad3cc9fd66c201e3bf3` |
| `.clang-format` | `b5ad7af60d21b6cc3f14907119716cc7b8739147006b3e47c18c6b0047d3ee6c` |
| `main/Kconfig.projbuild` | `c7b9168eb0254f8b6ee326e1525071fd29d6421b330f435afb05953bb963ac69` |
