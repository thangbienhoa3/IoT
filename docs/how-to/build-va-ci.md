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

```sh
bash scripts/kit-console.sh test-core
node "$(python3 scripts/firmware.py path kit_console)/test/portal_test.mjs"
python3 scripts/firmware.py build kit_console
python3 scripts/firmware.py build face_recognition
python3 scripts/firmware.py build face_recognition --profile b2
```

Các lệnh build gọi `idf.py -G Ninja`, xuất compilation database và tự verify artifact. Có thể kiểm tra lại mà không build:

```sh
python3 scripts/firmware.py verify kit_console
python3 scripts/firmware.py verify face_recognition
python3 scripts/firmware.py verify face_recognition --profile b2
```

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
```

Runner MariaDB mặc định dùng Homebrew MariaDB 10.6. Trên Linux đã cài MariaDB, chạy `MARIADB_BIN=/usr/bin bash scripts/test-kit-mariadb.sh`. Script tạo instance tạm riêng, chỉ Unix socket, tự dừng sau test và giữ dữ liệu/log thử nghiệm trong thư mục tạm. Không truyền database thật, không chạy bằng root. Xem vị trí log ở dòng cuối output; test dùng dữ liệu giả.

## GitHub Actions

[Workflow CI](../../.github/workflows/ci.yml) chạy trên PR, push và khi được kích hoạt thủ công.

- `stage1-source-verification` quét secret trong cây mã nguồn hiện tại bằng Gitleaks, chạy Cppcheck trên mã firmware `main/`, Ruff, ShellCheck (mức cảnh báo trở lên), kiểm tra pinout và registry. ClangFormat 18 chỉ kiểm tra toàn bộ nội dung các file C/C++ được thêm hoặc thay đổi trong PR, bỏ qua font sinh tự động và thư mục build/dependency. File cũ được sửa trong PR có thể cần định dạng lại.
- `stage2-web-and-host-sanitizers` kiểm tra URL HTTP(S) dạng literal trong mã web, cài dependency theo lockfile và build Web Console. Chạy lại test OTA với `bash tests/host/run.sh` trên máy có trình biên dịch C++17 hỗ trợ ASan/UBSan.

Hai job chạy độc lập. Gitleaks kiểm tra snapshot checkout, nên secret đã bị xóa khỏi snapshot cần được phát hiện bằng lượt quét lịch sử riêng. Cppcheck chạy thiếu cấu hình biên dịch ESP-IDF nên độ bao phủ thấp hơn build thật. Build firmware, MariaDB, tạo artifact và kiểm thử trên bo vẫn dùng các quy trình riêng.

`build_context` trong JSON ghi tên project và app binary từ metadata, revision/dirty state tại lúc verify, IDF, version app, phiên bản CMake/Ninja/compiler và hash config/lockfile. Verify độc lập trên binary cũ chỉ xác minh binary đó. Không upload nguyên `.local`, sdkconfig, cache, source ESP-DL, flash/NVS, database, backup hoặc raw log vận hành. Không công bố artifact chứa dữ liệu mặt.
