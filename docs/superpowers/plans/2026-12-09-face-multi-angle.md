# Đăng ký khuôn mặt 5 góc có hướng dẫn (Nhiệm vụ 2) — Kế hoạch triển khai

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Triển khai trọn luồng đăng ký khuôn mặt **5 góc có hướng dẫn trực quan thời gian thực trên LCD** (`front`, `left`, `right`, `up`, `down`), lưu nguyên tử 5 mẫu gắn `pose_tag` (giữ chế độ `single` 1 góc tương thích ngược) sẵn sàng cho lộ trình chuyển kho lên Server (PA3 Hybrid).

**Architecture:** Tận dụng 5 keypoints sẵn có của `MSRMNP_S8_V1` trong lõi thuần C++17 (`face_pose.hpp/cpp`) để tính `yaw/pitch/roll` khử nghiêng đầu và điều phối máy trạng thái 5 bước trên PSRAM sau 1 lần bấm `BOOT` ở bước 1. Khi đủ 5 góc và xác minh cùng 1 người với mẫu `front`, `FaceStore::enroll_batch()` ghi nguyên tử 1 lần vào `KFDB v1` (không đổi định dạng nhị phân), phát kết quả qua `KFEO v1` (bit flag `kBatchCount = 128`) và MQTT `proto_v = 2`, lưu `pose_tag` vào MariaDB v8 và hiển thị trên Web Console.

**Tech Stack:** C++17 (`-fno-exceptions`, ASan/UBSan host tests), ESP-IDF 5.4.3 / LVGL (`kit_font_vi`), TypeScript / Fastify / MariaDB >= 10.6 (`tsx --test`), React 19 / Vite.

**Spec:** [docs/superpowers/specs/2026-12-09-face-multi-angle-design.md](../specs/2026-12-09-face-multi-angle-design.md)

## Global Constraints

- Không đổi định dạng nhị phân `KFDB v1`, bảng phân vùng `partitions.csv`, hay pinout LCD/loa/camera/GPIO14.
- Giữ kích thước bản ghi `KFEO v1` đúng `256 B`; mọi bản ghi `single` (`enrolled_count <= 1`) phải khớp từng bit với `tests/fixtures/face-store-v1-golden.hex`.
- Giữ đóng băng 100% 49 vector trong `tests/fixtures/mqtt-face-v1.json`; mọi vector v1.2 đặt ở `tests/fixtures/mqtt-face-v2.json`.
- Thứ tự 5 keypoints `MSRMNP_S8_V1` (đã xác minh trong ESP-DL `dl_feat_image_preprocessor.cpp`): `[0,1]=eye_l`, `[2,3]=mouth_l`, `[4,5]=nose`, `[6,7]=eye_r`, `[8,9]=mouth_r`.
- Camera OV3660 chạy `320×240 RGB565`, `hmirror = 0, vflip = 0`; tách hằng số `kYawSign` để xác minh dấu trái/phải trên bo thật.
- Bộ đệm 5 embedding tạm (`10 KiB`) phải nằm trong `Worker` cấp phát bằng `MALLOC_CAP_SPIRAM`; không thêm `IRAM_ATTR`, không đưa stack `kit_face` sang PSRAM, vượt cổng ngân sách bộ nhớ Face CI.
- Toàn bộ nhãn tiếng Việt trên LCD chỉ dùng ký tự trong phạm vi `kit_font_vi.c` (ASCII `0x20–0x7e` + chữ cái tiếng Việt); mũi tên/chấm tiến độ vẽ bằng hình vector LVGL.
- Web Console không tải font/CDN ngoài, dùng đuôi `.js` cho import tương đối (`moduleResolution: nodenext`), qua kiểm tra `npm run build --prefix tools/kit-console`.
- Script Bash trong `scripts/*.sh` và `tests/host/run.sh` phải bọc ngoặc kép phần tử mảng có dấu phẩy (tránh `SC2054`).
- Không đưa ảnh mặt, vector embedding thật hay log UART vào Git; không tự nạp flash lên bo thật khi chưa có sự cho phép tường minh của người dùng.

## Review Focus

- **Nhấn `BOOT` sớm trước khi mặt vào đúng góc thẳng bước 1:** Nếu người dùng bấm `BOOT` khi đang quay nghiêng hoặc lệch tâm, `phase_since` phải bị xóa (`0`) để cú bấm cũ không tự kích chụp khi họ quay thẳng sau đó *(kiểm trong Task 5)*.
- **Payload `face.command_result` hỏng hoặc sai khớp `template_ids`/`pose_tags`:** Mảng trùng ID, sai độ dài (`!= 5`), `template_ids[0] !== template_id`, hoặc `pose_tag` ngoài danh sách phải bị parser Backend từ chối sạch, không ghi bản ghi lỗi vào `face_templates` *(kiểm trong Task 7)*.
- **Chênh lệch sức chứa tại thời điểm kit nhận lệnh (`28/32` mẫu hoặc user đã có `1/5` mẫu):** Cả `Worker::command()` (trước khi mở camera) và `FaceStore::enroll_batch()` (lúc commit) phải từ chối bằng `database_full`/`user_limit` mà không làm thay đổi flash hay RAM *(kiểm trong Task 3 & Task 5)*.
- **Ký tự ngoài bộ glyph `kit_font_vi.c` trên LCD (`✓`, `—`, mũi tên Unicode):** Chuỗi nhãn hiển thị trên LCD phải được kiểm tự động chỉ chứa mã Unicode có trong `kit_font_vi.c` để không hiển thị ô vuông thiếu dấu *(kiểm trong Task 5)*.
- **`face.sync` / `face.catalog` chạy sau `multi_5` ghi đè mất `pose_tag`:** `applyCatalogInTx()` phải giữ nguyên `pose_tag` đã lưu cho các `(device_id, store_epoch, template_id)` còn hoạt động, chỉ để `NULL` cho mẫu chưa từng đi qua `multi_5` *(kiểm trong Task 7)*.

---

## Bản đồ file thay đổi (File Structure)

| Nhóm | Tạo mới | Sửa đổi |
|---|---|---|
| Core Pose & Tracker | `firmware/kit-console/core/face_pose.hpp`, `firmware/kit-console/core/face_pose.cpp`, `firmware/kit-console/test/face_pose_test.cpp` | `tests/host/run.sh` |
| Core Store Batch | — | `firmware/kit-console/core/face_store.hpp`, `firmware/kit-console/core/face_store.cpp`, `firmware/kit-console/test/face_store_test.cpp` |
| Core MQTT v1.2 & KFEO | `tests/fixtures/mqtt-face-v2.json` | `firmware/kit-console/core/mqtt_protocol.hpp`, `firmware/kit-console/core/mqtt_protocol.cpp`, `firmware/kit-console/core/face_event_outbox.cpp`, `firmware/kit-console/test/mqtt_face_test.cpp` |
| Firmware Runtime & LCD | — | `firmware/kit-console/main/CMakeLists.txt`, `firmware/kit-console/main/face_worker.hpp`, `firmware/kit-console/main/face_worker.cpp`, `firmware/kit-console/main/display.cpp` |
| Database v8 | `database/mariadb/008_face_multi_angle.sql` | `tools/kit-console/src/migrate.ts`, `tools/kit-console/src/store.ts`, `tools/kit-console/src/grant-runtime.ts`, `tools/kit-console/test/schema.test.ts` |
| Backend MQTT/API/Sim | — | `tools/kit-console/src/mqtt-protocol.ts`, `tools/kit-console/src/face.ts`, `tools/kit-console/src/server.ts`, `tools/kit-console/src/simulate.ts`, `tools/kit-console/test/face-protocol.test.ts`, `tools/kit-console/test/face-backend.test.ts` |
| Web Console & Tài liệu | — | `tools/kit-console/web/face-panel.tsx`, `tools/kit-console/web/style.css`, `docs/reference/kit-console-mqtt-protocol.md`, `docs/plans/ke-hoach-mo-khoa-va-dang-ky-da-goc.md`, `docs/plans/ke-hoach-kho-khuon-mat-trung-tam-hybrid.md`, `docs/plans/ke-hoach-ket-noi-server-rieng.md` |

---

### Task 1: Core C++17 Pose Estimator từ 5 keypoints (`face_pose`)

**Files:**
- Create: `firmware/kit-console/core/face_pose.hpp`
- Create: `firmware/kit-console/core/face_pose.cpp`
- Create: `firmware/kit-console/test/face_pose_test.cpp`
- Modify: `tests/host/run.sh:7-42`

**Interfaces:**
- Consumes: `kit::EnrollGuidance` từ `firmware/kit-console/core/face_service.hpp`.
- Produces (trong namespace `kit`):
  - `enum class FacePose : uint8_t { kFront = 0, kLeft = 1, kRight = 2, kUp = 3, kDown = 4 };`
  - `constexpr std::size_t kMultiAngleCount = 5;`
  - `constexpr float kYawSign = 1.0f;` *(cấu hình dấu trục ngang cho `hmirror = 0`)*
  - `std::string_view face_pose_tag(FacePose pose);` (`"front"`, `"left"`, `"right"`, `"up"`, `"down"`)
  - `enum class PoseCue : uint8_t { kNone, kCenter, kLeft, kRight, kUp, kDown, kLevelHead };`
  - `enum class PoseGuidance : uint8_t { kInvalidLandmarks, kTiltHead, kAlignYawCenter, kAlignPitchCenter, kTurnLeft, kTurnLeftMore, kTurnLeftLess, kTurnRight, kTurnRightMore, kTurnRightLess, kLookUp, kLookUpLess, kLookDown, kLookDownLess, kInTarget };`
  - `struct FaceLandmarks { int eye_l_x, eye_l_y, mouth_l_x, mouth_l_y, nose_x, nose_y, eye_r_x, eye_r_y, mouth_r_x, mouth_r_y; };`
  - `struct PoseMetrics { bool valid = false; float yaw = 0.0f, pitch = 0.0f, roll_deg = 0.0f, inter_ocular = 0.0f, eye_to_mouth = 0.0f; };`
  - `struct PoseAssessment { PoseGuidance guidance = PoseGuidance::kInvalidLandmarks; PoseCue cue = PoseCue::kNone; PoseMetrics metrics{}; };`
  - `PoseMetrics estimate_pose(const FaceLandmarks &lm, int frame_width = 320, int frame_height = 240);`
  - `PoseAssessment evaluate_pose_guidance(FacePose target, const FaceLandmarks &lm, bool was_in_target, int frame_width = 320, int frame_height = 240);`

- [ ] **Step 1: Viết bài test thất bại cho `estimate_pose` và `evaluate_pose_guidance` trong `firmware/kit-console/test/face_pose_test.cpp`**

```cpp
// Kiểm tra:
// 1. Canonical ESP-DL landmarks (s_std_ldks_112 phóng tỉ lệ 1.5x đặt giữa khung 320x240)
//    -> valid=true, |yaw| < 0.02f, |pitch| < 0.02f, |roll_deg| < 1.0f -> kFront = kInTarget.
// 2. Xoay toàn bộ 5 điểm quanh tâm mặt +9 độ (roll nhẹ trong biên <= 12 độ):
//    -> de-rolled yaw và pitch giữ sai lệch < 0.02f so với bản không xoay -> kFront vẫn kInTarget.
// 3. Roll = +18 độ (> 15 độ) -> mọi mục tiêu trả kTiltHead + PoseCue::kLevelHead.
// 4. Các mục tiêu kLeft (yaw=+0.28), kRight (yaw=-0.28), kUp (pitch=-0.16), kDown (pitch=+0.18)
//    -> kInTarget; thiếu góc trả kTurnLeft/kTurnRight/kLookUp/kLookDown kèm PoseCue đúng chiều;
//    quá góc (yaw=+0.50 hoặc pitch=-0.30) trả kTurnLeftLess/kLookUpLess.
// 5. Hysteresis: yaw=+0.16 khi was_in_target=false với kLeft -> kTurnLeftMore;
//    khi was_in_target=true (biên giữ nới 0.03 -> >= 0.15) -> vẫn kInTarget.
// 6. Lỗi hình học: mắt trái/phải đảo (eye_r_x <= eye_l_x), inter_ocular < 22px,
//    eye_to_mouth < 18px, tọa độ ngoài khung -> valid=false -> kInvalidLandmarks.
```

- [ ] **Step 2: Nối `face-pose-test` vào `tests/host/run.sh` và chạy để xác nhận thất bại**

Thêm biên dịch & chạy `face_pose_test.cpp` (cờ `-fno-exceptions`, bọc ngoặc kép `"-fsanitize=address,undefined"` và thêm `$out/face-pose-test` vào `trap`).
Run: `bash tests/host/run.sh`
Expected: FAIL (chưa có `face_pose.hpp` / `face_pose.cpp`).

- [ ] **Step 3: Triển khai `estimate_pose()` và `evaluate_pose_guidance()` trong `firmware/kit-console/core/face_pose.hpp` và `face_pose.cpp`**

Cố định các ngưỡng đúng theo Spec §5.1:
- Biên hình học: mọi điểm trong `[0, frame_width] × [0, frame_height]`, `dx_eye > 0`, `inter_ocular >= 22.0f`, `eye_to_mouth >= 18.0f`.
- Khử xoay `-roll` quanh `eye_mid`, tính `yaw = kYawSign * (nose'.x' - 0.5f * mouth_mid'.x') / inter_ocular`, `pitch = (nose'.y' / eye_to_mouth) - 0.50f`.
- Biên vào (giữ nới `±0.03f` cho yaw/pitch và `+2.0f°` cho `roll` khi `was_in_target == true`):
  - `kFront`: `yaw ∈ [-0.10, +0.10]`, `pitch ∈ [-0.08, +0.08]`, `|roll| <= 12°`
  - `kLeft`: `yaw ∈ [+0.18, +0.42]`, `pitch ∈ [-0.12, +0.12]`, `|roll| <= 15°`
  - `kRight`: `yaw ∈ [-0.42, -0.18]`, `pitch ∈ [-0.12, +0.12]`, `|roll| <= 15°`
  - `kUp`: `yaw ∈ [-0.14, +0.14]`, `pitch ∈ [-0.24, -0.10]`, `|roll| <= 15°`
  - `kDown`: `yaw ∈ [-0.14, +0.14]`, `pitch ∈ [+0.10, +0.26]`, `|roll| <= 15°`

- [ ] **Step 4: Chạy host test để xác nhận PASS**

Run: `bash tests/host/run.sh`
Expected: PASS (không có cảnh báo biên dịch hay lỗi ASan/UBSan).

- [ ] **Step 5: Commit Task 1** *(chỉ thực hiện khi được phép triển khai)*

```bash
git add firmware/kit-console/core/face_pose.hpp firmware/kit-console/core/face_pose.cpp firmware/kit-console/test/face_pose_test.cpp tests/host/run.sh
git commit -m "feat(face-core): thêm ước lượng pose 5 keypoints và hướng dẫn góc"
```

---

### Task 2: Core C++17 `MultiAngleEnrollTracker` (máy trạng thái 5 bước)

**Files:**
- Modify: `firmware/kit-console/core/face_pose.hpp`
- Modify: `firmware/kit-console/core/face_pose.cpp`
- Modify: `firmware/kit-console/test/face_pose_test.cpp`

**Interfaces:**
- Consumes: `kit::Embedding`, `kit::normalize_embedding`, `kit::EnrollGuidance` từ `face_service.hpp`; `FacePose`, `PoseGuidance`, `kMultiAngleCount` từ Task 1.
- Produces (trong `face_pose.hpp`):
  - `enum class MultiStepEvent : uint8_t { kNone, kStepCaptured, kStepUnstable, kIdentityMismatch, kAllCompleted };`
  - `struct MultiAngleSample { FacePose pose; Embedding embedding; };`
  - `class MultiAngleEnrollTracker` với các phương thức:
    - `void start(uint64_t now_ms);`
    - `void reset();`
    - `void confirm_boot(uint64_t now_ms);` *(chuyển từ `WaitBoot` bước 0 sang pha tự chụp 5 bước)*
    - `bool active() const;`
    - `bool boot_confirmed() const;`
    - `std::size_t current_step() const;` (`0..4`)
    - `FacePose target_pose() const;`
    - `bool holding() const;`
    - `unsigned hold_progress(uint64_t now_ms) const;` (`0..100`)
    - `bool needs_embedding(uint64_t now_ms) const;`
    - `MultiStepEvent observe_frame(EnrollGuidance frame_guidance, PoseGuidance pose_guidance, uint64_t now_ms);`
    - `MultiStepEvent observe_embedding(const Embedding &raw, uint64_t now_ms);`
    - `const std::array<Embedding, kMultiAngleCount> &embeddings() const;`

- [ ] **Step 1: Viết bài test thất bại cho `MultiAngleEnrollTracker` trong `face_pose_test.cpp`**

```cpp
// Kiểm tra:
// 1. Trước confirm_boot(): observe_frame(kHoldStill, kInTarget) không tự bắt đầu holding()
//    và needs_embedding() == false.
// 2. Sau confirm_boot(): đủ 5 bước (front->left->right->up->down), mỗi bước giữ >= 1200ms
//    và nhận 2 embedding cách nhau >= 500ms có cosine >= 0.65f, và bước 1..4 có cosine >= 0.40f
//    so với bước 0 (front anchor) -> bước 0..3 trả kStepCaptured, bước 4 trả kAllCompleted,
//    embeddings() chứa đủ 5 vector chuẩn hóa L2.
// 3. Nhiễu nội góc (2 mẫu cùng bước có cosine < 0.65f) -> trả kStepUnstable, reset riêng bước hiện tại.
// 4. Người khác chen vào bước 2 (cosine với anchor front < 0.40f) -> trả kIdentityMismatch,
//    chỉ reset bước 2 (current_step() vẫn là 2, giữ nguyên embeddings bước 0 và 1).
// 5. Lệch khung/lệch góc ở bước 3 -> reset đồng hồ giữ bước 3 nhưng giữ current_step() == 3.
// 6. reset() xóa sạch trạng thái và bộ đệm phiên (all-or-nothing).
```

- [ ] **Step 2: Chạy test để xác nhận thất bại**

Run: `bash tests/host/run.sh`
Expected: FAIL (`MultiAngleEnrollTracker` chưa định nghĩa).

- [ ] **Step 3: Triển khai `MultiAngleEnrollTracker` trong `face_pose.hpp` và `face_pose.cpp`**

Quy tắc cố định:
- Hằng số: `kStepHoldMs = 1200`, `kSampleGapMs = 500`, `kIntraPoseMinCosine = 0.65f`, `kCrossPoseMinCosine = 0.40f`.
- Mỗi bước thu 2 embedding hợp lệ (`sample0` tại `>= 500 ms` sau khi bắt đầu giữ, `sample1` tại `>= 1200 ms` và cách `sample0 >= 500 ms`), trung bình chuẩn hóa L2 ra `results_[step_]`.
- Dùng `float` dot product (tận dụng FPU 32-bit ESP32-S3) cho cosine.

- [ ] **Step 4: Chạy host test để xác nhận PASS**

Run: `bash tests/host/run.sh`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add firmware/kit-console/core/face_pose.hpp firmware/kit-console/core/face_pose.cpp firmware/kit-console/test/face_pose_test.cpp
git commit -m "feat(face-core): thêm máy trạng thái đăng ký 5 góc MultiAngleEnrollTracker"
```

---

### Task 3: `FaceStore::enroll_batch()` nguyên tử (không đổi `KFDB v1`)

**Files:**
- Modify: `firmware/kit-console/core/face_store.hpp:143-205`
- Modify: `firmware/kit-console/core/face_store.cpp:608-793`
- Modify: `firmware/kit-console/test/face_store_test.cpp`

**Interfaces:**
- Consumes: `FaceStore::persist()`, `FaceService::enroll()` trong `face_store.cpp` và `face_service.cpp`.
- Produces (trong `face_store.hpp`):
  - `struct StoreBatchEnrollResult { StoreSaveStatus status = StoreSaveStatus::kStoreUnhealthy; EnrollStatus enrollment = EnrollStatus::kInvalidConfig; uint32_t first_template_id = 0; std::size_t count = 0; };`
  - `StoreBatchEnrollResult FaceStore::enroll_batch(std::string_view user_id, const Embedding *embeddings, std::size_t count);`

- [ ] **Step 1: Viết bài test thất bại cho `FaceStore::enroll_batch()` trong `firmware/kit-console/test/face_store_test.cpp`**

```cpp
// Kiểm tra:
// 1. Happy path: enroll_batch("u01", 5 embeddings, 5) -> status=kOk, first_template_id=1, count=5,
//    generation tăng đúng +1 (không phải +5), size()==5, reload() từ storage đọc lại đúng 5 mẫu
//    với template_id 1..5 và match() khớp từng góc.
// 2. Database full (Review Focus): kho đã có 28 mẫu -> enroll_batch("u_new", 5) trả
//    kRejected + EnrollStatus::kDatabaseFull; kho vẫn đúng 28 mẫu, generation không đổi.
// 3. User limit (Review Focus): user "u01" đã có 1 mẫu -> enroll_batch("u01", 5) trả
//    kRejected + EnrollStatus::kUserLimit; kho không đổi.
// 4. Invalid embedding ở phần tử thứ 4 (NaN/zero) -> trả kRejected + kInvalidEmbedding,
//    không ghi gì xuống flash.
// 5. Mất điện (fail-point I/O ở giữa lần write slot) -> trả kIoError/kVerifyFailed/kCommitUnknown,
//    sau reload() kho khôi phục đúng trạng thái cũ (all-or-nothing, 0 mẫu mới lọt vào).
// 6. next_template_id sát UINT32_MAX (UINT32_MAX - 3) với count=5 -> trả kRejected + kIdExhausted.
```

- [ ] **Step 2: Chạy test để xác nhận thất bại**

Run: `bash tests/host/run.sh`
Expected: FAIL (`enroll_batch` chưa tồn tại).

- [ ] **Step 3: Mở rộng `FaceStore::Delta` và triển khai `FaceStore::enroll_batch()` trong `face_store.hpp/cpp`**

- Trong `FaceStore::Delta`: thêm `std::size_t added_count = 0;`, cập nhật `each_record` trong `persist()` duyệt `for (std::size_t i = 0; i < delta.added_count; ++i)` và cập nhật điều kiện dọn slot cũ (`delta.added_count == 0`).
- `enroll_batch()` kiểm tra trước toàn bộ ràng buộc (`health_ == kHealthy`, `count >= 1 && count <= config_.max_templates_per_user`, `service_.size() + count <= config_.max_templates`, `user_count + count <= config_.max_templates_per_user`, `following_id <= UINT32_MAX - count`, chuẩn hóa L2 cả `count` vector), dựng `std::vector<FaceTemplate> staged` với ID liên tiếp `following_id..following_id+count-1`, gọi `persist()` đúng 1 lần rồi mới đẩy vào `service_`.
- Giữ `FaceStore::enroll(user, embedding)` tương thích 100% (gọi `enroll_batch(user, &embedding, 1)` hoặc dùng chung `Delta{&staged, 1}`).

- [ ] **Step 4: Chạy toàn bộ host tests để xác nhận PASS (kể cả golden vector `face-store-v1-golden.hex`)**

Run: `bash tests/host/run.sh`
Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add firmware/kit-console/core/face_store.hpp firmware/kit-console/core/face_store.cpp firmware/kit-console/test/face_store_test.cpp
git commit -m "feat(face-store): thêm enroll_batch nguyên tử không đổi định dạng KFDB v1"
```

---

### Task 4: Giao thức MQTT v1.2 & Outbox `KFEO v1` batch + Fixture dùng chung

**Files:**
- Create: `tests/fixtures/mqtt-face-v2.json`
- Modify: `firmware/kit-console/core/mqtt_protocol.hpp:72-206`
- Modify: `firmware/kit-console/core/mqtt_protocol.cpp:420-830`
- Modify: `firmware/kit-console/core/face_event_outbox.cpp:24-174`
- Modify: `firmware/kit-console/test/mqtt_face_test.cpp`
- Modify: `firmware/kit-console/test/face_store_test.cpp`
- Modify: `tests/host/run.sh:28-30`

**Interfaces:**
- Produces (trong `kit::mqtt`):
  - `enum class FaceEnrollMode : uint8_t { kSingle = 0, kMulti5 = 1 };`
  - `FacePresence::proto_v` (`uint8_t proto_v = 1;` — firmware mới đặt `2`)
  - `FaceCommand::enroll_mode` (`FaceEnrollMode enroll_mode = FaceEnrollMode::kSingle;`, có mặt trong `same_content()`)
  - `FaceEvent::enrolled_count` (`uint8_t enrolled_count = 0;` — `0` hoặc `1` cho đơn mẫu, `5` cho `multi_5`)
  - `KFEO v1` flag bit `kBatchCount = 128` (`1 << 7`): chỉ bật khi `kCommandResult && command_type == kEnroll && enrolled_count > 1`, lưu `enrolled_count` tại `p + 20..23`.
  - Wire `face.command_result` khi `enrolled_count == 5 && outcome == kCompleted`: giữ `"template_id": first_id` và thêm `"template_ids":[id0..id4],"pose_tags":["front","left","right","up","down"]`.

- [ ] **Step 1: Tạo `tests/fixtures/mqtt-face-v2.json` và viết test thất bại trong `mqtt_face_test.cpp` + `face_store_test.cpp`**

Fixture `mqtt-face-v2.json` chứa các vector:
- `face.enroll` 6 khóa với `"enroll_mode":"multi_5"`, `capture_timeout_s: 60` và `90` → `kNone`, `enroll_mode = kMulti5`.
- Từ chối: `multi_5` với `capture_timeout_s: 91` hoặc `9` → `invalid_command`; 5 khóa (không `enroll_mode`) với `capture_timeout_s: 61` → `invalid_command`; 6 khóa với `"enroll_mode":"single"` hoặc `"enroll_mode":"multi_3"` → `invalid_command`.
- `same_content()`: cùng `command_id` đổi giữa 5 khóa `single` và 6 khóa `multi_5` → khác nội dung (`duplicate_conflict`).
- `ota_presence(..., &face)` với `face.proto_v = 2` → JSON chứa `"proto_v":2` (đúng 9 khóa).
- `face_event()` cho `kCommandResult` (`kEnroll`, `completed`, `template_id = 11`, `enrolled_count = 5`) → JSON chứa `"template_id":11`, `"template_ids":[11,12,13,14,15]`, `"pose_tags":["front","left","right","up","down"]` và kích thước `<= 1024 B`.
- `FaceEventOutbox`: enqueue + reload vòng tròn bản ghi `enrolled_count = 5` (giữ nguyên `template_id` & `enrolled_count = 5`), đồng thời toàn bộ test golden vector `KFEO v1` cũ cho `enrolled_count <= 1` giữ nguyên 100%.

- [ ] **Step 2: Chạy test để xác nhận thất bại**

Run: `bash tests/host/run.sh`
Expected: FAIL.

- [ ] **Step 3: Triển khai MQTT v1.2 và `KFEO v1` `kBatchCount` trong `mqtt_protocol.hpp/cpp` và `face_event_outbox.cpp`**

- Trong `face_command()`: nhận khóa thứ 9 `"enroll_mode"` riêng cho `kEnroll`; cho phép đúng 2 mask hợp lệ: mask 5 khóa cũ (`kSingle`, `10 <= seconds <= 60`) và mask 6 khóa có `"enroll_mode":"multi_5"` (`kMulti5`, `10 <= seconds <= 90`).
- Trong `valid_face_event()`: với `kCommandResult`, chỉ cho phép `enrolled_count > 1` khi `command_type == kEnroll && outcome == kCompleted && template_id && !removed && enrolled_count == kMultiAngleCount` và `*template_id <= UINT32_MAX - (enrolled_count - 1)`.
- Trong `face_event_outbox.cpp`: thêm `kBatchCount = 128`, mã hóa/giải mã `enrolled_count` tại `p + 20..23` chỉ khi `kBatchCount` bật (và từ chối nếu cả `kRemoved` lẫn `kBatchCount` cùng bật).
- Cập nhật `tests/host/run.sh` truyền thêm `$root/tests/fixtures/mqtt-face-v2.json` cho `mqtt-face-test` (vẫn chạy đủ 49 vector `mqtt-face-v1.json` không chỉnh sửa).

- [ ] **Step 4: Chạy toàn bộ host tests để xác nhận PASS**

Run: `bash firmware/kit-console/test/run-host.sh && bash scripts/kit-console.sh test-core`
Expected: PASS tất cả test C++17 (ASan/UBSan), `mqtt-face-v1.json` (49/49), `mqtt-face-v2.json`, `face-store-v1-golden.hex`, `portal_test.mjs`.

- [ ] **Step 5: Commit Task 4**

```bash
git add tests/fixtures/mqtt-face-v2.json firmware/kit-console/core/mqtt_protocol.hpp firmware/kit-console/core/mqtt_protocol.cpp firmware/kit-console/core/face_event_outbox.cpp firmware/kit-console/test/mqtt_face_test.cpp firmware/kit-console/test/face_store_test.cpp tests/host/run.sh
git commit -m "feat(face-protocol): mở rộng MQTT v1.2 multi_5 và cờ batch trên KFEO v1"
```

---

### Task 5: Tích hợp Firmware ESP32-S3 (`face_worker`, `display`, `CMakeLists`) & Kiểm tra cổng bộ nhớ

**Files:**
- Modify: `firmware/kit-console/main/CMakeLists.txt:8-13`
- Modify: `firmware/kit-console/main/face_worker.hpp:9-25`
- Modify: `firmware/kit-console/main/face_worker.cpp:106-610`
- Modify: `firmware/kit-console/main/display.cpp:48-295`
- Modify: `firmware/kit-console/test/face_runtime_state_test.cpp`

**Interfaces:**
- Consumes: `FacePoseEstimator` & `MultiAngleEnrollTracker` (Task 1–2), `FaceStore::enroll_batch()` (Task 3), `FaceEnrollMode` / `proto_v = 2` / `enrolled_count` (Task 4).
- Produces:
  - `face_worker::Notice` bổ sung `uint8_t step = 0, total_steps = 0; kit::PoseCue cue = kit::PoseCue::kNone;`
  - Hàm helper thuần C++ trong `face_pose.hpp/cpp`: `const char *pose_guidance_text(FacePose target, PoseGuidance guidance, bool waiting_boot);` và `const char *pose_step_done_text(FacePose pose);` (chỉ dùng ASCII + tiếng Việt trong `kit_font_vi.c`) để test tự động được trên host!
  - Firmware phát `presence.face.proto_v = 2`.

- [ ] **Step 1: Viết bài test host (Review Focus #1 & #4) cho nhãn tiếng Việt `kit_font_vi.c` và điều kiện `phase_since` khi bấm `BOOT`**

Trong `firmware/kit-console/test/face_pose_test.cpp` (và `face_runtime_state_test.cpp`):
- Duyệt toàn bộ tổ hợp `(FacePose, PoseGuidance, waiting_boot)` từ `pose_guidance_text()` và `pose_step_done_text()`: xác minh không chuỗi nào rỗng, độ dài `< 128 B`, và mọi codepoint UTF-8 đều nằm trong tập glyph đã biên dịch của `kit_font_vi.c` (`0x0a`, `0x20..0x7e`, `0xa0..0xff`, `0x102..0x103`, `0x110..0x111`, `0x128..0x129`, `0x168..0x169`, `0x1a0..0x1a1`, `0x1af..0x1b0`, `0x1ea0..0x1ef9`).
- Kiểm tra `phase_since`: nếu `confirm_boot_press(pressed_at)` mang `pressed_at < phase_since` (nhấn trước khi đạt góc thẳng `kFront + kInTarget`) thì không được kích hoạt `confirmed`.

- [ ] **Step 2: Chạy host test để xác nhận thất bại**

Run: `bash tests/host/run.sh`
Expected: FAIL (`pose_guidance_text` chưa tồn tại).

- [ ] **Step 3: Nối `face_pose.cpp` vào `CMakeLists.txt`, nâng cấp `display.cpp` và `face_worker.cpp`**

- `CMakeLists.txt`: thêm `"../core/face_pose.cpp"` vào `face_core`.
- `face_worker.hpp` & `display.cpp`:
  - Mở rộng `FaceIdIndicator` vẽ 5 chấm tiến độ nhỏ phía trên vòng indicator (ẩn khi `total_steps <= 1`) và 4 mũi tên vector LVGL (`◀ ▶ ▲ ▼`, vẽ bằng `lv_line`) bật theo `Notice::cue`, đổi màu xanh dương khi chỉnh góc và vòng tiến độ xanh lá khi `Icon::kHolding`.
  - Cập nhật `render()` truyền `(icon, progress, step, total_steps, cue)` và `notice_changed` so sánh cả `step/total_steps/cue`.
- `face_worker.cpp`:
  - Đặt `presence.proto_v = 2` trong `Worker::refresh()`.
  - Trong `Worker::command()` (Review Focus #3): với `kEnroll`, tính `needed = (cmd.enroll_mode == FaceEnrollMode::kMulti5) ? kMultiAngleCount : 1`. Kiểm tra sớm trước khi bật camera: nếu `status.count + needed > kDefaultMaxTemplates` → `finish(cmd, kFailed, kDatabaseFull)`; nếu số mẫu hiện tại của `cmd.user_id` `+ needed > 5` → `finish(cmd, kFailed, kUserLimit)`.
  - Trong `capture_boxes()`: trích thêm `std::vector<FaceLandmarks> landmarks_` song song với `boxes_` từ `face.keypoint` (`size() == 10`).
  - Trong `Worker`: thêm thành viên `MultiAngleEnrollTracker multi_;` và `uint64_t step_banner_until_ = 0;` (nằm trên PSRAM cùng `Worker`).
  - Trong `handle_capture()`:
    - Nếu `enrolled_->enroll_mode == FaceEnrollMode::kSingle`: giữ nguyên luồng 1 góc hiện có.
    - Nếu `kMulti5`:
      - Khi đang hiển thị thông báo hoàn tất góc trước (`now < step_banner_until_`), giữ màn `Icon::kSuccess` (`~600 ms`) rồi tự sang góc tiếp theo.
      - Gọi `guidance_.evaluate_enroll_frame(boxes_)` rồi `evaluate_pose_guidance(multi_.target_pose(), landmarks_[sel], multi_.holding())`.
      - Ở bước 1 trước `boot_confirmed()`: `good_for_boot = (frame_ok && pose == kInTarget)`; chỉ duy trì `shared.phase_since` khi `good_for_boot == true` (Review Focus #1). Khi nhận `shared.confirmed`, gọi `multi_.confirm_boot(now)`.
      - Sau `boot_confirmed()`: gọi `multi_.observe_frame(...)`; khi `multi_.needs_embedding(now)` thì gọi `extract()` và `multi_.observe_embedding(raw_, now)`:
        - `kStepCaptured`: đặt `step_banner_until_ = now + 600`, hiển thị `Icon::kSuccess` + `pose_step_done_text(...)`.
        - `kStepUnstable` / `kIdentityMismatch`: báo rõ lý do bằng tiếng Việt trên LCD (`"Mau chua on dinh\nGiu yen goc nay"` / `"Khong khop buoc 1\nThu lai goc nay"` có dấu chuẩn) và tiếp tục hướng dẫn bước hiện tại.
        - `kAllCompleted`: gọi `save_batch(*enrolled_, clock_at(now), multi_.embeddings())` → `store_->enroll_batch(...)` → `outcome(..., first_id, /*removed=*/{}, /*enrolled_count=*/5)`.
  - Khi `end_enroll()` (timeout/lỗi camera/cancel/OTA pause): gọi `multi_.reset()` để đảm bảo all-or-nothing sạch 100%.

- [ ] **Step 4: Chạy host test, kiểm định dạng, build/verify 4 profile ESP-IDF 5.4.3 và cổng bộ nhớ CI**

Run:
```bash
bash firmware/kit-console/test/run-host.sh
bash scripts/kit-console.sh test-core
python3 scripts/firmware.py verify kit_console --profile default
python3 scripts/firmware.py verify kit_console --profile mqtt
python3 scripts/firmware.py verify kit_console --profile face
python3 scripts/firmware.py verify face_recognition --profile b4
python3 scripts/verify-kit-console.py --profile face
```
*(Chạy thêm `clang-format --dry-run --Werror` trên các file C++ đã sửa.)*
Expected: Tất cả PASS, không cảnh báo biên dịch mới, cổng bộ nhớ Face PASS (`IRAM/DIRAM/app_free` trong ngưỡng).

- [ ] **Step 5: Commit Task 5**

```bash
git add firmware/kit-console/main/CMakeLists.txt firmware/kit-console/main/face_worker.hpp firmware/kit-console/main/face_worker.cpp firmware/kit-console/main/display.cpp firmware/kit-console/core/face_pose.hpp firmware/kit-console/core/face_pose.cpp firmware/kit-console/test/face_pose_test.cpp firmware/kit-console/test/face_runtime_state_test.cpp
git commit -m "feat(firmware): tích hợp đăng ký khuôn mặt 5 góc và hướng dẫn trực quan trên LCD"
```

---

### Task 6: MariaDB Migration `008_face_multi_angle.sql`, Schema v8 & Quyền Runtime

**Files:**
- Create: `database/mariadb/008_face_multi_angle.sql`
- Modify: `tools/kit-console/src/migrate.ts:46-95`
- Modify: `tools/kit-console/src/store.ts` (chấp nhận schema version `1..8`)
- Modify: `tools/kit-console/src/grant-runtime.ts:62-125`
- Modify: `tools/kit-console/test/schema.test.ts`

**Interfaces:**
- Produces:
  - Schema MariaDB version `8`:
    - `face_templates.pose_tag VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL CHECK(pose_tag IS NULL OR pose_tag IN ('front','left','right','up','down'))`
    - `face_commands.enroll_mode VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL CHECK(enroll_mode IS NULL OR enroll_mode IN ('single','multi_5'))`
    - `face_commands.result_template_count TINYINT UNSIGNED NULL CHECK(result_template_count IS NULL OR result_template_count BETWEEN 1 AND 5)`
    - `face_commands.capture_timeout_s` CHECK nới lên `BETWEEN 10 AND 90`
  - `grantRuntime()` cấp quyền `INSERT/UPDATE` các cột mới cho tài khoản runtime khi `version >= 8`, tuyệt đối không cấp `DELETE/TRUNCATE/DDL`.

- [ ] **Step 1: Viết bài test thất bại trong `tools/kit-console/test/schema.test.ts`**

Kiểm tra trên MariaDB tạm:
- `applySchema()` tạo sạch phiên bản `8` (`schema_migrations` chứa `1..8`).
- Nâng cấp từ DB phiên bản `7` (có sẵn dòng trong `face_templates` và `face_commands`) lên `8`: dữ liệu cũ giữ nguyên với `pose_tag = NULL`, `enroll_mode = NULL`; chèn được `capture_timeout_s = 90` và `pose_tag = 'up'`; từ chối `capture_timeout_s = 91`, `pose_tag = 'diagonal'`, `enroll_mode = 'multi_3'`.
- `grantRuntime()` trên DB v8 cho phép tài khoản ứng dụng `INSERT/UPDATE` `pose_tag`, `enroll_mode`, `result_template_count`, vẫn từ chối `DELETE` và `DDL`.

- [ ] **Step 2: Chạy `schema.test.ts` để xác nhận thất bại**

Run: `npm test --prefix tools/kit-console -- test/schema.test.ts`
Expected: FAIL (chưa có `008_face_multi_angle.sql`).

- [ ] **Step 3: Tạo `database/mariadb/008_face_multi_angle.sql` và cập nhật `migrate.ts`, `store.ts`, `grant-runtime.ts`**

- `008_face_multi_angle.sql`: dùng `ADD COLUMN IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS capture_timeout_s`, `ADD CONSTRAINT face_commands_capture_timeout_chk CHECK(...)` (kiểm chứng tương thích MariaDB >= 10.6), cuối file `INSERT IGNORE INTO schema_migrations VALUES(8);`.
- `migrate.ts`: thêm `"1,2,3,4,5,6,7"` vào danh sách nâng cấp hợp lệ và `"008_face_multi_angle.sql"` vào mảng `remaining`, cập nhật log phiên bản `8`.
- `store.ts`: cập nhật trần kiểm tra `schemaVersion` lên `8`.
- `grant-runtime.ts`: cập nhật cột `face_templates` (`pose_tag`) và `face_commands` (`enroll_mode`, `result_template_count`) khi `versions` có `8` (vẫn giữ điều kiện chạy được khi DB ở v6/v7).

- [ ] **Step 4: Chạy `schema.test.ts` để xác nhận PASS**

Run: `npm test --prefix tools/kit-console -- test/schema.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 6**

```bash
git add database/mariadb/008_face_multi_angle.sql tools/kit-console/src/migrate.ts tools/kit-console/src/store.ts tools/kit-console/src/grant-runtime.ts tools/kit-console/test/schema.test.ts
git commit -m "feat(db): thêm migration 008 lưu pose_tag và chế độ đăng ký đa góc"
```

---

### Task 7: Backend MQTT v1.2, Cổng Schema v8, API Enroll & Simulator (`tools/kit-console/src/`)

**Files:**
- Modify: `tools/kit-console/src/mqtt-protocol.ts`
- Modify: `tools/kit-console/src/face.ts`
- Modify: `tools/kit-console/src/server.ts`
- Modify: `tools/kit-console/src/simulate.ts`
- Modify: `tools/kit-console/test/face-protocol.test.ts`
- Modify: `tools/kit-console/test/face-backend.test.ts`

**Interfaces:**
- Consumes: `tests/fixtures/mqtt-face-v1.json` (đóng băng), `tests/fixtures/mqtt-face-v2.json` (Task 4), MariaDB schema v8 (Task 6).
- Produces:
  - `FacePresence.proto_v: 1 | 2`
  - `FaceEnrollMode = "single" | "multi_5"` và `FacePoseTag = "front" | "left" | "right" | "up" | "down"`
  - `FaceCommandResultEvent.payload` bổ sung tùy chọn `template_ids?: number[]` và `pose_tags?: FacePoseTag[]`
  - API `POST /api/kits/:id/face/enroll`: nhận `{ user_id, expected_epoch, expected_generation, enroll_mode?, capture_timeout_s? }`; trả `400 UNSUPPORTED_ENROLL_MODE`, `409 DATABASE_FULL`, `409 USER_LIMIT`, `503 FACE_SCHEMA_REQUIRED`.
  - API `GET /api/kits/:id/face`: `templates[]` bổ sung `pose_tag: FacePoseTag | null`; `commands[]` bổ sung `enroll_mode: FaceEnrollMode | null`, `result_template_count: number | null`; `presence_face.proto_v: 1 | 2`.

- [ ] **Step 1: Viết bài test thất bại trong `face-protocol.test.ts` và `face-backend.test.ts`**

- `face-protocol.test.ts`:
  - Giữ chạy đủ 49 vector `mqtt-face-v1.json` và thêm suite đọc `mqtt-face-v2.json`.
  - Test `parseFacePresence` chấp nhận cả `proto_v: 1` và `proto_v: 2`, từ chối `proto_v: 3`.
  - Test `parseFaceEvent` cho `face.command_result` (Review Focus #2): chấp nhận `template_ids: [11..15]` + `pose_tags: ["front","left","right","up","down"]`; từ chối `template_ids` trùng phần tử (`[11,11,12,13,14]`), sai độ dài (`4`), `template_ids[0] !== template_id`, `pose_tag` lạ, hoặc có `template_ids` khi `outcome !== "completed"`.
- `face-backend.test.ts`:
  - DB v7 chưa nâng cấp → API Face trả `503 FACE_SCHEMA_REQUIRED` (fail-closed).
  - Kit `proto_v: 2` + `enroll_mode: "multi_5"` (mặc định, timeout `60..90 s`) → gửi payload 6 khóa, nhận `face.command_result` 5 ID → DB tạo đủ 5 dòng trong `face_templates` với đúng `pose_tag` và `face_commands.result_template_count = 5`.
  - Kit `proto_v: 1` → mặc định `single`, gửi `multi_5` trả `400 UNSUPPORTED_ENROLL_MODE`, gửi `single` + `timeout = 61` trả `400 INVALID_REQUEST`.
  - Chặn sớm: user có `1/5` mẫu chọn `multi_5` → `409 USER_LIMIT`; kit có `28/32` mẫu chọn `multi_5` → `409 DATABASE_FULL`.
  - `face.sync` / `face.catalog` chạy sau khi enroll `multi_5` (Review Focus #5) → giữ nguyên `pose_tag` của 5 mẫu cũ, chỉ để `NULL` cho mẫu phát hiện mới qua sync.

- [ ] **Step 2: Chạy test Backend để xác nhận thất bại**

Run: `npm test --prefix tools/kit-console -- test/face-protocol.test.ts test/face-backend.test.ts`
Expected: FAIL.

- [ ] **Step 3: Triển khai thay đổi trong `mqtt-protocol.ts`, `face.ts`, `server.ts`, `simulate.ts`**

- `mqtt-protocol.ts`: cập nhật `parseFacePresence`, `parseFaceCommand`, `serializeFaceCommand` (`single` 5 khóa `10..60`, `multi_5` 6 khóa `10..90`) và `parseFaceEvent` (kiểm tra chặt `template_ids`/`pose_tags` theo Review Focus #2).
- `face.ts`:
  - Đổi `requireV6()` → `requireV8()` (`FACE_SCHEMA_REQUIRED` nếu `schemaVersion < 8`).
  - Trong `enqueueEnroll()`: xác định `protoV = live?.face?.proto_v`, chuẩn hóa `enrollMode` và `captureTimeoutS` theo `enrollMode`, kiểm tra sớm `DATABASE_FULL` / `USER_LIMIT` trong transaction `FOR UPDATE`, ghi `enroll_mode` vào `face_commands`.
  - Trong `applyCommandResultInTx()`: upsert toàn bộ `(template_ids[i], pose_tags[i])` trong cùng transaction và lưu `result_template_count`.
  - Trong `applyCatalogInTx()`: dùng `ON DUPLICATE KEY UPDATE ... pose_tag = COALESCE(pose_tag, VALUES(pose_tag))` (hoặc giữ nguyên `pose_tag` khi cập nhật dòng cũ) để thỏa Review Focus #5.
- `server.ts`: ánh xạ mã HTTP cho `UNSUPPORTED_ENROLL_MODE` (`400`), `DATABASE_FULL` (`409`), `USER_LIMIT` (`409`), `FACE_SCHEMA_REQUIRED` (`503`).
- `simulate.ts`: hỗ trợ cờ/mặc định phát `proto_v: 2` và trả kết quả 5 ID khi nhận `enroll_mode: "multi_5"`.

- [ ] **Step 4: Chạy toàn bộ test suite Backend**

Run: `npm test --prefix tools/kit-console`
Expected: PASS toàn bộ test (kể cả `auth`, `door`, `ota`, `mqtt`, `integration`, `face-protocol`, `face-backend`, `schema`).

- [ ] **Step 5: Commit Task 7**

```bash
git add tools/kit-console/src/mqtt-protocol.ts tools/kit-console/src/face.ts tools/kit-console/src/server.ts tools/kit-console/src/simulate.ts tools/kit-console/test/face-protocol.test.ts tools/kit-console/test/face-backend.test.ts
git commit -m "feat(kit-console): hỗ trợ MQTT v1.2, enroll 5 góc và lưu pose_tag ở Backend"
```

---

### Task 8: Web Console 5 góc, Đồng bộ Tài liệu & Kịch bản Nghiệm thu Bo thật

**Files:**
- Modify: `tools/kit-console/web/face-panel.tsx`
- Modify: `tools/kit-console/web/style.css` *(nếu cần kiểu badge góc mặt & bộ chọn chế độ)*
- Modify: `docs/reference/kit-console-mqtt-protocol.md`
- Modify: `docs/plans/ke-hoach-mo-khoa-va-dang-ky-da-goc.md`
- Modify: `docs/plans/ke-hoach-kho-khuon-mat-trung-tam-hybrid.md`
- Modify: `docs/plans/ke-hoach-ket-noi-server-rieng.md`

**Interfaces:**
- Consumes: API `GET /api/kits/:id/face` và `POST /api/kits/:id/face/enroll` từ Task 7.
- Produces:
  - Giao diện chọn chế độ đăng ký (`5 góc có hướng dẫn` / `1 góc nhanh`), hiển thị cột `Góc mặt` tiếng Việt (`Thẳng`, `Trái`, `Phải`, `Ngẩng`, `Cúi`, `—`), cảnh báo chặn sớm khi user đã có mẫu cũ mà chọn 5 góc.
  - Tài liệu MQTT v1.2, cập nhật kế hoạch PA3 Hybrid (`pose_tag` 5 góc + dịch migration `central_face_db` sang `009`), cập nhật sổ tiến độ.

- [ ] **Step 1: Cập nhật kiểu dữ liệu và UI trong `tools/kit-console/web/face-panel.tsx` (và `style.css`)**

- Cập nhật interface `FaceStatus` / `FaceTemplate` / `FaceCommand` nhận `proto_v`, `pose_tag`, `enroll_mode`, `result_template_count`.
- Trong drawer "Đăng ký khuôn mặt":
  - Bộ chọn radio/segmented **5 góc có hướng dẫn (Mặc định)** vs **1 góc nhanh**; nếu `face.proto_v < 2`, khóa tùy chọn 5 góc kèm giải thích *"Cần cập nhật firmware hỗ trợ đăng ký 5 góc"*.
  - Đổi chế độ tự điền timeout mặc định (`60` cho `multi_5`, `30` cho `single`) và cập nhật `max` input (`90` cho `multi_5`, `60` cho `single`).
  - Khi `enrollMode === "multi_5"` và `enrollUser.template_count > 0`: hiển thị hộp cảnh báo rõ *"Người dùng đang có X/5 mẫu — cần xóa mẫu cũ trước khi đăng ký đủ 5 góc"* và khóa nút gửi lệnh.
  - Khi `enrollMode === "multi_5"` và `face.capacity - face.count < 5`: hiển thị cảnh báo thiếu chỗ kho (`còn trống Y/5 slot`).
  - Khi `enrollProgress.status === "capturing"`: hiển thị hướng dẫn theo `enrollProgress.enroll_mode` (`multi_5`: bấm ngắn `BOOT` 1 lần ở bước 1 rồi xoay theo màn hình LCD qua 5 góc).
- Trong bảng "Mẫu khuôn mặt đang lưu": thêm cột **Góc mặt** với bản đồ nhãn `{ front: "Thẳng", left: "Trái", right: "Phải", up: "Ngẩng", down: "Cúi" }`.
- Thêm bản dịch lỗi cho `UNSUPPORTED_ENROLL_MODE`, `FACE_SCHEMA_REQUIRED`.

- [ ] **Step 2: Build Web Console & kiểm tra không rò rỉ URL/CDN ngoài**

Run:
```bash
npm run build --prefix tools/kit-console
grep -rn "https\?://\|fonts\.googleapis\|cdn\." tools/kit-console/web/ || true
```
Expected: `tsc --noEmit && vite build` PASS không lỗi; không có URL font/CDN ngoài trong `tools/kit-console/web/`.

- [ ] **Step 3: Đồng bộ tài liệu dự án**

- `docs/reference/kit-console-mqtt-protocol.md`: bổ sung mục MQTT Face v1.2 (`proto_v: 2`, `enroll_mode: "multi_5"`, `capture_timeout_s` `10..90`, `template_ids` + `pose_tags` trong `face.command_result`, chính sách nâng cấp một chiều `KFEO v1`).
- `docs/plans/ke-hoach-mo-khoa-va-dang-ky-da-goc.md`: cập nhật Nhiệm vụ 2 từ 3 góc sang 5 góc đã chốt và dẫn chiếu đặc tả + kế hoạch chi tiết.
- `docs/plans/ke-hoach-kho-khuon-mat-trung-tam-hybrid.md`: cập nhật `pose_tag` lên đủ 5 góc (`front`/`left`/`right`/`up`/`down`/`custom`) và dịch migration `central_face_db` từ `008` sang `009`.
- `docs/plans/ke-hoach-ket-noi-server-rieng.md`: ghi mục tiến độ triển khai phần mềm và liệt kê rõ phần chưa kiểm chứng trên bo thật.

- [ ] **Step 4: Chạy toàn bộ kiểm tra tổng hợp trước khi kết thúc phần mềm**

Run:
```bash
bash firmware/kit-console/test/run-host.sh
bash scripts/kit-console.sh test-core
npm test --prefix tools/kit-console
npm run build --prefix tools/kit-console
```
Expected: Tất cả PASS.

- [ ] **Step 5: Kịch bản kiểm thử & đo đối chứng trên bo ESP32-S3 thật *(chỉ chạy khi người dùng cho phép nạp)***

1. Đọc chỉ-đọc `otadata (0xD000)` để xác nhận phân vùng đang chạy.
2. Nạp app-only `ota_0 (0x20000)` bằng `bash scripts/flash-kit-app-only.sh --port "$KIT_SERIAL_PORT" --image <kit_console.bin> --confirm-app-only --require-mqtt`.
3. Chạy nâng cấp MariaDB local (`KIT_MIGRATION_UPGRADE=1 npm run db:migrate --prefix tools/kit-console`) và cấp quyền runtime (`npm run db:grant-local --prefix tools/kit-console`).
4. **Hiệu chuẩn dấu `yaw` & ngưỡng góc:** thu log UART ngoài Git (`.local/face-multi-angle/`, `umask 077`, không lưu ảnh/vector) để xác nhận quay trái/phải của người dùng khớp mũi tên trên LCD và biên góc dễ giữ.
5. **Nghiệm thu chức năng 5 góc:** enroll thành công 5 góc (1 lần bấm `BOOT` → tự chuyển 5 bước → Web hiện đủ 5 mẫu có nhãn góc), kiểm thử timeout giữa chừng (all-or-nothing), kiểm thử người khác chen vào bước 2.
6. **Đo đối chứng A/B (1 góc `single` vs 5 góc `multi_5` trên cùng firmware v2):** ghi bảng `score`, `margin`, TAR, `ambiguous`, FAR dưới các điều kiện thẳng, quay trái/phải `~15–25°`, ngẩng/cúi nhẹ, ánh sáng yếu, đeo kính; đo `kit_memory` ≥ 5 phút xác nhận `min_internal >= 80 KiB`, `largest_internal >= 50 KiB`, `free_psram` ổn định, `oom_cnt = 0`.

- [ ] **Step 6: Commit Task 8**

```bash
git add tools/kit-console/web/face-panel.tsx tools/kit-console/web/style.css docs/reference/kit-console-mqtt-protocol.md docs/plans/ke-hoach-mo-khoa-va-dang-ky-da-goc.md docs/plans/ke-hoach-kho-khuon-mat-trung-tam-hybrid.md docs/plans/ke-hoach-ket-noi-server-rieng.md
git commit -m "feat(web): thêm giao diện đăng ký 5 góc, hiển thị pose_tag và cập nhật tài liệu"
```
