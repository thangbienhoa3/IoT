# Kế hoạch chi tiết: lệnh mở khóa cửa từ xa `door.unlock` (GĐ 2 — Nhiệm vụ 1)

> **Cập nhật 14/12/2026.** Tài liệu này lưu kết quả của cơ chế xung v1. [Thiết kế hiện hành](ke-hoach-giu-trang-thai-mo-khoa.md) dùng giao thức cửa v2, giữ mở và chuyển sang fail-safe. Kết quả LED cũ không áp dụng cho cực tính mới.

Ngày lập: 08/12/2026. Trạng thái: **Đã đạt nghiệm thu Bậc A trên bo thật (`GPIO14`, LED); chưa nghiệm thu Bậc B (relay) và Bậc C (khóa thật)**.
Tài liệu cha: [kế hoạch mở khóa và đăng ký đa góc](ke-hoach-mo-khoa-va-dang-ky-da-goc.md), mục 3.

## 1. Phạm vi

**Làm trong đợt này (Luồng 1):** Quản trị viên đã đăng nhập bấm mở cửa trên Web Console và xác nhận hai bước. Backend kiểm tra quyền và trạng thái kit rồi phát lệnh MQTT `door.unlock`. Kit kiểm tra lệnh, bật ngõ ra khóa trong `duration_ms`, sau đó tự ngắt và báo kết quả.

**Không làm trong đợt này:**

- Mở cửa khi nhận diện khớp (Luồng 2). Việc này cần đồng bộ `access_permissions`, chính sách offline và PIN dự phòng.
- Cảm biến cửa (công tắc từ). Hệ thống chỉ báo `relay_triggered`, không báo "cửa đã mở".
- Liveness/chống giả mạo.
- Lệnh "giữ mở" hoặc "khóa ngay" (`door.lock`).

## 2. Nền tảng sẵn có được tái dùng

| Thành phần | Đã có | Cách dùng cho `door.unlock` |
| --- | --- | --- |
| Envelope lệnh | `face.*`: `v`, `device_id`, `command_id`, `type`, `target_boot_id`, `issued_at`, `command_expires_at`, `payload`; parser chặn khóa lạ/trùng, tối đa 1.024 B | Dùng nguyên envelope, chỉ thêm `type` và payload mới |
| Chống phát lại | `target_boot_id` đổi sau mỗi reboot; `FaceCommandDedupCache` (`core/mqtt_delivery.hpp`) giữ ID đến hết hạn | Lệnh không thể chạy lại sau reboot. Cache mới cùng mẫu cho QoS 1 giao trùng |
| Gửi kết quả | `PendingResults` (8 mục, retry tới khi có PUBACK) | Gửi `results` của `door.unlock` |
| Capability | Presence có `face.proto_v` → Backend chỉ gửi `face.*` khi heartbeat trực tiếp còn tươi | Thêm object `door` vào presence |
| Gửi một lần sau DB | OTA/Face: ghi bản ghi + đánh dấu dispatch rồi mới publish | Dùng lại cho bảng `door_commands` |
| Fixture dùng chung C++/TS | `tests/fixtures/mqtt-face-v1.json` | Thêm `tests/fixtures/mqtt-door-v1.json` |
| Khởi tạo GPIO không glitch | `app.cpp`: `gpio_set_level` **trước** `gpio_set_direction` (LED GPIO2) | Dùng cùng thứ tự cho chân khóa |

## 3. Hợp đồng MQTT `door.unlock` (v1.1, không tăng `v`)

### Lệnh (`commands`, QoS 1, retain tắt)

```json
{
  "v": 1,
  "device_id": "kit-01",
  "command_id": "door-7f3a",
  "type": "door.unlock",
  "target_boot_id": "a1b2c3d4e5f60718",
  "issued_at": "2026-12-10T07:00:00Z",
  "command_expires_at": "2026-12-10T07:00:10Z",
  "payload": {"duration_ms": 3000}
}
```

- TTL: `0 < command_expires_at - issued_at <= 10 s` (chặt hơn mức 30 s của Face). Dung sai `issued_at <= now + 2 s`. Kit kiểm tra `now < command_expires_at` **ngay trước khi bật ngõ ra**.
- `payload.duration_ms` là số nguyên từ `500` đến `5000`. Backend mặc định `3000`. Firmware kẹp thêm một lần bằng hằng `kMaxUnlockMs = 5000` và không tin Backend.
- Bắt buộc `clock_synced = true`. Thiếu trường, có trường lạ hoặc khóa trùng → `invalid_command`.

### Kết quả (`results`)

Envelope giống Face (`v`, `device_id`, `command_id`, `boot_id`, `type:"door.unlock"`, `status`, `error_code`, `timestamp`).

| `status` | Ý nghĩa |
| --- | --- |
| `triggered` | Đã bật ngõ ra khóa (`relay_triggered`). Không chứng minh cửa mở vật lý |
| `completed` | Đã đưa ngõ ra về mức khóa |
| `failed` | Từ chối trước khi bật ngõ ra, kèm `error_code` |

Mã lỗi:

- Envelope: `invalid_command`, `wrong_boot_id`, `clock_unsynced`, `expired`, `duplicate_conflict`, `unsupported_type`, `busy`.
- Riêng cửa:
  - `DOOR_DISABLED`: chưa cấu hình chân khóa.
  - `DOOR_BUSY`: đang mở.
  - `DOOR_COOLDOWN`: chưa hết khoảng nghỉ 2 s sau lần mở trước.
  - `OTA_BUSY`, `OTA_PENDING_VERIFY`.

### Presence

Thêm object tùy chọn: `"door":{"proto_v":1,"enabled":true,"state":"locked"}`. `state` nhận `locked` hoặc `unlocked`. Backend chỉ gửi `door.unlock` khi heartbeat **trực tiếp, còn tươi, đúng `boot_id`** có `door.proto_v: 1` và `enabled: true`.

### Quy tắc chống mở lặp

1. Ghi `command_id` vào cache **trước** khi bật ngõ ra. Bản tin trùng cùng nội dung chỉ được gửi lại kết quả đã lưu, **không bao giờ kích lần hai**.
2. Trùng ID nhưng khác nội dung → `duplicate_conflict`.
3. Mục cache giữ ít nhất đến `command_expires_at + 2 s`. Khi cache đầy, trả `busy` và không loại mục còn hiệu lực.
4. Sau reboot, `boot_id` mới làm mọi lệnh cũ rơi vào `wrong_boot_id`. Không cần lưu cache vào NVS (không thêm ghi flash).
5. Mất mạng/broker: Kit **không xếp hàng** lệnh. Lệnh đến muộn sau `command_expires_at` → `expired`. Backend không tự gửi lại; người dùng phải bấm lại để tạo `command_id` mới.

## 4. Firmware

### 4.1 Core thuần C++17 — `firmware/kit-console/core/door_lock.hpp` (mới)

Máy trạng thái chỉ nhận thời gian đơn điệu và trả hành động, không gọi GPIO, để chạy được host test:

```
Locked --unlock(ok)--> Unlocked(deadline = now + duration)
Unlocked --tick(now >= deadline)--> Locked(cooldown_until = now + 2000)
Unlocked --force_lock()--> Locked        // OTA bắt đầu, mất nguồn ảo, lỗi
Locked --unlock trong cooldown--> từ chối DOOR_COOLDOWN
```

- `door_command()` trong `core/mqtt_protocol.cpp` parse lệnh, tái dùng hàm kiểm envelope của `face_command()`. `door_result()` tạo JSON kết quả.
- `DoorCommandDedupCache` theo mẫu `FaceCommandDedupCache`, khoảng 8 mục.
- **Không** dùng `IRAM_ATTR`. Không cấp phát động trong đường kích. Không ghi flash.

### 4.2 Driver — `firmware/kit-console/main/door_output.cpp` (mới)

- Kconfig:
  - `KIT_DOOR_LOCK_GPIO` (mặc định **`-1` = tắt**). Lý do: build mặc định không bao giờ điều khiển chân nào.
  - `KIT_DOOR_LOCK_ACTIVE_HIGH` (mặc định `y`).
  - Áp dụng cho cả profile `mqtt` và `face`.
- Khởi tạo: `gpio_set_level(mức khóa)` → `gpio_set_direction(OUTPUT)` → bật `gpio_hold`/pull về mức khóa nếu đo thấy cần. Gọi càng sớm càng tốt trong `app_main`, **trước** Wi-Fi.
- Tự ngắt bằng hai lớp độc lập:
  1. `esp_timer` one-shot gọi hàm khóa khi hết `duration_ms`.
  2. Vòng lặp chính gọi `tick(now)` mỗi vòng. Nếu quá `deadline + 200 ms` mà chân vẫn mở thì ép khóa và tăng bộ đếm `door_late_lock`.
- Trước `ota_updater` bắt đầu tải và trong `pause_for_ota()`: gọi `force_lock()`. Trạng thái `ota_busy`/`pending_verify` từ chối lệnh.
- Snapshot/UART thêm `door_state`, `door_triggers`, `door_late_lock` (không có dữ liệu nhạy cảm).
- LCD hiện "Đang mở cửa" trong thời gian mở. Đây là tùy chọn, làm nếu không tốn RAM nội đáng kể.

### 4.3 Chọn chân GPIO (đã đối chiếu tài liệu nhà bán & nghiệm thu Bậc A)

Đã loại các chân:

- LCD/loa: `38, 20, 19, 47, 21, 45, 39, 40, 41`.
- Camera: `4–13, 15–18`.
- `GPIO0` (BOOT), `GPIO2` (LED Face / SCK micro), UART0 `43/44`.
- PSRAM octal: `33–37`.
- Chân strapping: `3, 45, 46`.
- Micro INMP441 trên PCB kit nhà bán (`bread-compact-wifi-s3cam/config.h`): `WS = 1, SCK = 2, DIN = 42`.

| Ứng viên | Ghi chú |
| --- | --- |
| **`GPIO14`** (đã chốt Bậc A) | Chân trống duy nhất trên PCB kit nhà bán (`LAMP_GPIO` ví dụ trong `config.h`, không nối linh kiện trong `compact_wifi_board_s3cam.cc`); lộ hẳn ở hàng ngoài bên trái (trên `5V`), không bị màn hình che. Đã nghiệm thu Bậc A (`Active High`) đạt A1–A5. |
| `GPIO42` | Không strapping nhưng nối `DIN/SD` của INMP441 trên PCB kit, khuất dưới màn hình, và mặc định sau reset ở chế độ JTAG `MTMS` (phát hiện lỗi thiếu `gpio_config()` trong `door_output.cpp`, đã khắc phục bằng `gpio_set_level` trước `gpio_config` kèm pull về phía mức khóa). |
| `GPIO1` | Nối `WS` của INMP441 trên PCB kit nhà bán. |
| `GPIO48` | `vendor-kit.md` ghi là LED WS2812 của vendor. Tránh dùng. |

## 5. Backend và Web Console

### 5.1 Migration `database/mariadb/007_door.sql`

Migration này dùng số 007. [Migration PA3 Hybrid](ke-hoach-kho-khuon-mat-trung-tam-hybrid.md) chuyển sang 008.

Bảng `door_commands` theo mẫu `face_commands`:

- `id`, `device_id`, `account_id`, `target_boot_id`.
- `duration_ms` (CHECK `500–5000`).
- `status` ENUM(`pending`, `sent`, `triggered`, `completed`, `failed`, `timed_out`, `unconfirmed`), `error_code`.
- `issued_at`, `command_expires_at`, `result_expires_at`, `dispatched_at`, `triggered_at`, `finished_at`.
- Chỉ mục `(status, command_expires_at)` và `(device_id, issued_at)`.

Migration chỉ thêm, **không DROP/ALTER** bảng cũ.

`access_events` hiện chỉ nhận `method ∈ {face, pin, face_and_pin}` và FK `users`, không phải `admin_accounts`. **Đề xuất:** dùng `door_commands` làm nhật ký kiểm toán cho mở từ xa. Giữ `access_events` cho Luồng 2 (khuôn mặt/PIN tại cửa) và không nới CHECK lúc này.

### 5.2 API — `tools/kit-console/src/door.ts` (mới) + route trong `server.ts`

- `POST /api/kits/:id/door/unlock`, body `{"duration_ms":3000,"confirm":"MO-CUA"}`:
  - Đi qua hook xác thực/CSRF sẵn có của `/api/kits/`.
  - Kiểm tra theo thứ tự:
    1. Quyền sở hữu kit.
    2. Kit có capability `door` và heartbeat còn tươi.
    3. Không có OTA đang chạy.
    4. Không còn lệnh `door` ở trạng thái `pending`/`sent`/`triggered` → nếu còn, trả `409 DOOR_BUSY`.
    5. Giới hạn tốc độ: tối đa 6 lệnh/phút/kit → vượt thì trả `429`.
  - Ghi bản ghi `pending` + đánh dấu dispatch trong **một transaction**, COMMIT xong mới publish. Lỗi DB → `503`, không publish.
- `GET /api/kits/:id/door/commands?limit=20` trả lịch sử.
- Kết quả `triggered`/`completed`/`failed` cập nhật theo `command_id` + `boot_id`. Quá `result_expires_at` (TTL + 10 s) mà chưa có `completed` → `unconfirmed`. Kết quả muộn chỉ được ghi log/cập nhật trạng thái, không kích gì thêm.

### 5.3 Web Console — `tools/kit-console/web/`

- Thẻ "Cửa" trong trang kit:
  - Nút "Mở cửa" mở hộp thoại xác nhận, yêu cầu gõ `MO-CUA`.
  - Thanh trượt thời gian từ 1 đến 5 s.
  - Trạng thái trực tiếp: `pending → triggered → completed/failed`.
  - Bảng lịch sử.
- Nút bị vô hiệu kèm lý do khi kit offline, thiếu capability, đang OTA hoặc đang mở.
- Không tải font/CDN ngoài. Import tương đối dùng `.js`. Kiểm tra bằng `npm run build --prefix tools/kit-console`.

### 5.4 Simulator — `tools/kit-console/src/simulate.ts`

Thêm phản hồi `door.unlock`: presence `door`, `triggered` → `completed` sau `duration_ms`, chế độ lỗi giả lập. Dùng cho test tích hợp không cần bo thật.

## 6. Kiểm thử

### Host (ASan/UBSan, `tests/host/run.sh`) — `firmware/kit-console/test/door_lock_test.cpp`

- Parse: hợp lệ; thiếu/thừa/trùng khóa; `duration_ms` = 499/500/5000/5001/số thực/chuỗi; TTL 0/10/11 s; `issued_at` lệch +2/+3 s; sai `boot_id`; đồng hồ chưa đồng bộ; quá hạn đúng biên.
- Máy trạng thái: tự khóa đúng hạn; `force_lock` khi đang mở; từ chối khi đang mở/cooldown/OTA; lớp tick ép khóa khi timer trễ.
- Dedup: QoS 1 giao trùng 3 lần → chỉ **1** lần kích; trùng ID khác nội dung; cache đầy → `busy`; mục hết hạn được giải phóng.
- Fixture `mqtt-door-v1.json` chạy cả C++ lẫn TS.

### Backend (`tools/kit-console/test/door.test.ts`)

- Bị từ chối khi: chưa đăng nhập, thiếu CSRF, không sở hữu kit, kit stale/thiếu capability, đang OTA, đang có lệnh mở, vượt giới hạn tốc độ.
- DB lỗi trước COMMIT → không publish.
- Kết quả sai `boot_id`/muộn → không làm sai trạng thái. `unconfirmed` đúng hạn.
- Schema test cho `007_door.sql`.

### Build và cổng bộ nhớ

- Build và verify đủ 4 cấu hình như mục 50 (`default`, `mqtt`, `face`, `face_recognition --profile b4`).
- Cổng ngân sách Face: `sram_iram_used_bytes ≤ 86.016 B`, `diram_free_bytes ≥ 195.000 B`, `app_free_bytes ≥ 450.000 B`. Ghi lại chênh lệch.
- `clang-format`, `shellcheck`, `ruff` theo CI.

### Bo thật (chỉ khi được cho phép nạp, qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`)

Làm theo ba bậc. Chỉ lên bậc sau khi bậc trước đạt.

1. **Bậc A — Chỉ LED + đồng hồ đo/logic analyzer trên chân đã chọn:**
   - Không có xung mức "mở" khi cấp nguồn, nhấn reset, reboot OTA, `esp_restart`, brownout, panic.
   - Thời gian mở đo được khớp `duration_ms` ±50 ms.
   - QoS 1 giao trùng không kích lần hai.
   - Lệnh quá hạn/sai boot bị từ chối.
   - Ngắt Wi-Fi/broker giữa lúc mở → vẫn tự khóa đúng hạn.
2. **Bậc B — Module relay cách ly quang, chưa nối khóa:**
   - Lặp lại bậc A.
   - Đo bo không reset/brownout khi relay đóng/ngắt 50 lần.
3. **Bậc C — Khóa thật:**
   - Nguồn khóa riêng (12 V), có diode dập ngược trên cuộn khóa, chung mass qua opto.
   - Mặc định chọn **fail-secure** (mất điện = khóa).

Log UART lưu tại `.local/` với `umask 077`.

## 7. Lịch đề xuất

| Ngày | Việc | Tiêu chí đạt |
| --- | --- | --- |
| T3 08/12 | Chốt kế hoạch này và các quyết định mục 8 | Người dùng duyệt |
| T4 09/12 | Đặc tả vào `kit-console-mqtt-protocol.md` + fixture + core C++ + host test | Host test ASan/UBSan PASS |
| T5 10/12 | Driver firmware + Kconfig + nối `mqtt_transport.cpp`/`app.cpp`/OTA | Build 4 cấu hình + cổng bộ nhớ PASS |
| T6 11/12 | Migration 007 + API + simulator + test backend | `npm test`/build Kit Console PASS |
| T7 12/12 | Web Console + đo bo bậc A (nếu được phép nạp) | Bảng số đo bậc A |
| CN 13/12 | Bậc B (nếu có module relay), cập nhật sổ tiến độ | Tài liệu khớp mã và số đo |

## 8. Quyết định triển khai

- Chân ngõ ra do Kconfig chọn, mặc định `-1`. Chốt chân và cực tính sau khi đo bậc A.
- Dùng khóa fail-secure và nhật ký `door_commands`. Giữ `access_events` cho luồng nhận diện/PIN tại cửa.
- Cache giữ tám kết quả còn hiệu lực. Bộ lọc ID đã kích trong RAM tồn tại suốt phiên khởi động, chặn ID cũ ngay cả khi hạn lệnh bị sửa sau khi mục cache hết hạn. Va chạm bộ lọc có thể từ chối một ID mới.
- Firmware xác nhận `completed` khi ngõ ra đã về mức khóa, kể cả khi OTA yêu cầu khóa sớm hoặc đường khóa dự phòng can thiệp.

## 9. Rủi ro

- Glitch lúc boot chưa đo được trên bo. Không nối khóa thật trước khi bậc A đạt.
- RAM nội vẫn phân mảnh (TD-B0-1). Phần `door` chỉ dùng vài trăm byte, nhưng mỗi thay đổi vẫn phải qua cổng bộ nhớ.
- `triggered` chỉ nghĩa là đã xuất tín hiệu. Thiếu cảm biến cửa nên không biết cửa có mở thật không.
- Tài khoản quản trị bị lộ đồng nghĩa có thể mở cửa từ xa. Các lớp chặn: xác nhận hai bước, giới hạn tốc độ và nhật ký kiểm toán. Cân nhắc yêu cầu nhập lại mật khẩu ở giai đoạn sau.


## 10. Tiến độ triển khai ngày 08/12/2026

- [x] Hợp đồng, presence và fixture MQTT dùng chung C++/TypeScript.
- [x] Parser, cache, khóa theo timer, dự phòng vòng lặp và kiểm thử host.
- [x] Driver GPIO mặc định tắt, tích hợp MQTT/OTA và chẩn đoán Portal/UART.
- [x] Migration 007 và test nâng schema 6 → 7 trên MariaDB tạm.
- [x] API, lịch sử, simulator và thẻ Cửa với xác nhận `MO-CUA`.
- [x] Build/verify cả bốn cấu hình, cổng bộ nhớ Face, lint và bộ kiểm thử backend. [Số đo và kết quả mục 51](ke-hoach-ket-noi-server-rieng.md#51-mở-khóa-cửa-từ-xa--phần-mềm-08122026)
- [x] Nghiệm thu bậc A với LED trên `GPIO14` (`Active High`, A1–A5 đạt; chưa đo xung µs bằng logic analyzer). [Kết quả mục 52](ke-hoach-ket-noi-server-rieng.md#52-mở-khóa-cửa-từ-xa--nghiệm-thu-bậc-a-trên-bo-thật-và-sửa-gpio_config-09122026)
- [ ] Nghiệm thu bậc B với relay cách ly và bậc C với khóa thật.
