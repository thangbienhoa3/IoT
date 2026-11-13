# Thử nghiệm khuôn mặt và firmware bộ kit

- [Smoke test Espressif](esp-face-smoke.md): kết quả build và giới hạn kiểm chứng.
- [Manifest model Espressif](esp-face-source.json): commit nguồn, dung lượng và SHA-256.
- [Database mặt Espressif đến từng byte](esp-face-database.md): dung lượng mẫu, ảnh, bố trí file/RAM, truy vấn và giới hạn cần xử lý.
- [Phân tích firmware nhà bán](vendor-kit.md): phiên bản thật, phân vùng, luồng camera và pinout.
- [Manifest file nhà bán](vendor-kit-files.json): file gốc, dung lượng, SHA-256 và trang nguồn.
- [Cách build lại](../../firmware/face-smoke/README.md).

## Bố trí dữ liệu sau khi chuyển

| Nội dung của phiên chat | Vị trí trong đồ án | Git |
| --- | --- | --- |
| Harness C++, CMake, cấu hình mặc định | `firmware/face-smoke/` | Có thể quản lý phiên bản |
| Script build và kiểm tra | `scripts/face-smoke.sh`, `scripts/verify-face-smoke.py` | Có thể quản lý phiên bản |
| Báo cáo, manifest, hash | `docs/benchmarks/` | Có thể quản lý phiên bản |
| ESP-IDF, ESP-DL, toolchain, Python, cache | `.local/face-smoke-session/` | Bỏ qua |
| Build/log/config cũ và mới, ảnh mẫu | `.local/face-smoke-session/` | Bỏ qua |
| Binary/ZIP/source giải nén của nhà bán | `.local/vendor-kit/` | Bỏ qua |
| Bản gốc tải bằng trình duyệt | `.local/vendor-kit/downloads/` | Bỏ qua |

Thư mục `.local/` giữ dữ liệu cục bộ; không được dùng `git add -f` để đưa vào lịch sử. `.gitignore` không mã hóa hay hạn chế truy cập file: bản sao lưu thiết bị có thể chứa thông tin Wi-Fi/token và cần bảo vệ riêng. Không thêm dữ liệu thật vào báo cáo.

Các script cũ (`prepare.py`, `build.sh`, `verify.py` trong `.local/face-smoke-session/`), build và log gốc được giữ làm bằng chứng lịch sử; không dùng chúng để chạy lại. Đường dẫn `/private/tmp/` trong đó mô tả lần chạy trước. Script hiện hành trong `scripts/` dùng vị trí của repository và đã tạo build mới thành công. Chuyển dữ liệu không đồng nghĩa đã kiểm thử lại trên thiết bị.

[Quy ước tài liệu và chọn nội dung vào Git](../README.md#chọn-nội-dung-đưa-vào-git). Các JSON manifest ở đây được quản lý phiên bản; model/binary/log được lưu ngoài Git.
