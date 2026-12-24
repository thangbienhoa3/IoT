# Đặc tả Quản lý Bộ nhớ & Kế hoạch Phòng trừ Tràn RAM trên ESP32-S3 (`kit_console --profile face`)

- **Ngày lập:** 05/12/2026
- **Trạng thái:** Đã triển khai Tầng 1–4 trên phần mềm (B0.0, 07/12/2026): build/verify 4 cấu hình và host test đạt. Chưa nạp bo; nghiệm thu UART, stress và OTA trên ESP32-S3 thật vẫn đang chờ.
- **Phạm vi:** Firmware `firmware/kit-console` (ESP-IDF v5.4.3, ESP32-S3 rev0.2, 512 KiB SRAM, 8 MiB Octal PSRAM 80 MHz, 16 MiB Flash DIO) và hệ thống build/verify (`scripts/firmware.py`, `scripts/verify-kit-console.py`).
- **Liên quan:** [Nhiệm vụ 0 — Kế hoạch mở khóa & đăng ký đa góc](../plans/ke-hoach-mo-khoa-va-dang-ky-da-goc.md#2-nhiệm-vụ-0-nền-tảng-bắt-buộc--tối-ưu-ram-nội-iram-và-đánh-giá-tăng-tốc-nhận-dạng), [Sổ tiến độ](../plans/ke-hoach-ket-noi-server-rieng.md), [Benchmark Face AI](../benchmarks/esp-face-smoke.md).

---

## 1. Mục tiêu

1. **Giải quyết triệt để tình trạng cạn RAM nội (`DIRAM`) và cạn `IRAM` tĩnh** trên profile `kit_console --profile face`, chấm dứt lỗi `OTA_LOW_MEMORY` khi cập nhật OTA qua Wi-Fi và khôi phục biên an toàn cho toàn luồng Wi-Fi/TLS + Camera OV3660 + ESP-DL + LCD.
2. **Xây dựng kiến trúc phòng trừ tràn RAM (Defense-in-Depth) 4 tầng** gồm Build/Kconfig, tối ưu Runtime chống phân mảnh, cơ chế bảo vệ chủ động (Guardrails) và cổng kiểm soát tự động trong CI/verify, đảm bảo hệ thống vận hành dài hạn 24/7 ổn định và đủ biên cho các tính năng mới (`door.unlock`, đăng ký khuôn mặt đa góc).

---

## 2. Thực trạng bộ nhớ & Bằng chứng thực đo (05/12/2026)

### 2.1. Sơ đồ phân bổ bộ nhớ thực tế hiện tại (`build-face`)

```mermaid
flowchart TD
    subgraph PHY["Phần cứng ESP32-S3 (512 KiB SRAM + 8 MiB PSRAM + 16 MiB Flash)"]
        SRAM["Internal SRAM (512 KiB vật lý)"]
        PSRAM["Octal PSRAM 80 MHz (8.192 KiB)"]
        FLASH["SPI Flash DIO (16 MiB, ota_0 = 4.128.768 B)"]
    end

    SRAM --> CACHE["ICache + DCache + ROM (~154 KiB cố định)"]
    SRAM --> IRAM["Static IRAM: 16.383 / 16.384 B (CÒN 1 B — 99,99%)"]
    SRAM --> DIRAM["Static DIRAM: 156.191 / 341.760 B (.text 83K, .data 37K, .bss 36K)"]
    SRAM --> HEAP_BOOT["Internal Heap lúc boot: ~290 KiB (3 mảnh rời: 237K + 21K + 32K)"]

    HEAP_BOOT --> STACKS["Task Stacks thường trực (~70–74 KiB)"]
    HEAP_BOOT --> DMA["DMA bắt buộc: Camera 30,7 KiB + LCD 9,6 KiB (~41 KiB)"]
    HEAP_BOOT --> WIFI_INT["Wi-Fi/lwIP Buffers chưa đẩy PSRAM (~45–75 KiB)"]
    HEAP_BOOT --> SMALL_ALLOC["Mọi malloc < 16 KiB: ESP-DL, LVGL, cJSON 20 Hz, HTTP (~40–85 KiB)"]
    HEAP_BOOT --> REMAIN["Còn lại thực tế: 18,3 KiB (active) / 45,6 KiB (idle) — LARGEST = 12,5 KiB"]

    PSRAM --> XIP["XIP_FROM_PSRAM (.text 1,59M + .rodata 1,83M = ~3,42 MiB)"]
    PSRAM --> PSRAM_HEAP["PSRAM Heap lúc boot: ~4,55 MiB (4.658 KiB)"]
    PSRAM_HEAP --> MODELS["3 model ESP-DL (FbsLoader copy lại) + Tensor Arena (~1,5–1,6 MiB)"]
    PSRAM_HEAP --> CAM_FB["Camera OV3660: 2 × 153.600 B RGB565 (~300 KiB)"]
    PSRAM_HEAP --> TLS_EXT["mbedTLS external + Worker + Queues (~100 KiB)"]
    PSRAM_HEAP --> PSRAM_FREE["PSRAM trống thực tế: ~3,00–3,07 MiB (rất dư!)"]
```

> [!CAUTION]
> **Mất cân đối trên bo đã đo:** PSRAM còn dư **`~3,00–3,07 MiB`** trong khi **Internal SRAM chạm đáy `18,3 KiB` (`largest_internal = 12,5 KiB`)**. Các tác vụ cần khối RAM nội liên tục ≥ `14,3 KiB`, như OTA hoặc khởi tạo lại DMA camera, có nguy cơ thất bại.

### 2.2. Bảng số liệu thực đo (Build `.map` & UART trên bo ESP32-S3 thật)

Số đo tĩnh lấy từ build Face sạch bằng ESP-IDF 5.4.3. Số liệu UART thuộc lượt build cũ đã nạp trên bo.

| Chỉ số bộ nhớ | Thực đo hiện tại | Nguồn bằng chứng | Đánh giá / Hệ quả |
|---|---:|---|---|
| **IRAM riêng** | `16.383 / 16.384 B` (dư `1 B`) | `esp_idf_size` trên linker map | Gồm vector `1.027 B` và `.text` `15.356 B`. Phần mã vượt vùng riêng nằm trong DIRAM. |
| **Tổng IRAM trong SRAM** | **`82.898 B`** | `used_iram + diram_text` trong JSON của `esp_idf_size` | Gồm `16.383 B` ở vùng riêng và `66.515 B` mã ở DIRAM. Còn `3.118 B` trước trần CI. |
| **DIRAM tĩnh** | `136.163 / 341.760 B` (dư `205.597 B`) | `esp_idf_size` trên linker map | Gồm `.text = 66.515 B`, `.data = 33.472 B`, `.bss = 36.176 B`. |
| **Flash `ota_0`** | `3.672.864 / 4.128.768 B` (dư `455.904 B`) | Kích thước ảnh app và registry firmware | Còn `5.904 B` trước ngưỡng CI. |
| **Boot Internal Heap** | `~290 KiB` (3 vùng: `237K + 21K + 32K`) | `heap_init` trong `.local/logs/b55/b55-uart-65s.log` | Phân mảnh sẵn thành 3 vùng không liền kề ngay trước `app_main()`. |
| **Runtime `t = 1,3 s` (trước Cam/MQTT)** | `min_int = 139–144 KiB`, `largest = 45–49 KiB`, `psram = 4,69 MiB` | `b55-uart-65s.log`, `hw-iot-verify-2026-12-05.log` | Chưa nạp Camera (`30,7 KiB` DMA) và chưa kết nối TLS. |
| **Runtime Idle (`t = 31–61 s`, không mặt)** | `min_int = 46.671 B`, `largest = 31.744 B`, `psram = 3.217.416 B` | `b55-uart-65s.log` (`stack_free = 5.428 B`, `mqtt_stack = 3.088 B`) | Đã thấp hơn ngưỡng `internal_heap_floor = 64.000 B` của `ota_updater.cpp`. |
| **Runtime Active (Wi-Fi + TLS + OV3660 + Face AI)** | **`min_int = 18.775 B`** (`18,3 KiB`), **`largest = 12.800 B`** (`12,5 KiB`) | Đo 65 s ngày 05/12/2026 ([kế hoạch tuần sau](../plans/ke-hoach-mo-khoa-va-dang-ky-da-goc.md#1-bối-cảnh-và-ràng-buộc-hiện-tại)) | **BLOCKER:** `largest_internal < 14.336 B` → **OTA luôn thất bại với `OTA_LOW_MEMORY`**; không đủ `30,7 KiB` DMA liên tục để phục hồi Camera. |
| **Runtime PSRAM Active** | `free_psram = 3.149.756 B` (`~3,00 MiB`), từng tụt **`53.168 B`** đoạn `31 s → 61 s` | Đo 65 s ngày 05/12/2026 | Chưa phân biệt được là lazy-alloc một lần (`MFN_S8_V1` / LVGL draw layer / TLS) hay rò rỉ theo thời gian → **bắt buộc đo steady-state ≥ 10 phút**. |

### 2.3. Phân tích RAM tĩnh theo từng thư viện (`.map` của `build-face`)

| Thành phần (`Archive` / `Object`) | DRAM `.data + .bss` | IRAM0 `.text` | Tổng RAM nội tĩnh | Flash (`.text + .rodata`) | Nhận xét tối ưu |
|---|---:|---:|---:|---:|---|
| `libfreertos.a` | `3.857 B` | `14.287 B` | `18.144 B` | `39.741 B` | Lõi OS — giữ nguyên |
| **`libpp.a` (Wi-Fi)** | `3.818 B` | **`13.858 B`** | **`17.676 B`** | `61.489 B` | Chịu tác động trực tiếp của `CONFIG_ESP_WIFI_IRAM_OPT=y` |
| **`libmain.a`** | **`16.697 B`** | `0 B` | **`16.697 B`** | `126.722 B` | Riêng `mqtt_transport.cpp.obj` chiếm **`12.802 B`** DRAM tĩnh |
| `libhal.a` | `6.373 B` | `10.306 B` | `16.679 B` | `23.673 B` | Lõi HAL — giữ nguyên |
| **`libnet80211.a` (Wi-Fi)** | `8.749 B` | **`3.828 B`** | **`12.577 B`** | `136.308 B` | Chịu tác động trực tiếp của `CONFIG_ESP_WIFI_RX_IRAM_OPT=y` |
| `libspi_flash.a` | `2.168 B` | `10.302 B` | `12.470 B` | `14.084 B` | Bắt buộc giữ ở IRAM để ghi Flash an toàn |
| **`libespressif__esp32-camera.a`** | **`11.548 B`** | `393 B` | **`11.941 B`** | `58.738 B` | Đang biên dịch đủ **13 driver cảm biến**, dù chỉ dùng `OV3660` (`991 B`) |
| `libesp_hw_support.a` | `844 B` | `9.407 B` | `10.251 B` | `30.724 B` | Lõi phần cứng |
| `libesp-dl.a` | `5.057 B` | `1.838 B` | `6.895 B` | `656.511 B` | Đã cắt còn 6 op + 10 kernel `tie728` |
| `libphy.a` | `1.365 B` | `5.073 B` | `6.438 B` | `33.526 B` | RF PHY |
| `libheap.a` | `20 B` | `5.881 B` | `5.901 B` | `9.870 B` | Heap allocator |
| `liblvgl__lvgl.a` | `556 B` | `0 B` | `556 B` | **`195.621 B`** | Đang bật `LV_BUILD_EXAMPLES=y` + ~25 widget thừa (tốn cả PSRAM XIP) |

### 2.4. Bảy (07) nguyên nhân gốc rễ đã xác minh từ mã nguồn

Các nguyên nhân dưới đây mô tả bản build ban đầu ở mục 2.1.

1. **Ngưỡng `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=16384` (16 KiB) quá cao** ([sdkconfig.face.defaults](../../firmware/kit-console/sdkconfig.face.defaults#L8)):
   - Mọi lời gọi `malloc()` / `new` / `std::string` / `cJSON` / `LVGL` (`CONFIG_LV_USE_CLIB_MALLOC=y`) / `ESP-DL` / `esp_http_client` nhỏ hơn `16 KiB` đều bị ép vào **Internal SRAM** thay vì PSRAM (`3+ MiB` đang rảnh).
   - `MFN_S8_V1` lazy-load ngốn ngay `~20 KiB` RAM nội; `FaceService::templates_` khi có `1..7` mẫu (`2..14,5 KiB`) nằm trong RAM nội; `ota_updater.cpp` cấp `new char[4096]` + HTTP RX buffer `4096 B` cũng rơi vào RAM nội.
2. **Wi-Fi/lwIP đang chiếm trọn RAM nội và bóp nghẹt Static IRAM còn `1 B`:**
   - `CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP` chưa được bật.
   - `CONFIG_ESP_WIFI_IRAM_OPT=y` và `CONFIG_ESP_WIFI_RX_IRAM_OPT=y` giữ **`~17,7 KiB`** mã Wi-Fi trong IRAM/DIRAM tĩnh.
   - `CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM=10`, `DYNAMIC_RX_BUFFER_NUM=32`, `DYNAMIC_TX_BUFFER_NUM=32`, `ENTERPRISE_SUPPORT=y` dư thừa so với lưu lượng MQTT JSON / OTA tuần tự.
3. **Lỗi âm thầm trong hệ thống build ([scripts/firmware.py](../../scripts/firmware.py#L88-L116)) làm bỏ qua `sdkconfig.face.defaults`:**
   - Khi `.local/kit-console/sdkconfig-face` đã tồn tại trên đĩa, `idf.py reconfigure` **không ghi đè** các biến đã có giá trị trong `sdkconfig-face` cũ bằng `SDKCONFIG_DEFAULTS`.
   - **Bằng chứng xác thực:** Dù `sdkconfig.face.defaults` đã ghi `CONFIG_LWIP_TCPIP_TASK_AFFINITY_CPU0=y` và `CONFIG_MQTT_TASK_CORE_SELECTION_ENABLED=y`, bản build thực tế (`.local/kit-console/sdkconfig-face` và `build-face/config/sdkconfig.h`) vẫn giữ `CONFIG_LWIP_TCPIP_TASK_AFFINITY_NO_AFFINITY=y` và `# CONFIG_MQTT_TASK_CORE_SELECTION_ENABLED is not set`.
4. **Heap churn 20 Hz ở `app.cpp::update_snapshot()` và áp lực stack lớn** ([app.cpp](../../firmware/kit-console/main/app.cpp#L710-L788), [app.cpp](../../firmware/kit-console/main/app.cpp#L1154-L1162)):
   - `update_snapshot()` chạy **mỗi `50 ms` (20 lần/giây)** kể cả khi Portal AP đang đóng (`!portal_open`), mỗi lượt tạo ~25 node `cJSON`, gọi `cJSON_Parse(networks)` và `cJSON_PrintUnformatted()` (~1 KiB) → **500–800 phép `malloc/free` `< 16 KiB` mỗi giây** trực tiếp trên Internal SRAM → gây **phân mảnh `largest_internal`** liên tục.
   - `httpd` (`6.144 B` stack) và `portal_dns` (`3.072 B` stack) chạy thường trực ngay cả khi Portal đã đóng.
   - `Event` (`1.048 B`) đang cấp trên stack trong `post()` (chạy trong `sys_evt` chỉ có **`2.304 B` stack** — nguy cơ tràn stack âm thầm!), `provision_handler()` (xếp chồng `char body[1025]` + `Event e` `1.048 B` trên stack `httpd`), và `wifi_ap_record_t aps[20]` (`~2,2 KiB`) trên stack `main`.
5. **Bộ nhớ tĩnh và driver/widget dư thừa chiếm DRAM + Flash + PSRAM XIP:**
   - `mqtt_transport.cpp.obj` giữ **`12.802 B` static Internal DRAM** cho các cấu trúc chỉ chạy trong task (`pending_results`, `commands`, `assembler`, `event_ack_assembler`, `incoming`, `recent_ota`).
   - `esp32-camera` đang biên dịch đủ **13 driver cảm biến** (`OV2640/3660/5640/7670/7725`, `GC0308/032A/2145`, `BF20A6/3005`, `NT99141`, `SC030IOT`, `MEGA_CCM`) chiếm **`11.548 B` DRAM** và `~49 KiB` Flash, trong khi [face_camera.cpp](../../firmware/kit-console/main/face_camera.cpp#L26) chỉ cho phép duy nhất `OV3660`.
   - `LVGL` bật `CONFIG_LV_BUILD_EXAMPLES=y` + ~25 widget và font thừa; `mbedTLS` bật `TLS_SERVER_AND_CLIENT` + `SSL_KEEP_PEER_CERTIFICATE=y`; `esp-mqtt` bật `WEBSOCKET` + `WEBSOCKET_SECURE`. Do `CONFIG_SPIRAM_XIP_FROM_PSRAM=y`, **mỗi 100 KiB Flash thừa đồng thời ăn thêm 100 KiB PSRAM**.
6. **Thiếu giám sát & phòng thủ chủ động chống tràn RAM:**
   - Dòng log `kit_memory` hiện chưa báo cáo `free_internal`, `largest_dma`, `min_psram`, `oom_count` và chưa đo stack HWM của `kit_face` (`16 KiB`).
   - Chưa đăng ký `heap_caps_register_failed_alloc_callback()` để bắt OOM ngay khi xảy ra.
   - Chưa có ngưỡng cảnh báo sớm (Watermark) hoặc cơ chế hạn chế tác vụ không thiết yếu khi RAM thấp.
   - [scripts/verify-kit-console.py](../../scripts/verify-kit-console.py) mới kiểm tra kích thước `ota_0`, chưa chặn suy giảm `IRAM` / `DIRAM` và chưa kiểm tra các cờ Kconfig tối ưu RAM.
7. **Rủi ro OOM ở các kịch bản biên thực tế:**
   - **OTA đồng thời Face AI:** cần `free_internal ≥ 64 KiB` + `largest_internal ≥ 14.336 B` + tải TLS/HTTPS song song.
   - **Camera Recovery:** `init_face_camera()` cần **`30.720 B` DMA nội liên tục** (`MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL`); nếu heap bị phân mảnh khiến `largest_dma < 31 KiB`, camera không thể tự phục hồi nếu không reboot.

---

## 3. Ngân sách Bộ nhớ Mục tiêu & Bất biến An toàn

### 3.1. Ngân sách mục tiêu (Hard Budgets / SLO)

| Chỉ tiêu | Thực đo | Ngưỡng cổng PASS | Mục tiêu kỳ vọng | Cách kiểm chứng |
|---|---:|---:|---:|---|
| **Tổng IRAM trong SRAM (gồm vector)** | `82.898 B` | **`≤ 86.016 B` (84 KiB)** | `≤ 84 KiB` | Cổng CI tự động (`verify-kit-console.py`) |
| **Static DIRAM trống** | `205.597 B` | **`≥ 195.000 B`** | `210.000 – 225.000 B` | Cổng CI tự động (`verify-kit-console.py`) |
| **Flash `ota_0` trống** | `393.216 B` (chưa ký) / `389.120 B` (đã ký) | **`≥ 380.000 B`** *(cập nhật 19/12/2026 từ `450.000 B`)* | `380.000 – 500.000 B` | Cổng CI tự động (`verify-kit-console.py`) — bật `CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT=y` làm ESP-IDF đệm thêm `51.432 B` lên biên MMU `64 KiB` (`0x390000`), cộng dự phòng `4.096 B` sector chữ ký SBv2; ngưỡng `380.000 B` vẫn chặn tràn sang `0x3a0000` |
| **Runtime `min_internal` (active)** | `18.775 B` | **`≥ 80 KiB`** | `100.000 – 135.000 B` | Đo UART bo thật ≥ 10 phút (có chạy MFN) |
| **Runtime `largest_internal` (active)** | `12.800 B` | **`≥ 50 KiB`** | `64.000 – 96.000 B` | Đo UART bo thật + test OTA thật |
| **Runtime `largest_dma` (active)** | Chưa log | **`≥ 36 KiB`** | `56.000 – 80.000 B` | Đảm bảo re-init OV3660 (`30.720 B`) luôn đạt |
| **Runtime `free_psram` & drift** | `3,00 MiB` (`-53 KiB`?) | **`≥ 2,50 MiB`, nền 3 đoạn & trung vị không giảm, sụt tức thời `≤ 2.048 B` (`≤ 2` mẫu liên tiếp, `≤ 1` mẫu cuối)** | `~3,10 – 3,30 MiB`, nền phẳng | Đo ≥ 10 phút + mốc G4 (2 giờ) |
| **OOM Callback Counter (`oom_cnt`)** | Chưa có | **`0`** | **`0`** | `kit_memory` log & stress test |
| **Stack HWM mọi task** | `main=5,4K`, `mqtt=3,1K`, `face=?` | **`≥ 25%` hoặc `≥ 1.536 B`** | `main ≥ 4K`, `face ≥ 6K`, `mqtt ≥ 2,5K`, `sys_evt ≥ 1K` | `kit_memory` log; cổng UART chặn `stack_free`, `mqtt_stack_free`, `stack_face` `< 1.536 B` |

### 3.2. Các bất biến phần cứng & an toàn bắt buộc

> [!IMPORTANT]
> Tuyệt đối **không vi phạm** các ràng buộc sau khi tối ưu RAM:
> 1. **Không đặt stack của `main`, `kit_face`, `kit_ota` trong PSRAM:** Cả 3 task đều gọi API ghi SPI Flash (`nvs_*`, `esp_partition_*`, `esp_ota_*`); stack bắt buộc ở Internal SRAM vì cache bị khóa khi ghi Flash.
> 2. **Giữ `CONFIG_SPIRAM_MALLOC_RESERVE_INTERNAL=32768`:** Dự phòng RAM DMA nội cho Camera OV3660 (`30.720 B`), LCD ST7789 (`9.600 B`) và SPI/Wi-Fi.
> 3. **Giữ `CONFIG_SPIRAM_XIP_FROM_PSRAM=y`:** Đánh đổi `~3,4 MiB` PSRAM (còn dư `> 3 MiB`) để đổi lấy an toàn thực thi và giảm stall khi ghi Flash/OTA/FaceStore.
> 4. **Giữ nguyên** `partitions.csv` (layout B4.0), định dạng `KFDB v1` / `KFEO`, 9 chân LCD/loa (`38, 20, 19, 47, 21, 45, 39, 40, 41`), 14 chân Camera OV3660 (`4–13, 15–18`), `GPIO0` và `GPIO2`.
> 5. **Không đưa secrets / NVS / ảnh mặt / embedding thật** vào log, báo cáo hay Git.

### 3.3. Hợp đồng trần cứng $O(1)$ cho mọi cấu trúc dữ liệu (Static Bounds Contract)

Mọi hàng đợi, cache và bảng dữ liệu trong firmware phải có trần cứng hữu hạn để ngăn tăng trưởng bộ nhớ theo uptime:

| Thành phần | Tệp nguồn | Trần cứng | Vùng bộ nhớ mục tiêu |
|---|---|---:|---|
| `events` Queue | `app.cpp` | `12` mục | PSRAM (StaticQueue) |
| `queue` / `event_acks` MQTT | `mqtt_transport.cpp` | `8` + `8` mục (`1.024 B`/mục) | PSRAM |
| `pubacks` Queue | `mqtt_transport.cpp` | `32` mục (`16 B`/mục) | Internal DRAM (`512 B`) |
| `PendingResults` | `mqtt_delivery.hpp` | `8` mục (`512 B`/mục) | **PSRAM (chuyển từ DRAM)** |
| `Commands` (LCD dedup) | `mqtt_protocol.hpp` | `32` mục | **PSRAM (chuyển từ DRAM)** |
| `FaceCommandDedupCache` | `mqtt_delivery.hpp` | `32` mục | PSRAM |
| `RecentOta` | `mqtt_transport.cpp` | `16` mục | **PSRAM (chuyển từ DRAM)** |
| `Assembler` (×2) + `incoming` | `mqtt_transport.cpp` | `3 × 1.024 B` | **PSRAM (chuyển từ DRAM)** |
| `FaceService::templates_` | `face_service.hpp` | `32` mẫu (`512` float/mẫu) | PSRAM (`ALWAYSINTERNAL ≤ 4096`) |
| `FaceEventOutbox` | `face_event_outbox.hpp` | `32` slot (`4` result + `28` event) | PSRAM (trong `Worker`) |
| `FaceLabels` + `label_blob_` | `face_labels.hpp` | `32` mục (`≤ 2.226 B`) | PSRAM (trong `Worker`) |
| `shared.acks` / `shared.replies` | `face_worker.cpp` | `acks ≤ 8`, `replies ≤ 2` | PSRAM |
| HTTP body giới hạn | `app.cpp` | `/provision ≤ 1.024 B`, `/mqtt ≤ 6.144 B` | PSRAM tạm |
| `ota_updater::reports` | `ota_updater.cpp` | `16` mục | Internal DRAM (`~1,4 KiB`) |

---

## 4. Phương pháp Giải quyết theo Kiến trúc Phòng thủ 4 Tầng

### Tầng 1 — Sửa Build-System & Tối ưu Kconfig

#### 1.1. Sửa cơ chế đồng bộ `sdkconfig` trong [scripts/firmware.py](../../scripts/firmware.py)
- Tính SHA-256 từ tên, nội dung và thứ tự các tệp defaults cùng `main/Kconfig*`. Lưu fingerprint của từng profile vào `<output>/sdkconfig<suffix>.defaults.sha256` sau khi ESP-IDF build thành công.
- Khi fingerprint thay đổi, chưa có fingerprint cho cấu hình cũ, hoặc tệp cấu hình mới hơn lần cấu hình đã ghi nhận, script xóa `sdkconfig<suffix>` cũ rồi chạy `idf.py reconfigure build`. Các build tiếp theo dùng lại sdkconfig khi đầu vào giữ nguyên.
- [Kiểm thử hồi quy](../../scripts/test_firmware_registry.py) gồm defaults đổi nội dung nhưng giữ nguyên mtime và tệp Kconfig bị bỏ.

#### 1.2. Chuẩn hóa [firmware/kit-console/sdkconfig.face.defaults](../../firmware/kit-console/sdkconfig.face.defaults)
Toàn bộ symbol dưới đây đã đối chiếu trực tiếp trên `.local/kit-console/sdkconfig-face` (ESP-IDF v5.4.3):

```ini
# --- Core affinity & CPU (đảm bảo áp dụng thật sau khi sửa scripts/firmware.py) ---
CONFIG_KIT_FACE_AI=y
CONFIG_LWIP_TCPIP_TASK_AFFINITY_CPU0=y
CONFIG_MQTT_TASK_CORE_SELECTION_ENABLED=y
CONFIG_MQTT_USE_CORE_0=y
CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240=y

# --- PSRAM & Phân bổ RAM nội ---
CONFIG_SPIRAM_XIP_FROM_PSRAM=y
CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y
CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=2048
CONFIG_SPIRAM_MALLOC_RESERVE_INTERNAL=32768
CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC=y

# --- Thu hồi Static IRAM (~17,7 KiB) & RAM nội Wi-Fi (~6–12 KiB) ---
CONFIG_ESP_WIFI_IRAM_OPT=n
CONFIG_ESP_WIFI_RX_IRAM_OPT=n
CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM=6
CONFIG_ESP_WIFI_RX_BA_WIN=12            # ESP-IDF buộc RX_BA_WIN <= 2 x STATIC_RX_BUFFER_NUM
CONFIG_ESP_WIFI_STATIC_TX_BUFFER_NUM=10 # SPIRAM_TRY_ALLOCATE_WIFI_LWIP ép static TX; DYNAMIC_TX vô hiệu
CONFIG_ESP_WIFI_DYNAMIC_RX_BUFFER_NUM=16
CONFIG_ESP_WIFI_ENTERPRISE_SUPPORT=n

# --- Cắt thành phần mạng/TLS không dùng ---
CONFIG_MBEDTLS_TLS_CLIENT_ONLY=y
CONFIG_MBEDTLS_SSL_KEEP_PEER_CERTIFICATE=n
CONFIG_MQTT_TRANSPORT_WEBSOCKET=n        # WEBSOCKET_SECURE tự tắt theo

# --- Chỉ giữ duy nhất driver OV3660 (thu hồi ~7–8 KiB DRAM tĩnh + ~35–40 KiB Flash/PSRAM) ---
CONFIG_OV3660_SUPPORT=y
CONFIG_OV2640_SUPPORT=n
CONFIG_OV5640_SUPPORT=n
CONFIG_OV7670_SUPPORT=n
CONFIG_OV7725_SUPPORT=n
CONFIG_GC0308_SUPPORT=n
CONFIG_GC032A_SUPPORT=n
CONFIG_GC2145_SUPPORT=n
CONFIG_BF20A6_SUPPORT=n
CONFIG_BF3005_SUPPORT=n
CONFIG_NT99141_SUPPORT=n
CONFIG_SC030IOT_SUPPORT=n
CONFIG_MEGA_CCM_SUPPORT=n

# --- Cắt LVGL examples/widgets không dùng (thu hồi ~60–120 KiB Flash + PSRAM XIP) ---
CONFIG_LV_BUILD_EXAMPLES=n
CONFIG_LV_USE_ANIMIMG=n
CONFIG_LV_USE_BAR=n
CONFIG_LV_USE_BUTTON=n
CONFIG_LV_USE_BUTTONMATRIX=n
CONFIG_LV_USE_CALENDAR=n
CONFIG_LV_USE_CANVAS=n
CONFIG_LV_USE_CHART=n
CONFIG_LV_USE_CHECKBOX=n
CONFIG_LV_USE_DROPDOWN=n
CONFIG_LV_USE_IMAGE=n
CONFIG_LV_USE_IMAGEBUTTON=n
CONFIG_LV_USE_KEYBOARD=n
CONFIG_LV_USE_LED=n
CONFIG_LV_USE_LIST=n
CONFIG_LV_USE_MENU=n
CONFIG_LV_USE_MSGBOX=n
CONFIG_LV_USE_ROLLER=n
CONFIG_LV_USE_SCALE=n
CONFIG_LV_USE_SLIDER=n
CONFIG_LV_USE_SPAN=n
CONFIG_LV_USE_SPINBOX=n
CONFIG_LV_USE_SPINNER=n
CONFIG_LV_USE_SWITCH=n
CONFIG_LV_USE_TABLE=n
CONFIG_LV_USE_TABVIEW=n
CONFIG_LV_USE_TEXTAREA=n
CONFIG_LV_USE_TILEVIEW=n
CONFIG_LV_USE_WIN=n
CONFIG_LV_FONT_MONTSERRAT_16=n
```

*(Đã áp dụng ở B0.0. Giữ `LV_USE_THEME_DEFAULT`/`LV_USE_THEME_SIMPLE` để không lệch style LCD và giữ `MONTSERRAT_14` làm font mặc định của LVGL. Kế hoạch ban đầu đặt `STATIC_RX=6` nhưng không tính ràng buộc `RX_BA_WIN`; build dừng ở `wifi_init.c` cho tới khi hạ `RX_BA_WIN` từ 16 xuống 12. Mức 12 thấp hơn khuyến nghị 16 của ESP-IDF khi cấp phát Wi-Fi trên PSRAM, cần đo thông lượng OTA trên bo.)*

---

### Tầng 2 — Tối ưu Kiến trúc Runtime & Chống Phân mảnh Heap

1. **Chặn heap churn 20 Hz của `update_snapshot()` ([app.cpp](../../firmware/kit-console/main/app.cpp)):**
   - Tách logic log bộ nhớ định kỳ `log_memory_health()` (mỗi 30 s, 0 byte `cJSON` / heap allocation) ra khỏi `update_snapshot()`.
   - Chỉ chạy `update_snapshot()` khi `portal_open.load() == true` với chu kỳ `250–500 ms` (triệt tiêu ~500–800 phép `malloc/free` mỗi giây trên RAM nội khi Portal đóng).
2. **Đẩy cấu trúc dữ liệu lớn không thuộc ISR/DMA của [mqtt_transport.cpp](../../firmware/kit-console/main/mqtt_transport.cpp) sang PSRAM:**
   - Cấp phát 1 lần trong `mqtt_transport::init()` bằng `heap_caps_malloc(..., MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)` cho `pending_results`, `commands`, `assembler`, `event_ack_assembler`, `incoming`, `recent_ota` → thu hồi **`~11–12 KiB` Static Internal DRAM**.
3. **Bộ đệm đọc OTA `4.096 B` ([ota_updater.cpp](../../firmware/kit-console/main/ota_updater.cpp)) và cổng OTA hai bước:**
   - Profile Face cấp `read_chunk` qua `heap_caps_malloc_prefer` ưu tiên PSRAM trước (`MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT`, dự phòng `MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT`) để giữ RAM nội cho Wi-Fi (chấp nhận tốc độ ghi flash chậm hơn), còn profile MQTT không Face giữ thứ tự ưu tiên RAM nội trước để `esp_ota_write` đi đường ghi nhanh; stack `kit_ota` (`12 KiB`) luôn ở 100% Internal SRAM vì ghi flash tắt cache PSRAM.
   - Cổng OTA hai bước (profile Face, `memory_guard.hpp`): **trước khi tắt camera** (`preflight()`), `ota_prepause_ready()` từ chối ngay khi có OOM trong 60 giây gần nhất (`oom_recent`) hoặc `free_psram < 1 MiB` để không gián đoạn camera/LCD vô ích; **sau `pause_for_ota()`** (`start()`), `ota_postpause_ready()` chỉ từ chối `CRIT` và kiểm tra `ota_memory_ready()` (`free_internal ≥ 64.000 B`, `largest_internal ≥ stack + 2.048 B`), tức **`WARN` vẫn cho OTA** và `xTaskCreatePinnedToCore()` là kiểm tra cuối bằng cấp phát thật. Lý do: OTA chỉ cần một khối RAM nội liền cho stack `12 KiB`, còn ngưỡng `largest_*` ở mức `WARN` là ngưỡng sức khỏe chung và có thể đang đo vùng giữ riêng `32 KiB` (`CONFIG_SPIRAM_MALLOC_RESERVE_INTERNAL`) chứ không phải heap chính. Nếu OTA lỗi sau khi task đã chạy trên profile Face, Kit báo `failed`, giữ `busy=true` (không gọi `resume_after_ota()` bật lại camera trên heap vụn) và tự khởi động lại sau `~3 s` để làm sạch heap (vì `otadata` chưa đổi nên vẫn chạy slot cũ). Log `OTA_LOW_MEMORY` ghi `pressure`, `reasons` (bitmask từ `memory_pressure_reasons()`), `free_internal`, `largest_internal`, `largest_dma`, `free_psram`, `oom_cnt`. Profile MQTT không Face giữ kiểm tra `ota_memory_ready()` cũ và không tự reboot khi lỗi.
4. **Gỡ biến lớn khỏi stack của `sys_evt`, `httpd` và `main` ([app.cpp](../../firmware/kit-console/main/app.cpp)):**
   - Loại bỏ `Event e` (`1.048 B`) khỏi stack của `post()` (được gọi từ `sys_evt` chỉ có `2.304 B` stack!).
   - Đẩy `wifi_ap_record_t aps[20]` (`~2,2 KiB`) khi quét Wi-Fi và `char body[1025]` trong `provision_handler()` sang cấp phát tạm ở PSRAM.
5. **Tối ưu CPU & cấp phát tạm trong [face_worker.cpp](../../firmware/kit-console/main/face_worker.cpp) & [face_service.cpp](../../firmware/kit-console/core/face_service.cpp):**
   - Trong `Worker::watch()`: kiểm tra cooldown `now < next_watch_` trước khi chạy `extract()` (`MFN_S8_V1`, 251 ms) để không lãng phí suy luận + cấp phát tạm mỗi 500 ms trong thời gian chờ 5 giây (vẫn giữ phản hồi LED từ detector nếu muốn).
   - Đổi `cosine()` trong `face_service.cpp` từ `double` sang `float` để tận dụng FPU phần cứng 32-bit của ESP32-S3.

---

### Tầng 3 — Cơ chế Phòng trừ Tràn RAM Chủ động (Runtime Guardrails)

1. **Module thuần C++17 `firmware/kit-console/core/memory_guard.hpp` (+ `memory_guard_test.cpp` host ASan/UBSan):**
   - Định nghĩa `MemorySample`, `MemoryPressure { kNormal, kWarning, kCritical }`, hàm thuần `evaluate_memory_pressure()` và `ota_memory_ready()`:
     - **`kCritical`:** `free_internal < 32 KiB` hoặc `largest_internal < 20 KiB` hoặc `largest_dma < 16 KiB` hoặc `free_psram < 512 KiB` hoặc có OOM mới trong 60 giây gần nhất (`oom_recent`). Bộ đếm `oom_cnt` tổng vẫn giữ nguyên để ghi log và cho cổng UART bắt mọi lỗi OOM, nhưng không khóa vĩnh viễn đường OTA vá lỗi từ xa sau khi hệ thống đã ổn định trở lại.
     - **`kWarning`:** `free_internal < 64 KiB` hoặc `largest_internal < 36 KiB` hoặc `largest_dma < 32 KiB` hoặc `free_psram < 1 MiB`.
     - **`kNormal`:** còn lại.
2. **Đăng ký `heap_caps_register_failed_alloc_callback()` đầu `app_main()`:**
   - Chỉ cập nhật các biến nguyên tử `oom_count`, `oom_last_size`, `oom_last_caps` (tuyệt đối không cấp phát heap hay gọi `ESP_LOG` trong callback).
   - Khi `oom_count` tăng, vòng lặp chính lập tức ghi `ESP_LOGE("kit_memory", ...)` với kích thước và capability gây lỗi.
3. **Mở rộng `kit_memory` Telemetry (mỗi 30 s + cảnh báo khi vượt mức):**
   - Bổ sung `free_int`, `largest_dma`, `min_psram`, `oom_cnt`, `stack_face` (đọc từ `kit_face` qua `face_worker::snapshot()`), `pressure=NORMAL|WARN|CRIT`.
4. **Giảm tải an toàn (Graceful Degradation):**
   - Ở mức `kWarning`/`kCritical`: ghi cảnh báo định kỳ (rate-limit 30 s), từ chối OTA sớm với mã rõ ràng; ở mức `kCritical` chặn tự động mở Portal (chỉ mở nếu người dùng giữ nút `BOOT` cứu hộ chủ động). Áp lực được đo trước lần tự mở Portal đầu tiên lúc boot.
   - **Vòng đời Portal (Cách B — áp dụng chung cho mọi profile gồm cả `default` WebSocket):** `WifiMachine::portal` khởi tạo `false`. Kit chỉ tự mở AP khi chưa có Wi-Fi đã lưu, mất mạng từ 60 giây hoặc cấu hình thử hết hạn; người dùng giữ `BOOT` 3 giây để mở (kể cả khi cần đổi địa chỉ server trên bản `default` WebSocket). Đã mở thì giữ đến reboot. Nếu yêu cầu tự mở AP từng bị hoãn do `CRIT` và Wi-Fi hồi phục (`got_ip`) trước khi AP kịp mở (`!ap_on`), cờ `wifi.portal` được hủy để không tự mở muộn sau khi đã có mạng. Khi đã có Wi-Fi, Kit không mở AP và không dựng snapshot cJSON (0 Hz); `httpd`/`portal_dns` vẫn khởi động như Bước 1 ở mục 5. Trước mỗi lần chuẩn bị tự mở AP, `sync_portal()` luôn lấy mẫu áp lực bộ nhớ mới.

---

### Tầng 4 — Cổng Kiểm Soát Tự Động (CI & Hardware Gates)

1. **Nâng cấp [scripts/verify-kit-console.py](../../scripts/verify-kit-console.py):**
   - Với `profile == "face"`:
     - Bắt buộc xác minh các cờ Kconfig tối ưu bộ nhớ thực sự có hiệu lực trong `sdkconfig` đã build (`CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y`, tắt `ESP_WIFI_IRAM_OPT` & `ESP_WIFI_RX_IRAM_OPT`, `LWIP_TCPIP_TASK_AFFINITY_CPU0=y`, `MQTT_TASK_CORE_SELECTION_ENABLED=y`, `SPIRAM_MALLOC_ALWAYSINTERNAL <= 4096`, `SPIRAM_MALLOC_RESERVE_INTERNAL=32768`).
     - Chạy `python -m esp_idf_size --format=json` trên linker map. Tổng IRAM trong SRAM bằng `used_iram + diram_text`, giới hạn `86.016 B`. Giữ ngưỡng trống `195.000 B` cho DIRAM và `450.000 B` cho Flash `ota_0`. Dùng kích thước ảnh app thực cho Flash.
     - Ghi các số đo `iram_*`, `diram_*`, `sram_iram_used_bytes`, `memory_limits`, `memory_budget_status` và `memory_violations` vào `verification-face.json`. Nếu vượt ngưỡng, vẫn xác minh ảnh, phân vùng, cách ly firmware và model trước khi ghi manifest và báo lỗi.
2. Job `firmware-face` trong [workflow CI](../../.github/workflows/ci.yml) lưu cache component ngay sau khi chuẩn bị dependency, build bằng ESP-IDF 5.4.3, rồi xuất bảng số đo và artifact JSON.
3. [Cổng UART local](../../firmware/kit-console/README.md#kiểm-tra-bộ-nhớ-trên-bo-thật) kiểm tra phiên steady-state có mốc chạy MFN, các ngưỡng heap/DMA, lỗi cấp phát và drift PSRAM. Chạy lại trên từng bản firmware cần nghiệm thu.

### Kết quả build tĩnh B0.0 (07/12/2026)

Đo bằng `verification-face.json` của build Face ESP-IDF 5.4.3 trước và sau B0.0 (gồm bản sửa Portal Cách B và cổng OTA hai bước). Chỉ là số đo tĩnh; heap runtime chưa đo trên bo.

| Chỉ số | Trước (`e5ada34`) | Sau B0.0 | Chênh lệch | Ngưỡng |
|---|---:|---:|---:|---:|
| `sram_iram_used_bytes` | `82.898 B` | `82.950 B` | `+52 B` | `≤ 86.016 B` |
| `diram_used_bytes` | `136.163 B` | `124.455 B` | `−11.708 B` | — |
| `diram_free_bytes` | `205.597 B` | `217.305 B` | `+11.708 B` | `≥ 195.000 B` |
| `app_bytes` | `3.672.864 B` | `3.609.520 B` | `−63.344 B` | — |
| `app_free_bytes` | `455.904 B` | `519.248 B` | `+63.344 B` | `≥ 450.000 B` |
| `memory_budget_status` | `PASS` | `PASS` | | |

DIRAM tĩnh giảm chủ yếu do dời bộ đệm của `mqtt_transport.cpp` sang PSRAM: `mqtt_transport.cpp.obj` giảm từ `12.802 B` xuống `1.094 B` (`esp_idf_size --files`). Flash giảm nhờ các cờ cắt LVGL, TLS và Wi-Fi Enterprise; chưa tách số theo từng cờ. IRAM tăng 52 B vì callback OOM ghi thêm `last_size`, `last_caps` và mốc `last_oom_ms`. Buffer Wi-Fi tĩnh (`STATIC_RX` 16→6, `STATIC_TX` 16→10, khoảng 16 KiB) cấp lúc `esp_wifi_init()` nên chỉ thấy trên heap runtime, không nằm trong bảng này.

Build Face sạch ở mục 2.2 đạt Kconfig và cả ba ngưỡng Cổng 1. So với build ở mục 2.1, `.iram0.text` giảm 16.736 B. IRAM riêng vẫn còn 1 B vì phần mã thực thi tiếp tục sang DIRAM. Số đo vùng riêng được giữ trong báo cáo để đối chiếu.

---

## 5. Ba quyết định cần chốt ngay khi bắt đầu triển khai

1. **Ngưỡng `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL`:**
   - **`2048` B (Khuyến nghị):** Thu hồi RAM nội và giảm phân mảnh tối đa trên Octal PSRAM 80 MHz.
   - **`4096` B (Thận trọng):** Giữ các khối `2–4 KiB` ở RAM nội, thu hồi ít hơn khoảng `10–15 KiB`.
2. **Vòng đời `httpd` (`6 KiB`) + `portal_dns` (`3 KiB`):**
   - **Bước 1 (Khuyến nghị — ít rủi ro):** Giữ khởi động như cũ, chỉ tắt `update_snapshot()` 20 Hz khi Portal đóng và gỡ biến lớn khỏi stack. Nếu đo trên bo đạt `min_internal > 100 KiB` và `largest_internal > 64 KiB` thì không cần thêm độ phức tạp bật/tắt socket động.
   - **Bước 2 (Tùy chọn nếu vẫn cần thêm ~9–11 KiB):** Bật/tắt động `httpd` + `portal_dns` theo trạng thái `portal(bool enabled)` kèm kiểm thử đóng/mở lặp lại không rò socket.
3. **Thứ tự triển khai khuyến nghị:** Làm trọn **Tầng 1 → Tầng 4** trên máy (build/verify + host tests đạt 100%) trước, sau đó mới xin phép nạp app-only `ota_0 (0x20000)` lên bo thật để đo đối chứng ≥ 10 phút và test OTA.

---

## 6. Checklist Triển khai & Kiểm chứng

### 6.1. Triển khai mã & cấu hình
- [x] Sửa [scripts/firmware.py](../../scripts/firmware.py) (tái tạo `sdkconfig` sạch khi `sdkconfig*.defaults` đổi) + thêm test trong [scripts/test_firmware_registry.py](../../scripts/test_firmware_registry.py).
- [x] Cập nhật [firmware/kit-console/sdkconfig.face.defaults](../../firmware/kit-console/sdkconfig.face.defaults).
- [x] Thêm `firmware/kit-console/core/memory_guard.hpp` + `firmware/kit-console/test/memory_guard_test.cpp` và nối vào `tests/host/run.sh`.
- [x] Cập nhật `app.cpp` (tách `log_memory_health()`, chặn `update_snapshot()` khi Portal đóng, OOM callback ghi `last_size`/`last_caps`, pool 4 slot `Event` trên PSRAM cho `post()`, cấp tạm trên PSRAM cho `provision_handler()` và mảng quét Wi-Fi, chặn tự mở Portal khi `CRIT`).
- [x] Cập nhật `mqtt_transport.cpp` (chuyển buffer task lớn sang PSRAM qua `heap_caps_malloc_prefer`), `ota_updater.cpp` (`read_chunk` ưu tiên PSRAM ở profile Face / RAM nội ở profile MQTT qua `heap_caps_malloc_prefer`, cổng hai bước cho phép `WARN`, reboot khi lỗi sau khi task chạy ở profile Face và log `OTA_LOW_MEMORY` kèm `reasons`), `face_worker.hpp/.cpp` (đo `stack_face` 1 Hz, chặn `extract()` trong cooldown) và `face_service.cpp` (`cosine()` dùng `float`).
- [x] Nâng cấp [scripts/verify-kit-console.py](../../scripts/verify-kit-console.py) với cổng Kconfig + cổng IRAM/DIRAM/Flash.
- [x] Thêm workflow build Face và parser UART cục bộ.

### 6.2. Kiểm thử trên máy (chưa chạm phần cứng)
- [x] `bash tests/host/run.sh` (ASan/UBSan PASS 100%).
- [x] `python3 -m unittest scripts/test_firmware_registry.py` và `python3 -m unittest discover -s scripts -p test_kit_memory.py` (PASS 100%).
- [x] Build & verify đủ 4 cấu hình:
  - `python3 scripts/firmware.py build kit_console`
  - `python3 scripts/firmware.py build kit_console --profile mqtt`
  - `python3 scripts/firmware.py build kit_console --profile face`
  - `python3 scripts/firmware.py build face_recognition --profile b4`
- [x] Đối chiếu bảng `idf.py size` trước/sau (tổng IRAM trong SRAM ≤ 86.016 B, DIRAM trống ≥ 195.000 B, `ota_0` trống ≥ 450.000 B).
- [x] Lint/Format: `clang-format --dry-run --Werror` trên các tệp C++ đã sửa, `ruff` trên `scripts/verify-kit-memory-uart.py` & `scripts/test_kit_memory.py`, và `shellcheck` trên `tests/host/run.sh` đều PASS.

### 6.3. Nghiệm thu trên bo ESP32-S3 thật *(đã chạy ngày 07/12/2026)*
- [x] Đọc chỉ-đọc `otadata (0xD000)` xác nhận `ota_0` active; nạp app-only `0x20000` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` (SHA-256 vùng bảo vệ `0x00000–0x1FFFF` trùng khớp 100%).
- [x] **Đo Steady-State ≥ 10 phút** (`21` mẫu / `600,4 s`, `mfn_ready` tại `2.857 ms`, log lưu `.local/kit-console/lich-su/uart/uart-b0-0-steady-20261207.log` với `umask 077`):
  - **Đạt:** `min_internal = 88.879 B` (`≥ 80 KiB`), `free_internal ≈ 118,1 KiB`, `oom_cnt = 0`, `min_stack_free = 6.412 B`, `min_mqtt_stack_free = 3.024 B`, `min_stack_face = 8.572 B` (đều `≥ 1.536 B`).
  - **Đạt về rò rỉ PSRAM:** `free_psram = 3.141.068 → 3.141.088 B` (`+20 B`, phẳng suốt 8,5 phút cuối — giải tỏa hoàn toàn nghi vấn `-53.168 B`), nhưng `verify-kit-memory-uart.py` báo FAIL do đang kiểm tra chặt `drift != 0`.
  - **Chưa đạt (Tech Debt `TD-B0-1`):** `largest_internal = 31.744 B` (`< 51.200 B`) và `largest_dma = 31.744 B` (`< 36.864 B`) do phân mảnh RAM nội.
- [x] **Đo Stress biên Portal & LCD:** boot `STA` không mở AP, giữ `BOOT` 3 s mở Portal + quét Wi-Fi (`oom_cnt = 0`), ngắt Wi-Fi 60 s tự mở AP và tự nối lại — **PASS**.
- [x] **OTA qua Wi-Fi (đã nghiệm thu ngày 08/12/2026 sau khi đổi cổng `ota_postpause_ready()`):**
  - *07/12/2026 (trước khi sửa cổng):* thử `0.1.0-ota → 0.1.1-b00` bị chặn ở `0%` với `OTA_LOW_MEMORY` do `largest_internal = largest_dma = 31.744 B` (`WARN`).
  - *08/12/2026 (sau khi bỏ chặn `WARN`, ưu tiên PSRAM cho `read_chunk`, tự reboot khi lỗi sau khi task chạy, log `.local/kit-console/lich-su/uart/uart-b0-0-ota2-20261208.log`):* đạt trọn **2 lượt OTA hai chiều `ota_0 → ota_1 → ota_0`** (`0.1.0-ota2 ↔ 0.1.1-ota2`, `3.624.128 B`, tải + ghi **`~75–78 s`**, `free_internal = 137,2–137,9 KiB`, `min_internal = 88,9–89,0 KiB`, `oom_cnt = 0`, tự kiểm `PENDING_VERIFY → VALID`, `CAM_INIT_OK`) và **ca lỗi giả lập `OTA_HTTP_ERROR`** (`HTTP 530` khi dừng tunnel): báo `failed`, giữ `working=true` không bật camera trước reboot, tự khởi động lại sau **`3,01 s`** về đúng slot cũ `ota_0 (VALID)`, `CAM_INIT_OK`, `oom_cnt = 0`.
- [x] Cập nhật số liệu thực đo và nợ kỹ thuật vào mục 6.4 bên dưới và [Sổ tiến độ](../plans/ke-hoach-ket-noi-server-rieng.md).

### 6.4. Nợ kỹ thuật (Tech Debt) và cập nhật sau 16/12/2026
1. **`TD-B0-1` — Phân mảnh RAM nội (`31.744 B`) — ĐÃ XỬ LÝ & NGHIỆM THU TRÊN BO THẬT (16/12/2026):**
   - **Gốc rễ đã chứng minh bằng `heap_caps_print_heap_info` ở 6 mốc boot và `after_mfn_ready`:** với `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=2048`, các đối tượng C++ nhỏ của ESP-DL (`+1.738` khối) băm vùng DIRAM chính `0x3fca6180` thành `228` lỗ phân mảnh khiến khối liền lớn nhất chỉ còn `18.944 B`; `httpd` + `portal_dns` chiếm thêm `14.292 B`; vùng dự phòng `0x3fcad318` gánh `30.720 B` DMA camera nên mọi truy vấn `largest_*` đều kẹt ở `31.744 B` của vùng DRAM phụ `0x3fcf0000`.
   - **Giải pháp đã triển khai:** hạ `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL=0` trong [sdkconfig.face.defaults](../../firmware/kit-console/sdkconfig.face.defaults) và thực hiện **Bước 2** (bật/tắt động `httpd` + `portal_dns` theo `portal(bool enabled)` qua `http_stop()` / `dns_stop()`).
   - **Kết quả đo thực tế 601,34 s (21 mẫu sau `mfn_ready`, log `.local/logs/2026-12-16-heapdiag/uart-10min-opt-2.log`):** `min_internal = 182.371 B` (`≥ 80 KiB`), `largest_internal = largest_dma = largest_main = 88.064 B` (`≥ 50 KiB` / `≥ 36 KiB`), `0x3fca61e0` còn `3` lỗ phân mảnh (`187` alloc blocks), vùng dự phòng DMA 32 KiB còn nguyên `0 B` allocated, `pressure = NORMAL`, `oom_cnt = 0`. Thời gian nhận diện đo thực tế `detect_ms = 51–62 ms`, `extract_ms = 397–438 ms`, tổng `total_ms = 453–498 ms/khung` (không suy giảm đáng kể).
   - **Nghiệm thu Portal động trên bo thật:** giữ `BOOT` 3 s mở thành công AP `Kit-xxxx`, `httpd` và `portal_dns` phục vụ trang `192.168.4.1` và nhận cấu hình MQTT bình thường (chưa kiểm thử đóng/mở lặp lại nhiều vòng trong cùng một phiên boot).
2. **`TD-B0-2` — Điều kiện `psram_drift_bytes != 0` trong `scripts/verify-kit-memory-uart.py` — ĐÃ XỬ LÝ (17/12/2026):**
   - Khi `ALWAYSINTERNAL=0`, bộ đệm mạng/MQTT tức thời `260 B` chuyển sang PSRAM và chu kỳ `PresenceDelivery::heartbeat_ms = 15 s` đôi khi đồng pha với chu kỳ `log_memory_health()` (`30 s`), khiến `free_psram` dao động phẳng giữa `3.069.264 B` (rỗi) và `3.069.004 B` (khi đang chờ `PUBACK`, rồi tự hồi về `3.069.264 B`). Phép trừ hai đầu cửa sổ `samples[-1] - samples[0]` vì vậy ghi nhận `−228 B` (và trước đó là `+20 B` / `+40 B`) dù không có rò rỉ.
   - **Giải pháp đã triển khai:** giữ trường `psram_drift_bytes` để đối chiếu và thay điều kiện `drift != 0` bằng `analyze_psram()` với 5 bất biến fail-closed: (1) đỉnh 3 đoạn không giảm (`early_peak <= middle_peak <= late_peak`), (2) trung vị nửa sau không giảm (`late_median >= early_median`), (3) độ sụt tức thời so với `running_peak` `≤ 2.048 B`, (4) tối đa `2` mẫu liên tiếp thấp hơn mức nền ở giữa cửa sổ, (5) tối đa `1` mẫu cuối liên tiếp thấp hơn mức nền.
   - **Kết quả đối chiếu:** chạy lại `python3 scripts/verify-kit-memory-uart.py .local/logs/2026-12-16-heapdiag/uart-10min-opt-2.log` cho **`Cổng UART PASS`** (`psram_drift_bytes = -228`, `psram_baseline_drift_bytes = 0`, `psram_median_drift_bytes = 0`, `psram_max_transient_dip_bytes = 260`, `psram_max_dip_streak = 2`, `psram_trailing_dip_samples = 1`); bộ test `scripts/test_kit_memory.py` mở rộng đạt `10/10`.

---

## 7. Quy trình Chẩn đoán Nhanh khi gặp Sự cố Bộ nhớ (Troubleshooting Playbook)

| Triệu chứng | Dấu hiệu nhận biết trong log UART | Hành động kiểm tra & xử lý |
|---|---|---|
| **Vượt ngân sách mã IRAM hoặc linker báo `IRAM0 segment data does not fit`** | `sram_iram_used_bytes > 86016` trong verifier, hoặc linker báo vượt vùng nhớ | Xem linker map và `python -m esp_idf_size --archives` để tìm thư viện tăng kích thước, kiểm tra `ESP_WIFI_IRAM_OPT` và các hàm `IRAM_ATTR` mới. |
| **`OTA_LOW_MEMORY`** | Log `kit_ota` / MQTT result | Đối chiếu `free_int` và `largest_int` lúc `pause_for_ota()` hoàn tất; kiểm tra xem `cam::deinit()` đã trả `30,7 KiB` DMA chưa và có heap churn nào đang chạy song song không. |
| **`CAM_INIT` thất bại sau khi recovery** | `esp_camera_init failed` / `ESP_ERR_NO_MEM` | Kiểm tra `largest_dma` trong `kit_memory`: phải `≥ 31 KiB` liên tục. Nếu thấp hơn, rà soát các cấp phát `MALLOC_CAP_INTERNAL` gây phân mảnh. |
| **`oom_cnt > 0` trong `kit_memory`** | `ESP_LOGE("kit_memory", "CẢNH BÁO OOM: ...")` | Xem `last_size` và `last_caps` (`0x1000` = `SPIRAM`, `0x0800` = `INTERNAL`, `0x0008` = `DMA`) để xác định ngay vùng RAM nào bị thiếu. |
| **`free_psram` giảm đều qua nhiều mốc 30 s** | Drift âm liên tục sau khi `MFN_S8_V1` đã load | Kiểm tra vòng đời `cam::Frame` (RAII `esp_camera_fb_return`), `cJSON_Delete`, `lv_label_set_text`, và `capacity()` của `std::vector`/`std::deque`/`std::string` trong `face_worker.cpp` và `mqtt_transport.cpp`. |
| **Cấu hình `sdkconfig.face.defaults` không có tác dụng** | `verify-kit-console.py` báo thiếu cờ Kconfig | Build qua `scripts/firmware.py build kit_console --profile face` rồi kiểm tra `build-face/config/sdkconfig.json` và phụ thuộc Kconfig của cờ bị thiếu. |
