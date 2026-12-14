# Kịch bản kiểm thử: thông báo từ chối mở cửa và mã hóa dữ liệu kit

Ngày lập: 14/12/2026. Đi kèm [kế hoạch](../plans/ke-hoach-bao-mat-kit-va-thong-bao-tu-choi.md). Trạng thái: **đã thử chuyển đổi Nấc 1 trên bo, còn thiếu thử mẫu thật**. Bản HTML: `.local/kich-ban-kiem-thu-bao-mat-va-tu-choi/index.html`.

Theo quy ước dự án: viết test host cho bảng tình huống, chạy thấy **fail** rồi mới code. Logic quyết định nằm ở `core/` (hàm thuần), `main/` chỉ nối dây.

**Mốc Face thường trước chuyển đổi.** Face thường đã chạy trên `ota_0`, heartbeat trực tiếp báo `healthy` và `access_notice=1` sau reset RTS. Giữ kho v1. Chưa thử nhận diện người thật, LCD, chuông hay mức 2.

## Nấc 1 trên bo ngày 14/12/2026

- Python đạt 25/25, host đạt MH-H01..09. Build và verify Face thường, secure và secure kèm digest đạt. eFuse ảo chặn lần ghi thứ hai.
- Đã duyệt KEY0, chuyển NVS và xóa 5 mẫu. Hai bản sao vùng bảo vệ khớp SHA-256, giữ ở `.local/n1-e36hs883/` quyền 0600. KEY0 đã khóa đọc, ghi và mục đích HMAC_UP. Nạp app-only MQTT `ota_0` 3.626.992 byte, SHA-256 `6b4edc3d071a55fe5634b5f3eda4590f8b31c01adbcedb1fb19ce4f74e867482`. Verify đạt và vùng bảo vệ trùng 100% trước khi chạy app.
- UART lần chuyển báo `NVS migration verified`, `NVS HMAC_UP KEY0 encrypted=1`, `face_store v2 HMAC_UP block=4 read_locked=1 nvs_encrypted=1`. 5/5 reset RTS tiếp theo mở lại kho, không lặp chuyển đổi. MQTT trực tiếp sau chuyển và sau chuỗi reset báo ota_0 valid, camera hoạt động, healthy, 0 mẫu, epoch 8, generation 0, trạng thái locked. MQTT dùng ID cấu hình riêng, không suy ra từ MAC.
- MH-B04 đạt. MH-B03 mới kiểm tra mở kho rỗng. Chưa thử đăng ký và nhận diện lại, đọc đối chứng canary, mất điện thật, OTA mới hoặc chốt vật lý. Không dump nội dung NVS.

## Kết quả trước chuyển đổi ngày 14/12/2026

- Host ASan/UBSan đạt, gồm 10.000 nonce riêng biệt và kiểm thử cắt nguồn mô phỏng. MariaDB tạm đạt 225/225, không bỏ qua ca nào. Chạy lại nhóm phản hồi quyền đạt 13/13. Chromium dùng API giả đạt 11/11 sau khi giới hạn “Cần đăng ký lại” cho epoch mới có kho rỗng. Đã giữ assertion “Chờ đối soát” cho kho khác epoch chưa xác nhận rỗng.
- TLS mô phỏng đạt 100/100, p50 22,56 ms và p95 44,83 ms trong lượt hồi quy đầy đủ. Giữ ngưỡng p95 dưới 1.500 ms. Không suy ra độ trễ EMQX thực từ phép đo này.
- Build web, Face thường và bản ký thử ESP-IDF v5.4.3 đạt. Bootloader ký thử 28.672/32.768 byte. App ký thử 3.739.648/4.128.768 byte. Công cụ trên máy xác minh được ảnh đã ký và từ chối ảnh không ký hoặc bị sửa. Đây chưa phải nghiệm thu OTA trên bo.
- Đã kiểm tra boot và heartbeat của Face thường. Chưa nghiệm thu A6, B3 và L6. Chưa ghi eFuse, xóa kho thật, bật mã hóa NVS hay thử USB–UART chế độ an toàn.

## Chạy tự động

- `bash scripts/test-access-notice.sh` chạy ShellCheck, đối chiếu 14 lý do, host có ASan/UBSan, build web, Chromium qua Playwright, MariaDB tạm gồm mô phỏng TLS, build Face thường và N2-01. Cần ShellCheck trên PATH. Log giữ dưới `.local/access-notice.*`. Lỗi, thiếu số ca tối thiểu hoặc test bị bỏ qua đều làm lệnh thất bại.
- `bash scripts/test-kit-mariadb.sh --access-notice` chạy riêng nhóm TB, MH và FS06. Mô phỏng dùng broker TLS thử và client trong `test/mqtt.test.ts`. Đồng hồ nghiệp vụ tiến 12 giây mỗi lượt để không vi phạm giới hạn gửi lệnh. Độ trễ đo bằng đồng hồ thực. Ngắt kết nối backend với broker 5 giây rồi phát lại cùng ID.
- `bash scripts/test-secure-boot-size.sh` build thử bằng khóa RSA tạm, kiểm kích thước, chữ ký, bản không ký và bản bị lật bit. Không dùng khóa hay ảnh này trên thiết bị. Tệp ký riêng bị xóa khi thoát. Các lệnh nạp do ESP-IDF tự in ở cuối build không thuộc quy trình dự án.

### Phạm vi bằng chứng

MH-H07 mô phỏng cắt từng byte ghi header, payload và footer khi thêm mẫu thứ hai. Các lỗi metadata có ca riêng trong hồi quy v1. Chưa thử cắt điện vật lý. MH-H08 có thêm 4 byte căn chỉnh ngoài 28 byte GCM, vẫn đủ 32 mẫu. MH-S01 kiểm tra API trả hai epoch khác nhau và từ chối sự kiện cũ, chưa quan sát nhãn trên trình duyệt với kit thật.

MH-B01 cần dùng mã người dùng thử làm dấu đối chứng. Trường `display_name` nằm trong NVS, không nằm trong bản ghi `face_store`. Không đọc NVS. Nếu không chứng minh được dấu đối chứng có ở v1 thì không được kết luận B02 đạt. Chưa chạy B01–B05.

## Mức bằng chứng

| Mức | Chạy ở đâu | Lệnh | Cần cho phép |
|---|---|---|---|
| L1 Host C++ | Mac/CI, ASan + UBSan | `bash tests/host/run.sh` | Không |
| L2 Server | MariaDB tạm | `bash scripts/test-kit-mariadb.sh` (chạy `npm test`) | Không |
| L3 Build | ESP-IDF v5.4.3 | build `kit_console` qua registry, `npm run build --prefix tools/kit-console` | Không |
| L4 Mô phỏng đầu-cuối | broker TLS giả lập + MariaDB tạm | `bash scripts/test-kit-mariadb.sh --access-notice` | Không |
| L5 Bo thật | `kit-01`, EMQX | nạp bằng `scripts/flash-kit-app-only.sh … --confirm-app-only --require-mqtt`, log UART dưới `.local/` (`umask 077`) | **Có**, mỗi lần nạp |
| L6 eFuse / bootloader | bo dự phòng | script riêng sẽ viết, có `--dry-run` | **Có**, từng thao tác, kèm ngoại lệ trong `AGENTS.md` |

L1–L4 không chứng minh phần cứng chạy đúng. Báo cáo kết quả phải ghi rõ ca nào đạt ở mức nào.

## Phần A — Thông báo quyền trên LCD

### A1. Parser `event_ack` mở rộng (L1, `test/mqtt_face_test.cpp`)

Nguyên tắc: **phần `access` sai không được làm kẹt outbox**. Ack có `status: accepted` hợp lệ vẫn xóa sự kiện khỏi outbox; phần `access` lỗi chỉ làm kit hiện `kAlert`.

| ID | Đầu vào (ack) | Kỳ vọng |
|---|---|---|
| TB-H01 | Không có `access` (server cũ) | Ack hợp lệ, `access = none` |
| TB-H02 | `"access":"granted"` | `granted` |
| TB-H03 | `"access":"denied","deny_reason":"PERMISSION_DENIED"` | `denied`, lý do nhóm quyền |
| TB-H04 | `access: denied` thiếu `deny_reason` | Ack hợp lệ, lý do = lạ |
| TB-H05 | `"access":"maybe"` | Ack hợp lệ, lý do = lạ |
| TB-H06 | `granted` kèm `deny_reason` khác null | Ack hợp lệ, lý do = lạ |
| TB-H07 | `deny_reason` dài 65 ký tự, hoặc có ký tự điều khiển | Lý do = lạ; không đọc tràn (ASan) |
| TB-H08 | Khóa `access` xuất hiện 2 lần | Ack bị từ chối như quy tắc trùng khóa hiện nay |
| TB-H09 | Tổng ack > 512 B | Bị từ chối như hiện nay |
| TB-H10 | `device_id` khác thiết bị | Bị từ chối như hiện nay |

### A2. Ánh xạ lý do → màn hình (L1, hàm thuần trong `core/`)

| ID | `deny_reason` | Icon | Chữ | Chuông |
|---|---|---|---|---|
| TB-H11 | không có (`granted`) | `kSuccess` | `Xin chào <tên>\nMời vào` | success |
| TB-H12 | `PERMISSION_DENIED`, `PERMISSION_EXPIRED`, `USER_DISABLED` (3 ca) | `kDenied` | `Không có quyền mở cửa này` | fail |
| TB-H13 | `AUTO_UNLOCK_DISABLED` | `kSuccess` | `Xin chào <tên>` | như cũ |
| TB-H14 | 10 lý do hệ thống: `CLOCK_UNSYNCED`, `EVENT_STALE`, `DEVICE_OFFLINE`, `BOOT_MISMATCH`, `DOOR_DISABLED`, `OTA_BUSY`, `OTA_PENDING_VERIFY`, `FACE_STORE_UNTRUSTED`, `DOOR_BUSY`, `DOOR_RATE_LIMITED` | `kAlert` | `Chưa mở được cửa` | fail |
| TB-H15 | chuỗi lạ `FOO`, chuỗi rỗng | `kAlert` | `Chưa mở được cửa` | fail |
| TB-H16 | Tên người dùng dài 64 ký tự có dấu | Chữ bị cắt an toàn trong `Notice::text[128]`, không cắt giữa ký tự UTF-8 | — |

Kiểm tra thêm: danh sách 14 `DenyReason` trong `tools/kit-console/src/auto-unlock.ts` khớp với bảng ánh xạ (test L2 so chuỗi hai phía để phát hiện lý do mới bị quên).

### A3. Trạng thái chờ quyền (L1, hàm thuần trong `core/face_runtime_state.hpp`)

Thời điểm tính bằng ms đơn điệu từ lúc gửi `face.recognized`.

| ID | Tình huống | Kỳ vọng |
|---|---|---|
| TB-H20 | Khớp mặt | `kChecking`, `Đang kiểm tra quyền...`, **không** chuông, không tích xanh |
| TB-H21 | Ack đúng `event_id` ở 400 ms | Hiện kết quả theo A2 |
| TB-H22 | Ack của `event_id` khác | Bỏ qua, vẫn `kChecking` |
| TB-H23 | 2.999 ms chưa có ack | Vẫn `kChecking` |
| TB-H24 | 3.000 ms chưa có ack | `kAlert`, `Không liên lạc được máy chủ`, chuông fail |
| TB-H25 | Ack đến ở 3.001 ms | Bỏ qua (không đổi từ "mất kết nối" sang kết quả khác) |
| TB-H26 | Người thứ hai khớp khi đang chờ người thứ nhất | Chờ chuyển sang sự kiện mới; ack cũ bị bỏ qua |
| TB-H27 | `door.unlock` đến trước ack | Hiện `kSuccess` ngay; ack `granted` đến sau không phát chuông lần 2 |
| TB-H28 | Ack lặp lại (QoS 1 giao lại) | Chuông chỉ phát 1 lần |
| TB-H29 | Đang đăng ký mặt hoặc OTA khi ack đến | Không chiếm màn hình đăng ký/OTA |
| TB-H30 | Kết quả hiện được 2.500 ms | Về màn hình chờ |
| TB-H31 | `face.unknown`, `face.ambiguous` | Không vào trạng thái chờ; hiện `Người lạ`/`Không rõ danh tính` như cũ |
| TB-H32 | Đồng hồ đơn điệu gần tràn `uint64_t` | Không hết hạn sai (so sánh bằng hiệu) |

Chuông: cập nhật `face_watch_chime` và test `kChecking → kNone`, `kDenied`/`kAlert → kFail`.

### A4. Server (L2, `tools/kit-console/test/`)

| ID | Tình huống | Kỳ vọng |
|---|---|---|
| TB-S01 | Heartbeat không khai báo năng lực | Ack **giống hệt byte** bản hiện tại, không có `access` |
| TB-S02 | Có năng lực, người có quyền | `door.unlock` publish trước, rồi ack `granted` |
| TB-S03 | Không có bản ghi quyền | Ack `denied` + `PERMISSION_DENIED`, không tạo `door_commands` |
| TB-S04 | `valid_until` = đúng `now` (biên mở) | `PERMISSION_EXPIRED` |
| TB-S05 | `valid_from` sau `now` 1 ms | Bị từ chối (lý do theo `permissionDeny`) |
| TB-S06 | Người dùng bị tắt | `USER_DISABLED` |
| TB-S07 | Tự mở cửa đang tắt | `AUTO_UNLOCK_DISABLED` |
| TB-S08 | Đang có lệnh cửa / quá tần suất | `DOOR_BUSY` / `DOOR_RATE_LIMITED` |
| TB-S09 | Kit gửi lại sự kiện (duplicate) | Ack lặp lại **đúng** kết quả trong `access_events`, không tạo lệnh thứ hai |
| TB-S10 | Quyết định `granted` nhưng kiểm tra lại trước publish bị thu hồi quyền | Ack phản ánh kết quả cuối (`denied` + lý do), không phải `granted` |
| TB-S11 | Transaction MariaDB lỗi | Không gửi ack (như hiện nay); kit sẽ hiện mất kết nối sau 3 s |
| TB-S12 | `face.unknown`/`face.ambiguous` | Ack không có `access` |
| TB-S13 | Mọi ack `denied` | Nội dung khớp hàng `access_events` cùng `face_event_id` |
| TB-S14 | Cửa tắt ngõ ra, web đang mô phỏng mở cửa | Kit hiện `Chưa mở được cửa` (`DOOR_DISABLED`) trong khi web hiện mô phỏng mở |

TB-S10 và TB-S14 là hai lỗ hổng thiết kế tìm được khi lập kịch bản: hiện ack gửi sau `dispatchFaceCommand`, nên phải lấy kết quả sau bước kiểm tra lại, không phải từ quyết định ban đầu.

### A5. Mô phỏng đầu-cuối (L4)

| ID | Tình huống | Kỳ vọng |
|---|---|---|
| TB-E01 | Simulator có năng lực, 100 sự kiện `face.recognized` trộn có quyền/không quyền | 100/100 ack đúng `access`; đo p50/p95 từ gửi sự kiện đến nhận ack |
| TB-E02 | Simulator kiểu firmware cũ (không năng lực) | Outbox drain hết, không ack nào có `access` |
| TB-E03 | Ngắt broker 5 s giữa chừng rồi nối lại | Không ack nào gán nhầm `event_id`; không lệnh cửa trùng |

TB-E01 cũng là phép đo để xác nhận ngưỡng chờ 3 s (hiện là giả định).

### A6. Trên bo thật (L5, khi được phép nạp)

Chuẩn bị: hai người dùng thử (tên thật trong dự án, không ghi vào báo cáo công khai), một có quyền, một không; bật tự mở cửa; LED trên GPIO14 thay cho khóa thật. Log UART thêm dòng `access ev=<id> result=<...> ms=<...>` (không in `user_id`).

| ID | Thao tác | Kỳ vọng quan sát |
|---|---|---|
| TB-B01 | Người có quyền đứng trước kit | Vàng `kChecking` → xanh `Mời vào`, LED sáng, `door_triggers` +1, chuông success |
| TB-B02 | Người không có quyền | `kChecking` → ổ khóa đỏ, rung, `Không có quyền mở cửa này`, LED không sáng, chuông fail |
| TB-B03 | Đặt quyền hết hạn trên web rồi thử | Như B02 |
| TB-B04 | Tắt người dùng trên web rồi thử | Như B02 |
| TB-B05 | Tắt tự mở cửa | `Xin chào <tên>`, không mở |
| TB-B06 | Chặn đường ra Internet của router (giữ Wi-Fi) | Sau ~3 s: `!` đỏ, `Không liên lạc được máy chủ`, LED không sáng |
| TB-B07 | Đang OTA | Màn hình OTA không bị chèn |
| TB-B08 | Hai người lần lượt cách nhau 1 s | Mỗi người thấy đúng kết quả của mình |
| TB-B09 | Chụp ảnh LCD 5 trạng thái | So với mockup; chữ dài nhất `Không liên lạc được máy chủ` không tràn 240 px |
| TB-B10 | 50 lượt liên tục | Không kẹt `kChecking`; `memory_monitor` không giảm dần; stack `kit_face` còn dư |

Tiêu chí đạt Phần A: L1 + L2 đạt 100%, TB-E01 p95 < 1.500 ms (một nửa ngưỡng chờ), B01–B06 đạt trên bo.

## Phần B — Mã hóa (Nấc 1: `face_store` v2 AES-256-GCM)

Theo lựa chọn đã chốt: kho mặt v1 bị **xóa trắng** khi lên v2; **chưa** chuyển NVS sang mã hóa trong bước này.

### B1. Host (L1, `test/face_store_test.cpp` + test mới cho `core/face_cipher`)

| ID | Tình huống | Kỳ vọng |
|---|---|---|
| MH-H01 | Mã hóa rồi giải mã một bản ghi | Trùng byte |
| MH-H02 | Lật 1 bit ở từng vị trí bản mã | Từ chối, không trả bản rõ một phần |
| MH-H03 | Lật bit ở tag, nonce, header (AAD) | Từ chối |
| MH-H04 | Ghi 10.000 lần (gồm ghi đè cùng bản ghi) | Không lặp nonce |
| MH-H05 | Khóa sai | Toàn kho không tin cậy → đường `FACE_STORE_UNTRUSTED` hiện có |
| MH-H06 | Firmware v2 gặp kho v1 | Xóa trắng, ghi kho v2 rỗng, tăng `store_epoch`; không đọc nội dung v1 |
| MH-H07 | Mất điện giả lập ở mọi offset khi ghi (backend giả cắt ghi) | Sau khởi động lại còn đúng bản A hoặc B hợp lệ |
| MH-H08 | Đầy kho với kích thước bản ghi +28 B | Số mẫu tối đa vẫn vừa 256 KiB; ghi số mới vào tài liệu |
| MH-H09 | Kho rỗng v2 | So khớp trả `kUnknown`, không lỗi |

Host dùng OpenSSL như `face_mac` hiện tại; trên chip dùng mbedTLS. Thêm một vector chuẩn (NIST GCM) chạy ở cả hai để chắc hai bản triển khai trùng nhau.

### B2. Server (L2)

| ID | Tình huống | Kỳ vọng |
|---|---|---|
| MH-S01 | Kit báo `store_epoch` mới, kho rỗng sau xóa trắng | Web hiện mẫu cũ là cần đăng ký lại; không tự mở cửa bằng `generation` cũ |

### B3. Trên bo (L5/L6, cần duyệt ghi eFuse)

Không đọc/in nội dung NVS. Ngoại lệ KEY0 trong AGENTS.md chỉ cho phép script cấp khóa đã duyệt. Kiểm tra lại trạng thái qua log firmware.

| ID | Thao tác | Kỳ vọng |
|---|---|---|
| MH-B01 | Trước khi bật: đăng ký người dùng thử nhãn `CANARY-<ngẫu nhiên>`, đọc riêng vùng `face_store` `0xFC0000` ra `.local/` | `grep -c` chuỗi canary > 0 (mốc đối chứng); chỉ in số đếm |
| MH-B02 | Sau khi bật, đăng ký lại cùng nhãn, đọc lại vùng đó | `grep -c` = 0; entropy vùng dữ liệu ≈ 8 bit/byte |
| MH-B03 | Khởi động lại 5 lần | Nhận diện được ngay, khóa dẫn xuất ổn định |
| MH-B04 | Log khởi động | Khối khóa đúng purpose `HMAC_UP`, đọc bị khóa; không in khóa |
| MH-B05 | Xóa file dump trong `.local/` sau khi đếm | Không còn dump trên máy |

## Phần C — Nấc 2 (bo dự phòng, sau khi duyệt)

| ID | Mức | Thao tác | Kỳ vọng |
|---|---|---|---|
| N2-01 | L3 (làm được ngay) | Build bootloader có Secure Boot V2 + Flash Encryption | `bootloader.bin` ≤ `0x8000` (hiện `21.024 B`) |
| N2-02 | L6 | OTA ảnh đã ký | Nhận, khởi động, `ota_0`/`ota_1` đổi đúng |
| N2-03 | L6 | OTA ảnh sai chữ ký / không ký | Từ chối, giữ bản cũ |
| N2-04 | L6 | Nạp qua USB–UART ảnh đã ký và mã hóa trước bằng khóa flash của bo | Khởi động được, đúng phiên bản |
| N2-05 | L6 | Nạp ảnh bản rõ qua UART | Bo không chạy ảnh đó |
| N2-06 | L6 | Đọc flash qua Secure Download Mode | Bị chặn hoặc chỉ ra bản mã |
| N2-07 | L6 | JTAG | Không kết nối được |
| N2-08 | Diễn tập | Mất khóa flash: chỉ còn OTA đã ký | Quy trình ghi trong tài liệu, chạy thử được |

Điều kiện trước Phần C: bản sao lưu 16 MiB đã xác minh SHA-256 ngoài Git, nguồn ổn định, ngoại lệ đã ghi vào `AGENTS.md` + skill trong cùng PR với script.

## Hồi quy bắt buộc mỗi lần

- `bash tests/host/run.sh` (toàn bộ, ASan/UBSan).
- `bash scripts/test-kit-mariadb.sh` (mốc gần nhất 213/213).
- `npm run build --prefix tools/kit-console`.
- `shellcheck` cho script mới trong `scripts/`.
- Build firmware `kit_console` qua `python3 scripts/firmware.py path kit_console`.

## Thứ tự chạy

1. A1–A3 viết test, chạy thấy fail → code `core/` → đạt.
2. A4 (fail trước) → code server → đạt. Giữ TB-S14 ở trạng thái lỗi hệ thống.
3. A5 đo độ trễ; chỉnh ngưỡng 3 s nếu cần.
4. A6 trên bo khi được phép nạp.
5. B1–B2 → B3 khi được duyệt eFuse. N2-01 chạy được bất kỳ lúc nào.
6. Phần C cuối cùng, trên bo dự phòng.

## Quy ước áp dụng khi kiểm thử

1. TB-S14 dùng `DOOR_DISABLED` khi tự mở đang bật nhưng ngõ ra bị tắt, kể cả lúc web mô phỏng mở.
2. TB-H25 bỏ qua kết quả hiển thị từ mốc 3 giây, giữ xác nhận giao sự kiện.
