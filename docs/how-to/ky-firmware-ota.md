# Hướng dẫn ký firmware OTA ở Nấc 1

Tài liệu này mô tả quy trình quản lý khóa ký RSA-3072 offline, ký ảnh firmware `kit_console` bằng [`scripts/sign-kit-ota.sh`](../../scripts/sign-kit-ota.sh), quy tắc tăng sàn bảo mật và xử lý đổi/thu hồi khóa ở Nấc 1 (không bật Secure Boot v2, không ghi eFuse).

> [!IMPORTANT]
> **Ranh giới tin cậy (RFC 9019):** Kit Console, MariaDB, EMQX Cloud và Cloudflare Tunnel chỉ là kênh phân phối, **không** phải gốc tin cậy cho firmware. Gốc tin cậy nằm ở khóa ký RSA-3072 trên máy local của chủ dự án.

## 1. Quy tắc bắt buộc

1. **Khóa riêng nằm ngoài repo và `.local/`:** cất khóa RSA-3072 trong ổ đĩa ảo mã hóa APFS (chỉ mở khi ký) và giữ một bản sao lưu trên USB mã hóa riêng. Tuyệt đối không đặt khóa riêng trong repository, `.local/`, biến môi trường CI hay bản sao lưu DB.
2. **CI không giữ khóa ký:** GitHub Actions và `./iot build` chỉ tạo ảnh chưa ký để kiểm tra biên dịch, bộ nhớ và chữ ký cấu trúc. Việc ký chỉ thực hiện thủ công trên máy local bằng `scripts/sign-kit-ota.sh`.
3. **Bản ký đầu phải nạp qua UART:** ở Nấc 1 (`CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT=y`, `CONFIG_SECURE_SIGNED_ON_UPDATE_NO_SECURE_BOOT=y`), kit lấy khóa tin cậy từ khối chữ ký **đầu tiên (block 0)** của app đang chạy. Do đó bản đầu tiên chứa khóa phải nạp vào `0x20000` qua `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` sau khi người dùng cho phép riêng.
4. **Cấm chuyển profile hay chuyển đổi NVS qua OTA:** bản `KIT_NVS_MIGRATION_SHA256` không gắn descriptor `KITOTA2`; mọi bản lệch profile (`mqtt`/`face`/`secure`) đều bị từ chối ở cả server và kit. Sau khi bo đã chuyển sang `secure`, cấm nạp/OTA bản dùng NVS rõ.
5. **Chỉ cập nhật `config/ota-signing.json` bằng thông tin công khai:** chỉ lưu `key_id` và `sha256_digest` (64 ký tự hex thường khớp `espsecure.py digest_sbv2_public_key`).

## 2. Sinh khóa RSA-3072 (một lần)

Khóa dùng cố định, lâu dài; khi đổi máy phát triển thì khôi phục **cùng khóa** từ bản sao lưu thay vì sinh khóa mới.

```bash
# Ví dụ: /Volumes/KitSigningKeys là ổ đĩa ảo APFS đã mã hóa và đang mở
espsecure.py generate_signing_key --version 2 --scheme rsa3072 \
  /Volumes/KitSigningKeys/kit-ota-rsa3072.pem

# Lấy digest công khai (64 hex thường) để đưa vào config/ota-signing.json
espsecure.py digest_sbv2_public_key \
  -k /Volumes/KitSigningKeys/kit-ota-rsa3072.pem
```

Cập nhật `config/ota-signing.json`:

```json
{
  "version": 1,
  "allowed_signers": [
    {
      "key_id": "kit-ota-prod-v1",
      "sha256_digest": "<64-ky-tu-hex-thuong>"
    }
  ]
}
```

## 3. Build và ký ảnh phát hành

1. Build và xác minh ảnh chưa ký (chọn đúng profile `mqtt`, `face` hoặc `secure`):
   ```bash
   ./iot build kit_console --profile secure
   ./iot verify kit_console --profile secure
   ```
   Kiểm tra `ota_activation`, `nvs_migration` và `app_free_bytes` trong kết quả verify. Dung lượng trống đã trừ phần đệm và sector chữ ký. Bản mặc định tắt kích hoạt. Với bo đã phê duyệt và xác minh bootloader hỗ trợ rollback, slot hiện hành VALID, dùng thư mục đầu ra riêng qua `IOT_OUTPUT_ROOT`, build lần đầu để tạo `sdkconfig-secure`, bật `CONFIG_KIT_OTA_ALLOW_ACTIVATION=y` trong cấu hình riêng đó rồi build và verify lại. Chỉ dùng bản có `ota_activation: true`, `nvs_migration: false` cho thử nghiệm kích hoạt. Không thay đổi defaults chung.

2. Ký bằng script bảo vệ (tự kiểm khóa ngoài repo/`.local/`, ảnh nằm trong thư mục build của registry, gọi `espsecure.py sign_data --version 2`, `verify_signature` và in SHA-256 ảnh đã ký cùng digest khóa):
   ```bash
   build="$(python3 scripts/firmware.py path kit_console --output)/build-secure"
   app="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["app_bin"])' "$build/project_description.json")"
   bash scripts/sign-kit-ota.sh --key /Volumes/KitSigningKeys/kit-ota-rsa3072.pem --image "$build/$app"
   ```
   Script nạp từ chối ảnh chưa ký hoặc chữ ký hỏng khi firmware bật kiểm chữ ký, vì ảnh đó làm kit khởi động lại liên tục.
   Giữ ảnh `*-signed.bin` mặc định cạnh `project_description.json` để script nạp app-only với `--require-mqtt` kiểm tra đúng sdkconfig. Chỉ khóa riêng nằm trên ổ mã hóa. Lần nạp UART cần chủ bo phê duyệt riêng.
3. Tải ảnh đã ký lên Kit Console web/API. Server đọc descriptor v2 tại offset `288`, kiểm khối chữ ký SBv2 (block 0, magic `0xE7`, version `0x02`) ở sector 4 KiB cuối và đối chiếu `SHA-256(block[36:812])` với `config/ota-signing.json`. **Server không verify toán học RSA; kit kiểm chữ ký từ flash trong `esp_ota_end()` trước khi đổi `otadata`.**

## 4. Checklist phát hành: có cần tăng sàn bảo mật (`KIT_OTA_SECURITY_FLOOR`) không?

Sàn bảo mật (`1..255`, khởi điểm `1`) độc lập với số phiên bản ứng dụng. Trong cùng sàn, kit có thể chuyển qua lại (trừ phiên bản trùng đang chạy); đã lên sàn mới thì không thể OTA về sàn cũ (nhưng bootloader vẫn rollback tự động về slot cũ nếu bản mới không qua health check 60 s).

Câu hỏi quyết định: **“Nếu một kit bị đưa về bản trước, tôi có lo bị tấn công không?”** — Có thì tăng 1, không thì giữ.

| Bản mới có gì | Tăng sàn? | Ví dụ trong dự án |
| --- | --- | --- |
| Vá lỗi firmware chạm tới được qua MQTT, HTTP portal, Wi-Fi | **Có** | Tràn bộ đệm khi parse lệnh trong `core/mqtt_protocol.cpp`; portal lộ cấu hình |
| Vá lỗi trong chính khâu kiểm OTA | **Có, bắt buộc** | `compatible()` nhận nhầm `floor == 0`; nhánh bỏ qua kiểm chữ ký |
| Bản cũ làm lộ bí mật | **Có** | Log UART in token MQTT |
| Nâng ESP-IDF để vá lỗ hổng đã công bố | **Có** | Lỗi trong mbedTLS hoặc ngăn xếp Wi-Fi |
| Đổi định dạng dữ liệu mà bản cũ đọc vào sẽ xóa | **Có** | `face_store` v3 mà bản v2 coi là hỏng rồi xóa mẫu |
| Giao diện LCD, âm thanh, tính năng, tối ưu, sửa lỗi thường | **Không** | Đổi bố cục màn hình |
| Chỉ sửa server Kit Console | **Không** | Sửa `tools/kit-console/src/auth.ts` |
| Siết thêm phòng thủ, bản cũ không có lỗ hổng cụ thể | **Thường không** | Ngưỡng nhận diện: chỉ tăng khi chứng minh ngưỡng cũ dễ nhận nhầm |

Quy trình khi tăng sàn:
- Mỗi lần chỉ tăng `1`, không bao giờ giảm.
- Sửa `KIT_OTA_SECURITY_FLOOR` trong cùng commit với bản vá; commit message ghi `floor <cũ>→<mới>: <mã phát hiện>`.
- Firmware mới chỉ chuyển định dạng dữ liệu bền (NVS, `face_store`) **sau khi** `esp_ota_mark_app_valid_cancel_rollback()` thành công.
- Nghiệm thu trên bo thử trước khi phát hành và ghi rõ sàn cũ, sàn mới, lý do trong ghi chú phát hành.

## 5. Đổi khóa có kế hoạch và thu hồi khóa

Ở Nấc 1, `secure_boot_num_blocks = 1` nên **không** thể đổi khóa qua OTA (kể cả ảnh ký kép).

- **Đổi khóa có kế hoạch:** sinh khóa mới trên ổ đĩa mã hóa → ký bản mới bằng khóa mới → nạp từng bo qua UART bằng `scripts/flash-kit-app-only.sh --confirm-app-only --require-mqtt` → thêm digest mới vào `config/ota-signing.json` (chỉ xóa digest cũ sau khi toàn bộ bo đã chuyển).
- **Lộ hoặc mất khóa:** sinh khóa mới ngay → nạp bản ký bằng khóa mới qua UART cho từng bo → xóa digest cũ khỏi `config/ota-signing.json` rồi khởi động lại backend để nạp danh sách mới. Server chặn lưu ảnh, tạo lệnh và gửi lệnh đang chờ (`OTA_SIGNER_UNKNOWN`), từ chối URL tải chưa dùng (404). Không thể thu hồi ảnh đã tải về kit.

## 6. Giới hạn Nấc 1 cần ghi nhận

- Kẻ cầm bo vật lý vẫn nạp được firmware tùy ý qua UART/ROM Download Mode; chỉ Nấc 2 (Secure Boot v2 + Flash Encryption + khóa Download Mode) mới chặn được.
- Chống hạ cấp ở Nấc 1 là phần mềm (so với app đang chạy), đáp ứng một phần RFC 9124 `REQ.SEC.SEQUENCE`.
- Sau mỗi lỗi OTA đã qua `preflight()`, kit và server đều áp thời gian chờ 5 phút (`OTA_COOLDOWN`); mất điện sẽ xóa cờ RTC trên kit.
