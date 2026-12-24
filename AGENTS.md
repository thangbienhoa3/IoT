# Hướng dẫn cho agent

## Bối cảnh dự án

- Đây là đồ án kiểm soát cửa bằng ESP32-S3, nhận diện khuôn mặt cục bộ và MQTT. Đọc [README.md](README.md) và tài liệu liên quan trong `docs/` trước khi thay đổi hành vi.
- Repository có tài liệu, schema/kiểm thử SQL, Face AI và demo Kit Console. Đọc README và báo cáo tương ứng để biết phần đã triển khai; không coi build/host test là bằng chứng phần cứng đã hoạt động.
- Giữ tài liệu và thông báo hướng tới người dùng bằng tiếng Việt, trừ khi yêu cầu cụ thể có quy định khác.

## Khi thay đổi

- Giữ phạm vi theo yêu cầu; bảo toàn các thay đổi sẵn có. Khi triển khai, cập nhật tài liệu liên quan nếu thiết kế hoặc cách vận hành thay đổi.
- Kiểm tra phù hợp với thay đổi và báo rõ những gì chưa thể kiểm chứng, đặc biệt là thử nghiệm trên thiết bị thật.
- Với script Bash nằm trong phạm vi `shellcheck` của CI (`iot`, `scripts/*.sh`, `tests/host/run.sh`), luôn bọc ngoặc kép các phần tử mảng có dấu phẩy (ví dụ `"-fsanitize=address,undefined"`) để tránh lỗi `SC2054`.
- Không đưa mật khẩu, PIN, khóa truy cập, ảnh mặt hay mẫu sinh trắc học thật vào repository. Không coi nhận diện là chống giả mạo; chú ý hành vi khi mất mạng, mất điện và đồng bộ quyền khi thiết kế điều khiển cửa.

## Quy trình dùng lại

- Xem `./iot --help` và [hướng dẫn CLI](docs/how-to/build-va-ci.md). `./iot test host` chạy C++, portal và đo MQTT giả lập. `./iot server` gọi trực tiếp script tunnel bên dưới. Giữ các thao tác ghi flash trong script bảo vệ riêng.
- Hook `PostToolUse` trong `.claude/settings.json` chạy `scripts/check_report_html.py` mỗi khi ghi `.html` trong `docs/` hoặc `.local/`. `[LỖI]` (gộp `card` với `timeline`, gradient tím, emoji, chữ phát sáng, tải CDN, tên giả) chặn và phải sửa; `[NÊN SỬA]` (văn phong máy, đoạn quá 90 từ) chỉ là gợi ý. Chạy tay: `python3 scripts/check_report_html.py <file.html>`.

Khi làm phần Wi-Fi, portal cấu hình, kết nối server riêng hoặc web quản lý kit, dùng [kế hoạch kết nối server riêng](docs/plans/ke-hoach-ket-noi-server-rieng.md). Tài liệu rất dài: đọc các mục tiến độ mới nhất ở cuối, rồi tìm theo từ khóa và đọc phần liên quan, không cần đọc toàn bộ. Đối chiếu tiến độ, trạng thái repository và bằng chứng kiểm thử trước khi tiếp tục; phân biệt phần mềm đã build/test với phần cứng chưa kiểm chứng. Sau mỗi phiên triển khai, cập nhật tiến độ, quyết định mới và bước tiếp theo trong tài liệu này. Giữ nguyên pinout màn hình và loa đã ghi trong kế hoạch.

Các skill của dự án được đặt tại `.agents/skills/`: `code-review`, `debug`, `testing`, `git-workflow`, `esp32-s3-camera-ai` và `gemini-frontend-design`. Nếu công cụ không tự nhận các skill này (như Claude Code), đọc trực tiếp `.agents/skills/<tên>/SKILL.md` khi công việc phù hợp. Khi `gemini-frontend-design` khác quy tắc dự án (ví dụ gợi ý tải font ngoài), làm theo quy tắc dự án. Khi tạo hoặc đặt tên nhánh, chuẩn bị commit hoặc pull request theo yêu cầu, đọc [git-workflow](.agents/skills/git-workflow/SKILL.md). Khi làm việc với firmware AI/camera ESP32-S3 (`face_recognition`, cắt kernel ESP-DL, camera OV3660, kiểm tra `otadata`/nạp `ota_0`/đọc UART), đọc [esp32-s3-camera-ai](.agents/skills/esp32-s3-camera-ai/SKILL.md). Codex có thể phát hiện và chọn skill phù hợp với công việc.

- Khi khởi động/dừng/kiểm tra `https://iot.vuquangthang.xyz` trên máy local, dùng `scripts/kit-console-tunnel.sh [start|stop [--all]|restart|status|logs]` thay vì chạy tay rời rạc 3 lệnh (không dùng `nohup tsx` trong subshell vì dễ gây 502 khi đóng shell). Trước khi start/restart, nạp `KIT_TOTP_KEY` từ nơi lưu ngoài repository vào môi trường; đã có tài khoản bật 2FA nên thiếu khóa thì server từ chối khởi động. Không in khóa ra terminal. Xem [hướng dẫn 2FA](docs/how-to/bat-2fa-quan-tri.md).
- Với `tools/kit-console/web/`: không tải font/CDN bên ngoài (phải hoạt động trong LAN không có WAN), dùng đuôi `.js` cho import tương đối (`moduleResolution: nodenext`) và kiểm tra `npm run build --prefix tools/kit-console`.

## Cấu hình firmware

- Dùng Logical ID trong [`config/firmware.json`](config/firmware.json) và tra thư mục qua `python3 scripts/firmware.py path <logical_id>`. Script build và kiểm tra dùng registry. Tên app lấy từ `app_bin` trong `project_description.json`. Cấm gắn cứng đường dẫn firmware hoặc tên app `.bin` trong script mới.
- Địa chỉ nạp do script bảo vệ cố định. Metadata build chỉ dùng để xác định và kiểm tra artifact.

## An toàn Git và dữ liệu

### Bảo toàn repository

- Không loại bỏ hoặc ghi đè thay đổi sẵn có của người dùng. Kiểm tra `git status` và diff liên quan trước khi sửa file đã được Git theo dõi.
- Không chạy `git reset --hard`, `git clean -fd`, force push, xóa nhánh/tag hoặc viết lại lịch sử khi chưa được người dùng cho phép rõ ràng đối với thao tác đó.
- Không amend commit trừ khi người dùng yêu cầu rõ ràng.
- Bảo toàn file untracked; chỉ xóa khi người dùng cho phép rõ ràng.

### Commit

- Chỉ commit, push hoặc thực hiện thao tác Git khác thay đổi repository khi người dùng yêu cầu. Chỉ stage thay đổi thuộc phạm vi công việc được yêu cầu.
- Không stage secrets, thông tin xác thực, khóa riêng, file database, bản sao lưu hoặc dữ liệu sinh trắc học thật.
- Ưu tiên commit nhỏ, nhóm theo mục đích; dùng Conventional Commits cho thông điệp commit.
- Không bỏ qua Git hooks.

### Bảo vệ dữ liệu

- Không xóa hoặc ghi đè file database, bản sao lưu hay dữ liệu người dùng khi chưa có cho phép rõ ràng cho thao tác đó.
- Không sửa cấu hình production hoặc secrets khi chưa được cho phép rõ ràng.
- Trước khi chạy migration, kiểm tra các thao tác có khả năng mất dữ liệu, gồm DROP, TRUNCATE, DELETE, thay đổi kiểu và loại bỏ cột; làm rõ ảnh hưởng trước khi thực hiện thao tác mất dữ liệu.

### An toàn phần cứng và nạp flash ESP32-S3

- **Cấm tuyệt đối** chạy `idf.py flash`, `idf.py erase-flash`, `esptool erase_flash`, `esptool erase_region`, `espefuse.py`, hoặc `esptool write_flash` vào bất kỳ địa chỉ nào ngoài `0x20000` (`ota_0`). Mặc định không bao giờ ghi đè bootloader, bảng phân vùng, NVS, `otadata` hoặc `phy_init` (`0x00000–0x1FFFF`).
- **Ngoại lệ Nấc 1 (KEY0 và NVS mã hóa): đã thực hiện trên kit hiện tại ngày 14/12/2026, không chạy lại trên bo này.** Bo khác phải được chủ sở hữu duyệt riêng, chỉ dùng `scripts/provision-kit-hmac.py` và theo quy trình trong [skill ESP32](.agents/skills/esp32-s3-camera-ai/SKILL.md). Không xuất khóa, không ghi eFuse khác. Sau chuyển đổi cấm nạp/OTA bản dùng NVS rõ, kể cả bản Face cũ. Không tự khôi phục hoặc xóa khi lỗi.

- **Ngoại lệ migration bảng phân vùng B4.0 (`0x8000`): đã thực hiện trên kit hiện tại, không chạy lại trên bo này.** Bo khác còn layout vendor cũ phải được người dùng cho phép tường minh, có bản sao lưu toàn flash 16 MiB đã xác minh SHA-256, chỉ dùng `scripts/migrate-partition-table-face-store.sh` và theo quy trình trong [skill ESP32](.agents/skills/esp32-s3-camera-ai/SKILL.md). Ngoại lệ cập nhật `otadata` trong runtime chỉ thuộc API OTA chính thức của ESP-IDF.
- **Trước mỗi lần nạp UART, kiểm tra chỉ-đọc ô đang chạy trong `otadata`** theo mục 1 của [skill ESP32](.agents/skills/esp32-s3-camera-ai/SKILL.md). Nếu `ota_1` đang chạy thì dừng: bản nạp vào `ota_0` sẽ không được khởi động, dù script nạp vẫn báo `THANH CONG` vì chưa tự kiểm tra ô. Đưa kit về `ota_0` bằng một lượt OTA hợp lệ trước. Nhật ký ngày 23/12/2026 ghi kit đang chạy `ota_1`.
- Khi người dùng cho phép nạp firmware lên ESP32-S3 thật, **chỉ được dùng** script bảo vệ `bash scripts/flash-kit-app-only.sh --port "$KIT_SERIAL_PORT" --image <file.bin> --confirm-app-only --require-mqtt`. Script này tự kiểm tra ảnh ESP32-S3, sao lưu vùng `0x00000–0x1FFFF` ngoài Git, chỉ nạp `0x20000`, chạy `verify_flash` và xác minh SHA-256 vùng bảo vệ trùng khớp 100% trước/sau nạp.
- Riêng harness B3/B4 không có MQTT, khi được phép nạp để nghiệm thu vẫn dùng script trên với `--confirm-app-only` và bỏ `--require-mqtt`. Khi khôi phục Kit Console, bắt buộc dùng `--require-mqtt`.
- Trong phiên kiểm thử phần cứng, không tự ý sửa `firmware/kit-console/partitions.csv`, `firmware/kit-console/main/board.hpp`, pinout màn hình/loa hay mã nguồn firmware nếu người dùng chỉ yêu cầu nạp và đo kiểm.
- Không đọc hoặc in nội dung phân vùng NVS hay credential Wi-Fi/MQTT ra terminal, báo cáo hoặc Git; mọi bản sao lưu/log UART phải lưu dưới `.local/` với quyền `umask 077`.
- Mọi ngoại lệ mới liên quan đến ghi vùng flash bảo vệ (`0x00000–0x1FFFF`) phải được thống nhất và cập nhật vào `AGENTS.md` cùng skill liên quan trong **cùng một PR** với script thực thi, tránh lệch chính sách.
- **Khóa ký firmware OTA Nấc 1** ([hướng dẫn](docs/how-to/ky-firmware-ota.md)): cấm đặt khóa riêng RSA-3072 trong repository hoặc `.local/` (giữ trên ổ ảo mã hóa APFS + bản sao lưu USB mã hóa riêng). CI và `./iot build` chỉ tạo ảnh chưa ký; ký cục bộ qua `scripts/sign-kit-ota.sh` và chỉ commit `key_id`/`sha256_digest` công khai trong `config/ota-signing.json`. Bản ký đầu của mỗi bo phải nạp qua UART (`flash-kit-app-only.sh --confirm-app-only --require-mqtt`); kit hiện tại đã xong ngày 23/12/2026. Không đổi được khóa qua OTA ở Nấc 1: đổi hoặc thu hồi khóa bắt buộc ký khóa mới, nạp qua UART từng bo và cập nhật `config/ota-signing.json`. Khi phát hành bản vá bảo mật, kiểm tra checklist tăng `KIT_OTA_SECURITY_FLOOR`.

### Kiểm tra và báo cáo

- Xem lại diff cuối cùng, gồm các file mới liên quan, trước khi báo hoàn tất.
- Báo các file đã sửa, kiểm tra đã thực hiện, kiểm tra chưa chạy được và rủi ro còn tồn tại.

Đây là hướng dẫn cho agent, không phải cơ chế khóa bảo mật. Việc bảo vệ thực tế cần dựa thêm vào phân quyền filesystem/database, phê duyệt thao tác và branch protection được cấu hình riêng.
