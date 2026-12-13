# Kế hoạch: sắp xếp lại Web Console theo lịch sử ra vào

- **Ngày lập:** 13/12/2026 · **Trạng thái:** đã triển khai 13/12/2026. Quyết định: làm tự mở cửa ngay hôm nay; thống kê theo từng kit đang chọn; rà soát ATTT giữ nguyên thứ 3 (15/12)
- **Bản HTML:** `.local/tai-lieu/ke-hoach-web-lich-su-ra-vao/index.html`
- **Phạm vi:** `tools/kit-console` (backend và web). Không đổi firmware, không thêm migration.

## 1. Hiện trạng: nhận diện đúng thì chuyện gì xảy ra?

1. Kit chạy `watch()`. Khung hình đạt cổng chất lượng và khớp mẫu (`score ≥ 0.55`, `margin ≥ 0.08`) thì kit hiện **tên trên LCD** và phát **chuông `success`**.
2. Kit gửi sự kiện MQTT `face.recognized`. Người lạ thì gửi `face.unknown`, sau 3 khung liên tiếp không khớp. Không chắc chắn thì gửi `face.ambiguous`.
3. Backend ghi sự kiện vào bảng `face_events`. Web đọc bảng này qua `GET /api/kits/:id/face/events` và chỉ hiện dưới dạng danh sách trong tab Face AI.
4. **Cửa không tự mở.** Mở cửa hiện chỉ có một đường: người quản trị bấm "Mở khóa từ xa" trên web. Lệnh này được ghi vào `door_commands`. Tính năng tự mở cửa khi nhận diện khớp mới có đặc tả và kế hoạch 6 bước (`2026-12-11-face-auto-unlock*.md`), chưa làm.
5. Bảng `access_events` (schema 001) đã có nhưng chưa nơi nào ghi vào. Kế hoạch tự mở cửa sẽ dùng bảng này.

Hệ quả: "lịch sử ra vào" lúc này chỉ dựng được từ **sự kiện nhận diện tại cửa** cộng **lệnh mở cửa từ xa**. Web phải gọi đúng tên: nhận diện đúng người thì là *đã ghi nhận*, không phải *đã mở cửa*.

## 2. Mục tiêu

- Bỏ khỏi giao diện phần thử LCD: form gửi nội dung, lịch sử lệnh LCD, sự kiện `device.test` và hai ô tóm tắt tương ứng.
- Thêm tab **Tổng quan** (dashboard) và tab **Lịch sử ra vào**.
- Tách **Khuôn mặt** (người dùng, đăng ký 5 góc, mẫu) và **Cửa** (mở từ xa) thành hai tab riêng, tên dễ hiểu.
- Giữ nguyên: đăng nhập, ghép nối kit (mã 8 số vẫn hiện trên LCD, đây là chức năng chứ không phải thử nghiệm), OTA, CSRF và ownership.

**Ngoài phạm vi:** tự mở cửa, xuất CSV, thông báo đẩy, chính sách giữ dữ liệu. API `POST /api/admin/devices/:id/display` vẫn giữ vì `auto-test.sh` và `verify-cli` còn dùng. Chỉ gỡ phần giao diện.

## 3. Bố cục tab mới

| # | Tab | Nội dung | Nguồn |
|---|---|---|---|
| 1 | **Tổng quan** | 4 KPI hôm nay: nhận diện đúng, người lạ hoặc không chắc, mở từ xa, kit online/offline. Biểu đồ cột chồng theo giờ (hôm nay) hoặc theo ngày (7/30 ngày). Top 5 người ra vào nhiều nhất. 5 sự kiện gần nhất, có link sang Lịch sử | API `stats` mới |
| 2 | **Lịch sử ra vào** | Bảng gộp các sự kiện. Lọc theo khoảng ngày, loại sự kiện, người. Phân trang 50 dòng/trang. Bấm vào dòng thì xem chi tiết (`score`, `margin`, `event_id`) | API `history` mới |
| 3 | **Khuôn mặt** | Người dùng, đăng ký 5 góc, danh sách mẫu, xóa, trạng thái kho sinh trắc, rollback | Chuyển từ tab Face AI |
| 4 | **Cửa** | Mở khóa từ xa, trạng thái `DOOR_BUSY`/`DOOR_COOLDOWN`, 10 lệnh gần nhất | Chuyển `DoorPanel` |
| 5 | **Cập nhật OTA** | Giữ nguyên | — |
| 6 | **Thiết bị** | Ghép nối, trạng thái kết nối, phiên bản firmware, presence | Phần còn lại của tab "Điều khiển & LCD" và "Nhật ký" |

Mặc định mở tab Tổng quan. Điều hướng bằng bàn phím giữ như hiện tại (`role="tablist"`, phím mũi tên).

### Bảng lịch sử: các loại sự kiện

| Loại hiển thị | Nguồn | Điều kiện | Cột "Kết quả" |
|---|---|---|---|
| Nhận diện đúng | `face_events` | `event_type='face.recognized'` | Đã ghi nhận (chưa tự mở cửa) |
| Người lạ | `face_events` | `face.unknown` | Từ chối |
| Không chắc chắn | `face_events` | `face.ambiguous` | Từ chối |
| Mở cửa từ xa | `door_commands` | mọi trạng thái | `completed`/`triggered`: Đã mở · `failed`/`timed_out`/`unconfirmed`: Lỗi kèm `error_code` · `pending`/`sent`: Đang gửi |

Người đã bị xóa (`user_id` còn nhưng không còn trong `device_users`) thì hiện "Người đã xóa". Lệnh từ xa thì cột người hiện tên tài khoản quản trị.

## 4. Backend

Không cần migration: các index `face_events(device_id,received_at)` và `door_commands(device_id,issued_at)` đã có.

| Endpoint | Tham số | Trả về |
|---|---|---|
| `GET /api/kits/:id/access/history` | `from`, `to` (`YYYY-MM-DD`, theo giờ VN), `type` (`recognized\|unknown\|ambiguous\|remote`, có thể chọn nhiều), `user_id`, `limit` 1–200 (mặc định 50), `offset` ≥ 0 | `{ items: [{ at, type, user_id, display_name, actor, result, error_code, score, margin, ref_id }], has_more }` |
| `GET /api/kits/:id/access/stats` | `range` = `today\|7d\|30d` | `{ bucket: "hour"\|"day", series: [{ t, recognized, unknown, ambiguous, remote }], totals, top_users: [{ user_id, display_name, count }] }`. Khoảng thời gian không có sự kiện vẫn trả về giá trị 0 |

- **Múi giờ:** DB lưu UTC (`time_zone='+00:00'`). Ranh giới ngày và nhóm theo giờ/ngày dùng offset cố định `+07:00` (Việt Nam không có giờ mùa hè). Không cần bảng tz của MariaDB.
- **Thời điểm dùng để lọc và sắp xếp:** `received_at` của `face_events` và `issued_at` của `door_commands`. `occurred_at` của kit có thể rỗng khi kit chưa đồng bộ giờ, nên chỉ hiện ở phần chi tiết.
- **Truy vấn:** `UNION ALL` hai nguồn, `ORDER BY at DESC, ref_id DESC`, `LIMIT limit+1` để tính `has_more`. Chỉ đọc, không gọi `expire()`, đúng hướng đã chốt ở mục 56 của sổ tiến độ.
- **Quyền:** kiểm tra ownership của `kit_id` theo cùng cách các API `/api/kits/:id/*` đang làm. Kit không thuộc tài khoản thì trả mã lỗi như các API kit hiện có.
- Code đặt trong `src/access.ts` mới, gắn vào `KitService` giống `door`/`face`. Route khai báo trong `server.ts`.

## 5. Web

- Tạo `web/overview-panel.tsx` (dashboard) và `web/access-panel.tsx` (lịch sử). Biểu đồ dùng SVG thuần, không thêm thư viện, không tải CDN.
- `main.tsx`:
  - Đổi `WorkspaceTab` thành `overview | access | face | door | ota | device`.
  - Gỡ form LCD, `LogsPanel` phần lệnh LCD và `device.test`, và hai ô tóm tắt "Lệnh LCD" / "Sự kiện device.test".
- `face-panel.tsx`: bỏ danh sách sự kiện, vì đã chuyển sang Lịch sử. Giữ nguyên quản lý người và mẫu.
- Polling dùng `pollVisible` có sẵn: Tổng quan 10 giây, Lịch sử chỉ tải khi đổi bộ lọc hoặc bấm "Làm mới".
- Theo đúng token và class trong `style.css` (Swiss Light). Không thêm phong cách mới, không emoji, không gradient.
- Mỗi màn có đủ các trạng thái: đang tải, rỗng ("Chưa có lượt ra vào nào trong khoảng này"), lỗi (kèm nút thử lại), có dữ liệu. Chụp màn hình 375px và 1440px cho từng trạng thái.

## 6. Bảng tình huống test (viết test trước, thấy đỏ rồi mới code)

| # | Tình huống | Kỳ vọng | File test |
|---|---|---|---|
| 1 | 3 `face_events` và 2 `door_commands` xen kẽ thời gian | `history` trả đủ 5 dòng, giảm dần theo thời gian | `test/access.test.ts` |
| 2 | Sự kiện lúc 16:59:59Z và 17:00:00Z ngày D | `from=to=D+1` (giờ VN) chỉ lấy sự kiện 17:00:00Z | như trên |
| 3 | `type=unknown,remote` | Chỉ có hai loại này | như trên |
| 4 | `user_id` của một người | Chỉ có sự kiện của người đó | như trên |
| 5 | `limit=2`, có 5 sự kiện | 2 dòng, `has_more=true`; `offset=4` trả 1 dòng, `has_more=false` | như trên |
| 6 | `limit=0`/`201`, `offset=-1`, `from>to`, ngày sai định dạng, `type=abc` | 400 `INVALID_REQUEST` | như trên |
| 7 | Tài khoản B gọi kit của tài khoản A | Bị từ chối như các API kit khác, không lộ dữ liệu | như trên |
| 8 | Người đã bị xóa khỏi `device_users` | `display_name=null`, web hiện "Người đã xóa" | như trên |
| 9 | `stats?range=today`, sự kiện lúc 01:00 và 23:30 giờ VN | 24 cột giờ, cột 01 và cột 23 bằng 1, các cột khác bằng 0 | như trên |
| 10 | `stats?range=7d` | 7 cột ngày; `totals` khớp tổng các cột; `top_users` giảm dần, tối đa 5 | như trên |
| 11 | GET `history`/`stats` | Không thay đổi bảng nào (so sánh snapshot trước và sau) | như trên |
| 12 | Gọi không có cookie phiên | 401 | như trên |
| 13 | Build web | `npm run build --prefix tools/kit-console` đạt; không có URL CDN; không còn chuỗi "LCD" trong tab điều khiển (trừ dòng hướng dẫn ghép nối) | build và grep |

Chạy bằng `bash scripts/test-kit-mariadb.sh`. Mục tiêu là các test cũ (96) vẫn đạt, cộng thêm test mới.

## 7. Thứ tự và ước lượng

| Bước | Việc | Ước lượng |
|---|---|---|
| 1 | Viết test 1–12 (đỏ) | 0,5 ngày |
| 2 | `src/access.ts` và route, cho test chuyển xanh | 0,5 ngày |
| 3 | Gỡ phần LCD khỏi web, đổi tab, chuyển Khuôn mặt và Cửa | 0,5 ngày |
| 4 | Tổng quan và Lịch sử ra vào | 0,75 ngày |
| 5 | Chụp màn hình 375/1440 các trạng thái, sửa lỗi hiển thị, rà soát code, cập nhật `tools/kit-console/README.md` | 0,25 ngày |

Tổng ước lượng khoảng 2,5 ngày làm việc. Đây là ước lượng, chưa đo.

## 8. Ảnh hưởng tới kế hoạch tuần cuối

Việc này nằm trước mốc đóng băng thứ Năm 17/12, nên phải chen vào thứ Hai đến thứ Tư:

| Ngày | Trước | Sau khi thêm việc này |
|---|---|---|
| T2 14/12 | Chốt CSP, Dependabot, rà lỗi | Chốt CSP + bước 1–2 (test, API). Rà lỗi rút gọn, chỉ dùng `/code-review` |
| T3 15/12 | Rà soát ATTT | Bước 3–4 (web). Rà soát ATTT chuyển sang chiều thứ Tư, có kiểm tra cả 2 API mới |
| T4 16/12 | Sửa P1, nghiệm thu bo | Bước 5, rà soát ATTT, nghiệm thu bo (nếu được phép nạp) |

Báo cáo vẫn viết theo lịch cũ. Tuy nhiên trang 03 (thiết kế) và trang 06 (đánh giá) phải mô tả bố cục web mới.

## 9. Cần quyết định

1. **Có làm tự mở cửa khi nhận diện khớp không?** Nếu làm, "lịch sử ra vào" mới thật sự là *ra vào*, và API `history` sẽ đọc thêm `access_events`. Nhưng cần thêm khoảng 2 ngày, gồm migration 009 và nạp firmware. Khuyến nghị: **không làm tuần này**. Thiết kế API `history` để sau này thêm nguồn `access_events` mà không đổi định dạng trả về.
2. **Dashboard theo từng kit hay gộp mọi kit của tài khoản?** Khuyến nghị: **theo kit đang chọn**, cho đúng với cách web hiện chọn kit.
3. **Có chấp nhận dời rà soát ATTT sang chiều thứ Tư không?**
