# Face AI cho ESP32-S3

Harness cho ESP32-S3 N16R8, dựa trên API ESP-DL. Mã nguồn và cấu hình trong thư mục này được quản lý bằng Git; SDK, model, ảnh mẫu, môi trường Python và artifact được giữ cục bộ, không commit.

## Cách chạy

Từ gốc đồ án:

```sh
python3 scripts/firmware.py build face_recognition
python3 scripts/firmware.py verify face_recognition
python3 scripts/firmware.py build face_recognition --profile b2
```

Script chỉ build và kiểm tra artifact; không mở cổng serial, không nạp flash, không sửa eFuse. Không nhận tùy chọn `flash`.

Môi trường đã được chuyển từ phiên chat vào `.local/face-smoke-session/`. Khi clone đồ án trên máy khác, phải chuẩn bị lại môi trường sau; script sẽ báo thiếu SDK thay vì tự tải hoặc tự nạp thiết bị:

- ESP-IDF v5.4.3 tại `.local/face-smoke-session/esp-idf/`.
- ESP-DL tại `.local/face-smoke-session/esp-dl/`, commit và SHA-256 model ghi trong [manifest](../../docs/benchmarks/esp-face-source.json).
- Toolchain theo `tools/tools.json` của ESP-IDF; `IDF_TOOLS_PATH` trỏ vào `.local/face-smoke-session/idf-tools/`.
- Môi trường Python local hiện dùng `idf-tools/python_env/idf5.4_py3.9_env/`; script mới để `export.sh` tự chọn môi trường đã cài, không cố định Python minor. Có thể đổi vị trí SDK qua `IOT_SDK_ROOT` hoặc `IDF_PATH`/`IDF_TOOLS_PATH`. ESP-DL và ảnh mẫu vẫn dùng checkout cục bộ ở vị trí trên. Xem [build CMake/Ninja và CI](../../docs/how-to/build-va-ci.md).
- Ảnh mẫu `esp-dl/examples/human_face_recognition/faces/bill1.jpg` từ ví dụ chính thức, chỉ nằm trong `.local/`. Không đưa ảnh mặt hoặc embedding vào phần được Git theo dõi.

Sau khi tải SDK từ nguồn chính thức, chạy `install.sh esp32s3` với `IDF_TOOLS_PATH` như trên để dựng toolchain. Không dùng thư mục build sao chép từ máy/vị trí khác: CMake cache chứa đường dẫn tuyệt đối. Chạy script của đồ án để tạo build mới.

## Đầu ra

- Firmware: `.local/face-smoke-session/build/`, hiện sinh `face_ai.bin`. Verifier đọc `app_bin` từ `project_description.json` và kiểm tra kích thước theo giới hạn `ota_0` trong [cấu hình chung](../../config/firmware.json). Profile B2 dùng `build-b2/` và báo cáo riêng.
- Log: `.local/face-smoke-session/build-current.log`.
- Kiểm tra: `.local/face-smoke-session/verification-current.json` và `image-info-current.txt`.
- SDK config sinh tự động: `.local/face-smoke-session/sdkconfig`.
- Component tải bổ sung: `managed_components/` trong project, được `.gitignore` bỏ qua. `dependencies.lock` cũng sinh cục bộ vì chứa đường dẫn SDK tuyệt đối; phiên bản phụ thuộc đã kiểm tra được ghi trong báo cáo.

Ảnh mẫu và model được nhúng trong firmware; vì vậy cả firmware cũng phải được giữ ngoài Git. Chỉ lưu metadata/hash phục vụ đối chiếu.

## Phạm vi kiểm tra

Firmware dự kiến giải mã ảnh mẫu, phát hiện mặt, kiểm tra embedding MFN 512 chiều hữu hạn và chuẩn hóa; bỏ 5 lượt đầu rồi đo 20 lượt. Kết quả runtime xuất UART 115200. `SMOKE_PASS` chỉ xuất khi chạy trên thiết bị thành công; build PASS chưa chứng minh suy luận hoặc camera hoạt động.

Build mặc định chạy harness ảnh mẫu. Profile B2 khởi tạo camera OV3660 để đo phát hiện mặt và trích xuất đặc trưng. Cả hai profile chưa tích hợp LCD, âm thanh, Wi-Fi, database mặt hay đầu ra khóa. Trước bất kỳ lần nạp nào, đọc thông tin thiết bị và chuẩn bị bản sao lưu phù hợp ngoài Git.

Xem [báo cáo smoke](../../docs/benchmarks/esp-face-smoke.md) và [phân tích firmware kit](../../docs/benchmarks/vendor-kit.md).
