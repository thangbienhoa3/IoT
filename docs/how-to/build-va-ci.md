# Build bằng CMake/Ninja và chạy kiểm tra CI

Đọc [kế hoạch và giới hạn](../plans/ke-hoach-cmake-ninja-ci-cd.md). Chạy từ gốc repository. Hai project firmware dùng CMake ESP-IDF; `idf.py` cấu hình CMake và gọi Ninja, không cần chạy CMake chung ở gốc.

## Chuẩn bị môi trường

Cần ESP-IDF **v5.4.3** và toolchain `esp32s3` cài bằng `install.sh esp32s3` của SDK. CMake tối thiểu 3.16 theo project; Ninja/Python lấy theo môi trường IDF. Có thể dùng SDK local hiện có hoặc chỉ định SDK ngoài repository:

```sh
export IDF_PATH=/duong/dan/esp-idf
export IDF_TOOLS_PATH=/duong/dan/idf-tools
```

Cấu hình chung nằm trong [`config/firmware.json`](../../config/firmware.json). `IOT_SDK_ROOT` đổi thư mục chứa `esp-idf` và `idf-tools` mặc định. `IDF_PATH` và `IDF_TOOLS_PATH` chỉ định trực tiếp từng đường dẫn. SDK cài sẵn trong repo dùng `.local/face-smoke-session/`. `export.sh` chọn Python environment; không cần sửa script khi đổi Python minor. Script từ chối IDF khác v5.4.3. Tham số `CMAKE_POLICY_VERSION_MINIMUM=3.5` hiện giữ tương thích với dependency khi máy local dùng CMake 4; không nâng minimum CMake của project theo workaround này.

Face AI còn cần ESP-DL tại `.local/face-smoke-session/esp-dl`, commit `512ed0b0dc5f5320f3d9ca5a5aea189803f87f31`, model/ảnh mẫu như [README](../../firmware/face-ai/README.md). Checkout nguồn hãng đúng commit vào thư mục ignored này. Không đưa model/ảnh vào Git. Component Manager cần mạng lần đầu và quyền đọc thông tin tiến trình; không vá SDK để bỏ qua lỗi sandbox.

## Build và kiểm tra

Launcher `./iot` ở gốc repository là điểm vào chuẩn cho build và kiểm tra firmware trên file, chuyển nguyên đối số và mã thoát sang `scripts/firmware.py` (`0` thành công, `2` lỗi cú pháp hoặc `--profile` không hợp lệ, khác `0` cho lỗi tra cứu/build/kiểm tra). Xem cú pháp và ví dụ bằng `./iot --help` hoặc `./iot <lệnh> --help`.

| Lệnh | Tác dụng |
|---|---|
| `./iot test` | Chạy bộ local với MariaDB tạm. Thêm `--skip-mariadb` để bỏ qua database. |
| `./iot test host` | Chạy C++ với ASan/UBSan, portal và đo MQTT giả lập. Dùng `bash tests/host/run.sh` nếu chỉ cần C++. |
| `./iot test mqtt-cloud` | Chạy riêng P1–P14 trên EMQX Serverless thật qua `scripts/test-mqtt-cloud.sh`. Không chạy trong CI hay bộ local. |
| `./iot test database` hoặc `./iot test face-security` | Chạy toàn bộ test MariaDB tạm hoặc riêng nhóm xác thực khuôn mặt. |
| `./iot test access-notice` | Kiểm tra thông báo L1–L4. Cần ShellCheck trong PATH, Chromium, MariaDB và ESP-IDF. |
| `./iot test secure-boot` | Build và kiểm tra kích thước, chữ ký bootloader bằng khóa thử. |
| `./iot test live` hoặc `./iot test d7-full` | **Gửi lệnh đến hệ thống thật.** Truyền tham số verify như `--url` và `--device`. D7-full chạy 100 lượt cách nhau 72 giây. |
| `./iot server start`, `stop`, `restart`, `status`, `logs` | Gọi `kit-console-tunnel.sh` để quản lý backend và tunnel. `stop --all` dừng cả MariaDB local. |
| `./iot db start`, `status`, `admin` | Khởi động MariaDB local, kiểm tra kết nối hoặc mở phpMyAdmin trên loopback. |

**Kiểm tra ACL Cloud.** Dùng Node.js ≥ 22.13 và các gói trong `tools/mqtt-d22`. Kiểm tra `kit-test-a` và `kit-test-b` là ID thử, không gắn chốt thật. Host lấy từ `MQTT_TEST_HOST` hoặc trường `KIT_MQTT_HOST` trong `.local/kit-console/mqtt-backend.env`. Script chỉ dùng ba tài khoản thử, không dùng mật khẩu backend vận hành. Cấp `MQTT_TEST_A_PASSWORD`, `MQTT_TEST_B_PASSWORD` và `MQTT_TEST_BACKEND_PASSWORD` qua môi trường bảo mật. Nếu dùng chung mật khẩu thử, nhập ở lời nhắc ẩn hoặc cấp `MQTT_TEST_PASSWORD`.

Lệnh chỉ gửi JSON chứa nonce ngẫu nhiên, không retained. P12 đăng ký nhận ba loại bản tin của mọi kit, không ghi nội dung vào log. Xem `.local/mqtt-cloud.*/acl.log`. Mã thoát 0 khi đạt toàn bộ, 1 khi có lỗi và 2 khi thiếu điều kiện hoặc bằng chứng. Xem [ma trận MQTT](../tests/mqtt-security-review-2026-12-15.md).

### Chuyển từ các script cũ

| Lệnh cũ | Lệnh hiện tại |
|---|---|
| `bash scripts/face-ai.sh build-b2` | `./iot build face_recognition --profile b2` |
| `bash scripts/face-ai.sh build` hoặc `verify` | `./iot build face_recognition` hoặc `./iot verify face_recognition` |
| `bash scripts/kit-console.sh build` hoặc `verify` | `./iot build kit_console` hoặc `./iot verify kit_console` |
| `bash scripts/kit-console.sh test-core` | `bash tests/host/run.sh` (bao gồm cả hai bài OTA) |
| `bash firmware/kit-console/test/run-host.sh` | `./iot test host` |
| `bash scripts/test-face-security.sh` | `./iot test face-security` |
| `bash scripts/test-access-notice.sh` | `./iot test access-notice` |

`./iot db status` kiểm tra tiến trình MariaDB qua socket. Trên máy phát triển, `db start` chuẩn bị schema `door_local`, còn `server start` mặc định dùng `door_mqtt_local`. Dùng `./iot server status` để kiểm tra thêm backend, API health và tunnel.

### Build theo Logical ID

| Logical ID | Giá trị `--profile` hợp lệ | Thư mục đầu ra mặc định |
|---|---|---|
| `kit_console` | `mqtt`, `face`, `secure` | `.local/kit-console` |
| `face_recognition` | `b2`, `b3`, `b4` | `.local/face-smoke-session` |

```sh
./iot test host
./iot build kit_console
./iot build kit_console --profile face
./iot build face_recognition
./iot build face_recognition --profile b4
```

Các lệnh build gọi `idf.py -G Ninja`, xuất compilation database và tự verify artifact. Có thể tra cấu hình hoặc kiểm tra lại mà không build:

```sh
./iot info kit_console
./iot path kit_console --output
./iot verify kit_console --profile face
./iot verify face_recognition --profile b4
```

(Có thể gọi trực tiếp `python3 scripts/firmware.py ...` với cùng đối số; lệnh nội bộ `sdk-env` vẫn phục vụ `scripts/idf-env.sh`.)

Verifier đọc `app_bin`, tên project, phiên bản và target trong `build/project_description.json` hoặc `build-b2/project_description.json`. Thiếu metadata hoặc file app thì verify thất bại. Layout build của Face AI ghi `0x10000` trong `flasher_args.json`. Địa chỉ nạp app trên bo do script bảo vệ cố định tại `0x20000`. Cấm dùng offset từ metadata build để nạp.

Output mặc định là `.local/kit-console` và `.local/face-smoke-session`; mỗi nơi có `build/`, sdkconfig và báo cáo JSON. Có thể đặt `IOT_OUTPUT_ROOT` thành đường dẫn tuyệt đối đến thư mục output mới để kiểm tra clean config mà không xóa cache/config hiện có. Biến này chỉ đổi output; vị trí nguồn ESP-DL vẫn là `.local/face-smoke-session/esp-dl`. Dùng cùng giá trị khi chạy verifier. Không đưa output ra Git.

Nếu CMake báo khác generator/đường dẫn hoặc cần áp dụng defaults từ đầu, chọn một thư mục output mới thay vì xóa file có sẵn. `sdkconfig.defaults` không ép ghi đè mọi giá trị trong sdkconfig cũ; kiểm tra cấu hình thực tế và dùng build sạch để xác minh khả năng clone/build lại.

Chế độ `local` của `scripts/auto-test.sh` chạy hai kiểm tra sau trước host test (trừ khi chọn `--only-mariadb`):

```sh
python3 scripts/check_repository.py
python3 -m unittest scripts/test_firmware_registry.py -v
```

Web cần Node 22.23.5 (baseline CI; package yêu cầu >=22.13):

```sh
npm ci --prefix tools/kit-console
npm run build --prefix tools/kit-console
bash scripts/test-kit-mariadb.sh
npm audit --omit=dev --audit-level=high --prefix tools/kit-console
npm ci --prefix tools/mqtt-d22
npm test --prefix tools/mqtt-d22
```

Runner MariaDB mặc định dùng Homebrew MariaDB 10.6. Trên Linux đã cài MariaDB, chạy `MARIADB_BIN=/usr/bin bash scripts/test-kit-mariadb.sh`. Script tạo instance tạm riêng, chỉ Unix socket, tự dừng sau test và giữ dữ liệu/log thử nghiệm trong thư mục tạm. Không truyền database thật, không chạy bằng root. Xem vị trí log ở dòng cuối output; test dùng dữ liệu giả.

## GitHub Actions

[Workflow CI](../../.github/workflows/ci.yml) chạy trên mọi PR, khi push lên `main` (kiểm lại sau merge và tạo cache cho PR dùng chung) và khi được kích hoạt thủ công. Nhánh chưa có PR sẽ không tự chạy CI; nên mở Draft PR sớm.

- `lint` quét secret trong cây mã nguồn hiện tại bằng Gitleaks, chạy Cppcheck trên mã firmware `main/`, Ruff, ShellCheck (mức cảnh báo trở lên cho `./iot`, `scripts/*.sh`, `tests/host/run.sh`), kiểm tra repository (`check_repository.py`), pinout và registry/CLI `./iot`. ClangFormat 18 chỉ kiểm tra toàn bộ nội dung các file C/C++ được thêm hoặc thay đổi trong PR, bỏ qua font sinh tự động và thư mục build/dependency. File cũ được sửa trong PR có thể cần định dạng lại.
- `test` kiểm tra URL bên ngoài trong mã web, cài theo lockfile, build Kit Console và chạy toàn bộ `test/*.test.ts` với MariaDB tạm qua Unix socket. Job cũng chạy `tools/mqtt-d22/*.test.mjs`, `portal_test.mjs`, `tests/host/run.sh` (gồm `mqtt_test.cpp` với ASan/UBSan). Test lỗi hoặc `npm audit --omit=dev --audit-level=high` phát hiện lỗ hổng production mức cao trở lên trong Kit Console đều làm job thất bại.
- `firmware-face` luôn chạy trong `ci.yml`, build profile `face` trong `espressif/idf:v5.4.3` với cache `managed_components` và `ccache`. Verifier kiểm tra Kconfig đã sinh khi build rồi đọc linker map và kích thước ảnh app. Step Summary và artifact `verification-face` giữ số liệu IRAM, DIRAM và khoảng trống `ota_0`, kể cả khi vượt ngưỡng. Lỗi Kconfig, lỗi chuẩn bị dependency hoặc lỗi link có thể xảy ra trước khi có số liệu. Việc nghiệm thu runtime dùng [cổng UART cục bộ](../../firmware/kit-console/README.md#kiểm-tra-bộ-nhớ-trên-bo-thật).

Giới hạn thời gian là 15 phút cho `lint`, 20 phút cho `test`, 45 phút cho `firmware-face` và 5 phút cho `ci-ok`. [Dependabot](../../.github/dependabot.yml) kiểm tra hằng tuần và mở PR khi có bản cập nhật GitHub Actions hoặc npm trong `tools/kit-console` và `tools/mqtt-d22`.

Ba job `lint`, `test`, `firmware-face` chạy độc lập. Gitleaks kiểm tra snapshot checkout, nên secret đã bị xóa khỏi snapshot cần được phát hiện bằng lượt quét lịch sử riêng. Cppcheck chạy thiếu cấu hình biên dịch ESP-IDF nên độ bao phủ thấp hơn build thật.

Job tổng `ci-ok` chạy sau `lint`, `test` và `firmware-face` để xác nhận cả ba đều đạt. Đây là check duy nhất nên đặt bắt buộc khi bật ruleset cho `main` (`Require status checks` → `ci-ok`). Việc bật ruleset do chủ repo tự thực hiện trên GitHub.

`build_context` trong JSON ghi tên project và app binary từ metadata, revision/dirty state tại lúc verify, IDF, version app, phiên bản CMake/Ninja/compiler và hash config/lockfile. Verify độc lập trên binary cũ chỉ xác minh binary đó. Không upload nguyên `.local`, sdkconfig, cache, source ESP-DL, flash/NVS, database, backup hoặc raw log vận hành. Không công bố artifact chứa dữ liệu mặt.
