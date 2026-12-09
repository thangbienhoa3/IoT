# Kế hoạch Chuyển đổi sang Kho Khuôn mặt Trung tâm & Đồng bộ Cache (PA3 Hybrid qua EMQX)

- **Ngày chốt kiến trúc:** 05/12/2026
- **Trạng thái:** **Đã chốt kiến trúc — Chưa triển khai mã nguồn/DB/phần cứng**
- **Quyết định đã chốt cùng người dùng:**
  1. **Kiến trúc:** **PA3 (Hybrid — Server là Source of Truth, ESP32 giữ Local Cache `FaceStore` đồng bộ tự động)**.
  2. **Kênh truyền embedding:** **EMQX Serverless (MQTT/TLS hiện có)** — giữ 1 kết nối TLS duy nhất trên ESP32, nâng trần payload lên `4.096 B` (buffer đặt trong PSRAM) kèm mã hóa **AES-256-GCM tầng ứng dụng**.
  3. **Thứ tự thực hiện:** **Pha 0 (Tối ưu RAM nội & IRAM)** trước ngay trong tuần tới → **Kế hoạch tuần sau (`door.unlock` + đăng ký đa góc)** → **Triển khai PA3 Hybrid**.
- **Tài liệu liên quan:**
  - [Đặc tả quản lý bộ nhớ & phòng trừ tràn RAM ESP32-S3](../reference/dac-ta-quan-ly-bo-nho-esp32s3.md) *(Điều kiện tiên quyết — Pha 0)*
  - [Kế hoạch mở khóa và đăng ký đa góc](ke-hoach-mo-khoa-va-dang-ky-da-goc.md) *(Triển khai sau Pha 0)*
  - [Giao thức MQTT v1.1](../reference/kit-console-mqtt-protocol.md)
  - [Database MariaDB](../reference/database.md) và [Migration 006](../../database/mariadb/006_face_ai.sql)
  - [Sổ tiến độ và căn cứ pinout](ke-hoach-ket-noi-server-rieng.md)

---

## 1. Bối cảnh & Lý do chọn PA3 (Hybrid)

Kiến trúc B4–B5 hiện tại lưu mẫu cục bộ trên từng ESP32 (`face_store`, tối đa `32` mẫu/kit) và MariaDB chỉ giữ metadata. Cách này tốt cho 1 cửa độc lập nhưng bộc lộ hạn chế lớn khi mở rộng:
- Có `N` cửa phải đăng ký và xóa thủ công trên cả `N` thiết bị; thiết bị offline bị lệch dữ liệu.
- Thay bo phần cứng bị hỏng sẽ mất sạch mẫu của cửa đó.
- Giới hạn `32` mẫu khó quản lý tập trung khi kết hợp đăng ký đa góc (`3–5` mẫu/người).

Ngược lại, chuyển sang **Server-only (Online-only)** sẽ biến mạng Wi-Fi / máy Mac local / Cloudflare Tunnel / EMQX thành điểm lỗi đơn (**Single Point of Failure**): mất mạng là không mở được cửa, độ trễ tăng từ `~0,3 s` lên `~0,7–1,5+ s`, và gửi embedding liên tục sẽ ăn mòn hạn mức `1 GB/tháng` của EMQX Free.

**PA3 (Hybrid — Server Master + Edge Cache Sync)** giải quyết trọn vẹn cả hai bài toán:
- **Server (MariaDB) là kho gốc duy nhất (Single Source of Truth):** quản lý danh bạ người dùng, toàn bộ mẫu embedding (đã mã hóa + gắn `model_sha256`) và ma trận phân quyền cửa (`access_permissions`).
- **Đăng ký 1 lần, dùng mọi cửa:** thu mẫu từ bất kỳ kit nào đang online → lưu lên Server → Server tự động đồng bộ xuống các cửa mà người dùng được cấp quyền.
- **Nhận diện cục bộ `~291 ms` & hoạt động khi mất mạng:** tận dụng trực tiếp `FaceStore` (`KFDB v1` + HMAC-SHA256), `KFEO` và `face_labels` đã nghiệm thu trên bo thật ở B4–B5.
- **Cực kỳ tiết kiệm quota EMQX Free (`1 GB/tháng`):** embedding **chỉ truyền qua EMQX khi enroll hoặc đồng bộ delta**, tuyệt đối không gửi mỗi lần có người đi qua cửa.

---

## 2. Kiến trúc tổng thể PA3 Hybrid qua EMQX

```mermaid
flowchart TD
    Web["Web Console (Quản lý User, Mẫu & Quyền cửa)"] <-->|"HTTPS / REST"| BE["Backend Fastify (Sync Engine + AES-GCM)"]
    BE <--> DB[("MariaDB v7: users, central_face_templates, access_permissions, device_face_sync")]
    BE <-->|"MQTT/TLS (EMQX 12 ACL rules)"| EMQX["EMQX Serverless (Chỉ thấy ciphertext AES-GCM)"]

    EMQX <-->|"Enroll: face.template_captured (3,1 KiB)\nSync: face.sync_push / face.delete_user"| K1["ESP32-S3 Cửa 1 (FaceStore Cache + Match ~291 ms)"]
    EMQX <-->|"Tự động đồng bộ theo access_permissions"| K2["ESP32-S3 Cửa 2..N (FaceStore Cache + Match ~291 ms)"]
```

### Luồng nghiệp vụ chính

1. **Đăng ký 1 lần (Enroll Once):**
   - Admin chọn người dùng trên Web và chỉ định bất kỳ kit nào đang online làm trạm thu mẫu.
   - Kit căn khung, chụp mẫu (1 góc hoặc đa góc sau Nhiệm vụ 2), trích xuất vector `512D` (`MFN_S8_V1`) đã chuẩn hóa L2.
   - Kit mã hóa vector bằng **AES-256-GCM** (khóa riêng từng kit) và gửi `face.template_captured` qua EMQX lên Backend.
   - Backend giải mã, xác minh `model_sha256` + độ chuẩn hóa L2, mã hóa lại bằng khóa master `KIT_BIOMETRIC_KEY` để lưu vào `central_face_templates` trong 1 transaction MariaDB, rồi gửi `event-acks`.
2. **Đồng bộ tự động theo quyền cửa (Selective Push Sync):**
   - Ngay sau khi thêm/xóa mẫu hoặc thay đổi `access_permissions` trên Server, Backend xác định tập các cửa bị ảnh hưởng, tăng `desired_sync_version` của từng cửa và tự động đẩy lệnh delta (`face.sync_push`, `face.delete_template`, `face.delete_user`) xuống các kit đang online.
   - Với kit đang offline: khi kit kết nối lại và phát `presence online`, Sync Worker phát hiện `acked_sync_version < desired_sync_version` và tự động đẩy phần chênh lệch (kèm tên hiển thị để cập nhật `face_labels`).
   - Nếu số mẫu được cấp quyền cho 1 cửa vượt sức chứa cache `32` mẫu của `FaceStore`, Backend **từ chối và báo lỗi rõ trên Web (`DEVICE_CACHE_CAPACITY_EXCEEDED`)**, không âm thầm ghi đè mất người dùng.
3. **Nhận diện tại cửa (Local Fast Path & Offline Resilience):**
   - Kit so khớp trực tiếp trên `FaceStore` cục bộ (`~291 ms`), hiển thị tên tiếng Việt từ `face_labels` và phát sự kiện nhận diện (`face.recognized` / `face.unknown` / `face.ambiguous`) vào `KFEO` outbox bền.
   - Mất Wi-Fi / mất EMQX / máy Mac ngủ: cửa vẫn nhận diện được theo cache hiện có; sự kiện lưu tạm trong `KFEO` chờ đồng bộ lại. Quyền bị thu hồi lúc cửa offline sẽ được thực thi ngay khi cửa kết nối lại.

---

## 3. Lộ trình tổng thể theo thứ tự ưu tiên đã chốt

| Giai đoạn | Trọng tâm | Tài liệu chi tiết | Điều kiện mở khóa giai đoạn sau |
|---|---|---|---|
| **GĐ 1 (Tuần tới)** | **Pha 0 — Tối ưu RAM nội & IRAM ESP32-S3** | [dac-ta-quan-ly-bo-nho-esp32s3.md](../reference/dac-ta-quan-ly-bo-nho-esp32s3.md) | IRAM trống `≥ 8 KiB`, đo bo thật `min_internal ≥ 80 KiB`, `largest_internal ≥ 50 KiB`, `free_psram` ổn định, OTA hết `OTA_LOW_MEMORY`. |
| **GĐ 2 (Kế tiếp)** | **Mở khóa `door.unlock` & Đăng ký đa góc có hướng dẫn** | [ke-hoach-mo-khoa-va-dang-ky-da-goc.md](ke-hoach-mo-khoa-va-dang-ky-da-goc.md) | `door.unlock` an toàn điện/chống lặp đạt; luồng đa góc có sẵn `pose_tag` và chuẩn hóa L2 để tái dùng ở GĐ 3. |
| **GĐ 3 (Sau GĐ 2)** | **PA3 Hybrid — Kho khuôn mặt trung tâm & Đồng bộ qua EMQX** | *Các Pha 1 → 5 bên dưới* | Enroll 1 lần trên bo thật → tự động đồng bộ sang `kit-02` (simulator/bo thứ 2) và thu hồi quyền tập trung thành công. |

---

## 4. Chi tiết triển khai Giai đoạn 3 (PA3 Hybrid qua EMQX)

### Pha 1 — Chốt hợp đồng MQTT v1.2, Bảo mật AES-256-GCM & Ngân sách EMQX

- **Giữ nguyên 5 topic & 12 rule ACL EMQX hiện hành** ([kit-console-mqtt-protocol.md](../reference/kit-console-mqtt-protocol.md#acl-d42-cần-cấp-trước-khi-thử-emqx)): không phải mở thêm topic mới.
- **Kích thước gói tin mang embedding:**
  - `512 float32` = `2.048 B` nhị phân → AES-256-GCM (`12 B IV + 2.048 B ciphertext + 16 B tag = 2.076 B`) → Base64 `2.768 B` + JSON envelope (`~300 B`) ≈ **`~3,1 KiB`**.
  - Nâng giới hạn payload MQTT từ `1.024 B` lên **`4.096 B`** riêng cho các loại bản tin mang embedding (`face.template_captured`, `face.sync_push`); giữ nguyên trần `1.024 B` cho lệnh LCD/OTA/sự kiện thường.
  - **Bắt buộc đặt buffer lắp ghép `4.096 B` trong PSRAM** (không lấy từ Internal SRAM).
- **Quản lý khóa & Chống lộ sinh trắc học qua EMQX:**
  - **In-transit (End-to-End qua EMQX):** Mỗi kit có khóa đối xứng 256-bit `face_sec/sync_k1` trong NVS (tách biệt với `hmac_k1` của `FaceStore`), chỉ Backend và kit đó biết. EMQX chỉ chuyển tiếp ciphertext Base64, không đọc được vector 512D.
  - **AAD (Additional Authenticated Data) của AES-GCM:** gắn `device_id | command_id | model_sha256 | pose_tag` để chống tráo đổi ngữ cảnh hoặc phát lại sang thiết bị khác.
  - **At-rest (MariaDB):** Backend giải mã bằng khóa thiết bị, sau đó mã hóa lại bằng khóa master `KIT_BIOMETRIC_KEY` (biến môi trường ngoài Git) trước khi ghi DB.
- **Khóa phiên bản Model (`Model Coupling Guard`):**
  - Mọi gói `face.template_captured` và `face.sync_push` bắt buộc mang `model_sha256` (`kDefaultMfnS8V1Sha256`), `embedding_dim = 512`, `preprocess_v = 1`, `norm_v = 1`.
  - Backend từ chối lưu hoặc đẩy mẫu sang thiết bị có `model_sha256` không khớp.
- **Dự toán băng thông EMQX Free (`1 GB/tháng`):**
  - 50 lượt enroll/tháng đồng bộ xuống 5 cửa = `50 × (1 + 5) × 3,2 KiB ≈ 0,96 MB/tháng` (< **0,1%** hạn mức miễn phí).
- **Đầu ra Pha 1:** Cập nhật mục MQTT v1.2 trong [kit-console-mqtt-protocol.md](../reference/kit-console-mqtt-protocol.md) + fixture JSON/crypto dùng chung C++17 & TypeScript.

### Pha 2 — MariaDB Migration `009_central_face_db.sql` & Sync Engine ở Backend

Migration Hybrid chuyển sang số 009 vì [007_door.sql](../../database/mariadb/007_door.sql) đã dành cho nhật ký mở khóa từ xa và [008_face_multi_angle.sql](../../database/mariadb/008_face_multi_angle.sql) đã dành cho đăng ký 5 góc (`face_templates.pose_tag`, `face_commands.enroll_mode`).

- **Migration `009_central_face_db.sql`** *(chỉ `CREATE TABLE IF NOT EXISTS`, không DROP/ALTER phá bảng `001–008`)*:
  - `central_face_templates`: `id CHAR(36) PK`, `user_id CHAR(36) FK`, `source_device_id VARCHAR(64) FK`, `model_sha256 CHAR(64)`, `embedding_dim SMALLINT`, `preprocess_v SMALLINT`, `norm_v SMALLINT`, `pose_tag VARCHAR(16)` (`front`/`left`/`right`/`up`/`down`/`custom`, khớp 5 góc của GĐ 2), `embedding_enc VARBINARY(2304)`, `status ENUM('active','deleted')`, `created_at`, `deleted_at`.
  - `device_face_sync_state`: `device_id VARCHAR(64) PK`, `model_sha256 CHAR(64)`, `desired_sync_version BIGINT UNSIGNED`, `acked_sync_version BIGINT UNSIGNED`, `last_sync_at DATETIME(3)`, `sync_status ENUM('synced','pending','error','capacity_exceeded')`.
  - `device_template_map`: ánh xạ `(device_id, central_template_id)` ↔ `(store_epoch, local_template_id)` cùng `status ('pending_push','synced','pending_delete','deleted')` để biết chính xác mẫu nào đang có mặt trên cửa nào và tránh đẩy trùng.
  - Cập nhật quyền tối thiểu trong [grant-runtime.ts](../../tools/kit-console/src/grant-runtime.ts) (không `DELETE`/`TRUNCATE`/`DDL`).
- **Backend (`tools/kit-console/src/`):**
  - Module `biometric-crypto.ts`: AES-256-GCM cho cả kênh thiết bị và at-rest DB; fail-closed nếu thiếu `KIT_BIOMETRIC_KEY`.
  - **Sync Planner & Dispatcher:**
    - Khi có thay đổi trên `central_face_templates` hoặc `access_permissions` (trong cùng transaction MariaDB): tính tập đích cho từng thiết bị liên quan, kiểm tra trần `32` mẫu/cửa, cập nhật `device_template_map` và tăng `desired_sync_version`.
    - Worker tuần tự gửi `face.sync_push` / `face.delete_template` / `face.delete_user` khi kit online và rảnh (không xung đột OTA/enroll); tự nối tiếp sau khi nhận `face.command_result` + `event-acks`.
    - Đối soát định kỳ hoặc khi kit báo lệch stamp (`face.sync` catalog) để tự sửa trạng thái nếu kit từng wipe/phục hồi.
- **Đầu ra Pha 2:** Bộ test tích hợp MariaDB tạm + broker TLS mô phỏng cho: enroll trung tâm, tự động đẩy sang 2 kit, kit offline tự nhận delta khi online lại, thu hồi quyền tự xóa, vượt trần 32 mẫu bị chặn rõ ràng, sai khóa/sai `model_sha256` bị từ chối.

### Pha 3 — Firmware ESP32-S3 (`face.template_captured` & `face.sync_push`)

- **Không sửa `partitions.csv`, `KFDB v1` hay pinout LCD/loa/camera.**
- **Bổ sung 2 lệnh/sự kiện mới trong `firmware/kit-console/core/` & `main/`:**
  1. `face.enroll` (chế độ central): sau khi trích xuất vector L2-normalized (hỗ trợ đa góc từ GĐ 2), mã hóa AES-256-GCM bằng `face_sec/sync_k1` qua `mbedtls_gcm` và phát sự kiện `face.template_captured` lên EMQX (không bắt buộc ghi thẳng vào kho nếu kit chỉ đóng vai trò trạm thu mẫu cho cửa khác; nếu chính kit đó có quyền thì Server sẽ đẩy hoặc xác nhận lưu).
  2. `face.sync_push`: nhận payload mã hóa từ Server → xác minh `expected_epoch`/`expected_generation`, `model_sha256`, giải mã AES-GCM, xác minh chuẩn hóa L2 → gọi `FaceStore::enroll(user_id, embedding)` + cập nhật tên hiển thị trong `face_labels` → trả `face.command_result` kèm `local_template_id`, `store_epoch`, `generation` mới.
- **Bộ đệm & RAM:**
  - Chuyển `Assembler` cho tin lớn `4.096 B` sang **PSRAM**; giữ giới hạn chặt chống OOM và kiểm soát `stack_hwm` của `kit_face` và `mqtt`.
- **Cổng đạt Pha 3:** Host test C++17 ASan/UBSan đạt toàn bộ vector AES-GCM + `face.sync_push` + lỗi giải mã/sai AAD/trùng lệnh/sai stamp; build/verify 3 profile `kit_console` PASS và đạt ngưỡng CI bộ nhớ từ Pha 0.

### Pha 4 — Web Console Quản lý Tập trung Đa thiết bị

- Nâng cấp [face-panel.tsx](../../tools/kit-console/web/face-panel.tsx) (giữ thiết kế không CDN/font ngoài, cùng origin, CSRF):
  - **Danh bạ toàn hệ thống (`Users & Templates`):** tạo/sửa/vô hiệu hóa người dùng một nơi duy nhất; nút **"Thu mẫu khuôn mặt"** cho phép chọn bất kỳ kit nào đang online; hiển thị danh sách mẫu theo từng góc (`pose_tag`).
  - **Ma trận phân quyền cửa (`Access Permissions`):** gán/gỡ quyền người dùng ↔ từng cửa (`valid_from`, `valid_until`), hiển thị rõ sức chứa cache (`x / 32` mẫu) của từng cửa.
  - **Trạng thái đồng bộ theo từng kit:** hiển thị `Đã đồng bộ (vX/vX)`, `Đang đẩy (còn N mẫu)`, hoặc `Chờ online để đồng bộ`.
- **Cổng đạt Pha 4:** `npm run build --prefix tools/kit-console` PASS, không rò rỉ URL ngoài, test trình duyệt & API phân quyền PASS.

### Pha 5 — Nghiệm thu Đa thiết bị & Kiểm thử lỗi trên Bo ESP32-S3 thật *(chỉ nạp khi bạn cho phép)*

- Nạp app-only `ota_0` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`.
- **Kịch bản nghiệm thu bắt buộc:**
  1. **Enroll 1 lần, dùng 2 cửa:** Thu mẫu trên `kit-01` thật → xác nhận Server lưu ciphertext vào MariaDB và tự động đẩy xuống `kit-02` (simulator MQTT) có cùng quyền; kiểm tra `kit-01` nhận diện đúng tên tiếng Việt `~291 ms`.
  2. **Đồng bộ khi cửa offline:** Ngắt Wi-Fi `kit-01`, thêm mẫu/thu hồi quyền trên Web → xác nhận `kit-01` vẫn nhận diện offline được khi chưa có mạng; bật lại Wi-Fi → `kit-01` tự nhận lệnh cập nhật/xóa mà không cần thao tác tay.
  3. **Bảo mật & chống lỗi:** Xác minh gói MQTT bắt được trên EMQX không chứa vector thô; thử gói sai AAD/sai `model_sha256` bị từ chối; thử vượt `32` mẫu bị chặn rõ ràng.
  4. **Ngân sách tài nguyên:** Đo UART ≥ 10 phút trong lúc sync liên tiếp: `min_internal ≥ 80 KiB`, `largest_internal ≥ 50 KiB`, `free_psram` không drift, `oom_cnt = 0`.

---

## 5. Rủi ro còn lại cần theo dõi

1. **Cửa sổ trễ khi thu hồi quyền lúc cửa offline:** Trong mô hình Hybrid, nếu 1 cửa đang mất mạng đúng lúc quản trị viên thu hồi quyền, cửa đó vẫn giữ cache cũ cho đến khi có mạng trở lại. Cần ghi rõ giới hạn này trong tài liệu vận hành (và có thể bổ sung hạn dùng cache offline ở phiên bản sau nếu yêu cầu bảo mật cao hơn).
2. **Bảo vệ khóa `KIT_BIOMETRIC_KEY` và `face_sec/sync_k1`:** Mất `KIT_BIOMETRIC_KEY` đồng nghĩa không giải mã được `central_face_templates` trong MariaDB — cần quy trình sao lưu khóa an toàn ngoài Git, tách khỏi bản dump DB.
3. **Không đánh đồng nhận diện với chống giả mạo:** Hệ thống vẫn chưa có liveness detection; mọi lệnh mở khóa thực tế phải tuân thủ tách biệt danh tính và quyền truy cập theo [nhận diện và truy cập](../explanation/nhan-dien-va-truy-cap.md).
