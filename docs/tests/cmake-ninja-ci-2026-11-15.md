# Kiểm tra CMake/Ninja và cấu hình CI — 15/11/2026

## Môi trường và phạm vi

Source dựa trên HEAD `eb7ef6b392a9f2895983ae8a5defe4a76ee05413` cùng thay đổi chưa commit của phiên này; không coi hash HEAD là toàn bộ source đã build. macOS arm64, Node 22.23.5, MariaDB 10.6.28, ESP-IDF v5.4.3, GCC 14.2.0 (`esp-14.2.0_20250730`), CMake 4.2.3, Ninja `1.13.2.git.kitware.jobserver-pipe-1`.

Không commit/push, tạo tag, sửa cấu hình remote, chạy deployment, mở serial hoặc nạp/reset bo. Không thay database local đang vận hành, NVS, pinout LCD/loa hoặc các báo cáo phần cứng lịch sử.

## Kết quả local

| Kiểm tra | Kết quả |
| --- | --- |
| `bash scripts/kit-console.sh test-core` | PASS, 11 nhóm core, compiler warnings-as-errors và UBSan |
| `node firmware/kit-console/test/portal_test.mjs` | PASS |
| `npm run build --prefix tools/kit-console` | PASS, TypeScript/Vite |
| `bash scripts/test-kit-mariadb.sh` | PASS, 29/29 test, 0 fail/skip; instance tạm riêng đã tự dừng |
| `bash scripts/kit-console.sh build` | PASS, Ninja, verify image/size và metadata |
| `bash scripts/face-smoke.sh build` | PASS, Ninja, verify chip/checksum, model hash/PDL3/nhúng và kích thước |
| Kit build với output mới `.local/ci-clean-2026-11-15/kit-console` | PASS, CMake cache/sdkconfig mới từ defaults |
| Face-smoke build với output mới `.local/ci-clean-2026-11-15/face-smoke-session` | PASS, CMake cache/sdkconfig mới từ defaults |
| Bash syntax, Python compile, YAML parse/trigger/job/action SHA và `git diff --check` | PASS |

Hai project có `compile_commands.json`, target esp32s3, IDF v5.4.3, project version 0.1.0. App Kit Console incremental: 1.131.728 byte, SHA-256 `eb8be78f1bdd53c59d889d9d75b0b7b4d23fbf899a7eb191e3ab4f2403d1c9bf`. Face-smoke incremental: 3.321.584 byte, SHA-256 `b6d4835fbaf985b06f536ff904e0d2dd88cfc80bb22fc35fe6f5491d38bb52b4`. Artifact clean build có thể khác hash vì đường dẫn/config; JSON của từng output là bằng chứng tương ứng, không thay hash phiên cũ.

Đầu ra mặc định: `.local/kit-console/verification.json`, `.local/face-smoke-session/verification-current.json`. Output clean đặt trong `.local/ci-clean-2026-11-15/`. Log tổng hợp phiên: `/private/tmp/iot-kit-build.log`, `iot-face-build.log`, `iot-clean-build.log`, `iot-face-clean-build.log`, `iot-db-test.log`. Database/log test giữ tại thư mục tạm do script thông báo; không đưa dữ liệu/log thô vào Git.

Sandbox ban đầu chặn `psutil` đọc danh sách tiến trình của ESP-IDF Component Manager; build chạy lại với quyền phù hợp đã đạt. MariaDB tạm chạy với quyền cho phép bind Unix socket. Không sửa SDK hoặc bỏ qua kiểm tra. Python compile chuyển cache vào `.local/python-cache` vì cache mặc định ngoài writable root.

## Giới hạn và bước tiếp theo

Workflow mới được parse YAML và kiểm tra cú pháp các script/lệnh shell; chưa chạy GitHub Actions hoặc container Linux. Chưa kiểm thử nhánh Linux `/usr/bin` của MariaDB runner; CI dùng MariaDB do Ubuntu cung cấp, không xác nhận patch hosting 10.6.23. Không cài lại dependency npm trong phiên này; build/test local dùng node_modules hiện có khớp môi trường làm việc, CI dùng `npm ci` theo lockfile.

Image IDF ghim tag v5.4.3, chưa khóa digest hay mọi dependency Python/toolchain. Hai firmware build sạch dùng SDK/component đã tải ở máy này, chưa chứng minh bootstrap trên máy mới hoặc tái lập binary từng byte. GitHub branch protection/environments/secrets chưa được cấu hình; CD chỉ là đề xuất trong [kế hoạch](../plans/ke-hoach-cmake-ninja-ci-cd.md).

`physical_device_tested=false`/`device_runtime_smoke=NOT_RUN` thuộc bản build phiên này. Chưa chạy runtime, LCD, Wi-Fi thật, camera, suy luận trên ESP32-S3, mất điện/NVS, restore hay điều khiển khóa. Bằng chứng phần cứng cũ không được nâng thành kết quả của binary mới. Người dùng review trước, chỉ commit/push khi được yêu cầu, rồi kiểm tra lượt CI runner sạch và xử lý sai khác môi trường nếu có.
