# Kế hoạch tuần cuối: rà soát, demo và báo cáo tổng kết (14–19/12/2026)

- **Ngày lập:** 13/12/2026 · **Hạn chót:** thứ Bảy 19/12/2026
- **Bản HTML để đọc:** `.local/tai-lieu/ke-hoach-tuan-cuoi/index.html`
- **Nguyên tắc:** từ thứ Năm 17/12 đóng băng tính năng. Sau mốc này chỉ sửa lỗi P0/P1 và viết tài liệu.

## 1. Mục tiêu

1. **Rà soát lỗi:** có danh sách lỗi xếp hạng P0–P3. Sửa xong mọi P0/P1 trước thứ Năm.
2. **Rà soát an toàn thông tin:** có mô hình mối đe dọa cho Web, MQTT, OTA, firmware/portal và dữ liệu sinh trắc. Mỗi mục ghi rõ: đã có biện pháp, đã sửa trong tuần, hoặc chấp nhận rủi ro kèm lý do.
3. **Kịch bản demo:** có kịch bản 10–12 phút, đã chạy thử đủ 2 lần trên bo thật, có phương án dự phòng.
4. **Báo cáo tổng kết:** gồm 9 file HTML trong `docs/reports/tong-ket/`, viết dần mỗi ngày một phần. Số liệu lấy từ repo, test và log nghiệm thu. Không bịa số.

## 2. Hiện trạng đầu tuần (đọc từ repo)

- Có 114 commit từ 02/11/2026. Đã merge 21 PR, từ #4 đến #24. Sổ tiến độ có 58 mục.
- Kit Console đạt 96/96 test trên MariaDB tạm, MQTT D22 đạt 35/35. Build firmware `kit_console` default/`mqtt`/`face` đạt.
- Nhánh `features/ci-mo-rong-test` còn thay đổi chưa commit: header CSP/`nosniff`/`Referrer-Policy` trong `server.ts` và test trong `auth.test.ts`.
- Còn 9 PR Dependabot đang mở (#25–#33). Trong đó có nâng major: `actions/*`, `@fastify/static` 11 và `@types/node` 26.
- `npm audit` còn 1 cảnh báo thấp và 3 cảnh báo trung bình.
- **Chưa kiểm chứng trên bo thật:** chuông loa I2S, đăng ký 5 góc, cổng 3 khung "Người lạ", `kit_memory` ≥ 5 phút, `kYawSign`, độ trễ lệnh sau khi giãn sweep.
- **Tự mở cửa khi nhận diện khớp:** phần mềm làm xong 13/12/2026 (người dùng chọn làm ngay). Còn migration production, nạp firmware và nghiệm thu trên bo thật.
- Đã có hai báo cáo tuần trong `docs/reports/`. Đây là nguồn cho phần "triển khai" và "quyết định".

## 3. Lịch theo ngày

Mỗi ngày gồm hai phần. Buổi sáng làm kỹ thuật (rà soát, sửa lỗi, demo). Buổi chiều hoặc tối viết một phần báo cáo.

| Ngày | Kỹ thuật | Báo cáo | Đầu ra cuối ngày |
|---|---|---|---|
| T2 14/12 | Chốt thay đổi CSP đang dở (test, commit theo yêu cầu). Xử lý PR Dependabot: merge bản vá/minor, để major sau demo. Chạy lại toàn bộ test. Rà lỗi toàn repo (`/ponytail-audit`, `/code-review`) và lập bảng lỗi P0–P3. | Dựng khung: `index.html`, CSS/JS dùng chung, `01-kien-truc-tong-quan.html`. Chuẩn bị ảnh kit (mục 6.1, bước 1–2) | Bảng lỗi xếp hạng; khung báo cáo mở được offline; ảnh đã cắt và xóa metadata |
| T3 15/12 | Rà soát ATTT theo checklist mục 4 (`/security-review`). Quét secret trong lịch sử Git. Sửa P0/P1. | `02-phan-cung-kit.html` (mục 6.1) | Bảng mối đe dọa có trạng thái; P0 = 0 |
| T4 16/12 | Sửa P1 còn lại. Khi được phép nạp: nghiệm thu bo thật các mục tồn đọng (chuông, 5 góc, 3 khung, `kit_memory` 5 phút). Ghi log vào `.local/`. Chụp ảnh kit đang chạy (LCD hiện tên, đầu nối khóa cửa). | `03-thiet-ke-chi-tiet.html`, `04-trien-khai.html` | Số đo thật và ảnh kit đang chạy |
| T5 17/12 | **Đóng băng tính năng.** Viết kịch bản demo (mục 5), chạy thử lần 1 trên bo thật, ghi video dự phòng. | `05-quyet-dinh-ky-thuat.html` | Kịch bản và video dự phòng |
| T6 18/12 | Diễn tập lần 2 và bấm giờ. Sửa chỗ vấp. Chuẩn bị máy demo: tunnel, tài khoản demo, dữ liệu mặt demo được đồng ý. | `06-danh-gia.html`, `07-an-toan-thong-tin.html`, `08-tuong-lai-va-kinh-nghiem.html` | Bản báo cáo đầy đủ |
| T7 19/12 | Kiểm tra máy demo buổi sáng (`scripts/kit-console-tunnel.sh status`). Demo. | Rà soát chéo, chụp 375/1440 px, in PDF, cập nhật `docs/README.md` | Nộp bài |

## 4. Checklist rà soát an toàn thông tin

| Vùng | Cần kiểm tra |
|---|---|
| Web Console | Phiên/cookie (`HttpOnly`, `Secure`, `SameSite`), CSRF trên mọi `POST/PUT/DELETE`, ownership từng `kit_id` (IDOR), giới hạn số lần đăng nhập sai, CSP/headers, `bodyLimit`, thông báo lỗi không lộ stack, `trustProxy` sau Cloudflare |
| MQTT | TLS bắt buộc, ACL theo từng kit (kit A không publish/subscribe topic kit B), xác thực từng thiết bị, chống phát lại lệnh cửa (idempotent theo `command_id`, hạn dùng) |
| OTA | Kiểm tra kích thước/định dạng ảnh, rollback 60 giây, ai được phép tải ảnh lên, ảnh có ký số không (nếu chưa thì ghi là rủi ro đã chấp nhận) |
| Firmware/portal | Mật khẩu AP portal, thời gian portal mở, credential nằm trong NVS (chưa mã hóa flash thì ghi rõ), log UART không in secret |
| Cửa | Mất mạng/mất điện thì cửa ở trạng thái an toàn; `DOOR_BUSY`/`DOOR_COOLDOWN`; lệnh cũ không được mở cửa muộn |
| Sinh trắc | Mẫu mặt lưu ở đâu (`face_store`, DB), xóa người thì xóa cả mẫu, không có ảnh mặt trong Git/log, nhận diện **không** chống giả mạo (ảnh in, màn hình) |
| Chuỗi cung ứng | `npm audit`, Dependabot, quét secret lịch sử Git, `.gitignore` có `.local/` |
| Hạ tầng | Cloudflare Tunnel chỉ mở cổng cần thiết, MariaDB không nghe trên mạng ngoài, tài khoản DB runtime có quyền tối thiểu |

Xếp hạng lỗi: **P0** mở cửa sai, lộ secret hoặc sinh trắc, chiếm quyền. **P1** hỏng luồng demo, mất dữ liệu. **P2** sai lệch nhỏ, thiếu test. **P3** thẩm mỹ, nợ kỹ thuật.

## 5. Khung kịch bản demo (chi tiết hóa thứ Năm)

| # | Bước | Thể hiện điều gì | Dự phòng |
|---|---|---|---|
| 1 | Sơ đồ kiến trúc (1 phút) | Web → Backend → MQTT/TLS → ESP32-S3, nhận diện cục bộ | — |
| 2 | Đăng nhập Web qua `https://iot.vuquangthang.xyz` bằng điện thoại 4G | Truy cập từ xa, kit online | Mạng LAN với URL local |
| 3 | Gửi nội dung lên LCD | MQTT hai chiều, trạng thái lệnh | — |
| 4 | Đăng ký mặt 5 góc | Hướng dẫn góc trên LCD, lưu `face_store` | Video ghi sẵn |
| 5 | Nhận diện người đã đăng ký | Tên hiện trên LCD, chuông `success` | Video |
| 6 | Người lạ hoặc che mặt | Xác nhận 3 khung, không báo sai | — |
| 7 | Mở cửa từ xa, bấm lặp lại | `DOOR_BUSY`/`DOOR_COOLDOWN`, nhật ký | — |
| 8 | OTA một bản build | Cổng OTA, tự kiểm 60 giây | Bỏ bước nếu thiếu giờ |
| 9 | Ngắt Wi-Fi kit | Trạng thái offline, lệnh chờ, cửa giữ an toàn | — |
| 10 | Giới hạn | Không chống giả mạo ảnh, ngưỡng chưa hiệu chuẩn đủ | — |

## 6. Cấu trúc báo cáo tổng kết

Báo cáo đặt tại `docs/reports/tong-ket/`. Các trang dùng chung `bao-cao.css` và `bieu-do.js` (SVG thuần, không CDN). Trang nào cũng mở được khi không có mạng.

| File | Nội dung | Nguồn số liệu |
|---|---|---|
| `index.html` | Tóm tắt 1 trang, KPI, mục lục, timeline 6 tuần | `git log`, PR, sổ tiến độ |
| `01-kien-truc-tong-quan.html` | Bài toán, phạm vi, sơ đồ khối, luồng chính | `docs/explanation/tong-quan.md`, kế hoạch MQTT |
| `02-phan-cung-kit.html` | Cấu hình chi tiết bộ kit, ảnh có chú thích tiếng Việt, sơ đồ chân, bản đồ flash, ngân sách bộ nhớ, quyết định phần mềm để thích ứng phần cứng (mục 6.1) | `datasheet/`, `.local/media/pcb-photos/`, `board.hpp`, `docs/benchmarks/vendor-kit.md`, sổ tiến độ |
| `03-thiet-ke-chi-tiet.html` | Firmware/state machine, giao thức MQTT v1.1, schema MariaDB (001–008), backend/web, pipeline Face, ngân sách RAM/flash, bảng phân vùng | `docs/reference/*`, `docs/superpowers/specs/*` |
| `04-trien-khai.html` | Tiến độ D1–D7, B0–B5; CI; công cụ (`./iot`, script flash an toàn) | Sổ tiến độ 58 mục, PR #4–#24 |
| `05-quyet-dinh-ky-thuat.html` | Từng quyết định: bối cảnh, phương án, lý do chọn, hệ quả | Sổ tiến độ, đặc tả, báo cáo tuần |
| `06-danh-gia.html` | Kết quả test, nghiệm thu bo thật, bộ nhớ, độ trễ, nhận diện. Phân biệt rõ "đã đo" và "chưa đo" | `docs/tests/*`, log `.local/` |
| `07-an-toan-thong-tin.html` | Mô hình mối đe dọa, biện pháp, kết quả rà soát tuần này, rủi ro chấp nhận | Kết quả T3 |
| `08-tuong-lai-va-kinh-nghiem.html` | Hướng phát triển (tự mở cửa, PA3 Hybrid, ký OTA, chống giả mạo) và bài học thực tế | Báo cáo tuần mục "Kinh nghiệm" |

Các quyết định cần đưa vào trang 05 (quyết định do phần cứng chi phối viết ở trang 02, trang 05 chỉ dẫn link): PostgreSQL → MariaDB (gỡ SQLite); dùng MQTT/TLS thay HTTP polling; dùng Cloudflare Named Tunnel cho domain HTTPS; cắt kernel ESP-DL; nhận diện tại kit; thêm phân vùng `face_store` (ngoại lệ ghi `0x8000`); cổng OTA hai bước và tự kiểm 60 giây; flash chỉ ghi `ota_0` qua script bảo vệ; PA3 Hybrid qua EMQX; đăng ký 5 góc bắt buộc; xác nhận 3 khung; sweep 1000 ms kèm `sweepNow()`; giới hạn `queryTimeout` 5 giây.

### 6.1. Trang `02-phan-cung-kit.html`

Trang này trả lời ba câu hỏi: kit gồm những gì, đấu nối ra sao, và phần mềm phải điều chỉnh những gì để chạy được trên phần cứng đó.

**Nội dung:**

1. **Toàn cảnh kit:** ảnh mặt trước bo chính và bo đế, đánh số chú thích từng linh kiện.
   - Bo chính: module ESP32-S3-N16R8 (WROOM), camera OV3660 nối qua cáp FPC, 2 cổng USB-C, nút EN/RST và BOOT, đèn LED.
   - Bo đế: đầu cắm LCD 8 chân, mạch sạc/nguồn USB-C (B−/B+), công tắc nguồn, MAX98357A, INMP441, cổng pin và cổng loa XH2.54.
2. **Bảng thông số:** chip, flash 16 MB, PSRAM 8 MB, camera (cảm biến 3 MP, dự án dùng 320×240), LCD ST7789, ampli, micro, nguồn. Dòng nào cũng ghi nguồn và trạng thái: *đã kiểm chứng trên bo* hay *theo nhà bán*.
3. **Sơ đồ chân:**
   - Ảnh sơ đồ chân của nhà bán, đã dịch sang tiếng Việt.
   - Bảng các chân dự án đang dùng, lấy từ `board.hpp`.
   - Danh sách chân cấm dùng, lấy từ `door_output.cpp`: 0, 2, 3, 19, 20, 21, 38–41, 43–47. Ghi lý do từng nhóm (strapping, LCD, loa, UART…), đối chiếu lại với datasheet khi viết.
4. **Bản đồ flash:** đặt bảng phân vùng của nhà bán (Xiaozhi) cạnh bảng của dự án (`ota_0`, `face_store` 256 KiB tại `0xFC0000`). Đánh dấu vùng bảo vệ `0x00000–0x1FFFF`.
5. **Ngân sách bộ nhớ:** biểu đồ ngưỡng cho `app_free_bytes`, `diram_free_bytes` và `sram_iram_used_bytes`, lấy số từ mục 53–55 của sổ tiến độ.
6. **Phần mềm điều chỉnh theo phần cứng:** trình bày dạng bảng gồm ràng buộc phần cứng, quyết định và bằng chứng. Khi viết cần đối chiếu từng dòng với sổ tiến độ. Các dòng dự kiến:

   | Ràng buộc phần cứng | Quyết định phần mềm |
   |---|---|
   | `ota_0` chỉ còn dư khoảng 8,7 KB so với ngưỡng | Cắt kernel ESP-DL; âm thanh μ-law 8 bit 16 kHz; font tiếng Việt chỉ giữ ký tự cần dùng |
   | Bảng phân vùng gốc không có chỗ lưu mẫu mặt | Thêm `face_store`, ghi `0x8000` đúng một lần, có sao lưu toàn flash |
   | RAM nội ít, PSRAM nhiều | Tối ưu RAM nội ở B0.0; ưu tiên cấp phát PSRAM; cổng bộ nhớ trong CI; không thêm `IRAM_ATTR` |
   | GPIO19/20 đã dành cho LCD | Không dùng USB native; nạp và debug qua cổng USB–UART |
   | Cảm biến 3 MP nhưng RAM và tốc độ MFN có hạn | Dùng 320×240; hiệu chuẩn `hmirror`/`vflip` theo bo |
   | Nạp nhầm sẽ ghi đè NVS hoặc bootloader | Chỉ nạp app vào `ota_0` bằng script có kiểm SHA-256 |
   | Khóa cửa cần GPIO an toàn | Chọn GPIO ngoài danh sách cấm; chế độ fail-secure; mức kích cấu hình được qua `KIT_DOOR_LOCK_GPIO` và `KIT_DOOR_LOCK_ACTIVE_HIGH` |
   | Micro INMP441 chưa dùng | Không khởi tạo, để dành RAM |

7. **Giới hạn phần cứng:**
   - Camera RGB đơn không chống được giả mạo bằng ảnh in hoặc màn hình.
   - Secure Boot và Flash Encryption đang tắt.
   - Chưa đo dòng tiêu thụ và thời gian chạy bằng pin.

**Quy trình xử lý ảnh.** Ảnh gốc 1536×2048 nằm ở `.local/media/pcb-photos/2026-11-13/` và không đưa vào Git.

1. **Cắt và nén:** cắt sát bo bằng `sips` hoặc Pillow, thu về khoảng 1200 px, xuất JPEG/WebP dưới 250 KB mỗi ảnh. Xóa toàn bộ metadata EXIF (vị trí, thiết bị). Lưu vào `docs/reports/tong-ket/hinh/`.
2. **Chỉnh nhẹ:** được xoay và chỉnh sáng khi cần. Không sửa hình dạng linh kiện.
3. **Chú thích bằng lớp SVG đè lên ảnh,** không vẽ thẳng vào ảnh. Lớp này gồm số thứ tự, đường dẫn và khung tô, kèm bảng chú giải bên dưới. Nhờ vậy chữ tiếng Việt sửa lại được, vẫn nét khi phóng to và khi in PDF.
4. **Dịch chữ tiếng Trung:** đặt nhãn tiếng Việt trong lớp SVG che lên chữ gốc, và ghi bảng đối chiếu Trung–Việt trong chú giải:

   | Tiếng Trung | Tiếng Việt |
   |---|---|
   | `引脚布局` | Bố trí chân |
   | `LCD显示屏` | Màn hình LCD |
   | `电源开关` | Công tắc nguồn |
   | `底部电池接口` | Cổng pin (mặt dưới) |
   | `底部喇叭接口` | Cổng loa (mặt dưới) |

5. **Sơ đồ chân:** dùng ảnh của nhà bán đã dịch. Vẽ thêm một sơ đồ SVG chỉ gồm các chân dự án dùng, tô màu theo nhóm.
6. **Ghi nguồn dưới mỗi ảnh,** ví dụ "Ảnh chụp bo thật ngày 13/11/2026" hoặc "Sơ đồ của nhà bán, đã dịch".

## 7. Rủi ro

| Rủi ro | Khả năng | Ảnh hưởng | Giảm thiểu |
|---|---|---|---|
| Bo thật lỗi ngay trước demo | Trung bình | Cao | Video dự phòng ghi thứ Năm; ảnh `ota_0` đã biết tốt để nạp lại |
| Wi-Fi/4G hoặc tunnel chập chờn tại nơi demo | Trung bình | Cao | Phát hotspot riêng; có kịch bản LAN |
| Rà soát tìm thấy P0 lớn | Thấp–TB | Cao | Dành nửa ngày T4 để sửa. Nếu không kịp: tắt tính năng, ghi vào báo cáo |
| Báo cáo dồn về cuối tuần | Cao | Trung bình | Mỗi ngày viết xong một file; số liệu lấy ngay khi đo |
| Nâng major dependency làm vỡ build | Trung bình | Trung bình | Không merge major trước demo |

## 8. Cần quyết định

1. **Có làm tự mở cửa khi nhận diện khớp trong tuần này không?** **Đã quyết định: làm ngay 13/12/2026** (khuyến nghị ban đầu là không làm). Kế hoạch này có 6 lát cắt, gồm migration 009 và nạp firmware, nên không vừa với 2 ngày trước khi đóng băng. Demo vẫn cho thấy nhận diện và điều khiển cửa thành hai luồng riêng. Đặc tả đã có sẽ đưa vào mục "tương lai" của báo cáo.
2. **Được phép nạp `ota_0` vào thứ Tư để nghiệm thu không?** Nếu được, chỉ dùng `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt`.
3. **Dữ liệu mặt dùng khi demo:** mặt của ai, đã được người đó đồng ý chưa, và xóa ngay sau demo.
4. **Báo cáo tổng kết có commit vào Git không?** Báo cáo tuần 07–12/12 hiện vẫn untracked.
5. **Ảnh bổ sung cho phần kit:** bạn có chụp được ảnh khóa cửa hoặc relay đã đấu và ảnh LCD đang chạy không? Có thể chụp trong buổi nghiệm thu thứ Tư. Khóa thật là loại gì (relay, solenoid, nguồn bao nhiêu V), hay vẫn chỉ thử bằng LED như Bậc A?
