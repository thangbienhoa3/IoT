# Kế hoạch: mã hóa dữ liệu kit và thông báo từ chối mở cửa trên LCD

Ngày lập: 14/12/2026. Trạng thái: **đã chuyển bo sang Nấc 1**. Bản HTML để đọc: `.local/tai-lieu/ke-hoach-bao-mat-va-tu-choi/index.html` (không commit).

**Trước khi chuyển Nấc 1 hôm 14/12.** Face thường đã chạy trên `ota_0`, heartbeat trực tiếp báo `healthy` và `access_notice=1` sau reset RTS. Giữ kho v1. Chưa thử nhận diện người thật, LCD, chuông hay mức 2.

## Triển khai Nấc 1 ngày 14/12/2026

Dùng profile `secure` của `kit_console` trên bo đã chuyển đổi. Giữ bảng phân vùng, bootloader, Secure Boot và Flash Encryption như cũ. NVS dùng AES-XTS của ESP-IDF 5.4.3. Kho v2 mã hóa từng mẫu bằng AES-256-GCM với khóa dẫn xuất theo miền riêng. Khóa HMAC cũ xác thực metadata và outbox được giữ trong NVS mã hóa để mở được dữ liệu v1 khi chuyển đổi. Nấc 1 không mã hóa toàn bộ flash, không ngăn chạy firmware lạ và không bảo vệ các bản sao lưu cũ trên máy.

Quy trình một lần cho bo đã dùng Face v1, chỉ khi có phê duyệt riêng như trong AGENTS.md và nguồn ổn định.

1. Dùng Python của ESP-IDF. Chạy `python scripts/provision-kit-hmac.py` để thử eFuse ảo. Với đúng cổng và MAC đã đối chiếu, thêm `--port "$KIT_SERIAL_PORT" --mac "$KIT_MAC" --dry-run`. Kiểm tra hai backup 0600, SHA-256, layout, ota_0 valid và KEY0 trống. Bảo vệ thư mục backup như thông tin đăng nhập.
2. Chỉ khi chuyển lần đầu, đặt biến môi trường `KIT_NVS_MIGRATION_SHA256` bằng digest do dry-run trả về cho lệnh `python3 scripts/firmware.py build kit_console --profile secure`. Không lưu digest vào Git. Chạy lại script cấp khóa với cùng cổng và MAC, thay `--dry-run` bằng `--confirm-key0` khi được duyệt. Script đối chiếu bản build, sao lưu lại và ghi khóa ngẫu nhiên 32 byte một lần, giới hạn tệp tạm trong .local và xóa khi đóng. Không chạy lại nếu đã cấp khóa.
3. Nạp theo AGENTS.md bằng script app-only có MQTT. Firmware chỉ đọc khóa phần cứng đã khóa đọc/ghi và mục đích. Firmware đối chiếu digest, kiểm tra CRC và thử giải mã ngược các entry trong RAM trước khi ghi, kiểm tra lại từng sector NVS. Không xóa phân vùng khi lỗi. Nếu mất nguồn giữa các lần ghi có thể cần phục hồi riêng từ backup. Giữ lại cấu hình, chuyển kho mặt bằng wipe v1 khi metadata hợp lệ và yêu cầu đăng ký lại.
4. Kiểm tra UART và heartbeat sau reset. Các lần build tiếp theo bỏ biến digest, chỉ dùng profile secure. Không OTA bản cũ vì có nguy cơ mất cấu hình. Firmware không tự ghi eFuse. Các lệnh nạp không tự xác minh chữ ký ở Nấc 1.

## Mốc trước khi triển khai Nấc 1 ngày 14/12/2026

- Đã triển khai N1–N6. Xem [giao thức](../reference/kit-console-mqtt-protocol.md) và [kiểm thử](../tests/kich-ban-kiem-thu-bao-mat-va-tu-choi.md). Cập nhật backend trước kit.
- Bản Face thông thường giữ kho v1. Bản thử `CONFIG_KIT_FACE_STORE_V2=y` kiểm tra vector AES-256-GCM và yêu cầu HMAC_UP đã khóa đọc/ghi. Thiếu khóa thì từ chối dùng kho. Tính năng này không ghi eFuse.
- Khi có metadata v1 xác thực và kho ở trạng thái tốt, bản v2 xóa hai ô dữ liệu bằng thủ tục wipe, tăng epoch và yêu cầu đăng ký lại. Không đọc mẫu v1. Lỗi xác thực v2 không tự xóa kho. Mỗi bản ghi gồm 2.128 byte bản mã, nonce 12 byte, tag 16 byte và 4 byte đệm để căn 16. Dùng 144 byte đầu header làm AAD. Một ô 122.880 byte chứa 32 mẫu theo giới hạn ứng dụng, tổng cộng 69.392 byte kể cả header và footer. Bộ đệm mã hóa tối đa 69.120 byte, cần đo RAM và stack thực tế.
- Theo phạm vi B1–B2, chỉ khóa AES lấy từ HMAC phần cứng. HMAC của metadata và outbox vẫn dùng khóa cũ. NVS, gồm thông tin kết nối và nhãn hiển thị, chưa chuyển sang mã hóa. Chưa áp dụng S4–S6 trên bo.
- N2-01 dùng khóa RSA thử tạm, Secure Boot V2, Flash Encryption Release AES-256 và Secure UART Download Mode. Với log INFO, bootloader chưa ký 40.960 byte, vượt 32 KiB. Khi tắt log bootloader, bản chưa ký 24.576 byte, bản ký 28.672 byte. Giữ nguyên bảng phân vùng. Không dùng ảnh của bài thử để nạp hoặc OTA.
- Nếu mất khóa flash nhưng còn khóa ký, tiếp tục OTA qua ứng dụng đang chạy. Kiểm tra chữ ký và phiên bản trước, sau đó đối chiếu ô OTA, tự kiểm và xác nhận boot. Nếu ứng dụng không chạy, dừng và dùng bo dự phòng. Không thử nạp bản rõ qua cáp. Chưa diễn tập trên bo.

## Thiết kế ban đầu và các bước còn lại

1. **Mã hóa: làm được, nhưng phần có giá trị thật đều phải ghi eFuse (không đảo ngược).** ESP32-S3 rev v0.2 của kit có đủ phần cứng: AES-256, HMAC, XTS-AES flash encryption, Secure Boot V2 (RSA). Mã hóa embedding bằng khóa nằm ngay trong flash thường (NVS chưa mã hóa) chỉ là hình thức: ai đọc được flash cũng đọc được khóa. Đề xuất theo 2 nấc:
   - **Nấc 1 (bảo vệ dữ liệu):** đốt 1 khối khóa eFuse mục đích `HMAC_UP`, bật NVS encryption kiểu HMAC, và mã hóa từng bản ghi embedding bằng AES-256-GCM với khóa dẫn xuất từ HMAC phần cứng. Bo vẫn nạp lại firmware bình thường, không đổi bảng phân vùng, không ghi bootloader.
   - **Nấc 2 (để sau buổi bảo vệ, nên thử trên bo dự phòng):** Secure Boot V2 + Flash Encryption chế độ Release + tắt JTAG. Đây mới là "mã hóa firmware". Phải ghi lại bootloader `0x0` và bảng phân vùng `0x8000`, giữ đường nạp USB–UART cho ảnh đã ký và mã hóa trước.
2. **Thông báo "không có quyền" trên LCD: làm được, phạm vi vừa phải, không cần eFuse.** Hiện kit hiện `Xin chào <tên>` + dấu tích xanh **trước** khi server xét quyền; server từ chối thì chỉ ghi `access_events`, không báo gì xuống kit. Cách gọn nhất: server gắn kết quả quyền vào bản tin `event-ack` (gửi sau khi quyết định đã COMMIT), kit hiện icon "cấm" màu đỏ và chữ "Không có quyền mở cửa này".

## Phần 1 — Mã hóa NVS, embedding và firmware

### Hiện trạng (đã đọc trong repo)

| Thành phần | Nơi lưu | Bảo vệ hiện có | Rủi ro khi bị đọc flash qua UART/tháo chip |
|---|---|---|---|
| Embedding + nhãn (`FaceStore`) | phân vùng `face_store` `0xFC0000`, 256 KiB, subtype `0x40` | HMAC-SHA256 toàn vẹn (`core/face_mac.*`), **không mã hóa** | Lộ vector sinh trắc học |
| Khóa HMAC `hmac_k1` | NVS namespace `face_sec` (`main/face_sec_nvs.cpp`) | Không | Lộ khóa → giả được kho mặt hợp lệ |
| Wi-Fi, MQTT credential, token | NVS `0x9000` | Không (NVS thường) | Kẻ tấn công giả danh kit trên EMQX |
| Firmware `ota_0`/`ota_1` | `0x20000`, `0x410000` | Kiểm tra ảnh OTA phía app (`core/ota_image.hpp`) | Đọc được mã; nạp được firmware lạ qua UART |
| eFuse | — | Secure Boot và Flash Encryption **đang tắt** (docs/benchmarks/esp-face-smoke.md) | — |

Thông số liên quan: bootloader hiện `21.024 B` trong vùng `0x0000–0x7FFF` (32 KiB) nên còn chỗ cho Secure Boot/Flash Encryption, cần đo lại sau khi bật. ESP-IDF `v5.4.3`.

### Mô hình mối đe dọa (cần chốt)

| Tấn công | Nấc 0 (hiện tại) | Nấc 1 | Nấc 2 |
|---|---|---|---|
| Cắm USB, `esptool read_flash` lấy embedding/credential | Lộ | **Chặn** (dữ liệu là bản mã, khóa trong eFuse không đọc được) | Chặn |
| Tháo chip flash đọc trực tiếp | Lộ | **Chặn** | Chặn |
| Đọc firmware để dò ngược | Lộ | Lộ (firmware chưa bí mật, nhưng không còn chứa khóa) | **Chặn** |
| Nạp firmware độc qua UART rồi gọi HMAC phần cứng để giải mã | Được | **Vẫn được** | **Chặn** (Secure Boot) |
| JTAG đọc RAM lúc chạy | Được | Được | **Chặn** (tắt JTAG) |
| Nghe lén mạng | Đã có MQTT/TLS | Như cũ | Như cũ |
| Giả mặt (ảnh/video) | Không chống | Không chống | Không chống |
| Nối tắt chân GPIO14 relay | Không chống | Không chống | Không chống — cần bố trí cơ khí |

Mã hóa không thay cho chống giả mạo khuôn mặt và không bảo vệ relay ngoài cửa.

### Nấc 1 — NVS HMAC + embedding AES-256-GCM

Ý tưởng: không lưu khóa trong flash. Khóa gốc nằm trong eFuse, phần cứng HMAC chỉ trả kết quả HMAC, không trả khóa.

- `sdkconfig`: `CONFIG_NVS_ENCRYPTION=y`, `CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC=y`, `CONFIG_NVS_SEC_HMAC_EFUSE_KEY_ID=<khối trống>`. Kiểu HMAC **không cần** phân vùng `nvs_keys` → không đổi `partitions.csv`, không ghi `0x8000`.
- Khóa embedding: `esp_hmac_calculate(HMAC_KEY_x, "kit-face-store-v2", …)` → 32 B khóa AES; dẫn xuất thêm khóa MAC với nhãn khác. Bỏ `hmac_k1` khỏi NVS.
- Bản ghi `face_store` định dạng v2: `nonce 12 B | ciphertext | tag 16 B` (AES-256-GCM qua mbedTLS, có tăng tốc phần cứng). Metadata vẫn có HMAC như hiện tại. Mở rộng mỗi bản ghi thêm 28 B.
- Giải mã một lần khi nạp kho vào PSRAM, không giải mã mỗi khung hình; xóa bộ đệm bằng `mbedtls_platform_zeroize` khi đóng.

Thay đổi chính sách: ghi eFuse đang bị cấm (`espefuse.py`). Theo `AGENTS.md`, mọi ngoại lệ mới phải cập nhật `AGENTS.md` và skill `esp32-s3-camera-ai` **trong cùng PR** với script thực thi. Đề xuất script `scripts/burn-hmac-key-nvs.sh`: kiểm tra khối khóa trống, sinh khóa ngẫu nhiên trong `.local/` (`umask 077`), `espefuse burn_key BLOCK_KEYx … HMAC_UP` (tự bật read-protect), xác nhận purpose, xóa file khóa. Không dùng chế độ firmware tự sinh khóa lúc boot để mọi lần ghi eFuse đều có người duyệt.

Di chuyển dữ liệu (điểm khó nhất):
- NVS hiện là bản rõ. `nvs_flash_secure_init` không đọc được NVS cũ → mất Wi-Fi/MQTT credential. Phương án: firmware chuyển tiếp đọc khóa cần giữ từ NVS rõ vào RAM, xóa phân vùng NVS bằng API, khởi tạo lại có mã hóa, ghi lại. Mất điện giữa chừng thì quay về portal cấu hình (chấp nhận được, có sẵn). Cần duyệt riêng vì chạm vùng `0x9000` trong runtime.
- Khi chuyển sang face_store v2, xóa trắng kho mặt và đăng ký lại. Không chuyển mẫu cũ, không xóa NVS trong bước này. Xóa một lần khi chuyển phiên bản có xác nhận. Không tự xóa khi đọc lỗi.

### Nấc 2 — Secure Boot V2 + Flash Encryption (Release)

- Bật `CONFIG_SECURE_BOOT_V2_ENABLED`, `CONFIG_SECURE_FLASH_ENC_ENABLED`, `CONFIG_SECURE_FLASH_ENCRYPTION_MODE_RELEASE`, XTS-AES-256 (tốn 2 khối khóa). Secure Boot tốn thêm 1 khối digest. Tổng với Nấc 1: 4/6 khối khóa.
- Đánh dấu `encrypted` cho `face_store` trong `partitions.csv` (khi đó có thể bỏ lớp AES-GCM tầng app, giữ HMAC); `assets` (SPIFFS) phải để rõ vì SPIFFS không hỗ trợ flash encryption. NVS **không** được flash encryption bảo vệ, nên vẫn cần Nấc 1.
- Bắt buộc ghi bootloader `0x0` và bảng phân vùng `0x8000`, lần boot đầu bootloader tự mã hóa tại chỗ: mất điện lúc này có thể phải khôi phục. Hiện **bị cấm tuyệt đối** trong `AGENTS.md`.
- Ưu tiên OTA đã ký. Cần kiểm tra khối chữ ký và dung lượng ảnh trong `core/ota_image.hpp` và `tools/kit-console/src/ota.ts`.
- Giữ Secure UART Download Mode. Máy tính ký firmware rồi mã hóa theo đúng địa chỉ phân vùng bằng khóa flash riêng của bo trước khi nạp qua USB–UART. Phải tạo và lưu khóa flash an toàn ngoài bo từ đầu, tách khỏi khóa ký và ngoài Git. Nếu mất khóa flash, vẫn có thể OTA đã ký khi ứng dụng hoạt động. Nếu mất mọi khóa ký được bo tin cậy, không thể ký bản mới.
- `flash-kit-app-only.sh` cần đọc lại flash để sao lưu và xác minh. Secure UART chỉ cho phép một số lệnh, không hỗ trợ đọc lại. Phải duyệt quy trình bảo vệ và xác minh mới trước khi thử, giữ nguyên script hiện tại.
- Thử trên bo dự phòng trước. Xác minh cổng USB–UART vì LCD dùng GPIO19/20. Khi tắt Wi-Fi, thử nạp bản mới qua cáp, kiểm tra phiên bản sau khởi động và xác nhận bo từ chối bản sai chữ ký.
- Nguồn ESP-IDF 5.4.3 gồm [Flash Encryption](https://docs.espressif.com/projects/esp-idf/en/v5.4.3/esp32s3/security/flash-encryption.html) và [UART Download Mode](https://docs.espressif.com/projects/esp-idf/en/v5.4.3/esp32s3/security/security.html#uart-download-mode).

### Task Nấc 1 (ước lượng, chưa đo)

| # | Việc | File chính | Kiểm thử | Ước lượng |
|---|---|---|---|---|
| S1 | Chốt mô hình đe dọa, chọn khối eFuse, cập nhật `AGENTS.md` + skill | `AGENTS.md`, `.agents/skills/esp32-s3-camera-ai/SKILL.md` | review | 0,5 ngày |
| S2 | Lớp mã hóa bản ghi AES-256-GCM (hàm thuần, host dùng OpenSSL như `face_mac`) | `core/face_cipher.{hpp,cpp}` (mới), `core/face_store.cpp` | test host: mã/giải, sai tag, sai nonce, đọc v1 bị từ chối khi đã sang v2 | 1 ngày |
| S3 | Nguồn khóa từ HMAC phần cứng, bỏ `hmac_k1` | `main/face_sec_nvs.cpp` | build + UART trên bo | 0,5 ngày |
| S4 | Bật NVS HMAC trong `sdkconfig.defaults`, luồng chuyển NVS rõ → mã hóa | `sdkconfig.defaults`, `main/app.cpp` | build; bo: mất điện giữa chuyển đổi về portal | 1 ngày |
| S5 | Script đốt khóa có bảo vệ | `scripts/burn-hmac-key-nvs.sh` | shellcheck, chạy khô `--dry-run` | 0,5 ngày |
| S6 | Nghiệm thu trên bo (khi được phép): `read_flash` vùng NVS và `face_store` không còn chuỗi rõ | `docs/tests/…` | đo trên bo | 0,5 ngày |

## Phần 2 — Thông báo "không có quyền mở cửa" trên LCD

### Luồng trước khi triển khai

1. `main/face_worker.cpp` (`watch`): khớp mẫu → gửi `face.recognized` vào outbox, phát chuông, hiện `Icon::kSuccess` + `Xin chào <tên>` **ngay lập tức**.
2. Server `mqtt-backend.ts` → `face.recordEvent` → `DoorService.decideFaceRecognizedInTx` → `autoUnlockDeny()` trả `DenyReason` → ghi `access_events(result='denied', deny_reason)` trong cùng transaction.
3. Được phép: publish `door.unlock`. Bị từ chối: **không gửi gì** ngoài `event-ack` (`status: accepted`).

→ Người không có quyền vẫn thấy dấu tích xanh: sai thông tin.

### Thiết kế đề xuất: gắn kết quả quyền vào `event-ack`

`event-ack` được gửi **sau** khi quyết định đã COMMIT, đúng thời điểm cần. Thêm trường tùy chọn:

```json
{"v":1,"device_id":"kit-01","event_id":"…","status":"accepted","timestamp":"…",
 "access":"denied","deny_reason":"PERMISSION_DENIED"}
```

Tương thích ngược: parser `event_ack()` của firmware hiện **từ chối khóa lạ** → firmware cũ sẽ không xóa sự kiện khỏi outbox. Vì vậy server chỉ thêm `access` khi heartbeat của kit khai báo năng lực mới (ví dụ `face.access_notice: 1`, giống cách đang làm với `door.proto_v`). Ack trùng (`duplicate`) gửi lại cùng kết quả đã ghi trong `access_events`.

Phương án bị loại:
- Dùng `display.set` có sẵn: không có icon, chỉ hiện chữ trơn, đi đường khác bộ `notice`; cần thêm `request_id`/TTL.
- Cache quyền trên kit để tự quyết khi mất mạng: đúng hướng Hybrid PA3 nhưng lớn hơn nhiều; để sau.

### Bảng tình huống (viết test trước khi code)

| Đầu vào trên kit | Màn hình | Icon | Chuông |
|---|---|---|---|
| Khớp mặt, chưa có ack | `Đang kiểm tra quyền...` | `kChecking` (mới) | không |
| Ack `access` vắng (server cũ / sự kiện không xét quyền) | giữ hành vi hiện tại `Xin chào <tên>` | `kSuccess` | như cũ |
| Ack `granted`, hoặc nhận `door.unlock` | `Xin chào <tên>` + `Mời vào` | `kSuccess` | success |
| `PERMISSION_DENIED`, `PERMISSION_EXPIRED`, `USER_DISABLED` | `Không có quyền mở cửa này` | `kDenied` (mới) | fail |
| `AUTO_UNLOCK_DISABLED` | `Xin chào <tên>` (không nhắc quyền) | `kSuccess` | như cũ |
| Lý do hệ thống: `DOOR_BUSY`, `DOOR_RATE_LIMITED`, `OTA_BUSY`, `OTA_PENDING_VERIFY`, `CLOCK_UNSYNCED`, `EVENT_STALE`, `DEVICE_OFFLINE`, `BOOT_MISMATCH`, `FACE_STORE_UNTRUSTED`, `DOOR_DISABLED` | `Chưa mở được cửa` | `kAlert` (mới) | fail |
| Không có ack sau 3 s (mất mạng) | `Không liên lạc được máy chủ` | `kAlert` | fail |
| Ack về trễ, notice khác đã chiếm màn hình (đăng ký, OTA, người khác) | bỏ qua | — | — |
| `deny_reason` lạ | coi như lý do hệ thống | `kAlert` | fail |

Ánh xạ `deny_reason` → (icon, chữ) là hàm thuần trong `core/` có `switch` không `default` cho enum nội bộ; chuỗi lạ map về nhóm hệ thống.

### Ngôn ngữ đồ họa kiểu Apple trên LCD 240×240

`FaceIdIndicator` trong `main/display.cpp` đã theo phong cách Face ID: khung 4 góc, mặt cười, vòng `ring_` 86 px, dấu tích tự vẽ, màu hệ thống Apple (`0x30d158` xanh, `0xff453a` đỏ, `0x0a84ff` lam), nền `0x102627`. Năm trạng thái mới dùng lại đúng các khối đó, chỉ thêm 3 glyph vẽ bằng `lv_line`/`lv_arc`:

| Trạng thái | Glyph trong vòng 88 px | Màu vòng | Chuyển động | Chữ (1 nhãn, font hiện có) | Icon |
|---|---|---|---|---|---|
| Đang kiểm tra quyền | mặt (`face_`) + cung 90° quay quanh | vàng `0xffd60a` | cung quay 1 vòng/900 ms, tuyến tính; không nhấp nháy | `Đang kiểm tra quyền...` | `kChecking` (mới) |
| Được cấp quyền | dấu tích (`tick_`) | xanh `0x30d158` | vòng vẽ 0→100% 350 ms ease-out, rồi nét tích 250 ms | `Xin chào <tên>` / `Mời vào` | `kSuccess` (có sẵn) |
| Không có quyền | ổ khóa đóng: cung quai + thân bo góc | đỏ `0xff453a` | vòng vẽ 250 ms, rồi rung ngang tắt dần 8→4→2 px trong 400 ms (như nhập sai mật mã) | `Không có quyền mở cửa này` | `kDenied` (mới) |
| Lỗi hệ thống | dấu `!` (vạch + chấm) | đỏ `0xff453a` | vòng vẽ 250 ms, không rung | `Chưa mở được cửa` | `kAlert` (mới) |
| Mất kết nối máy chủ | dấu `!` | đỏ `0xff453a` | như trên | `Không liên lạc được máy chủ` | `kAlert` |
| Người lạ (có sẵn, giữ nguyên) | dấu X (`error_`) | đỏ | rung như cũ | `Người lạ` | `kError` |

Quy tắc:
- Hình khác nhau để phân biệt khi không đọc chữ: ổ khóa = "có bạn nhưng cửa không mở cho bạn", `!` = "hệ thống trục trặc", X = "không biết bạn". Màu cả ba là đỏ theo lựa chọn đã chốt.
- Nét 4 px, đầu tròn (`lv_obj_set_style_line_rounded`), cùng độ dày với dấu tích hiện tại. Không glow, không nhấp nháy, không gradient.
- Kết quả giữ 2,5 s rồi về màn hình chờ, giống notice hiện tại.
- Lỗi hệ thống và mất kết nối dùng chung glyph `!` để bớt đối tượng LVGL; câu chữ phân biệt hai trường hợp.
- Chỉ mô phỏng phong cách. Không dùng glyph Face ID, SF Symbols hay font SF Pro của Apple (giấy phép chỉ cho nền tảng Apple). Mọi hình vẽ bằng primitive LVGL như code hiện tại. Font vẫn là `kit_font_vi` (Noto Sans 16 px), đã có đủ dải tiếng Việt `0x1EA0–0x1EF9`, không cần sinh lại.
- Không thêm nhãn phụ màu xám hay cỡ chữ đậm: phải sinh thêm font và tốn flash. Hai dòng chữ dùng `\n` trong nhãn hiện có.

Mockup động của 5 trạng thái nằm trong bản HTML (mục 3), để duyệt trước khi viết code LVGL.

Quyền riêng tư: màn hình đã hiện tên khi khớp mặt; thông báo không hiện lý do chi tiết (hết hạn hay bị khóa) để người đứng cạnh không biết thêm.

### Task Phần 2 (ước lượng, chưa đo)

| # | Việc | File chính | Kiểm thử | Ước lượng |
|---|---|---|---|---|
| N1 | Bảng tình huống + test host fail trước | `firmware/kit-console/test/` | `tests/host/run.sh` (ASan/UBSan) | 0,5 ngày |
| N2 | Parser `event_ack` nhận `access`/`deny_reason` tùy chọn; hàm thuần ánh xạ lý do → notice | `core/mqtt_protocol.{hpp,cpp}`, `core/face_runtime_state.hpp` (thêm `FaceIcon::kChecking`, `kDenied`, `kAlert`) | test host | 0,5 ngày |
| N3 | Worker: trạng thái chờ quyền theo `event_id`, timeout 3 s, bỏ ack trễ | `main/face_worker.cpp` | build; UART | 0,5 ngày |
| N4 | Vẽ `kChecking`, `kDenied`, `kAlert` theo mockup, chụp ảnh LCD thật | `main/display.cpp` | ảnh LCD 5 trạng thái | 0,5 ngày |
| N5 | Server: khai báo năng lực trong heartbeat, thêm `access` vào ack, cả ack trùng | `tools/kit-console/src/mqtt-backend.ts`, `door.ts`, `simulate.ts` | `npm test` qua `scripts/test-kit-mariadb.sh` | 0,5 ngày |
| N6 | Tài liệu giao thức + tiến độ | `docs/reference/kit-console-mqtt-protocol.md`, `docs/plans/ke-hoach-ket-noi-server-rieng.md` | review | 0,25 ngày |
| N7 | Nghiệm thu bo (khi được phép nạp bằng `flash-kit-app-only.sh --require-mqtt`): người có quyền, hết hạn, bị tắt, mất mạng | `docs/tests/…` | đo trên bo | 0,5 ngày |

## Thứ tự đề xuất

1. Phần 2 trước (N1→N7): không đụng eFuse, giá trị thấy ngay khi demo, rủi ro thấp.
2. Nấc 1 (S1→S6) sau khi có duyệt riêng cho việc ghi eFuse.
3. Thử Nấc 2 trên bo dự phòng sau khi duyệt quy trình nạp và quản lý khóa.

## Các lựa chọn đã chốt

1. Mục tiêu là Nấc 2 và vẫn nạp được qua USB–UART. Đã duyệt riêng KEY0 và NVS cho Nấc 1. Chưa duyệt Nấc 2.
2. Khi chuyển sang face_store v2, xóa trắng kho mặt và đăng ký lại. Không chuyển mẫu cũ, không xóa NVS trong bước này.
3. Lỗi hệ thống hoặc mã lỗi lạ hiện “Chưa mở được cửa”.
4. Khi chờ xét quyền, chỉ hiện “Đang kiểm tra quyền...”, chưa bật tích xanh hay phát chuông.

## Chưa kiểm chứng

- Cần nghiệm thu dung lượng với khóa và cấu hình phát hành thực tế.
- Độ trễ thực tế từ `face.recognized` đến `event-ack` qua EMQX cloud (ngưỡng timeout 3 s là giả định).
- Nhận diện và đăng ký lại mẫu thật sau chuyển đổi, thử mất nguồn khi chuyển NVS và thử nghiệm Nấc 2 trên bo.

## Tiến độ 19/12/2026 — Audit OWASP IoT, OTA Nấc 1 và 2FA TOTP (phần mềm)

- **Đã build/test trên máy local (chưa nạp bo, chưa ghi eFuse):**
  - Descriptor v2 (`KITOTA2\0`, profile, `KIT_OTA_SECURITY_FLOOR=1`), kiểm `compatible()` trước `esp_ota_begin()`, cooldown 5 phút (`RTC_NOINIT_ATTR`), presence báo `profile` & `security_floor`, bật 4 cờ ký app không cần Secure Boot (`CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT=y`, RSA-3072, không tự ký trong build) và ánh xạ `ESP_ERR_OTA_VALIDATE_FAILED` → `OTA_IMAGE_VALIDATION_FAILED`. `./iot test host`, `./iot build` & `./iot verify` 3 profile (`mqtt`, `face`, `secure`) và `test_kit_memory.py` (10/10) đạt. Ngưỡng `app_free_bytes` điều chỉnh từ `450.000` → `380.000 B` do đệm MMU 64 KiB + dự phòng sector chữ ký 4 KiB (`face` sau ký dư `389.120 B`).
  - Script ký offline `scripts/sign-kit-ota.sh` + `config/ota-signing.json` (đã test bằng khóa tạm trong `/tmp` rồi xóa sạch), migration `011_ota_signing.sql`, kiểm SBv2 block 0 & digest khóa phía server (`tools/kit-console/src/ota.ts`), cooldown 5 phút và precheck presence.
  - 2FA TOTP bắt buộc cho web quản trị: `src/totp.ts` (RFC 6238/4648), migration `012_admin_totp.sql`, `grant-runtime.ts` (cập nhật bước TOTP và tạo view đăng ký lần đầu trên web), CLI `totp-enroll`/`totp-reset` (`qrcode@1.5.4`), form đăng nhập web (ảnh Playwright 375px/1440px), [hướng dẫn 2FA](../how-to/bat-2fa-quan-tri.md) và [hướng dẫn ký OTA](../how-to/ky-firmware-ota.md).
  - Báo cáo audit OWASP IoT I1–I10 (R/U/S) và ma trận tuân thủ: audit-bao-mat-iot-2026-12-19.md (lưu cục bộ).
- **Chưa kiểm chứng (chờ phối hợp thực tế):**
  - Bo thật (`H`): `T0.2` (rollback panic/mất MQTT 60 s), `T0.4` (rollback bảo toàn dữ liệu, rút điện), đo đỉnh stack `kit_ota` khi kiểm chữ ký (`T1.4`), `T1.9` (7 ca trên instance thử + ca `(a)` trên instance thật).
  - Khóa ký RSA-3072 thật ngoài repo (ổ ảo APFS mã hóa + USB) và nạp bản ký đầu qua UART (`T1.5`).
  - Điện thoại thật (`T1B.6`): quét QR Google Authenticator + ứng dụng thứ hai.
  - Cloud thật (`B`): `MQTT-05/06/07b/22b/01b` trên EMQX Cloud (`T2.2-B1`) và xác nhận 2FA EMQX/Cloudflare (`T2.6-B1`).
