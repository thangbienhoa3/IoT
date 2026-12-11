# Thiết kế: Tiếng chuông báo kết quả trên kit

- **Ngày:** 10/12/2026
- **Trạng thái:** Đã duyệt thiết kế; phần cứng chưa kiểm chứng.

## Mục tiêu

Loa I2S của kit (DOUT 39, BCLK 40, LRCK 41, giữ nguyên pinout) phát tiếng chuông ngắn báo kết quả, kiểu tiếng "thanh toán thành công":

- Thành công: `success.ogg` của Xiaozhi (MIT).
- Thất bại: `exclamation.ogg` của Xiaozhi (MIT).

Chỉ chuông, không giọng nói.

## Khi nào phát

| Sự kiện | Tiếng |
|---|---|
| `door.unlock` mới, kit kích mở thật (`triggered`) | thành công |
| `door.unlock` bị kit từ chối (`DOOR_BUSY`, `DOOR_COOLDOWN`, `expired`, `duplicate_conflict`, `wrong_boot_id`, lệnh sai, …) | thất bại |
| `door.unlock` / `face.enroll` trùng (QoS 1 gửi lại, `command_id` đã có, kể cả lần đầu đã thất bại) | không phát |
| Khóa tự đóng lại (`completed`) | không phát |
| `face.enroll` kết thúc thành công | thành công |
| `face.enroll` thất bại hoặc không chắc chắn (hết giờ, hủy, kho đầy, …) | thất bại |
| Lệnh Face khác (xóa, wipe, sync) | không phát |
| Nhận diện khuôn mặt (`watch()`): khớp đúng người (`face.recognized`) | thành công |
| Nhận diện khuôn mặt (`watch()`): người lạ / mơ hồ (`face.unknown`, `face.ambiguous`) | không phát |

## Không làm

- Giọng nói / TTS.
- Phát chuông khi server chặn lệnh trước khi tới kit (thiếu quyền): lệnh không xuống kit.
- Chỉnh âm lượng từ Web.

## Cách làm đã cân nhắc

- **A. Firmware tự tổng hợp sóng:** không cần file, nhưng âm thanh tự chế.
- **B. Nhúng file âm thanh của nhà bán (đã chọn):** người dùng đã nghe và chọn `success` / `exclamation`. File gốc là Opus 48 kHz; chuyển một lần sang **μ-law 8-bit, 16 kHz, mono** để không cần bộ giải mã Opus trên bo.
- Không dùng PCM 16-bit: hai file ≈ 61 KB làm `app_free_bytes` của profile Face (498.384 B) tụt dưới ngưỡng 450.000 B. μ-law ≈ 30 KB.

## Thiết kế

- `core/ulaw.hpp`: giải mã G.711 μ-law → `int16_t` và `ulaw_to_i2s32()` nhân âm lượng Q8 (0–256, không dịch trái số âm), có host test UBSan.
- `core/chime.hpp`: `enum Chime { kNone, kSuccess, kFail }` và chính sách duy nhất `door_chime()` / `face_chime()`, host test trong `door_lock_test` và `mqtt_face_test`. `main/` không tự viết điều kiện chọn tiếng.
- `main/speaker.{hpp,cpp}`: I2S std TX 16 kHz, khe 32 bit mono kênh trái (giống cấu hình loa simplex của vendor), âm lượng mặc định 50%, DMA 3 × 128 khung; một tác vụ nhỏ + queue độ sâu 1. `play()` không chặn, đang phát thì bỏ qua tiếng mới. Kênh I2S chỉ bật khi phát. Lỗi khởi tạo chỉ ghi log, không chặn khởi động.
- File nhúng: `main/sounds/success.ulaw` (10.000 B), `main/sounds/fail.ulaw` (11.985 B) qua `EMBED_FILES`, kèm `main/sounds/LICENSE-xiaozhi.txt` ghi lệnh `ffmpeg` tạo lại. Hai file được cắt khoảng lặng đầu/đuôi (bản đầy đủ ≈ 30,5 KB chỉ để lại 112 B trên ngưỡng `app_free_bytes`).
- Chỉ biên dịch trong build có MQTT (cùng nhánh với `door_output.cpp`).
- `reserve()` của hai bộ chống trùng trả `ReserveOutcome { kInserted, kDuplicate, kRejected }` (`core/mqtt_delivery.hpp`); nơi xử lý dùng `switch` không có `default` để `-Werror=all` của ESP-IDF bắt nhánh bỏ sót.
- Điểm nối, mỗi đường lệnh một điểm phát: `door_output::command()` đi qua lambda `finish(duplicate)`; Face trước worker đi qua `reject_face()` trong `mqtt_transport.cpp`, sau khi vào worker đi qua `Worker::finish()` (phát ngay cả khi MQTT đang rớt). Lệnh Face không có `command_id` bị bỏ im lặng.
- Giới hạn: lệnh bị từ chối không được ghi vào cache, nên nếu broker gửi lại đúng lệnh đó thì kêu thất bại thêm lần nữa.

## Để người làm quyết định

Kích thước khối DMA, độ ưu tiên tác vụ, hệ số âm lượng mặc định.

## Chưa kiểm chứng (cần bo thật)

Loa kêu đúng; âm lượng; kit có cần chân bật amp hay không; tiếng "bụp" đầu/cuối; ảnh hưởng camera/LCD; `kit_memory` ổn định.
