# Thiết kế: Tự động mở khóa cửa khi nhận diện khuôn mặt khớp (Online-only)

- **Ngày:** 11/12/2026
- **Trạng thái:** Đã triển khai phần mềm ngày 13/12/2026 (migration 009, backend, web, firmware chime) và qua test host/MariaDB. Chưa chạy migration trên DB production, chưa nạp firmware và chưa kiểm chứng trên bo thật.
- **Tài liệu liên quan:**
  - [Kế hoạch mở khóa cửa & đăng ký đa góc](../../plans/ke-hoach-mo-khoa-va-dang-ky-da-goc.md) (Luồng 2)
  - [Kế hoạch chi tiết `door.unlock`](../../plans/ke-hoach-door-unlock.md)
  - [Đặc tả tiếng chuông loa kit](2026-12-10-kit-chime-design.md)
  - [Đặc tả đăng ký khuôn mặt 5 góc](2026-12-09-face-multi-angle-design.md)

## 1. Mục tiêu

Nối luồng nhận diện khuôn mặt cục bộ trên ESP32-S3 (`face.recognized`) với lệnh mở khóa cửa (`door.unlock`) theo kiến trúc **online-only qua Backend**:

- Giữ nguyên nguyên tắc tách **danh tính** (`face_templates` / `face.recognized`) khỏi **quyền truy cập** (`access_permissions`).
- Không làm tăng đáng kể kích thước flash `ota_0` trên ESP32-S3 (hiện còn `app_free_bytes = 457.936 B`, chỉ dư ~`7,9 KB` trên ngưỡng `450.000 B`).
- Mọi lượt đánh giá mở cửa (cả `granted` lẫn `denied`, kèm lý do) được kiểm toán đầy đủ trong MariaDB (`access_events` + `door_commands`).

## 2. Phạm vi & Không làm

### Trong phạm vi
- Kiểm tra quyền `access_permissions` (`default-deny`: `active`, khung hiệu lực `[valid_from, valid_until)`) tại Backend khi nhận `face.recognized`.
- Cấu hình tự mở cửa riêng theo từng kit (`auto_unlock_enabled`, mặc định **TẮT**; `auto_unlock_duration_ms`, mặc định `3.000 ms`, phạm vi `500–5.000 ms`).
- Tái sử dụng trọn vẹn hợp đồng MQTT `door.unlock` hiện có và đường dispatch của `DoorService`.
- Ghi nhật ký `access_events` cho mọi lượt `face.recognized` và `door_commands` (với `trigger_source = 'face_auto'`) cho các lượt được cấp phép mở.
- Giao diện Web quản lý quyền truy cập cho từng người dùng trên kit, công tắc bật/tắt tự mở cửa, thời gian giữ khóa và lịch sử `access_events`.
- Điều chỉnh chính sách chuông ở `watch()` theo trạng thái `door.enabled` để không kêu `success` 2 lần hoặc báo nhầm khi bị từ chối quyền.
- Bật `CONFIG_KIT_DOOR_LOCK_GPIO=14` (`Active High`, đã nghiệm thu Bậc A) trong `firmware/kit-console/sdkconfig.face.defaults`.

### Không làm trong đợt này
- **Không mở khóa ngoại tuyến (offline):** khi mất Wi-Fi/MQTT, kit vẫn nhận diện và hiển thị tên trên LCD + ghi outbox `KFEO`, nhưng không tự kích `GPIO14`.
- **Không đồng bộ bảng quyền xuống kit** (`sync_permissions` giữ cho mốc hybrid sau nếu cần).
- **Không thêm liveness detection (chống ảnh/video) hay PIN/yếu tố 2:** giới hạn bảo mật face-only phải được nêu rõ trên tài liệu và giao diện.

## 3. Luồng đầu cuối

```mermaid
sequenceDiagram
    participant Kit as ESP32-S3 (face_worker + door_output)
    participant MQTT as MQTT Broker (TLS)
    participant BE as Backend (FaceService + DoorService)
    participant DB as MariaDB (v9)

    Kit->>Kit: watch() khớp mẫu -> LCD hiện tên (không kêu chuông nếu door.enabled=true)
    Kit->>MQTT: events: face.recognized (event_id, boot_id, user_id, timestamp SNTP)
    MQTT->>BE: onMessage(events)
    BE->>DB: 1. Ingest face_events + event_dedup (idempotent)
    BE->>DB: 2. Kiểm tra điều kiện an toàn + access_permissions + auto_unlock_enabled
    alt Không đạt điều kiện hoặc không có quyền
        BE->>DB: Ghi access_events(result='denied', deny_reason=...)
    else Hợp lệ & có quyền
        BE->>DB: Transaction: ghi door_commands(trigger_source='face_auto', face_event_id) + access_events(result='granted')
        BE->>MQTT: commands: door.unlock (TTL 10s, duration_ms, target_boot_id)
        MQTT->>Kit: door.unlock
        Kit->>Kit: door_output::command() -> kích GPIO14 + phát chuông success
        Kit->>MQTT: results: triggered -> (sau duration_ms) completed
        MQTT->>BE: Cập nhật door_commands
    end
```

## 4. Ràng buộc an toàn & chống mở muộn (Backend)

Khi nhận sự kiện `face.recognized` mới (chưa trùng `event_dedup`), Backend chỉ được phát `door.unlock` khi **tất cả** điều kiện sau đồng thời đúng:

| # | Điều kiện | Mã lý do từ chối (`deny_reason`) khi không đạt |
|---|---|---|
| 1 | `device_door_settings.auto_unlock_enabled = 1` | `AUTO_UNLOCK_DISABLED` |
| 2 | Sự kiện có `occurred_at` khác `NULL` (kit đã đồng bộ SNTP) | `CLOCK_UNSYNCED` |
| 3 | Độ trễ `now - occurred_at <= 10.000 ms` và không vượt quá tương lai `> 2.000 ms` | `EVENT_STALE` |
| 4 | Thiết bị đang `status = 'active'`, đã ghép nối (`paired = 1`), `live.online = true`, `event.boot_id === live.boot_id` | `DEVICE_OFFLINE` / `BOOT_MISMATCH` |
| 5 | `live.door?.proto_v === 1 && live.door.enabled === true` | `DOOR_DISABLED` |
| 6 | Không có `ota_jobs` đang hoạt động và `live.ota?.ota_state` không phải `busy` / `pending_verify` | `OTA_BUSY` / `OTA_PENDING_VERIFY` |
| 7 | Kho mặt `healthy`, không `rollback_detected`, không `sync_required`, khớp `last_known_epoch`/`generation` | `FACE_STORE_UNTRUSTED` |
| 8 | `device_users.status = 'active'` và `users.status = 'active'` | `USER_DISABLED` |
| 9 | Có bản ghi `access_permissions(user_id, device_id)` với `status = 'active'`, `(valid_from IS NULL OR now >= valid_from)`, `(valid_until IS NULL OR now < valid_until)` | `PERMISSION_DENIED` / `PERMISSION_EXPIRED` |
| 10 | Không vướng `DOOR_BUSY` (đang mở hoặc có `door_commands` đang chạy) và không vượt giới hạn tần suất (`< 6` lệnh/phút/kit) | `DOOR_BUSY` / `DOOR_RATE_LIMITED` |

### Chống trùng & chống xả outbox cũ
- Sự kiện `face.recognized` cũ nằm trong `KFEO` outbox lúc mất mạng, khi có mạng lại được xả lên sẽ bị chặn ở điều kiện #3 (`EVENT_STALE`, `now - occurred_at > 10 s`) → chỉ ghi `access_events(result='denied', deny_reason='EVENT_STALE')`, **tuyệt đối không mở cửa**.
- Cột `door_commands.face_event_id` có `UNIQUE(device_id, face_event_id)` (cho phép `NULL` với lệnh mở thủ công từ Web) → đảm bảo mỗi `face.recognized` chỉ tạo **tối đa 1 lệnh `door.unlock`**, kể cả khi sự kiện bị giao lại.
- `access_events.face_event_id` có `UNIQUE(device_id, face_event_id)` → đảm bảo không ghi trùng dòng kiểm toán.

### Giao dịch, thời điểm quyết định và kiểm tra lại (bổ sung 13/12/2026 sau FS01–FS09)
- `event_dedup`, `face_events`, `access_events` và `door_commands` (nếu cho phép) ghi trong **một** transaction. Lỗi ở bất kỳ bước nào thì rollback cả sự kiện và **không gửi `event-acks`**. Kit gửi lại thì xử lý như sự kiện mới, đúng một lần.
- Điều kiện #3 và #9 xét theo đồng hồ đọc **sau** khi đã truy vấn xong dữ liệu, không dùng mốc lúc mở transaction.
- Kho khuôn mặt đáng tin khi **cả** presence trực tiếp trong bộ nhớ (`face.health/epoch/generation`, cập nhật ngay khi nhận) **và** `device_face_state` (healthy, không rollback, không còn `face_commands` chưa xác nhận) khớp `store_epoch` và `generation` của sự kiện. Kiểm tra này chạy cả khi quyết định lẫn ngay trước publish.
- Hạn lệnh tự động `command_expires_at = floor_giây(min(issued + 10 s, valid_until))`. Kit chỉ biết hạn lệnh, không biết quyền, và từ chối khi `time() >= command_expires_at` theo giây; làm tròn xuống nên lệnh không bao giờ sống quá `valid_until`. Nếu sau làm tròn lệnh đã hết hạn ngay thì ghi từ chối `PERMISSION_EXPIRED`. Hạn sự kiện (10 giây) không cắt hạn lệnh, vì sự kiện đúng 10 giây vẫn hợp lệ (FS03) và lệnh khi đó sẽ có thời gian sống bằng 0; độ mới sự kiện được xét khi quyết định và trước publish.
- Sau COMMIT, ngay trước publish: đọc lại `access_permissions`, kho khuôn mặt và đồng hồ. Quyền hết hạn hoặc bị thu hồi, kho mặt đổi, sự kiện quá 10 giây, hoặc lệnh quá `command_expires_at` thì không publish. Lệnh chuyển `failed` với `error_code` tương ứng (`PERMISSION_EXPIRED`, `PERMISSION_DENIED`, `FACE_STORE_UNTRUSTED`, `EVENT_STALE`, `expired`).
- `dispatched_at` của lệnh tự động chỉ ghi sau khi qua kiểm tra lại, ngay trước khi gửi broker; broker từ chối thì xóa lại về `NULL`. Lệnh bị hủy trước publish không có `dispatched_at`. Lệnh thủ công vẫn ghi `dispatched_at` trong transaction để lỗi DB rollback cả lệnh. `access_events` giữ `granted` vì đó là quyết định tại thời điểm xét; kết quả cuối xem ở lệnh.
- Publish lệnh trước khi gửi `event-acks`. Gửi lại là `duplicate`, chỉ ACK, không phát lệnh lần hai.
- Lệnh quá `result_expires_at` mà chưa có kết quả cuối thành `unconfirmed` (kit có thể đã mở cửa). Lịch sử và web hiển thị **Chưa xác nhận**, tách khỏi **Mở cửa lỗi** (`failed`).

## 5. Thay đổi cơ sở dữ liệu (Migration `009_face_auto_unlock.sql`)

Không sửa bảng cũ theo kiểu phá hủy dữ liệu; chỉ bổ sung bảng/cột tương thích ngược với v1–v8:

1. **Bảng mới `device_door_settings`:**
   - `device_id VARCHAR(64) PRIMARY KEY` (`FK -> devices(id) ON DELETE RESTRICT`)
   - `auto_unlock_enabled TINYINT NOT NULL DEFAULT 0 CHECK (auto_unlock_enabled IN (0,1))`
   - `auto_unlock_duration_ms SMALLINT UNSIGNED NOT NULL DEFAULT 3000 CHECK (auto_unlock_duration_ms BETWEEN 500 AND 5000)`
   - `updated_by_account_id CHAR(36) NULL` (`FK -> admin_accounts(id) ON DELETE RESTRICT`)
   - `updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`
2. **Mở rộng `door_commands`:**
   - Cho phép `account_id CHAR(36) NULL` (với `CHECK (trigger_source = 'manual' AND account_id IS NOT NULL OR trigger_source = 'face_auto' AND face_event_id IS NOT NULL)`).
   - Thêm `trigger_source VARCHAR(16) NOT NULL DEFAULT 'manual' CHECK (trigger_source IN ('manual','face_auto'))`.
   - Thêm `face_event_id VARCHAR(64) NULL`, `UNIQUE KEY door_commands_face_event_uq (device_id, face_event_id)`.
3. **Mở rộng `access_events`:**
   - Thêm `face_event_id VARCHAR(64) NULL`, `door_command_id CHAR(36) NULL` (`FK -> door_commands(id) ON DELETE SET NULL`), `deny_reason VARCHAR(64) NULL`.
   - `UNIQUE KEY access_events_face_event_uq (device_id, face_event_id)`.
4. **Quyền runtime (`tools/kit-console/src/grant-runtime.ts`):**
   - Cấp quyền theo cột cho `device_door_settings` (`SELECT`, `INSERT`, `UPDATE`), bổ sung cột v9 cho `door_commands` và `access_events`.
5. **Nâng `schema_migrations` lên phiên bản `9`** trong `tools/kit-console/src/migrate.ts` và `Store`.

## 6. API HTTP & Web Console (`tools/kit-console`)

Tất cả endpoint mới yêu cầu đăng nhập phiên admin, kiểm tra quyền sở hữu kit (`requireOwner`) và CSRF token cho thao tác ghi:

- **Cấu hình tự mở cửa theo kit:**
  - `GET /api/kits/:id/door` bổ sung trường `settings: { auto_unlock_enabled, auto_unlock_duration_ms }` và `access_events` gần nhất.
  - `PUT /api/kits/:id/door/settings` nhận `{ auto_unlock_enabled, auto_unlock_duration_ms }`, kiểm biên `500–5000 ms`, lưu vào `device_door_settings`.
- **Quản lý quyền truy cập (`access_permissions`):**
  - `GET /api/kits/:id/permissions` trả danh sách người dùng của kit kèm trạng thái quyền (`none` / `active` / `revoked`), `valid_from`, `valid_until`.
  - `PUT /api/kits/:id/permissions/:userId` nhận `{ status: "active" | "revoked", valid_from?: string | null, valid_until?: string | null }` (ISO-8601 UTC; kiểm tra `valid_until > valid_from`), upsert vào `access_permissions`.
- **Giao diện Web (`door-panel.tsx` & `face-panel.tsx`):**
  - Trong khung **Cửa (`door-panel.tsx`)**: thêm công tắc bật/tắt **Tự mở cửa khi nhận diện khuôn mặt** (mặc định tắt, có cảnh báo rõ giới hạn chưa chống giả mạo ảnh/video), ô chỉnh thời gian mở (`500–5000 ms`), và bảng lịch sử **Truy cập (`access_events`)** hiển thị `granted`/`denied` + lý do từ chối + nguồn mở (`Thủ công` / `Khuôn mặt`).
  - Trong danh bạ người dùng (`face-panel.tsx`): hiển thị huy hiệu quyền mở cửa (`Được phép` / `Chưa cấp` / `Đã thu hồi` / `Hết hạn`) và nút **Cấp quyền / Thu hồi / Đặt khung giờ** trực tiếp cho từng người dùng.

## 7. Thay đổi Firmware (`firmware/kit-console`)

Thay đổi cực nhỏ để giữ nguyên ngân sách flash `ota_0`:

1. **`core/chime.hpp`:**
   - Cập nhật `face_watch_chime(mqtt::FaceEventKind kind, bool door_enabled)`:
     - Nếu `door_enabled == true`: trả `Chime::kNone` (nhường tiếng chuông cho kết quả `door.unlock` để tránh kêu `success` 2 lần hoặc kêu nhầm khi bị từ chối quyền).
     - Nếu `door_enabled == false`: giữ nguyên hành vi PR #22 (`kRecognized` → `Chime::kSuccess`, còn lại `Chime::kNone`).
2. **`main/face_worker.cpp`:**
   - Truyền `door_output::snapshot().presence.enabled` vào `kit::face_watch_chime(event.kind, ...)`.
3. **`sdkconfig.face.defaults`:**
   - Thêm `CONFIG_KIT_DOOR_LOCK_GPIO=14` (`CONFIG_KIT_DOOR_LOCK_ACTIVE_HIGH=y` đã là mặc định).
4. **Test host (`mqtt_face_test.cpp`):**
   - Kiểm tra cả 2 nhánh `door_enabled = true` và `door_enabled = false` của `face_watch_chime`.

## 8. Rủi ro & Chưa kiểm chứng trên bo thật

- **Độ trễ mở cửa online:** tổng thời gian từ khi đứng trước camera đến lúc `GPIO14` kích mở = nhận diện cục bộ (`~290 ms`) + MQTT uplink/downlink + truy vấn MariaDB (`~100–300 ms`), dự kiến `~0,4–0,7 giây` trong mạng ổn định.
- **Mạng yếu / mất mạng:** khi mất mạng, người dùng thấy tên mình hiện trên LCD nhưng cửa không mở và loa không kêu `success` — cần ghi chú rõ trong hướng dẫn vận hành.
- **Chưa có liveness detection:** ảnh chụp/video rõ mặt của người có quyền vẫn có thể khớp; cần cảnh báo rõ trên Web khi bật `auto_unlock_enabled`.
- **Phần cứng thật:** cần xác minh lại trên bo ESP32-S3 sau khi bật `CONFIG_KIT_DOOR_LOCK_GPIO=14` trong profile `face` (xung `GPIO14` sạch lúc boot/reset, loa kêu đúng 1 lần `success` khi nhận diện khớp có quyền, và không kêu `success` khi bị thu hồi quyền).
