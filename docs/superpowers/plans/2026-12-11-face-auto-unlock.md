# Kế hoạch triển khai: Tự động mở khóa cửa khi nhận diện khuôn mặt khớp (Online-only)

- **Ngày:** 11/12/2026
- **Đặc tả gốc:** [2026-12-11-face-auto-unlock-design.md](../specs/2026-12-11-face-auto-unlock-design.md)
- **Trạng thái (13/12/2026):** Đã làm xong phần mềm của cả 6 lát cắt. Còn chạy migration 009 trên production, nạp firmware và nghiệm thu T1–T4 trên bo thật. Ghi chú cũ: Thực hiện lần lượt từng lát cắt, viết test trước hoặc cùng lúc, xác minh đầy đủ trước khi chuyển bước tiếp theo.

---

## Tổng quan các lát cắt

| Bước | Phạm vi | Đầu ra chính | Kiểm chứng |
|---|---|---|---|
| **1** | Database Migration v9 + quyền runtime | `database/mariadb/009_face_auto_unlock.sql`, `migrate.ts`, `grant-runtime.ts`, `store.ts` | `schema.test.ts` (tạo mới + nâng cấp từ v8 + quyền runtime) |
| **2** | Backend: cấu hình tự mở cửa & quyền `access_permissions` | `door.ts`, `server.ts` (`PUT /door/settings`, `GET/PUT /permissions`) | `door-backend.test.ts` / `face-auto-unlock.test.ts` |
| **3** | Backend: đánh giá `face.recognized` → `access_events` → `door.unlock` | `door.ts` (`evaluateFaceRecognized`), nối từ `face.ts` / `mqtt-backend.ts` | Test đầy đủ 10 điều kiện chặn, chống mở muộn (`EVENT_STALE`), idempotent theo `face_event_id`, giao trùng QoS 1 |
| **4** | Web Console: UI bật/tắt tự mở, quản lý quyền, lịch sử truy cập | `door-panel.tsx`, `face-panel.tsx`, `style.css` | `npm run build --prefix tools/kit-console` + kiểm tra không tải CDN ngoài |
| **5** | Firmware: chuông `watch()` theo `door.enabled` & bật `GPIO14` | `core/chime.hpp`, `main/face_worker.cpp`, `sdkconfig.face.defaults`, `mqtt_face_test.cpp` | `bash tests/host/run.sh`, `clang-format`, `python3 scripts/firmware.py build --profile face kit_console` (kiểm tra ngân sách bộ nhớ) |
| **6** | Cập nhật tài liệu & nghiệm thu trên bo thật (khi được phép nạp) | `ke-hoach-ket-noi-server-rieng.md`, `kit-console-mqtt-protocol.md` | Nạp `ota_0` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` + kịch bản thử nghiệm thật |

---

## Chi tiết từng bước

### Bước 1 — Migration MariaDB `009_face_auto_unlock.sql` và quyền runtime

**File cần tạo/sửa:**
- Tạo `database/mariadb/009_face_auto_unlock.sql`:
  - Tạo bảng `device_door_settings(device_id, auto_unlock_enabled, auto_unlock_duration_ms, updated_by_account_id, updated_at)`.
  - `ALTER TABLE door_commands`:
    - `MODIFY COLUMN account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL`
    - Thêm `trigger_source VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'manual'` (`CHECK (trigger_source IN ('manual','face_auto'))`)
    - Thêm `face_event_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL`
    - Thêm `CHECK ((trigger_source = 'manual' AND account_id IS NOT NULL) OR (trigger_source = 'face_auto' AND face_event_id IS NOT NULL))`
    - Thêm `UNIQUE KEY door_commands_face_event_uq (device_id, face_event_id)`.
  - `ALTER TABLE access_events`:
    - Thêm `face_event_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL`
    - Thêm `door_command_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL` (`FK -> door_commands(id) ON DELETE SET NULL`)
    - Thêm `deny_reason VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL`
    - Thêm `UNIQUE KEY access_events_face_event_uq (device_id, face_event_id)`.
  - `INSERT IGNORE INTO schema_migrations VALUES(9);`
- Cập nhật `tools/kit-console/src/migrate.ts`: chấp nhận nâng cấp từ `"1,2,3,4,5,6,7,8"` lên `9`, thêm `"009_face_auto_unlock.sql"`.
- Cập nhật `tools/kit-console/src/grant-runtime.ts`: cấp quyền theo cột cho `device_door_settings`, bổ sung `v9Columns` cho `door_commands` và `access_events`.
- Cập nhật `tools/kit-console/test/schema.test.ts`: test nâng cấp v8 → v9 giữ nguyên dữ liệu cũ (`door_commands` cũ tự nhận `trigger_source = 'manual'`), kiểm tra ràng buộc `CHECK` và `UNIQUE`.

**Xác minh Bước 1:** chạy test schema MariaDB (`bash scripts/test-kit-mariadb.sh` hoặc test tương ứng).

---

### Bước 2 — API cấu hình tự mở cửa và quản lý quyền `access_permissions`

**File cần sửa:**
- `tools/kit-console/src/door.ts`:
  - Thêm `getSettings(device)` (trả mặc định `{ auto_unlock_enabled: false, auto_unlock_duration_ms: 3000 }` nếu chưa có dòng trong `device_door_settings`).
  - Thêm `updateSettings(account, device, body)` (kiểm `requireOwner`, `schemaVersion >= 9`, kiểm `auto_unlock_enabled` là boolean, `validDoorDuration(auto_unlock_duration_ms)`).
  - Thêm `listPermissions(account, device)` và `upsertPermission(account, device, userId, body)` (kiểm tra user thuộc `device_users`, kiểm tra `status IN ('active','revoked')`, `valid_from`/`valid_until` là ISO-8601 UTC hợp lệ và `valid_until > valid_from`).
  - Mở rộng `DoorService.status()` trả thêm `settings` và danh sách `access_events` gần nhất (kèm `display_name` của user).
- `tools/kit-console/src/server.ts`:
  - Gắn `PUT /api/kits/:id/door/settings`, `GET /api/kits/:id/permissions`, `PUT /api/kits/:id/permissions/:userId` (có xác thực phiên + CSRF).
  - Ánh xạ mã lỗi mới (`DOOR_AUTO_SCHEMA_REQUIRED`, `PERMISSION_WINDOW_INVALID`, `USER_NOT_FOUND`, …) sang HTTP status và thông báo tiếng Việt.

**Xác minh Bước 2:** viết test tích hợp cho các API mới (bao gồm từ chối người không sở hữu kit, kiểm biên `duration_ms` và `valid_from >= valid_until`).

---

### Bước 3 — Luồng tự động đánh giá `face.recognized` → `access_events` → `door.unlock`

**File cần sửa:**
- `tools/kit-console/src/door.ts`:
  - Tách phần tạo & gửi payload MQTT `door.unlock` dùng chung giữa `unlock()` (thủ công) và `evaluateFaceRecognized()` (tự động).
  - Triển khai `evaluateFaceRecognized(event, live, mqtt)` theo đúng 10 điều kiện trong Mục 4 của đặc tả:
    - Chạy trong transaction MariaDB; kiểm tra `access_events` trùng `(device_id, face_event_id)` để idempotent.
    - Nếu bất kỳ điều kiện nào không đạt → ghi `access_events(result='denied', deny_reason=...)`, không phát MQTT.
    - Nếu đạt tất cả điều kiện → ghi `door_commands(trigger_source='face_auto', account_id=NULL, face_event_id=...)` + `access_events(result='granted', door_command_id=...)`, sau commit thì publish `door.unlock` qua `mqtt` (cùng TTL 10 s, `target_boot_id`, xử lý lỗi publish giống `unlock()`).
- `tools/kit-console/src/face.ts` & `tools/kit-console/src/mqtt-backend.ts`:
  - Sau khi `FaceService` ingest thành công một sự kiện `face.recognized` mới (không phải duplicate từ `event_dedup`), gọi `door.evaluateFaceRecognized(...)`.
  - Lỗi trong quá trình tự mở cửa không được làm rơi `event-ack` của `face.recognized` đã commit vào `face_events`.

**Xác minh Bước 3 (ca test bắt buộc):**
1. `auto_unlock_enabled = false` → `denied (AUTO_UNLOCK_DISABLED)`, không publish `door.unlock`.
2. User có mẫu mặt nhưng chưa có bản ghi `access_permissions` → `denied (PERMISSION_DENIED)`.
3. User có quyền `revoked`, hoặc ngoài khung `[valid_from, valid_until)` → `denied (PERMISSION_DENIED / PERMISSION_EXPIRED)`.
4. Sự kiện `occurred_at = null` hoặc cũ hơn 10 giây (mô phỏng xả outbox sau mất mạng) → `denied (CLOCK_UNSYNCED / EVENT_STALE)`.
5. Kit đang `OTA_BUSY` / `OTA_PENDING_VERIFY` / `rollback_detected` / `sync_required` / `DOOR_DISABLED` / `DOOR_BUSY` / `DOOR_RATE_LIMITED` → `denied` đúng mã, không mở cửa.
6. Đủ điều kiện + quyền `active` trong khung giờ → `granted`, ghi `door_commands(trigger_source='face_auto')`, publish đúng payload `door.unlock`, và khi gửi trùng `face_event_id` không tạo lệnh thứ 2.

---

### Bước 4 — Giao diện Web Console (`tools/kit-console/web/`)

**File cần sửa:**
- `tools/kit-console/web/door-panel.tsx`:
  - Thêm thẻ **Tự mở cửa bằng khuôn mặt**: công tắc bật/tắt `auto_unlock_enabled`, ô nhập `auto_unlock_duration_ms` (`500–5000 ms`), nút lưu, và cảnh báo rõ nhận diện khuôn mặt chưa có chống giả mạo (ảnh/video).
  - Thêm bảng **Lịch sử truy cập (`access_events`)** hiển thị thời gian, người dùng, kết quả (`Cho phép` / `Từ chối`), lý do từ chối tiếng Việt.
  - Phân biệt nguồn `Thủ công` / `Khuôn mặt` trong bảng `door_commands`.
- `tools/kit-console/web/face-panel.tsx`:
  - Hiển thị trạng thái quyền mở cửa trên từng dòng trong **Danh bạ của kit**.
  - Thêm thao tác nhanh **Cấp quyền / Thu hồi** và drawer/form nhỏ đặt khung giờ hiệu lực `[valid_from, valid_until)` cho từng người dùng.
- `tools/kit-console/web/style.css`: bổ sung style gọn, đồng nhất thiết kế hiện có, không tải font/CDN ngoài.

**Xác minh Bước 4:** `npm run build --prefix tools/kit-console` PASS (không lỗi TypeScript/Vite).

---

### Bước 5 — Firmware ESP32-S3 (`firmware/kit-console/`)

**File cần sửa:**
- `firmware/kit-console/core/chime.hpp`:
  - Đổi chữ ký `face_watch_chime(mqtt::FaceEventKind kind, bool door_enabled)`: trả `Chime::kNone` khi `door_enabled == true`, giữ `kRecognized -> kSuccess` khi `door_enabled == false`.
- `firmware/kit-console/main/face_worker.cpp`:
  - Trong `Worker::watch()`: gọi `speaker::play(kit::face_watch_chime(event.kind, door_output::snapshot().presence.enabled));`.
- `firmware/kit-console/sdkconfig.face.defaults`:
  - Thêm `CONFIG_KIT_DOOR_LOCK_GPIO=14`.
- `firmware/kit-console/test/mqtt_face_test.cpp`:
  - Cập nhật `chimes()` kiểm thử đủ 2 nhánh `door_enabled = false` và `door_enabled = true`.

**Xác minh Bước 5:**
- `bash tests/host/run.sh` PASS (ASan/UBSan).
- `clang-format --dry-run --Werror` PASS.
- `python3 scripts/firmware.py build --profile face kit_console` PASS và đạt ngân sách bộ nhớ (`app_free_bytes >= 450.000 B`, `diram_free_bytes >= 195.000 B`, `sram_iram_used_bytes <= 86.016 B`).

---

### Bước 6 — Cập nhật tài liệu & Kịch bản nghiệm thu bo thật (khi được phép nạp)

- Cập nhật `docs/plans/ke-hoach-ket-noi-server-rieng.md` và `docs/reference/kit-console-mqtt-protocol.md` (nêu rõ không đổi khung `door.unlock` trên dây, chỉ bổ sung luồng tự động ở Backend).
- Khi được phép nạp bo thật:
  1. Kiểm tra `otadata` (`0xD000`) xác nhận `ota_0` active.
  2. Nạp qua `bash scripts/flash-kit-app-only.sh --port "$KIT_SERIAL_PORT" --image .local/kit-console/build-face/kit_console.bin --confirm-app-only --require-mqtt`.
  3. Kiểm thử 4 kịch bản thực địa:
     - **T1 (Default-deny):** Bật `auto_unlock_enabled = true`, chưa cấp quyền → đưa mặt vào → LCD hiện tên, `GPIO14` giữ mức thấp, loa im, Web ghi `denied (PERMISSION_DENIED)`.
     - **T2 (Cấp quyền hợp lệ):** Cấp quyền `active` → đưa mặt vào → LCD hiện tên, `GPIO14` lên mức cao trong `duration_ms` rồi tự khóa lại, loa phát đúng **1 tiếng `success`**, Web ghi `granted` + `door_commands (completed)`.
     - **T3 (Thu hồi quyền):** Bấm thu hồi trên Web → đưa mặt vào lại ngay → cửa không mở, Web ghi `denied (PERMISSION_DENIED)`.
     - **T4 (Mất mạng & xả outbox):** Rút mạng Wi-Fi/broker, đưa mặt vào (sự kiện vào outbox) → chờ > 15 s rồi nối lại mạng → cửa **không tự mở**, Web ghi `denied (EVENT_STALE)`.
