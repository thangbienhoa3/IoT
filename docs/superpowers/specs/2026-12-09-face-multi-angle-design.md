# Đặc tả thiết kế: Đăng ký khuôn mặt đa góc có hướng dẫn (5 góc)

- **Ngày lập:** 09/12/2026
- **Trạng thái:** Bản thảo chờ rà soát & phê duyệt *(chưa triển khai mã nguồn/DB/phần cứng)*
- **Tài liệu liên quan:**
  - [Kế hoạch mở khóa và đăng ký đa góc](../../plans/ke-hoach-mo-khoa-va-dang-ky-da-goc.md) (Nhiệm vụ 2)
  - [Kế hoạch kho khuôn mặt trung tâm & đồng bộ Hybrid PA3](../../plans/ke-hoach-kho-khuon-mat-trung-tam-hybrid.md) (GĐ 3 kế tiếp)
  - [Giao thức MQTT v1.1](../../reference/kit-console-mqtt-protocol.md)
  - [Đặc tả quản lý bộ nhớ ESP32-S3](../../reference/dac-ta-quan-ly-bo-nho-esp32s3.md)
  - [Sổ tiến độ và căn cứ pinout](../../plans/ke-hoach-ket-noi-server-rieng.md)

---

## 1. Mục đích và bối cảnh (Intent & Why)

Hệ thống kiểm soát cửa ESP32-S3 (`kit_console --profile face`) hiện chỉ đăng ký **1 mẫu chính diện** cho mỗi lệnh `face.enroll` (căn khung 2D, bấm ngắn `BOOT`, giữ yên 3 giây để trung bình 3 khung liên tiếp). Khi người dùng đứng lệch góc nhẹ, ngẩng/cúi theo chiều cao khác nhau hoặc ánh sáng thay đổi, tỷ lệ nhận diện đúng (TAR) bị giảm và dễ phát sinh `face.unknown` / `face.ambiguous`.

Mục tiêu của thiết kế này là xây dựng quy trình **đăng ký khuôn mặt 5 góc có hướng dẫn trực quan thời gian thực trên LCD** (`front`, `left`, `right`, `up`, `down`), lưu **5 mẫu riêng biệt có gắn `pose_tag`** cho mỗi người dùng, nhằm:

1. Tăng độ ổn định và tỷ lệ nhận diện đúng ở các tư thế đứng tự nhiên trước cửa bằng phép max-pool sẵn có của `FaceService::match()`.
2. Chuẩn bị sẵn cấu trúc dữ liệu 5 góc gắn `pose_tag` cho giai đoạn kế tiếp **PA3 Hybrid** (chuyển kho khuôn mặt gốc từ ESP32 lên Server MariaDB, ESP32 đóng vai trò local cache đồng bộ).
3. Tận dụng **5 keypoints sẵn có** từ model phát hiện `MSRMNP_S8_V1` mà không thêm model AI mới, không làm cạn RAM nội/IRAM và không phá định dạng `KFDB v1`.

**Thực trạng tài nguyên tại 09/12/2026 (sau Pha 0 bộ nhớ và `door.unlock` Bậc A):**
- Build `kit_console --profile face`: `3.618.000 B`, `app_free_bytes = 510.768 B`, `sram_iram_used_bytes = 82.950 B`, `diram_free_bytes = 214.817 B`.
- `FaceStore` (`KFDB v1`) có `max_templates = 32`, `max_templates_per_user = 5` (khớp vừa đủ 5 góc/người; cache cục bộ chứa tối đa **6 người** đủ 5 góc trong giai đoạn trước PA3 Hybrid).

---

## 2. Mục tiêu, Ngoài phạm vi và Anti-goals

### Mục tiêu (Goals)
- Ước lượng góc mặt (`yaw`, `pitch`, `roll`) thuần C++17 từ 5 keypoints của `MSRMNP_S8_V1` (0 cấp phát heap, `< 0,1 ms`).
- Hướng dẫn người dùng **thời gian thực trên màn hình LCD `240×240`** (biểu tượng hướng xoay + nhãn tiếng Việt rõ lỗi góc/khoảng cách/nghiêng đầu) cho đến khi khớp đúng vùng góc đẹp ở từng bước:
  - Bước 1 (`front`): căn mặt + đúng góc thẳng → **nhấn ngắn nút `BOOT` 1 lần** để xác nhận có mặt tại thiết bị và bắt đầu phiên chụp.
  - Tự động chụp và chuyển tiếp mượt qua đủ **5 góc (`1/5 Thẳng → 2/5 Trái → 3/5 Phải → 4/5 Ngẩng → 5/5 Cúi`)** khi từng góc giữ ổn định trong vùng mục tiêu.
- Giao dịch **all-or-nothing**: chỉ ghi flash 1 lần nguyên tử khi thu đủ cả 5 góc hợp lệ và xác minh cùng một người; hết giờ, lỗi camera hoặc OTA chen ngang thì hủy sạch, không lưu nửa vời.
- Giữ chế độ **1 góc nhanh (`single`)** song song với **5 góc (`multi_5`, mặc định)** trên Web Console để tương thích ngược firmware cũ và đo đối chứng TAR/FAR/margin giữa 1 góc và 5 góc trên bo thật.
- Lưu và hiển thị `pose_tag` (`front`, `left`, `right`, `up`, `down`) xuyên suốt từ kết quả MQTT → MariaDB → Web Console, đồng bộ hướng phát triển sang PA3 Hybrid.

### Ngoài phạm vi (Non-goals)
- Không triển khai kho khuôn mặt trung tâm, mã hóa AES-256-GCM vector qua MQTT hay đồng bộ đa thiết bị (thuộc GĐ 3 — [PA3 Hybrid](../../plans/ke-hoach-kho-khuon-mat-trung-tam-hybrid.md)).
- Không thêm cơ chế chống giả mạo ảnh/video (liveness detection); nhận diện vẫn không phải cơ chế chống giả mạo.
- Không nối nhận diện khuôn mặt để tự động kích mở cửa (cần đồng bộ `access_permissions` và chính sách offline riêng).
- Không thay đổi định dạng nhị phân `KFDB v1`, bảng phân vùng `partitions.csv`, hay pinout LCD/loa/camera/GPIO14.

### Anti-goals (Làm thất bại dù mã chạy được)
- Lưu dở dang 1–4 mẫu lên flash khi hết giờ, rớt mạng hoặc mất nguồn giữa phiên 5 góc.
- Tự động ghi đè hoặc xóa âm thầm mẫu cũ của người dùng khi không đủ 5 slot trống (`max_templates_per_user = 5`).
- Để người khác chen vào giữa phiên 5 góc và trộn embedding của 2 người vào cùng `user_id`.
- Gây tràn IRAM, vượt ngưỡng cổng bộ nhớ CI hoặc đẩy RAM nội tụt làm kích hoạt lại `OTA_LOW_MEMORY`.
- Làm gãy tương thích với firmware `face.proto_v = 1` đang chạy trước khi OTA hoặc làm vỡ golden vector `KFEO v1` hiện có.

---

## 3. Ràng buộc kỹ thuật bắt buộc

1. **Thứ tự 5 keypoints của `MSRMNP_S8_V1` (đã xác minh trực tiếp trong ESP-DL `dl_feat_image_preprocessor.cpp`):**
   - `s_std_ldks_112 = {38.2946, 51.6963, 41.5493, 92.3655, 56.0252, 71.7366, 73.5318, 51.5014, 70.7299, 92.2041}`:
     - `[0, 1]`: **Mắt trái ảnh** (`eye_l`)
     - `[2, 3]`: **Khóe miệng trái ảnh** (`mouth_l`) *(lưu ý: không phải mắt phải)*
     - `[4, 5]`: **Đầu mũi** (`nose`)
     - `[6, 7]`: **Mắt phải ảnh** (`eye_r`)
     - `[8, 9]`: **Khóe miệng phải ảnh** (`mouth_r`)
2. **Hướng ảnh camera OV3660:** [camera_ov3660.cpp](../../../firmware/face-ai/main/camera_ov3660.cpp#L64-L65) cấu hình `320×240 RGB565`, `hmirror = 0`, `vflip = 0` (ảnh camera chuẩn, không lật gương). Khi người dùng đứng đối diện camera và quay đầu sang **trái của chính họ**, đầu mũi dịch sang **phải ảnh** (`x` tăng). Dấu trục ngang phải tách thành hằng số cấu hình rõ (`kYawUserLeftPositive`) và **bắt buộc kiểm chứng thực tế trên bo thật** trước khi chốt nghiệm thu.
3. **Bộ nhớ & Flash ESP32-S3:**
   - Bộ đệm 5 embedding tạm (`5 × 2.048 B = 10.240 B`) nằm trong `Worker` đã cấp phát trên **PSRAM** (`MALLOC_CAP_SPIRAM`), không tiêu thụ RAM nội.
   - Không thêm `IRAM_ATTR`, không chuyển stack `kit_face` sang PSRAM, vượt qua toàn bộ cổng bộ nhớ CI (`python3 scripts/verify-kit-console.py` / `idf.py size`).
   - Giữ nguyên `KFDB v1` và kích thước bản ghi `256 B` của `KFEO v1`.
4. **Web Console & Bảo mật:**
   - Không tải font/CDN bên ngoài; mọi API cùng origin, có kiểm tra session/CSRF và quyền sở hữu kit.
   - Không đưa ảnh mặt, vector embedding thật hay log UART vào Git (mọi log đo lưu dưới `.local/` với `umask 077`).
   - Không tự nạp flash lên bo thật khi chưa có phép của người dùng; khi nạp chỉ dùng `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`.

---

## 4. Các phương án đã cân nhắc và lựa chọn (Approaches)

| Phương án | Mô tả tóm tắt | Đánh đổi | Quyết định |
|---|---|---|---|
| **PA1 — Phiên 5 góc nguyên tử trên ESP32 + mở rộng tương thích ngược MQTT/DB/Web** | Firmware chạy trọn phiên 5 góc trong RAM/PSRAM sau 1 lần bấm `BOOT`, hướng dẫn liên tục trên LCD, kiểm chéo cùng người với mẫu `front`, rồi `FaceStore::enroll_batch()` ghi **1 lần nguyên tử** vào `KFDB v1`. Mở rộng tương thích ngược `face.proto_v = 2`, `KFEO v1`, migration MariaDB `008` (`pose_tag`) và Web chọn `5 góc` / `1 góc`. | Chạm đủ 3 tầng (Firmware, Backend/DB, Web), nhưng mượt trên LCD, đảm bảo all-or-nothing, chỉ 1 lần xóa/ghi flash, cho phép đo A/B 1 góc vs 5 góc và khớp sẵn cấu trúc `{pose_tag, Embedding}` cho GĐ 3 PA3 Hybrid. | **Được chọn** |
| **PA2 — Backend điều phối 5 lệnh `face.enroll` tuần tự** | Backend gửi 5 lệnh `face.enroll` liên tiếp gắn `target_pose`; mỗi góc ghi ngay 1 mẫu qua `FaceStore::enroll()`. | Không cần `enroll_batch()`, nhưng **vi phạm all-or-nothing** (lỗi góc 4 để lại 3 mẫu dở), tốn 5 lần xóa/ghi flash + độ trễ MQTT giữa các góc gây khựng trải nghiệm, khó kiểm chéo cùng người trong RAM. | Loại |
| **PA3 — Chỉ làm Firmware + Core trước (giữ nguyên MQTT/DB/Web)** | Chuyển thẳng `face.enroll` hiện có sang chụp 5 góc và dựa vào `face.sync` để Backend phát hiện 5 mẫu mới. | Diff nhỏ hơn ban đầu, nhưng không chọn được 1 góc vs 5 góc từ Web, không lưu được `pose_tag`, và Web không thấy đủ 5 mẫu ngay sau khi enroll. | Loại |

---

## 5. Thiết kế chi tiết

### 5.1. Core C++17 — Ước lượng Pose từ 5 keypoints (`firmware/kit-console/core/face_pose.hpp/cpp`)

#### Kiểu dữ liệu
```cpp
enum class FacePose : uint8_t { kFront = 0, kLeft = 1, kRight = 2, kUp = 3, kDown = 4 };
constexpr std::size_t kMultiAngleCount = 5;

struct FaceLandmarks {
    // Đúng thứ tự MSRMNP_S8_V1 (ESP-DL): [0]=eye_l, [1]=mouth_l, [2]=nose, [3]=eye_r, [4]=mouth_r
    int eye_l_x, eye_l_y;
    int mouth_l_x, mouth_l_y;
    int nose_x, nose_y;
    int eye_r_x, eye_r_y;
    int mouth_r_x, mouth_r_y;
};

struct PoseMetrics {
    bool valid = false;
    float yaw = 0.0f;      // > 0: người dùng quay sang trái của họ (theo quy ước hmirror=0)
    float pitch = 0.0f;    // < 0: ngẩng đầu; > 0: cúi đầu; ~0: nhìn thẳng
    float roll_deg = 0.0f; // góc nghiêng đoạn nối 2 mắt (độ)
    float inter_ocular = 0.0f;
    float eye_to_mouth = 0.0f;
};
```

#### Công thức hình học (khử nghiêng đầu trước khi tính yaw/pitch)
1. **Kiểm tra hợp lệ hình học:**
   - Mọi điểm nằm trong `[0, frame_width] × [0, frame_height]`.
   - `dx_eye = eye_r_x - eye_l_x`, `dy_eye = eye_r_y - eye_l_y`. Yêu cầu `dx_eye > 0` (không đảo trái/phải) và `inter_ocular = hypot(dx_eye, dy_eye) >= 22.0f` px.
   - `roll = atan2(dy_eye, dx_eye)` (`roll_deg = roll * 180 / pi`).
2. **Xoay ngược góc `-roll` quanh trung điểm hai mắt `eye_mid`** để loại nhiễu nghiêng đầu nhẹ:
   - Tính tọa độ đã khử xoay `(x', y')` cho `nose`, `mouth_l`, `mouth_r`, suy ra `mouth_mid'`.
   - `eye_to_mouth = mouth_mid'.y'`. Yêu cầu `eye_to_mouth >= 18.0f` px (mặt không bị lộn ngược hoặc dẹt bất thường).
   - `face_center_x' = 0.5f * (0.0f + mouth_mid'.x')` (vì `eye_mid'.x' = 0`).
3. **Chỉ số góc chuẩn hóa không phụ thuộc khoảng cách:**
   - `yaw = kYawSign * (nose'.x' - face_center_x') / inter_ocular` *(với `s_std_ldks_112` chuẩn chính diện: `yaw ≈ 0.00`)*.
   - `pitch = (nose'.y' / eye_to_mouth) - 0.50f` *(với `s_std_ldks_112` chuẩn chính diện: `20.14 / 40.69 - 0.50 ≈ -0.005`)*.

#### Bảng ngưỡng mục tiêu và hysteresis (đề xuất mặc định — chuẩn hóa để tinh chỉnh sau đo thực nghiệm)

Để giữ vòng hướng dẫn **mượt, không nhấp nháy** khi người dùng đứng sát mép ngưỡng, mỗi góc dùng cặp biên **(Vào vùng chặt / Giữ vùng nới nhẹ ±0.03)**:

| Bước | `FacePose` | `pose_tag` | Biên **Vào** `yaw` | Biên **Vào** `pitch` | Trần `|roll_deg|` | Mục đích |
|---|---|---|---|---|---|---|
| 1/5 | `kFront` | `front` | `[-0.10, +0.10]` | `[-0.08, +0.08]` | `<= 12°` | Mỏ neo chính diện chuẩn |
| 2/5 | `kLeft` | `left` | `[+0.18, +0.42]` | `[-0.12, +0.12]` | `<= 15°` | Quay nhẹ trái ~15–25° |
| 3/5 | `kRight` | `right` | `[-0.42, -0.18]` | `[-0.12, +0.12]` | `<= 15°` | Quay nhẹ phải ~15–25° |
| 4/5 | `kUp` | `up` | `[-0.14, +0.14]` | `[-0.24, -0.10]` | `<= 15°` | Ngẩng nhẹ ~10–18° |
| 5/5 | `kDown` | `down` | `[-0.14, +0.14]` | `[+0.10, +0.26]` | `<= 15°` | Cúi nhẹ ~10–18° |

*Lưu ý thiết kế:* Khoảng hở giữa dải `front` (`|yaw| <= 0.10`, `|pitch| <= 0.08`) và 4 góc biên (`|yaw| >= 0.18`, `|pitch| >= 0.10`) đảm bảo 5 mẫu chắc chắn đại diện cho 5 tư thế hình học tách biệt mà không cần đặt trần cosine nhân tạo dễ gây từ chối oan. Giá trị chính xác của các hằng số ngưỡng có thể hiệu chỉnh lại từ log góc thực đo trên bo OV3660 ở bước kiểm thử phần cứng (không đổi giao thức hay DB).

#### Thứ tự ưu tiên phản hồi hướng dẫn từng khung (`PoseGuidance`)
1. Lỗi khung cơ bản từ `evaluate_enroll_frame()` (`kNoFace`, `kMultipleFaces`, `kMoveCloser`, `kMoveFarther`, `kCenterFace`).
2. Keypoints không hợp lệ hoặc `|roll_deg|` vượt trần → `"Giữ thẳng đầu"`.
3. Lệch trục phụ (ví dụ bước `left`/`right` nhưng ngẩng/cúi quá mức, hoặc bước `up`/`down` nhưng quay ngang quá mức) → nhắc chỉnh trục phụ (`"Nhìn thẳng về trước"`, `"Giữ đầu cân bằng"`).
4. Lệch trục chính với chỉ dẫn định hướng cụ thể:
   - Chưa đủ góc: `"Quay nhẹ sang trái"` / `"Quay thêm sang trái"`, `"Quay nhẹ sang phải"` / `"Quay thêm sang phải"`, `"Ngẩng đầu nhẹ"`, `"Cúi đầu nhẹ"`.
   - Quá góc: `"Quay bớt lại"` / `"Ngẩng bớt lại"` / `"Cúi bớt lại"`.
5. Khớp vùng mục tiêu (`kInTarget`):
   - Ở bước `1/5` trước khi bấm `BOOT`: `"1/5 Nhìn thẳng tốt!\nNhấn ngắn BOOT để bắt đầu"`.
   - Khi đã vào pha chụp: đếm giữ yên mượt kèm vòng tiến độ (`"2/5 Giữ yên..."`).

---

### 5.2. Máy trạng thái phiên 5 góc (`MultiAngleEnrollTracker` trong `core/`)

```text
[WaitBoot (Bước 1/5)]
   │ (Frame đạt kFront + kInTarget VÀ người dùng nhấn ngắn BOOT)
   ▼
[Step i = 0..4: Aligning → Holding]
   ├── Frame chưa vào vùng góc mục tiêu i → hiển thị hướng dẫn góc + reset bộ đếm giữ bước i (giữ nguyên các bước < i)
   ├── Frame vào vùng góc i (hysteresis):
   │     • Giữ yên ~1,2 s, trích 2 embedding cách nhau >= 500 ms
   │     • Kiểm tra cosine(e1, e2) >= 0.65f → tính trung bình chuẩn hóa L2 → emb[i]
   │     • Nếu i > 0: kiểm tra cosine(emb[i], emb[0]) >= 0.40f (xác minh cùng người với mỏ neo front)
   │         - Nếu < 0.40f: báo "Không khớp bước 1\nThử lại góc này", reset bước i
   │     • Lưu emb[i] vào mảng PSRAM, hiển thị "✓ Xong (i+1)/5" (~600 ms) → chuyển sang bước i+1
   └── Đủ 5/5 bước → gọi FaceStore::enroll_batch(user_id, emb[0..4])
```

- **Quy tắc all-or-nothing:** Mọi mẫu tạm chỉ nằm trong bộ nhớ phiên trên PSRAM. Nếu hết `capture_timeout_s`, lỗi camera, chuyển route MQTT hoặc OTA yêu cầu tạm dừng (`pause_for_ota`), toàn bộ bộ đệm phiên bị hủy sạch và không ghi gì lên `FaceStore`.
- **Không tự reset các bước đã đạt:** Nếu ở bước `4/5` người dùng lỡ nhìn ra ngoài hoặc nghiêng đầu, hệ thống chỉ reset đồng hồ giữ của bước `4/5` và hướng dẫn chỉnh lại bước `4/5` (không bắt chụp lại từ bước `1/5`), miễn tổng thời gian vẫn nằm trong `capture_timeout_s`.
- **Chế độ `single`:** Giữ nguyên luồng 1 góc hiện có (`EnrollHoldTracker` 3 giây sau khi nhấn ngắn `BOOT`), dùng chung bộ kiểm khung cơ bản.

---

### 5.3. `FaceStore::enroll_batch()` (Atomic Multi-Template Commit)

Mở rộng tối thiểu trên [face_store.hpp](../../../firmware/kit-console/core/face_store.hpp) và [face_store.cpp](../../../firmware/kit-console/core/face_store.cpp) **không đổi định dạng `KFDB v1`**:

- Đổi `FaceStore::Delta` từ `const FaceTemplate *added = nullptr;` thành:
  ```cpp
  const FaceTemplate *added = nullptr;
  std::size_t added_count = 0;
  ```
- Thêm `StoreBatchEnrollResult FaceStore::enroll_batch(std::string_view user_id, const Embedding *embeddings, std::size_t count)` (`1 <= count <= kMultiAngleCount`):
  - Kiểm tra trước khi ghi flash: `health_ == kHealthy`, `valid_user_id`, `count >= 1`, mọi embedding chuẩn hóa L2 hợp lệ, `service_.size() + count <= config_.max_templates`, `user_count + count <= config_.max_templates_per_user`, `next_id <= UINT32_MAX - count`.
  - Tạo mảng tạm `staged[count]` với `template_id` liên tiếp `first_id, first_id + 1, ..., first_id + count - 1`.
  - Gọi đúng **1 lần `persist(delta, service_.size() + count, first_id + count)`**: chỉ 1 lần xóa/ghi inactive slot, 1 lần tăng `generation`, 1 lần xác minh HMAC + commit footer + cập nhật `Meta`.
  - Chỉ khi `persist()` trả `StoreSaveStatus::kOk` mới thêm đủ `count` bản ghi vào `service_` trong RAM.
- `FaceStore::enroll()` cũ trở thành trường hợp `count = 1` (hoặc gọi lại chung lõi).
- **Kiểm tra sớm trước khi bật camera (`Worker::command`):** Ngay khi nhận lệnh `face.enroll` (cả `single` lẫn `multi_5`), kiểm tra trước `store_->status().count + required_slots > kDefaultMaxTemplates` (`database_full`) và số mẫu hiện có của `user_id` `+ required_slots > 5` (`user_limit`) để từ chối tức thì trên `results` mà không bắt người dùng đứng chụp vô ích.

---

### 5.4. Trải nghiệm LCD `240×240` (`display.cpp` & `face_worker.hpp`)

Minh họa bố cục màn hình `240×240` trong lúc đăng ký 5 góc:
```text
┌────────────────────────────┐
│      ●  ●  ○  ○  ○   2/5   │  ← 5 chấm tiến độ bước (xanh lá = xong, sáng = đang chụp)
│                            │
│          ╭─────╮           │
│      ◀   │ ◉ ◉ │           │  ← FaceIdIndicator + mũi tên hướng xoay (◀ ▶ ▲ ▼)
│          │  ╰╯ │           │    hoặc vòng tiến độ xanh lá khi đang giữ yên
│          ╰─────╯           │
│                            │
│     Quay nhẹ sang trái     │  ← Nhãn tiếng Việt ngắn gọn, tối đa 2 dòng
│      (hoặc: Giữ yên...)    │
└────────────────────────────┘
```

- Mở rộng `face_worker::Notice` thêm các trường POD nhỏ (`uint8_t step`, `uint8_t total_steps`, `PoseCue cue`), không cấp phát động.
- Khi chuyển giữa các góc thành công: hiển thị ngắn `Icon::kSuccess` (`"Xong 1/5 — Thẳng"`) ~600 ms rồi chuyển ngay sang góc tiếp theo.
- Kiểm tra toàn bộ chuỗi tiếng Việt mới đối chiếu với bảng glyph đã biên dịch trong `kit_font_vi.c` để tránh ô vuông thiếu dấu.

---

### 5.5. Giao thức MQTT v1.2 (tương thích ngược v1.1) và Outbox KFEO v1

#### 1. Capability trong `presence`
- Firmware cũ tiếp tục phát `face.proto_v: 1` (9 khóa cũ).
- Firmware mới phát **`face.proto_v: 2`** (giữ nguyên đúng 9 khóa của object `face` — không tăng kích thước gói presence).
- Backend chấp nhận `proto_v: 1` (chỉ hỗ trợ `single`, timeout `10..60 s`) và `proto_v: 2` (hỗ trợ `single` với timeout `10..60 s` và `multi_5` với timeout `10..90 s`).

#### 2. Lệnh `face.enroll` *(đã chốt chuẩn hóa 1 dạng wire duy nhất cho mỗi chế độ)*
| Chế độ | Payload gửi xuống ESP32 | Trần `capture_timeout_s` | Tương thích |
|---|---|---|---|
| `single` (cả kit `proto_v: 1` và `proto_v: 2`) | Đúng 5 khóa cũ: `{"user_id","display_name","capture_timeout_s","expected_epoch","expected_generation"}` *(không gửi `enroll_mode`)* | `10..60 s` (mặc định `30 s`) | Giữ nguyên 100% v1.1; giữ đóng băng toàn bộ 49 vector trong `tests/fixtures/mqtt-face-v1.json` |
| `multi_5` (chỉ khi kit `proto_v >= 2`) | 6 khóa: 5 khóa trên + `"enroll_mode":"multi_5"` | `10..90 s` (mặc định `60 s`) | Chỉ dùng cho `proto_v >= 2`; thêm bộ fixture mới `tests/fixtures/mqtt-face-v2.json` |

- Firmware `proto_v: 2` chỉ chấp nhận đúng 2 dạng wire chuẩn ở trên (từ chối `"enroll_mode":"single"` để tránh mơ hồ dedup giữa 5 khóa và 6 khóa, và từ chối 5 khóa có `capture_timeout_s > 60`). Backend và Web kiểm tra trần `capture_timeout_s` theo **`enroll_mode`** (`single: 10..60`, `multi_5: 10..90`) để khớp tuyệt đối với Firmware.
- `FaceCommand::same_content()` bổ sung `enroll_mode` để dedup chính xác.
- Hạn `result_expires_at` ở Backend tính động theo `issued_at + (capture_timeout_s + 30) s` (đủ biên cho phiên 90 s + thời gian ghi flash + gửi event).

#### 3. Bản ghi nhị phân `KFEO v1` (`face_event_outbox.cpp`) và chính sách nâng cấp một chiều
- **Không đổi** kích thước bản ghi (`256 B`), magic `"KFEO"`, version `1`, cấu trúc header/tag/marker hay 2 sector outbox.
- Dùng 1 bit flag chưa dùng `kBatchCount = 128` (`1 << 7`) trong `flags` (`uint16_t`):
  - Khi `kind == kCommandResult && command_type == kEnroll && enrolled_count > 1` (`2..5`): bật `kBatchCount` (đảm bảo `!(flags & kRemoved)`) và ghi `enrolled_count` vào trường `uint32_t` tại `p + 20..23` (vốn chỉ dùng cho `removed` ở lệnh xóa). `p + 16..19` giữ `first_template_id`.
  - Khi `enrolled_count <= 1`: `kBatchCount = 0`, mọi byte đầu ra **trùng khớp từng bit** với golden vector `KFEO v1` hiện có.
- **Chính sách nâng cấp & rollback *(quyết định kỹ thuật)*:**
  - Rollback OTA tự động trong cửa sổ `pending_verify` được bảo toàn 100% (vì `pending_verify` luôn khóa `face.enroll`, chưa từng ghi bản ghi `kBatchCount` nào).
  - Sau khi firmware `proto_v: 2` đã xác minh (`VALID`) và thực hiện `multi_5`, outbox trên flash nâng cấp theo hướng **một chiều (`v1 → v2`)** (tương tự nâng cấp HMAC của `KFDB v1` ở B5.1): firmware `proto_v: 1` cũ sẽ từ chối bit `kBatchCount = 128` nếu hạ cấp thủ công. Việc đo đối chứng A/B (`1 góc` vs `5 góc`) chạy trực tiếp trên cùng firmware `proto_v: 2` bằng 2 chế độ `single`/`multi_5` mà không cần hạ cấp về `v1`.

#### 4. Sự kiện `face.command_result`
- Khi `enrolled_count <= 1`: JSON giữ nguyên 100% như v1.1.
- Khi `enrolled_count == 5` (chế độ `multi_5`, `outcome == "completed"`): giữ nguyên các trường cũ (với `template_id = first_id`) và bổ sung:
  ```json
  "template_ids": [11, 12, 13, 14, 15],
  "pose_tags": ["front", "left", "right", "up", "down"]
  ```
  - Tổng kích thước gói JSON `~410 B`, nằm sâu trong giới hạn `max_payload = 1.024 B`.
  - Khi `outcome != "completed"` (lỗi hoặc `uncertain`): không thêm `template_ids`/`pose_tags` (giữ nguyên định dạng v1.1).

#### 5. Đối soát `face.sync` / `face.catalog`
- Giữ nguyên định dạng `face.catalog` (chỉ có `template_id` + `user_id` từ `KFDB v1`).
- Khi Backend áp dụng `face.catalog`, nếu `(device_id, store_epoch, template_id)` đã tồn tại trong `face_templates` thì **bảo toàn `pose_tag` hiện có**; mẫu mới phát hiện chỉ qua `face.sync` (không đi qua `face.command_result` 5 góc) giữ `pose_tag = NULL`.

---

### 5.6. MariaDB Migration `008_face_multi_angle.sql`, Backend & Web Console

#### Database (`database/mariadb/008_face_multi_angle.sql` — nâng schema `7 → 8`)
Chỉ thực hiện thay đổi cộng thêm, không xóa hay làm mất dữ liệu hiện có:
- `face_templates`: thêm cột `pose_tag VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL CHECK(pose_tag IS NULL OR pose_tag IN ('front','left','right','up','down'))`.
- `face_commands`:
  - Thêm cột `enroll_mode VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL CHECK(enroll_mode IS NULL OR enroll_mode IN ('single','multi_5'))`.
  - Thêm cột `result_template_count TINYINT UNSIGNED NULL`.
  - Nới ràng buộc `capture_timeout_s` từ `BETWEEN 10 AND 60` lên `BETWEEN 10 AND 90` trên MariaDB >= 10.6 (`ALTER TABLE face_commands DROP CONSTRAINT IF EXISTS capture_timeout_s;` rồi `ADD CONSTRAINT face_commands_capture_timeout_chk CHECK(capture_timeout_s IS NULL OR capture_timeout_s BETWEEN 10 AND 90);`, bắt buộc kiểm chứng bằng test nâng cấp `v7 → v8`).
- `INSERT IGNORE INTO schema_migrations VALUES(8);`
- Cập nhật [migrate.ts](../../../tools/kit-console/src/migrate.ts) (hỗ trợ nâng từ phiên bản 1..7 lên 8), [store.ts](../../../tools/kit-console/src/store.ts) (chấp nhận schema `1..8`) và [grant-runtime.ts](../../../tools/kit-console/src/grant-runtime.ts) (bổ sung quyền `INSERT/UPDATE` các cột mới cho tài khoản runtime khi `version >= 8`, không cấp `DELETE/TRUNCATE/DDL`).
- **Chính sách cổng schema Backend *(quyết định kỹ thuật)*:** `FaceService` trong [face.ts](../../../tools/kit-console/src/face.ts) nâng cổng sang **fail-closed `schemaVersion >= 8`** (trả `503 FACE_SCHEMA_REQUIRED` nếu DB chưa chạy migration `008`, trong khi LCD/OTA/`door.unlock` vẫn chạy bình thường) — nhất quán với tiền lệ migration `006`/`007`, giữ 1 đường SQL duy nhất và tránh làm rơi `pose_tag` âm thầm. Triển khai bắt buộc chạy `migrate` (`008`) + `grant-runtime` trước khi khởi động Backend mới.
- Cập nhật đồng bộ [ke-hoach-kho-khuon-mat-trung-tam-hybrid.md](../../plans/ke-hoach-kho-khuon-mat-trung-tam-hybrid.md): mở rộng `pose_tag` trong `central_face_templates` lên `('front','left','right','up','down','custom')` và dịch số migration `central_face_db` từ `008` sang `009`.

#### Backend (`tools/kit-console/src/`)
- `POST /api/kits/:id/face/enroll`:
  - Nhận `enroll_mode?: "single" | "multi_5"` (mặc định `"multi_5"` nếu kit có `proto_v >= 2`, ngược lại `"single"`).
  - Nếu gửi `enroll_mode: "multi_5"` xuống kit `proto_v === 1` → trả `400 UNSUPPORTED_ENROLL_MODE`.
  - Kiểm tra sớm sức chứa trước khi tạo lệnh:
    - `slots_needed = enroll_mode === "multi_5" ? 5 : 1`
    - `presence_face.count + slots_needed > presence_face.capacity` → `409 DATABASE_FULL`
    - `active_templates_of_user + slots_needed > 5` → `409 USER_LIMIT`
  - Kiểm tra `capture_timeout_s` theo `enroll_mode`: `10..90` cho `multi_5` (mặc định `60`), `10..60` cho `single` (mặc định `30`).
- `applyCommandResultInTx` trong [face.ts](../../../tools/kit-console/src/face.ts):
  - Xác minh `template_ids.length === pose_tags.length` (với `multi_5` đúng 5 phần tử, ID tăng đều hoặc hợp lệ dương) → upsert đủ 5 bản ghi vào `face_templates` kèm `pose_tag` trong cùng 1 transaction MariaDB và ghi `result_template_count = template_ids.length` vào `face_commands`.
- `simulate.ts`: bổ sung hỗ trợ mô phỏng `proto_v: 2` và lệnh `face.enroll` chế độ `multi_5` để kiểm thử tự động đầu cuối.

#### Web Console (`tools/kit-console/web/face-panel.tsx`)
- Trong khung "Đăng ký khuôn mặt":
  - Bộ chọn chế độ: **5 góc có hướng dẫn (Mặc định)** / **1 góc nhanh** (tự khóa tùy chọn 5 góc kèm chú thích nếu kit đang chạy firmware `proto_v: 1`).
  - Tự điều chỉnh thời gian chờ mặc định và giới hạn theo chế độ đang chọn (`60 s`, biên `10–90 s` cho 5 góc; `30 s`, biên `10–60 s` cho 1 góc).
  - Nếu người dùng đã có `>= 1` mẫu và đang chọn chế độ 5 góc, hiển thị cảnh báo rõ *"Người dùng đã có X/5 mẫu — cần xóa mẫu cũ trước khi đăng ký đủ 5 góc"* và vô hiệu hóa nút gửi lệnh để tránh gửi lỗi.
  - Khi trạng thái `capturing`: hiển thị hướng dẫn tương ứng chế độ 5 góc (*"Nhìn thẳng vào camera và nhấn ngắn nút BOOT 1 lần, sau đó làm theo hướng dẫn 5 góc trên màn hình LCD"*).
- Trong bảng "Mẫu khuôn mặt đang lưu": thêm cột **Góc mặt** hiển thị nhãn tiếng Việt (`Thẳng`, `Trái`, `Phải`, `Ngẩng`, `Cúi`, hoặc `—` cho mẫu cũ).

---

## 6. Chiến lược kiểm thử và nghiệm thu

### Kiểm thử phần mềm (tự động, trước khi chạm phần cứng)
1. **Host C++17 (ASan/UBSan — `bash tests/host/run.sh` & `bash scripts/kit-console.sh test-core`):**
   - `FacePoseEstimator`: mặt chuẩn `s_std_ldks_112`, xoay trái/phải/ngẩng/cúi, bất biến khi nghiêng đầu nhẹ `±10°`, từ chối nghiêng quá `>15°`, keypoints biên/lỗi/mắt đảo, hysteresis không dao động ở mép biên.
   - `MultiAngleEnrollTracker`: đủ 5 góc thành công; lệch góc/nghiêng đầu không làm mất bước trước; người khác chen vào bước 3 (`cosine < 0.40`) bị từ chối và cho thử lại bước 3; timeout ở bước 4 hủy sạch không phát batch.
   - `FaceStore::enroll_batch`: commit nguyên tử 5 mẫu, kiểm tra mất điện giữa chừng (power-loss rollback giữ kho cũ), từ chối `kDatabaseFull` / `kUserLimit` / `kIdExhausted` mà không đổi slot, đọc lại qua `reload()` khớp 100% `KFDB v1`.
   - `KFEO v1` & MQTT v1.1/v1.2: giữ nguyên 100% golden vector cũ cho `single`; mã hóa/giải mã vòng tròn `kBatchCount = 5`; tương thích ngược 5 khóa cũ và 6 khóa mới; từ chối timeout `> 90`, `enroll_mode` lạ, `duplicate_conflict` khi đổi `enroll_mode`.
2. **Backend, MariaDB & Web (`tools/kit-console`):**
   - Migration sạch (`001..008`) và nâng cấp từ DB v7 → v8 có sẵn dữ liệu `face_templates`/`face_commands`; kiểm tra quyền tối thiểu tài khoản runtime.
   - Tích hợp MariaDB tạm + broker TLS mô phỏng: enroll `multi_5` tạo đủ 5 dòng kèm `pose_tag`, enroll `single` tương thích ngược, chặn `USER_LIMIT` / `DATABASE_FULL` / `UNSUPPORTED_ENROLL_MODE`, `face.sync` bảo toàn `pose_tag`.
   - `npm run build --prefix tools/kit-console`, kiểm tra không lọt URL/CDN ngoài.
3. **Build & Cổng bộ nhớ Firmware:**
   - Build/verify đủ 4 cấu hình (`default`, `mqtt`, `face`, `face_recognition --profile b4`), không cảnh báo mới, vượt qua cổng ngân sách bộ nhớ Face (`IRAM/DIRAM/app_free`).

### Kiểm thử & Đo đối chứng trên bo ESP32-S3 thật *(chỉ thực hiện khi người dùng cho phép nạp)*
1. **Hiệu chuẩn dấu và ngưỡng góc thực tế (trước khi chốt ngưỡng cuối):**
   - Đọc log UART giá trị `(yaw, pitch, roll_deg)` ở 5 tư thế thật trước camera OV3660 (lưu log ngoài Git `.local/`, `umask 077`, không lưu ảnh/vector) để xác nhận dấu trái/phải khớp hướng mũi tên trên LCD và biên góc dễ thực hiện trong thực tế.
2. **Nghiệm thu chức năng 5 góc:**
   - Enroll 5 góc thành công (1 lần bấm `BOOT` ở bước 1 → tự chuyển đủ 5 góc → Web hiển thị 5 mẫu kèm nhãn góc).
   - Thử hết giờ ở bước 3 → xác nhận `count`, `generation` không đổi (all-or-nothing).
   - Thử người khác chen vào bước 2 → xác nhận từ chối và yêu cầu thử lại bước 2.
3. **Đo đối chứng A/B (1 góc vs 5 góc):**
   - Ghi bảng so sánh `score`, `margin`, tỷ lệ nhận đúng (TAR), `ambiguous` và nhận nhầm người lạ (FAR) giữa đăng ký **1 góc** và **5 góc** trên cùng điều kiện: nhìn thẳng, quay trái/phải ~15–25°, ngẩng/cúi nhẹ, ánh sáng yếu/ngược sáng, đeo/bỏ kính.
   - Kiểm tra `kit_memory` UART ≥ 5 phút: `min_internal ≥ 80 KiB`, `largest_internal ≥ 50 KiB`, `free_psram` ổn định, `oom_cnt = 0`.

---

## 7. Những điểm để lại cho người triển khai (Left to the builder)

- Thiết kế tọa độ pixel cụ thể cho 5 chấm tiến độ và mũi tên định hướng trong `FaceIdIndicator` trên màn `240×240`, miễn rõ ràng và không chồng lấn nhãn tiếng Việt 2 dòng.
- Cấu trúc chia file nội bộ trong `firmware/kit-console/core/` (tách `face_pose.hpp/cpp` hay gộp một phần vào `face_service.hpp/cpp` theo quy ước dự án) và cách tổ chức fixture kiểm thử.
- Tinh chỉnh nhỏ hằng số thời gian chuyển bước (`~500–800 ms`), chu kỳ giữ mỗi góc (`~1,2–1,5 s`) và biên hysteresis trong phạm vi đã nêu khi chạy kiểm chứng thực tế trên bo.
- Quyết định giữ hoặc thêm nút tiện ích "Xóa mẫu cũ & đăng ký 5 góc" ở phiên bản UI sau; đợt này ưu tiên chặn rõ và để người vận hành chủ động bấm "Xóa toàn bộ mẫu" có xác nhận (tránh xóa nhầm).
