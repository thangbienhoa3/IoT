# Kế hoạch: giữ trạng thái mở khóa đến khi có lệnh khóa

Ngày lập: 14/12/2026. Trạng thái: **đã nâng schema 10 và nạp bo, còn nghiệm thu phần cứng**. Bản HTML: `.local/tai-lieu/ke-hoach-giu-trang-thai-mo-khoa/index.html`.

## Yêu cầu đã chốt

- Mở khóa thì giữ nguyên trạng thái mở, không đếm ngược.
- Chỉ đóng chốt khi có lệnh khóa.
- Bỏ ô nhập số giây trên web.
- Áp dụng cho cả mở bằng khuôn mặt và mở từ xa.

## Quyết định triển khai

- Dùng fail-safe. Với giả định mức cao cấp điện giữ khóa, profile Face dùng GPIO14 cao khi khóa, thấp khi mở. Mất nguồn khóa thì chốt nhả. Khởi động lại yêu cầu khóa, không lưu trạng thái mở vào NVS.
- Khi mất mạng, giữ mở không hẹn giờ. Không thêm nút BOOT, dòng LCD hay sự kiện “Kit tự khóa”.
- Presence khi mở có `open_command_id` để tra thời điểm phát lệnh và nguồn mở sau khi kết nối lại. Cảnh báo sau 10 phút chỉ hiển thị trên web.

## Trước khi thay đổi

| Lớp | Hiện tại | File |
|---|---|---|
| Lõi khóa | `Lock::unlock(now, duration)` đặt `deadline_`, ép `500–5.000 ms`; `timer()` và `tick()` tự khóa khi hết hạn (`tick` là đường dự phòng +200 ms, đếm `late_locks`); nghỉ 2 s sau khi khóa | `firmware/kit-console/core/door_lock.hpp` |
| Ngõ ra | `esp_timer` một lần; `completed` gửi khi ngõ ra về mức khóa | `firmware/kit-console/main/door_output.cpp` |
| Ép khóa | Bắt đầu OTA, tạm dừng Face cho OTA, đổi đích MQTT đều gọi `force_lock()` | `ota_updater.cpp`, `face_worker.cpp`, `mqtt_transport.cpp` |
| Giao thức | Chỉ có `door.unlock` với payload bắt buộc `{"duration_ms":500..5000}`; kết quả `triggered` rồi `completed`; presence có `door.proto_v:1`, `state` | `core/mqtt_protocol.cpp`, `docs/reference/kit-console-mqtt-protocol.md` |
| DB | `door_commands.duration_ms NOT NULL CHECK 500..5000`; `device_door_settings.auto_unlock_duration_ms DEFAULT 3000` | `database/mariadb/007_door.sql`, `009_face_auto_unlock.sql` |
| Server | `activeStates = pending, sent, triggered`: lệnh đang `triggered` chặn lệnh mới (`DOOR_BUSY`); API `/unlock` nhận `duration_ms`; mô phỏng cửa dùng `until = now + duration` | `tools/kit-console/src/door.ts` |
| Web | Thanh trượt "Thời lượng mở khóa (… giây)" ở tab Cửa và ở phần tự mở cửa; lịch sử hiện số giây | `web/door-panel.tsx`, `web/auto-unlock-panel.tsx` |
| Phần cứng | Mới đạt Bậc A (LED trên GPIO14). Chưa thử relay (Bậc B) hay khóa thật (Bậc C). Kế hoạch cửa chọn **fail-secure** | `docs/plans/ke-hoach-door-unlock.md` |

## Thiết kế

### Máy trạng thái mới trên kit

| Trạng thái | Lệnh | Điều kiện | Kết quả | Ngõ ra |
|---|---|---|---|---|
| Đã khóa | `door.unlock` | bật ngõ ra, không OTA, hết nghỉ 2 s | `triggered` (kết thúc lệnh) | mở |
| Đã khóa | `door.lock` | — | `completed` (không làm gì, idempotent) | khóa |
| Đang mở | `door.unlock` | — | `triggered`, không đếm thêm `triggers` (idempotent) | mở |
| Đang mở | `door.lock` | — | `completed` | khóa, bắt đầu nghỉ 2 s |
| Đang mở | bắt đầu OTA / đổi đích MQTT | — | ép khóa như hiện nay; presence báo `locked` | khóa |
| Bất kỳ | khởi động lại khi đã có nguồn | — | mặc định khóa (GPIO về mức nghỉ khi khởi tạo) | khóa |
| Đang mở | mất Wi-Fi/MQTT | — | **giữ mở** theo yêu cầu | mở |

Bỏ trong `core/door_lock.hpp`: `deadline_`, `timer()`, `tick()`, `late_locks`, `kMinUnlockMs`, `kMaxUnlockMs`. Thêm `lock(now)` (dùng lại thân `force_lock`). Trạng thái chỉ còn một `bool unlocked_` và `cooldown_until_`. Bỏ `esp_timer` trong `door_output.cpp` và lời gọi `door_output::tick()` trong `app.cpp`.

### Giao thức (door `proto_v` 1 → 2)

- `door.unlock`: payload `{}`, có thể chứa `face_event_id` khi tự mở. Firmware v2 từ chối `duration_ms` với `invalid_command`, để lệnh từ server cũ không bị hiểu nhầm.
- `door.lock` (mới): cùng envelope B5, payload `{}`, cùng quy tắc chống lặp, hạn lệnh, đúng phiên khởi động, đồng hồ đã đồng bộ. Không chặn bởi OTA hay nghỉ 2 s: lệnh khóa luôn đi theo hướng an toàn.
- Kết quả: `door.unlock` chỉ còn `triggered`, không còn `completed` theo sau. `door.lock` trả `completed`.
- Presence: `door.proto_v: 2`, `state` giữ `locked`/`unlocked`. Bỏ `door_late_lock` khỏi heartbeat.
- Server chỉ gửi lệnh cửa khi presence báo `proto_v: 2`. Kit còn firmware cũ thì API trả lỗi "Cần cập nhật firmware". Không giữ đường 3 giây cho firmware cũ, để tránh hai bộ hành vi song song.

### DB — migration `010_door_latch.sql`

| Thay đổi | Mất dữ liệu? |
|---|---|
| `door_commands` thêm `action ENUM('unlock','lock') NOT NULL DEFAULT 'unlock'` | Không. Lệnh cũ mặc định là `unlock` |
| `door_commands.duration_ms` đổi sang `NULL`; lệnh mới ghi `NULL`. `CHECK BETWEEN` cũ vẫn đúng vì `NULL` không vi phạm CHECK | Không. Giữ số giây của lệnh cũ để xem lịch sử |
| `device_door_settings.auto_unlock_duration_ms`: **giữ cột, ngừng dùng** | Không. Không `DROP COLUMN` |
| `schema_migrations` lên 10; `store.ts`/`migrate.ts` nâng phiên bản yêu cầu | — |

### Server

- `POST …/unlock`: bỏ `duration_ms`; vẫn bắt buộc `confirm`.
- `POST …/lock` (mới): không cần `confirm` vì đi theo hướng an toàn; vẫn kiểm quyền chủ kit, CSRF và giới hạn tốc độ.
- `activeStates` bỏ `triggered`: lệnh mở đã `triggered` là xong. Trạng thái cửa lấy từ presence trực tiếp.
- Tự mở bằng khuôn mặt: nếu presence đang `unlocked`, vẫn ghi `access_events` là `granted` nhưng **không** tạo lệnh mới (tránh dính giới hạn tốc độ). Ack quyền của kế hoạch LCD vẫn là `granted`.
- Mô phỏng cửa khi ngõ ra tắt: lưu trạng thái mở trong bộ nhớ đến khi có lệnh khóa, thay cho `until`.

### Web

- Tab Cửa:
  - Bỏ thanh trượt số giây.
  - Hai nút: **Mở khóa** (giữ bước xác nhận hiện có) và **Khóa cửa** (không cần xác nhận).
  - Nút tương ứng trạng thái hiện tại bị vô hiệu kèm lý do.
- Dòng trạng thái lớn: `Đang mở từ 14:05, bởi <tài khoản>/khuôn mặt` hoặc `Đã khóa`. Mở quá 10 phút thì dòng này chuyển màu cảnh báo. Đây chỉ là nhắc nhở, không tự khóa.
- Phần tự mở cửa: bỏ thanh trượt, chỉ giữ công tắc bật/tắt.
- Lịch sử: cột "Hành động" (`Mở`, `Khóa`). Lệnh cũ vẫn hiện số giây.
- Theo `AGENTS.md`: không tải font/CDN ngoài, import tương đối dùng đuôi `.js`, kiểm tra `npm run build --prefix tools/kit-console`, chụp màn hình 375px và 1440px.

## Task (ước lượng, chưa đo)

Theo quy ước dự án: viết bảng tình huống và test host thấy **fail** trước, logic ở `core/`.

| # | Việc | File chính | Kiểm thử | Ước lượng |
|---|---|---|---|---|
| D1 | Bảng tình huống + test host fail trước cho máy trạng thái và parser | `test/door_lock_test.cpp`, `test/mqtt_test.cpp` | `bash tests/host/run.sh` | 0,5 ngày |
| D2 | Lõi chốt hai trạng thái; parser `door.unlock {}` và `door.lock`; presence `proto_v:2` | `core/door_lock.hpp`, `core/mqtt_protocol.{hpp,cpp}` | test host | 0,5 ngày |
| D3 | Bỏ timer, nối `door.lock`, kết quả `completed` cho lệnh khóa | `main/door_output.{hpp,cpp}`, `main/mqtt_transport.cpp`, `main/app.cpp` | build 4 cấu hình + cổng bộ nhớ | 0,5 ngày |
| D4 | Migration 010 + API `lock`, bỏ `duration_ms`, `activeStates`, tự mở khi đang mở, mô phỏng | `database/mariadb/010_door_latch.sql`, `src/door.ts`, `src/mqtt-backend.ts`, `src/simulate.ts`, `src/store.ts` | `bash scripts/test-kit-mariadb.sh` | 1 ngày |
| D5 | Web: bỏ thanh trượt, nút Khóa cửa, dòng trạng thái, lịch sử | `web/door-panel.tsx`, `web/auto-unlock-panel.tsx`, `web/style.css` | build + Chromium với API giả, ảnh 375/1440 | 0,5 ngày |
| D6 | Tài liệu giao thức, kế hoạch cửa, tiến độ | `docs/reference/kit-console-mqtt-protocol.md`, `docs/plans/ke-hoach-door-unlock.md`, `docs/plans/ke-hoach-ket-noi-server-rieng.md` | review | 0,25 ngày |
| D7 | Đo lại Bậc A trên bo (khi được phép nạp `flash-kit-app-only.sh --require-mqtt`) | `docs/tests/…` | LED + UART | 0,5 ngày |

## Bảng tình huống cần test

| ID | Tình huống | Kỳ vọng |
|---|---|---|
| DL-01 | Mở khi đang khóa | `triggered`, ngõ ra mở, `triggers` +1 |
| DL-02 | Chờ 10 phút sau khi mở | Vẫn mở (không còn timer) |
| DL-03 | Khóa khi đang mở | `completed`, ngõ ra khóa, nghỉ 2 s |
| DL-04 | Mở trong 2 s nghỉ | `DOOR_COOLDOWN` |
| DL-05 | Mở khi đang mở | `triggered`, `triggers` không đổi |
| DL-06 | Khóa khi đang khóa | `completed`, không đổi gì |
| DL-07 | `door.lock` khi đang OTA | Vẫn khóa được |
| DL-08 | `door.unlock` khi đang OTA / chờ xác nhận OTA | `OTA_BUSY` / `OTA_PENDING_VERIFY` |
| DL-09 | `door.unlock` có `duration_ms` | `invalid_command` |
| DL-10 | `door.lock` trùng ID, QoS 1 giao lại | Trả lại kết quả cũ, không xử lý lần hai |
| DL-11 | Bắt đầu OTA khi đang mở | Ép khóa; presence `locked` |
| DL-12 | Khởi động lại khi đang mở | Sau khởi động: khóa, presence `locked` |
| DL-13 | Ngắt Wi-Fi khi đang mở | Vẫn mở |
| DL-14 | Server: kit `proto_v:1` | API trả "Cần cập nhật firmware", không gửi lệnh |
| DL-15 | Server: nhận diện khi cửa đang mở | `granted`, không tạo lệnh mới |
| DL-16 | Server: lệnh mở `triggered` rồi bấm Mở lần nữa | Không còn `DOOR_BUSY` do lệnh cũ; kit trả idempotent |
| DL-17 | Migration 010 trên DB có lệnh cũ | Lệnh cũ giữ `duration_ms`, `action='unlock'` |
| DL-18 | Web 375px, đang mở | Nút Khóa cửa nổi bật, không tràn ngang |

**Bậc A cần đo lại.** Với LED sáng ở mức cao, khi mở phải tắt liên tục ít nhất 10 phút kể cả khi mất Wi-Fi. Nối mạng lại vẫn mở đến khi bấm khóa. Khi khóa, LED sáng. Đo mức GPIO lúc reset, kiểm tra OTA ép khóa trước khi tải và kiểm tra đổi đích MQTT. Không dùng kết quả v1 để nghiệm thu v2.

## Rủi ro

- **Mất điện làm nhả khóa fail-safe.** Cần xác minh cực tính thực tế và khả năng cấp điện liên tục khi khóa trước Bậc C.
- **Cửa mở vô thời hạn.** Không còn hạn giờ nào chặn. Người quên khóa, hoặc kẻ có tài khoản quản trị, có thể để cửa mở lâu. Lớp giảm nhẹ: dòng cảnh báo trên web, lịch sử ghi người mở.
- **Mất mạng khi đang mở.** Server không gửi được `door.lock`; có mạng lại vẫn giữ mở đến khi có lệnh khóa, OTA, đổi đích MQTT hoặc khởi động lại.
- **Khởi động lại làm cửa khóa** trong khi người dùng nghĩ là vẫn mở. Web phải lấy trạng thái từ presence, không từ lịch sử lệnh.
- **Không có cảm biến cửa.** `unlocked` chỉ là trạng thái ngõ ra, không chứng minh cánh cửa đang mở.
- Đổi giao thức không tương thích ngược: kit và server phải cập nhật cùng đợt. Cập nhật server trước thì nút cửa tạm báo "Cần cập nhật firmware".

## Chưa kiểm chứng

- Thông số chịu tải liên tục của khóa thật (chưa chọn khóa, Bậc C chưa làm).
- Đã quan sát khởi động ở trạng thái khóa và lệnh tự mở trên bo v2. Chưa đo LED, giữ mở đủ 10 phút hoặc kiểm tra DL-11 đến DL-13. Xem [nhật ký triển khai](ke-hoach-ket-noi-server-rieng.md).
