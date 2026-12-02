# Face AI cho ESP32-S3

Harness cho ESP32-S3 N16R8, dựa trên API ESP-DL. Mã nguồn và cấu hình trong thư mục này được quản lý bằng Git; SDK, model, ảnh mẫu, môi trường Python và artifact được giữ cục bộ, không commit.

## Cách chạy

Từ gốc đồ án:

```sh
python3 scripts/firmware.py build face_recognition
python3 scripts/firmware.py verify face_recognition
python3 scripts/firmware.py build face_recognition --profile b2
python3 scripts/firmware.py build face_recognition --profile b3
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

- Firmware: `.local/face-smoke-session/build/`, hiện sinh `face_ai.bin`. Verifier đọc `app_bin` từ `project_description.json` và kiểm tra kích thước theo giới hạn `ota_0` trong [cấu hình chung](../../config/firmware.json). Profile B2/B3 dùng `build-b2/` và `build-b3/` với báo cáo riêng. Cả hai profile kiểm tra cấu hình DIO và header ảnh bằng `esptool image_info`.
- Log: `.local/face-smoke-session/build-current.log`.
- Kiểm tra: `.local/face-smoke-session/verification-current.json` và `image-info-current.txt`.
- SDK config sinh tự động: `.local/face-smoke-session/sdkconfig`.
- Component tải bổ sung: `managed_components/` trong project, được `.gitignore` bỏ qua. `dependencies.lock` cũng sinh cục bộ vì chứa đường dẫn SDK tuyệt đối; phiên bản phụ thuộc đã kiểm tra được ghi trong báo cáo.

Ảnh mẫu và model được nhúng trong firmware; vì vậy cả firmware cũng phải được giữ ngoài Git. Chỉ lưu metadata/hash phục vụ đối chiếu.

## Phạm vi kiểm tra

Firmware dự kiến giải mã ảnh mẫu, phát hiện mặt, kiểm tra embedding MFN 512 chiều hữu hạn và chuẩn hóa; bỏ 5 lượt đầu rồi đo 20 lượt. Kết quả runtime xuất UART 115200. `SMOKE_PASS` chỉ xuất khi chạy trên thiết bị thành công; build PASS chưa chứng minh suy luận hoặc camera hoạt động.

Build mặc định chạy harness ảnh mẫu. Profile B2 khởi tạo camera OV3660 để đo phát hiện mặt và trích xuất đặc trưng. Cả hai profile chưa tích hợp LCD, âm thanh, Wi-Fi, database mặt hay đầu ra khóa. Trước bất kỳ lần nạp nào, đọc thông tin thiết bị và chuẩn bị bản sao lưu phù hợp ngoài Git.

Xem [báo cáo smoke](../../docs/benchmarks/esp-face-smoke.md) và [phân tích firmware kit](../../docs/benchmarks/vendor-kit.md).

## B3.2 — FaceService qua UART0

Chạy `python3 scripts/firmware.py verify face_recognition --profile b3` để kiểm tra lại app đã build. Trên bo, mở UART0 ở 115200 baud, 8N1. Đợi `B3_READY`, gửi từng dòng tối đa 128 byte, kết thúc bằng LF, CR hoặc CRLF. Đợi `B3_DONE cmd=<lệnh> ok=0|1` trước khi gửi lệnh tiếp. Với `match`, `ok=1` xác nhận đã xử lý đủ số frame. Chỉ `status=MATCHED` xác nhận danh tính. Các trường `nearest_*` dùng để chẩn đoán.

Dùng `help` để xem lệnh. Kho chính nằm trong RAM, mặc định tối đa 32 mẫu và 5 mẫu/người. `selftest` kiểm tra ảnh mẫu trên kho tạm riêng. Với `match 10` trở lên, `B3_BATCH` ghi độ trễ, số mặt hợp lệ, heap và stack high-water mark. Để đo trạng thái ổn định, chạy `selftest` hoặc một lượt trích xuất thành công trước, giữ kho mẫu và chính sách cố định trong suốt các lượt `match 100`. `feat_loaded=1` xác nhận MFN đã trả về tensor hợp lệ. Ghi log thiết bị dưới `.local/` với `umask 077`.

Khi được phép nạp để nghiệm thu, kiểm tra `otadata` đang chọn `ota_0` theo quy trình của dự án. Lấy tên ảnh từ `app_bin` trong `build-b3/project_description.json`. Dùng `scripts/flash-kit-app-only.sh --port "$KIT_SERIAL_PORT" --image <app-bin> --confirm-app-only` cho harness B3. Khi khôi phục Kit Console bằng cùng script, bắt buộc thêm `--require-mqtt`. [Quy trình kiểm tra ô boot và bảo vệ flash](../../.agents/skills/esp32-s3-camera-ai/SKILL.md).

Sáu ca nghiệm thu trên ESP32-S3:

1. Kiểm tra `help`, từ chối `match 0`, `match 101`, đối số dư và dòng quá 128 byte. So sánh `list` trước/sau `selftest`, kỳ vọng `B3_SELFTEST PASS` và cùng `count`/`next_id`.
2. Đứng một mình, chạy `enroll u_a`, sau đó `match` ở vị trí khác. Kiểm tra `MATCHED` và đúng người/ID.
3. Thử người chưa đăng ký và khung trống. Kiểm tra `UNKNOWN` và `NO_FACE`, cùng `user=- tid=0`. Khung trống có `feat_ran=0`.
4. Đưa hai mặt hợp lệ vào khung. Với `policy reject`, kỳ vọng `MULTI_FACE feat_ran=0` khi match. Với `policy largest`, kiểm tra box được chọn và `feat_ran=1`. `enroll` phải trả `MULTI_FACE attempts=1` ở cả hai chính sách và giữ nguyên kho.
5. Thử `del <id>`, đăng ký lại và kiểm tra ID tăng. Dùng `deluser u_a` và `list` để kiểm tra mẫu đã xóa và `next_id` vẫn được giữ.
6. Khi MFN đã nạp và kho cố định, chạy `mem`, lặp `match 100` và chạy `mem` lại. Đối chiếu delta heap/PSRAM, `largest_dma`, `stack_hwm`, p50/p95 và số lỗi qua các lượt.
