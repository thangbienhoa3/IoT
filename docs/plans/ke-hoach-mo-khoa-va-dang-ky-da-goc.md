# Nhiệm vụ tuần sau: Lệnh mở khóa cửa và đăng ký khuôn mặt đa góc có hướng dẫn

Ngày lập: 05/12/2026.  
Lịch đề xuất: **Thứ 2, 07/12/2026 → Chủ nhật, 13/12/2026** (giờ Việt Nam).  
Trạng thái: **Chưa bắt đầu** (tài liệu nhiệm vụ & kế hoạch nghiên cứu/triển khai; chưa thay đổi mã nguồn, database hay phần cứng).

## 1. Bối cảnh và ràng buộc hiện tại

Đối chiếu trạng thái dự án tại ngày 05/12/2026 ([sổ tiến độ](ke-hoach-ket-noi-server-rieng.md)):

- Bản `kit_console --profile face` (hiển thị tên tiếng Việt trên LCD, `FaceStore` HMAC, camera OV3660, MQTT/TLS v1.1, OTA) đã nạp app-only lên bo ESP32-S3 thật và boot ổn định (`ota_0`, `state=VALID`, `panic=0`, `brownout=0`, TLS xác thực thành công).
- **Ngân sách tài nguyên thực đo cần tuân thủ nghiêm ngặt:**
  - `ota_0`: `3.722.432 / 4.128.768 B` (còn dư **`406.336 B`**).
  - **IRAM tĩnh:** `16.383 / 16.384 B` (chỉ còn **`1 B`** — tuyệt đối không thêm mã `IRAM_ATTR`).
  - **RAM nội lúc chạy (Wi-Fi + TLS + OV3660 + Face AI, đo 65 s ngày 05/12/2026):** `min_internal = 18.775 B` (~18,3 KiB), `largest_internal = 12.800 B` (~12,5 KiB), `free_psram = 3.149.756 B` (~3,00 MiB, giảm `53.168 B` từ `31 s` → `61 s` — cần đo dài hơn để xác minh không rò rỉ). Mức `largest_internal = 12.800 B` đang thấp hơn ngưỡng `ota_updater.cpp` (`internal_heap_floor = 64.000 B`, `largest ≥ 14.336 B`) nên **OTA qua Wi-Fi sẽ bị từ chối với `OTA_LOW_MEMORY`** nếu chưa tối ưu RAM nội trước.
- **Phần cứng & an toàn bắt buộc giữ:**
  - Giữ nguyên 9 chân LCD/loa (`38, 20, 19, 47, 21, 45, 39, 40, 41`), 14 chân camera OV3660 (`4–13, 15–18`), `GPIO0 (BOOT)`, `GPIO48 (LED)` và UART0.
  - Giữ nguyên `partitions.csv` (layout B4.0), `KFDB v1` / `face_store` và luật cấm `esp_vfs_spiffs_register`.
  - Nhận diện khuôn mặt **không phải cơ chế chống giả mạo** (ảnh/video); mọi quyết định mở khóa phải tách riêng **danh tính** với **quyền truy cập** (`access_permissions`) và ghi nhật ký minh bạch (`access_events`).

---

## 2. Nhiệm vụ 0 (Nền tảng bắt buộc) — Tối ưu RAM nội, IRAM và đánh giá tăng tốc nhận dạng

> **Đặc tả đầy đủ & kế hoạch 4 tầng phòng trừ tràn RAM:** xem chi tiết tại [Đặc tả quản lý bộ nhớ ESP32-S3](../reference/dac-ta-quan-ly-bo-nho-esp32s3.md) (thực trạng đo `.map`/UART, 7 nguyên nhân gốc rễ, ngân sách bộ nhớ cứng, cấu hình Kconfig đã xác minh, guardrails runtime và cổng CI).

### Mục tiêu
Khôi phục biên an toàn cho RAM nội (`min_internal > 80 KiB`, `largest_internal > 50–64 KiB`) và IRAM tĩnh (giải phóng khỏi ngưỡng còn `1 B`) để đảm bảo OTA qua Wi-Fi, TLS reconnect, portal và hai nhiệm vụ chính phía dưới chạy ổn định.

### Các hạng mục tối ưu RAM nội & IRAM (trong `firmware/kit-console/sdkconfig.face.defaults`)
1. **Bật `CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y`:** đẩy bộ đệm động Wi-Fi/lwIP sang PSRAM (`~3 MiB` đang trống) — dự kiến thu hồi ~`30–50 KiB` RAM nội.
2. **Giảm `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL` từ `16384` → `4096` (hoặc `2048`):** giảm việc đẩy các khối nhỏ `< 16 KiB` của ESP-DL/LVGL/cJSON/HTTPD vào RAM nội — dự kiến thu hồi ~`25–45 KiB` RAM nội và giảm phân mảnh `largest_internal`.
3. **Tắt `CONFIG_ESP_WIFI_IRAM_OPT=n`, `CONFIG_ESP_WIFI_RX_IRAM_OPT=n` và giảm `CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM=6`:** giải phóng ~`15–25 KiB` IRAM/DIRAM tĩnh và ~`6 KiB` RAM nội (vẫn dư băng thông cho MQTT JSON và OTA).
4. **Tắt thành phần không dùng ở profile Face:** `CONFIG_MBEDTLS_TLS_SERVER=n`, `CONFIG_MQTT_TRANSPORT_WEBSOCKET=n`, `CONFIG_MQTT_TRANSPORT_WEBSOCKET_SECURE=n`.
5. **Ràng buộc an toàn tuyệt đối:**
   - **Không** đặt stack của task `kit_face` (`16 KiB`) hoặc `kit_ota` (`12 KiB`) trong PSRAM vì cả hai đều ghi SPI Flash (`FaceStore`/NVS/OTA — cache PSRAM bị khóa khi ghi flash).
   - Giữ `CONFIG_SPIRAM_MALLOC_RESERVE_INTERNAL=32768` để bảo toàn RAM DMA cho Camera (`30,7 KiB`) và LCD (`9,6 KiB`).

### Đánh giá đã chốt về ý tưởng “precompute embedding trong RAM nội”
- **Không chuyển bảng embedding đã đăng ký sang RAM nội:** các mẫu trong `FaceStore` đã được precompute + chuẩn hóa L2 sẵn từ lúc enroll và nằm gọn trong PSRAM (`≤ 64 KiB`); bước so khớp cosine `≤ 32` mẫu hiện chỉ tốn **`< 1 ms`** (`< 0,4%` tổng thời gian), trong khi trích xuất `MFN_S8_V1` cho khuôn mặt mới trước camera chiếm **`~251 ms`** (`~85%`). Chuyển bảng mẫu sang RAM nội gần như không tăng tốc mà lại làm cạn RAM nội.
- **Không ép RAM nội làm Tensor Arena lớn cho `MFN_S8_V1`:** tổng thời gian nhận diện `~290 ms` đã đủ nhanh cho kiểm soát cửa; ưu tiên giữ RAM nội cho độ ổn định Wi-Fi/TLS/OTA.
- **Hướng tối ưu tốc độ nhận dạng không tốn RAM nội (cân nhắc làm kèm):**
  - Chặn gọi `extract()` (`MFN_S8_V1`, `251 ms`) trong [face_worker.cpp](../../firmware/kit-console/main/face_worker.cpp#L561-L578) khi đang nằm trong khoảng cooldown `watch_gap_ms` (5 giây).
  - Đổi phép `cosine()` trong [face_service.cpp](../../firmware/kit-console/core/face_service.cpp#L32-L38) từ `double` sang `float` để tận dụng FPU phần cứng 32-bit của ESP32-S3 (giữ đạt toàn bộ host test).
  - Đánh giá pre-warm `MFN_S8_V1` lúc boot nếu muốn lượt nhận mặt đầu tiên không bị trễ thêm do lazy-load PSRAM.

### Đầu ra kỳ vọng của Nhiệm vụ 0
- [ ] Cập nhật `sdkconfig.face.defaults`, build & verify PASS cả 3 profile (`default`, `mqtt`, `face`) với IRAM trống `> 10 KiB`.
- [ ] Đo lại trên bo thật ≥ 3 phút (ít nhất 4–5 mốc `kit_memory`): `min_internal > 80 KiB`, `largest_internal > 50 KiB`, xác nhận `free_psram` ổn định (không tụt đều theo thời gian) và cổng `OTA_LOW_MEMORY` không còn bị kích hoạt.

---

## 3. Nhiệm vụ 1 — Nghiên cứu và triển khai phần lệnh mở khóa cửa

> **Kế hoạch triển khai chi tiết (08/12/2026):** [ke-hoach-door-unlock.md](ke-hoach-door-unlock.md).

### Mục tiêu
Thiết kế và từng bước triển khai cơ chế điều khiển khóa cửa an toàn, có kiểm chứng đầu cuối, trước hết từ lệnh điều khiển hợp lệ (`door.unlock`) và làm nền cho luồng mở cửa theo khuôn mặt + quyền truy cập.

### Các hạng mục nghiên cứu bắt buộc trước khi viết mã

1. **Phân tách hai luồng mở khóa và phạm vi đợt đầu:**
   - **Luồng 1 (Mở khóa theo lệnh từ Web Console — `door.unlock`):** Quản trị viên đã đăng nhập, có quyền sở hữu kit, bấm mở cửa có xác nhận → Backend kiểm tra quyền & trạng thái kit → phát lệnh MQTT `door.unlock` → ESP32 kiểm tra hợp lệ và kích ngõ ra khóa trong thời gian giới hạn.
   - **Luồng 2 (Mở khóa cục bộ khi nhận diện khớp):** Tách thành bước sau khi chốt xong đồng bộ bảng quyền (`access_permissions`: `active`/`revoked`, khoảng hiệu lực `[valid_from, valid_until)`), chính sách khi mất mạng (offline policy) và chế độ kết hợp PIN nếu cần. Không mặc định "khớp mặt = mở cửa".
2. **Hợp đồng MQTT v1.2 (hoặc mở rộng v1.1) cho `door.unlock`:**
   - Ràng buộc bảo mật bắt buộc:
     - Có `target_boot_id`, `issued_at`, `command_expires_at` ngắn (đề xuất `5–10 giây`), bắt buộc `clock_synced = true`.
     - Chống phát lại / giao trùng QoS 1: cache `command_id` + kiểm tra cùng nội dung, **tuyệt đối không kích mở lần hai** khi broker gửi lại hoặc sau reconnect/reboot.
     - Giới hạn cứng `duration_ms` (ví dụ `500 – 5.000 ms`) ở cả Backend lẫn Firmware; có bộ hẹn giờ an toàn tự ngắt khóa dù tác vụ khác bị trễ.
     - Không thực thi khi đang chạy `OTA` (`ota_active` / `ota_verifying`) hoặc khi có xung đột an toàn.
   - Trạng thái trả về qua `results` và ghi nhận DB: phân biệt rõ `relay_triggered` (đã xuất tín hiệu kích mở) với cảm biến cửa mở vật lý (chưa có công tắc từ ở bản đầu), ghi đúng vào `device_commands` và `access_events` theo [database.md](../reference/database.md).
3. **Phần cứng ngõ ra khóa và hành vi khi mất điện / khởi động lại:**
   - Khảo sát thực tế trên bo MY_ESP32-S3-CAM các chân còn trống ngoài LCD/loa/camera/BOOT/LED/UART0 (lưu ý `GPIO14` được ghi là `LAMP_GPIO` trong source vendor nhưng chưa xác minh tự do toàn mạch).
   - Kiểm tra trạng thái strapping pin và xung glitch khi cấp nguồn/reset để đảm bảo **không tự nháy mở khóa lúc boot hoặc mất điện**.
   - Chốt phương án thử nghiệm an toàn ban đầu: mô phỏng bằng LED / ngõ ra kiểm thử trước khi nối module relay cách ly + khóa điện từ / chốt điện thật; chốt rõ chế độ **fail-safe** (mất điện mở) hay **fail-secure** (mất điện khóa) phù hợp ngữ cảnh đồ án.
4. **Hành vi khi mất mạng, mất broker hoặc lỗi DB:**
   - Mất mạng: lệnh `door.unlock` từ xa hết hạn và báo thất bại, không xếp hàng để tự mở cửa muộn khi có mạng lại.
   - Lỗi DB: không gửi lệnh mở nếu Backend không ghi được bản ghi kiểm toán/outbox trong transaction; sự kiện mở cửa từ kit giữ trong outbox hữu hạn chờ ACK sau COMMIT.

### Đầu ra kỳ vọng của Nhiệm vụ 1
- [ ] Tài liệu đặc tả hợp đồng `door.unlock` + quyết định GPIO/mạch relay + bảng trạng thái lỗi/mất điện/mất mạng (bổ sung vào [kit-console-mqtt-protocol.md](../reference/kit-console-mqtt-protocol.md)).
- [ ] Module core C++17 kiểm tra hợp lệ, giới hạn `duration_ms`, chống lặp và state machine khóa + host test ASan/UBSan.
- [ ] Triển khai mức mô phỏng an toàn (hoặc ngõ ra đã kiểm chứng không glitch) ở Firmware + API/UI có xác nhận 2 bước ở Web Console + test tích hợp MariaDB/TLS MQTT.
- [ ] Bảng kịch bản kiểm thử trên bo thật (chỉ nạp khi được phép).

---

## 4. Nhiệm vụ 2 — Nghiên cứu phương án tối ưu độ chính xác nhận diện bằng đăng ký đa góc có hướng dẫn

> **Đã chốt (09/12):** chọn **5 góc** (`front` → `left` → `right` → `up` → `down`) lưu 5 mẫu riêng có `pose_tag`, phiên all-or-nothing trên ESP32 và ghi `KFDB v1` một lần. Chế độ `single` 1 góc vẫn giữ để đo đối chứng A/B. **Cập nhật 11/12:** kit `proto_v ≥ 2` bắt buộc `multi_5` (`MULTI_5_REQUIRED`), xem mục 55 của [kế hoạch kết nối server riêng](ke-hoach-ket-noi-server-rieng.md). Thiết kế: [đặc tả 5 góc](../superpowers/specs/2026-12-09-face-multi-angle-design.md). Kế hoạch: [kế hoạch triển khai](../superpowers/plans/2026-12-09-face-multi-angle.md). Phần mềm (core C++17, firmware, MQTT v1.2, MariaDB v8, Backend, Web) đã build và chạy host test. **Chưa kiểm chứng trên bo thật:** dấu `kYawSign` với OV3660, ngưỡng góc, nạp app-only `ota_0`, đo A/B 1 góc/5 góc và `kit_memory` ≥ 5 phút. Các mục "3 góc" bên dưới là ghi chép nghiên cứu ban đầu.

### Mục tiêu
Cải thiện tỷ lệ nhận diện đúng (TAR) và giảm bỏ sót khi người dùng đứng lệch góc nhẹ hoặc thay đổi ánh sáng bằng quy trình **chụp nhiều ảnh ở nhiều góc độ có hướng dẫn trực quan trên LCD/Web**, tận dụng tối đa phần cứng và model ESP-DL hiện có mà không tăng tải RAM nội/IRAM.

### Căn cứ kỹ thuật hiện có trong mã nguồn
- Model phát hiện `MSRMNP_S8_V1` hiện đã trả về **5 điểm đặc trưng khuôn mặt (`face.keypoint.size() == 10`)**: mắt trái, mắt phải, đầu mũi, khóe miệng trái, khóe miệng phải ([face_worker.cpp](../../firmware/kit-console/main/face_worker.cpp#L510)).
- Kho `FaceStore` hiện hỗ trợ sẵn `max_templates_per_user = 5` và `max_templates = 32` ([face_service.hpp](../../firmware/kit-console/core/face_service.hpp#L14-L32)).
- `EnrollHoldTracker` hiện mới kiểm tra 1 khung đứng yên 3 giây (lấy 3 mẫu liên tiếp cùng một tư thế chính diện) rồi lưu 1 mẫu duy nhất.

### Các hạng mục nghiên cứu cần thực hiện

1. **Ước lượng góc mặt gọn nhẹ từ 5 keypoints (không thêm model mới):**
   - Nghiên cứu công thức hình học thuần C++17 (tốn ~0 byte RAM, <0,1 ms) từ 5 điểm `keypoint`:
     - **Yaw (xoay trái / xoay phải):** độ lệch ngang của đầu mũi so với trung điểm hai mắt (chuẩn hóa theo khoảng cách hai mắt `inter_ocular_dist`).
     - **Pitch (ngẩng / cúi nhẹ):** tỷ lệ khoảng cách dọc `(mũi - mắt)` trên `(miệng - mũi)`.
     - **Roll (nghiêng đầu):** độ dốc đoạn nối hai mắt (dùng để từ chối ảnh nghiêng quá ngưỡng).
   - Xác định dải ngưỡng thực nghiệm cho từng tư thế mục tiêu (ví dụ bộ **3 góc cơ bản**: `Thẳng` → `Xoay trái nhẹ ~15–20°` → `Xoay phải nhẹ ~15–20°`; hoặc mở rộng **5 góc**: thêm `Ngẩng nhẹ` / `Cúi nhẹ`).
2. **Đánh giá 2 chiến lược lưu trữ & đối chiếu mẫu (Trade-off độ chính xác vs sức chứa kho `32` mẫu):**
   - **Phương án A — Lưu đa mẫu theo từng góc (Multi-template):**
     - Mỗi người lưu 3 mẫu (3 góc) hoặc 5 mẫu (5 góc) trong `FaceStore` hiện có (không đổi `KFDB v1`).
     - Ưu điểm: giữ nguyên đặc trưng biên ở các góc nghiêng, khớp trực tiếp bằng cosine max-pool sẵn có trong `FaceService`.
     - Hạn chế: tổng kho `32` mẫu chỉ chứa tối đa `10` người (nếu 3 mẫu/người) hoặc `6` người (nếu 5 mẫu/người).
   - **Phương án B — Tổng hợp/chọn lọc đa góc (Multi-pose prototype hoặc 1 chính diện + 2 góc nghiêng):**
     - So sánh thực nghiệm giữa (i) 1 mẫu chính diện hiện tại, (ii) trung bình chuẩn hóa L2 từ nhiều góc (1 slot/người), và (iii) 3 mẫu đa góc tách biệt (3 slot/người).
   - **Kiểm tra chất lượng & chống nhiễu mẫu:**
     - Lọc khung hình mờ/nhỏ/lệch tâm/nhiều mặt.
     - Kiểm tra độ nhất quán trong cùng 1 góc (2 khung liên tiếp cosine cao) và độ đa dạng giữa các góc (không để 3 góc chụp trùng y hệt 1 tư thế), đồng thời đảm bảo mọi mẫu mới đều nhất quán là cùng một người (cosine với mẫu chính diện không thấp bất thường để tránh người khác chen vào giữa phiên enroll).
3. **Trải nghiệm hướng dẫn trên LCD `240×240` và Web Console:**
   - Thiết kế luồng hướng dẫn từng bước trên `FaceIdIndicator` + nhãn tiếng Việt ngắn gọn:
     - Bước 1/3: `Nhìn thẳng vào camera` → giữ yên 1–1,5 s → báo xong bước 1.
     - Bước 2/3: `Quay nhẹ sang trái` → giữ yên → báo xong bước 2.
     - Bước 3/3: `Quay nhẹ sang phải` → giữ yên → lưu & tổng kết.
   - Đánh giá thời gian phiên (`capture_timeout_s` hiện tối đa `60 s` có đủ cho 3 góc không), cơ chế hủy sạch nếu hết giờ giữa chừng (không lưu nửa vời một phần mẫu làm lệch kho hoặc cần ghi rõ trạng thái giao dịch).
4. **Kế hoạch đo đối chứng thực nghiệm (Benchmark độ chính xác):**
   - Thu thập bộ đo thực tế trên bo (chỉ lưu số liệu điểm `score`/`margin`, không đưa ảnh mặt/embedding thật vào Git):
     - So sánh 1 góc vs 3 góc vs centroid trên các điều kiện: nhìn thẳng, quay trái/phải ~15–25°, ánh sáng yếu/ngược sáng, đeo/bỏ kính, và tập người lạ (kiểm soát FAR & `AMBIGUOUS`).
     - Kiểm tra xem `match_threshold = 0.55` và `match_margin = 0.08` hiện tại có cần tinh chỉnh khi tăng số mẫu/người hay không.

### Đầu ra kỳ vọng của Nhiệm vụ 2
- [ ] Báo cáo phân tích & chốt phương án (3 góc vs 5 góc, multi-template vs centroid, công thức ước lượng góc từ 5 keypoints và ngưỡng thực nghiệm).
- [ ] Đặc tả UX hướng dẫn trên LCD/Web và quy tắc giao dịch khi enroll nhiều góc (toàn bộ thành công hoặc hủy sạch).
- [ ] Bản mẫu hàm ước lượng pose + đánh giá đa góc thuần C++17 trong `core/` kèm unit test host ASan/UBSan (nếu chốt triển khai trong tuần).
- [ ] Bảng kịch bản đo đối chứng TAR/FAR/margin trên bo thật.

---

## 5. Lộ trình đề xuất theo ngày (07/12 – 13/12/2026)

| Ngày | Trọng tâm | Công việc cụ thể | Tiêu chí đạt |
|---|---|---|---|
| **T2 — 07/12** | **Nhiệm vụ 0 (Tối ưu RAM nội/IRAM) & chốt kiến trúc `door.unlock`** | - Áp dụng cấu hình tối ưu RAM nội/IRAM cho `sdkconfig.face.defaults`, đo `idf.py size` và kiểm tra trên bo thật (≥ 3 phút UART để xác nhận `min_internal > 80 KiB`, `largest_internal > 50 KiB`, `free_psram` ổn định).<br>- Kiểm tra sơ đồ chân trống thực tế của bo, chống glitch lúc boot/mất điện và chốt hợp đồng MQTT `door.unlock` (`TTL`, `target_boot_id`, `duration_ms`, chống lặp, `access_events`). | RAM nội/IRAM đạt ngưỡng an toàn cho OTA; có đặc tả `door.unlock` và phương án GPIO/an toàn điện. |
| **T3 — 08/12** | **Nghiên cứu Nhiệm vụ 2 (Pose & đa góc từ 5 keypoints)** | - Phân tích hình học yaw/pitch/roll từ 5 keypoints của `MSRMNP_S8_V1`.<br>- So sánh Phương án A (3 mẫu đa góc) vs Phương án B (centroid/chọn lọc) theo sức chứa `32` mẫu và cơ chế `FaceService::match`.<br>- Thiết kế máy trạng thái hướng dẫn 3 bước trên LCD + quy tắc rollback nếu timeout giữa chừng. | Có tài liệu thiết kế đa góc, ngưỡng yaw/pitch/roll dự kiến và chốt phương án lưu mẫu. |
| **T4 — 09/12** | **Triển khai Core + Host Test cho Nhiệm vụ 1 (`door.unlock`)** | - Viết logic kiểm tra lệnh, chống lặp/hết hạn và state machine khóa thuần C++17 trong `firmware/kit-console/core/`.<br>- Bổ sung test ASan/UBSan cho các ca: quá hạn, sai `boot_id`, clock chưa đồng bộ, QoS 1 giao trùng, đang OTA, `duration_ms` ngoài biên. | Toàn bộ host test ASan/UBSan PASS; không tăng IRAM và không chạm `KFDB v1`. |
| **T5 — 10/12** | **Backend, Web Console & Firmware cho `door.unlock`** | - Bổ sung API + UI xác nhận mở khóa (chỉ chủ sở hữu kit, có CSRF và kiểm toán `device_commands` / `access_events`).<br>- Nối driver ngõ ra kiểm thử trên Firmware ESP32-S3 với bộ hẹn giờ tự ngắt cứng.<br>- Build/verify 3 profile `kit_console` (`default`/`mqtt`/`face`), kiểm tra delta Flash/IRAM/DIRAM. | Build/verify ESP-IDF 5.4.3 PASS cả 3 profile; test tích hợp MariaDB + TLS MQTT PASS. |
| **T6 — 11/12** | **Triển khai Core + Host Test cho Nhiệm vụ 2 (Đa góc có hướng dẫn)** | - Viết bộ đánh giá pose 5 keypoints và tracker đăng ký đa bước thuần C++17 + unit test host (đủ ca thẳng/trái/phải/nghiêng quá mức/trùng góc/timeout hủy sạch).<br>- Nối thử luồng hướng dẫn 3 bước lên `face_worker.cpp` / `display.cpp` (hoặc tạo nhánh riêng nếu cần đo độc lập). | Host test ASan/UBSan PASS; build/verify profile `face` PASS, IRAM không tràn. |
| **T7 — 12/12** | **Nghiệm thu thực nghiệm trên bo ESP32-S3 thật** *(chỉ thực hiện khi bạn cho phép nạp)* | - Nạp app-only `ota_0` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`.<br>- Test `door.unlock`: đúng thời gian kích/tự ngắt, chống mở lặp, từ chối lệnh hết hạn, không glitch khi reset/boot.<br>- Test & đo đối chứng nhận diện 1 góc vs 3 góc đa hướng trên bo thật (ghi điểm `score`/`margin`, `min_internal`, `free_psram`). | Có log UART ngoài Git (`.local/`, `umask 077`) và bảng đối chứng số liệu thực tế. |
| **CN — 13/12** | **Tổng hợp kết quả & cập nhật tài liệu** | - Tổng hợp báo cáo kiểm thử, cập nhật [sổ tiến độ](ke-hoach-ket-noi-server-rieng.md) và [giao thức MQTT](../reference/kit-console-mqtt-protocol.md).<br>- Ghi rõ giới hạn còn lại (liveness/chống giả mạo, đồng bộ quyền offline, PIN dự phòng, cảm biến cửa vật lý) cho tuần kế tiếp. | Tài liệu đồng bộ với mã và số liệu đo; không lọt dữ liệu nhạy cảm hay ảnh/vector thật vào Git. |

---

## 6. Cổng nghiệm thu và rủi ro cần theo dõi

- **Rủi ro bộ nhớ nội (`min_internal = 18,3 KiB`, `largest_internal = 12,5 KiB`) và IRAM (`1 B` trống):** Phải hoàn tất Nhiệm vụ 0 trước khi thử OTA hoặc tích hợp tính năng mới; mọi thay đổi firmware đều phải đối chiếu lại `idf.py size` và `kit_memory` trên bo thật.
- **An toàn khóa vật lý:** Không nối trực tiếp khóa điện từ thật trước khi xác minh bằng LED/đồng hồ đo rằng chân điều khiển không xuất xung mở khi khởi động, reset hoặc mất kết nối Wi-Fi/MQTT.
- **Không nhập nhằng nhận diện với bảo mật chống giả mạo:** Mọi báo cáo và giao diện đều ghi rõ hệ thống chưa có liveness detection; nâng cao độ chính xác đa góc giúp giảm từ chối nhầm (FRR) nhưng cần đồng thời kiểm tra không làm tăng nhận nhầm người lạ (FAR).
