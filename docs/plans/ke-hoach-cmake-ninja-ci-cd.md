# Kế hoạch CMake, Ninja và CI/CD

Ngày: 15/11/2026. Phạm vi là hai ứng dụng thử nghiệm ESP32-S3 và Kit Console hiện có; chưa triển khai firmware điều khiển cửa. Không tự commit, push, tạo tag, phát hành hoặc nạp firmware.

## 1. Khảo sát và mốc kỹ thuật

Đã đọc AGENTS, README, README hai firmware, script build/verify, manifest model, lockfile, báo cáo face-smoke và tiến độ server riêng đến mục 17. Khi bắt đầu, `git status --short` trống; không có workflow CI được theo dõi trong Git.

- Hai project đã dùng CMake của ESP-IDF, không cần thay bằng build system tự viết. Giữ từng `CMakeLists.txt` độc lập; dùng `idf.py -G Ninja` làm lối vào, xuất `compile_commands.json`.
- Giữ ESP-IDF **5.4.3**, target **esp32s3**, pinout LCD/loa và cấu hình phân vùng hiện có. Không nâng IDF trong cùng thay đổi hạ tầng.
- Script cũ cố định Python 3.9 và SDK trong `.local/face-smoke-session`. Chuẩn hóa cho phép `IDF_PATH`/`IDF_TOOLS_PATH` bên ngoài; để `export.sh` chọn Python tương thích. Môi trường local hiện có vẫn dùng được.
- Kit Console có lockfile portable. Face-smoke có dependency local với đường dẫn tuyệt đối nên lockfile vẫn ngoài Git; cố định commit ESP-DL, phiên bản dependency registry trực tiếp và đối chiếu SHA-256 model. Chưa tuyên bố mọi dependency/toolchain đều bất biến hoặc binary tái lập từng byte.
- MariaDB là backend hiện hành; không khôi phục luồng SQLite/PostgreSQL lịch sử. Test chỉ dùng instance tạm.

## 2. Các bước và tiêu chí nghiệm thu

| Bước | Công việc/đầu ra | Điều kiện đạt |
| --- | --- | --- |
| 1 | Chuẩn hóa môi trường, build Ninja, version CMake | Hai firmware build/verify thành công; cache xác nhận Ninja, IDF 5.4.3 và đúng target; có compilation database |
| 2 | Kiểm tra host, portal, web và MariaDB | Core/portal đạt; TypeScript/Vite đạt; test tích hợp dùng database tạm, không phụ thuộc database thật |
| 3 | CI GitHub Actions | Chạy PR/push/thủ công; timeout, hủy lượt cũ cùng ref, quyền contents read, action ghim SHA; build hai firmware và các kiểm tra trên runner sạch |
| 4 | Artifact và truy vết | Tên artifact có commit; báo cáo có hash, phiên bản, dirty state; chỉ upload allowlist; retention 14 ngày; không có NVS, dump flash, token, ảnh mặt hoặc binary face-smoke |
| 5 | Hướng dẫn và bàn giao | Có lệnh local/CI, cách xử lý cache, giới hạn kiểm chứng, quy trình release/CD đề xuất và tiến độ có bằng chứng |

Thứ tự phụ thuộc: 1 → 2 → 3 → 4 → 5. Phiên này triển khai cấu hình và xác minh local; bước 3 chỉ được đánh dấu nghiệm thu sau lượt GitHub Actions thật khi người dùng yêu cầu đưa mã lên remote. Không push chỉ để lấy kết quả CI.

## 3. Thiết kế CI

Workflow `.github/workflows/ci.yml` có job host Ubuntu 24.04/Node 22.23.5 và matrix firmware `kit-console`, `face-smoke` trong image Espressif `v5.4.3`. MariaDB trên Ubuntu do apt cung cấp; phiên bản có thể khác MariaDB 10.6 local/hosting, không suy ra tương thích mọi patch hosting từ CI.

Firmware không cache thư mục build, sdkconfig hoặc lockfile local của face-smoke. Cache npm theo lockfile. Chỉ tối ưu cache SDK/component sau khi có baseline runner sạch; tránh tái dùng CMake cache mang đường dẫn tuyệt đối.

Các job CI không dùng production secrets. PR chạy qua `pull_request`, không dùng `pull_request_target`. Các action ghim commit đã đối chiếu repository chính thức; image IDF hiện ghim tag phiên bản, chưa ghim digest. Bước tăng độ tái lập tiếp theo là xác minh digest image và khóa tập Python/CMake/Ninja theo môi trường đã chạy thành công. Hướng bảo vệ workflow tham khảo [GitHub Secure use](https://docs.github.com/en/actions/reference/security/secure-use).

Artifact web chỉ là bản frontend, không phải gói deploy backend. Artifact kit gồm app/ELF và báo cáo; không tự kèm bootloader hoặc bảng phân vùng binary cho thao tác flash. Báo cáo có hash bootloader/partition đã build để đối chiếu, không chứng minh khớp bo. Face-smoke chỉ lưu metadata, vì firmware nhúng ảnh mẫu của hãng.

## 4. CD, phiên bản và secrets — đề xuất, chưa bật

1. Dùng SemVer cho từng ứng dụng; hiện `project(... VERSION 0.1.0)` ở cả hai firmware, npm web là 0.1.0. Khi phát hành, xác định component thay đổi, cập nhật phiên bản tương ứng và changelog; ghi commit, target, toolchain, config/dependency hash và SHA-256 app. Tag dự kiến `kit-console-vX.Y.Z`, `face-smoke-vX.Y.Z`; chỉ tạo khi được yêu cầu. Kiểm tra cơ chế báo version runtime riêng trước khi coi metadata build là version thiết bị đang báo.
2. Tách workflow release thủ công khỏi CI. Chỉ lấy artifact từ commit đã qua kiểm tra, rà soát nội dung và lưu manifest checksum; không rebuild âm thầm trong bước quảng bá artifact. Chưa tự tạo GitHub Release hay kích hoạt workflow release.
3. Backend: xác minh hosting hỗ trợ Node tiến trình dài, WebSocket/WSS, TLS, database/grants và health check. Sau đó mới thiết kế staging → phê duyệt môi trường → production; rollback code phải xét schema tương thích, backup và restore đã thử. Artifact frontend hiện tại không đủ để triển khai backend.
4. Firmware: Kit Console chưa có OTA; CD ban đầu là gói bàn giao được người vận hành chọn nạp. Mỗi lần phải xác minh đúng bo, backup ngoài repository, security/layout và vùng app; không dùng lệnh flash mặc định ghi bootloader/partition/NVS. Không triển khai OTA khi chưa thiết kế chữ ký, xác minh image, rollback và thử mất điện thật. Không tự bật Secure Boot/Flash Encryption hoặc sửa eFuse.
5. Secrets deploy đặt trong environment được bảo vệ, quyền tối thiểu, tách dev/staging/production và có kế hoạch xoay khóa. Ưu tiên OIDC nếu nhà cung cấp hỗ trợ. Không đưa Wi-Fi, PIN, token kit, database URL thật, ảnh/embedding vào source, build flags, cache, artifact hoặc log. CI hiện không cần secrets do người dùng cung cấp.
6. Branch protection/required checks và reviewer cho môi trường là cấu hình remote cần thiết lập riêng khi có yêu cầu. Không coi file workflow là đã bật các bảo vệ đó.

## 5. Phần cứng là cổng nghiệm thu riêng

Build/host test chỉ chứng minh biên dịch, cấu trúc image và hành vi mô phỏng. Bản build mới chưa kế thừa kết quả phần cứng của bản cũ. Kit Console cần kiểm lại Wi-Fi/portal, giữ token, thu hồi/đăng ký, LCD tiếng Việt, reconnect và tải dài; face-smoke cần runtime `SMOKE_PASS`, PSRAM và số đo suy luận. Camera, so khớp danh tính và điều khiển khóa chưa được kiểm chứng bởi các job này. Không coi nhận diện là chống giả mạo.

Các ca mất điện khi ghi NVS, restore backup và cập nhật quyền ngoại tuyến vẫn là bước riêng; chỉ thực hiện thao tác nạp khi người dùng yêu cầu rõ ràng.

## 6. Tiến độ 15/11/2026

Đã thêm môi trường build dùng chung, generator Ninja tường minh, compilation database, metadata build/verify, CI và hướng dẫn. Local đạt build/verify incremental và clean output cho cả hai firmware, core/portal, TypeScript/Vite và 29/29 test MariaDB tạm; chi tiết tại [báo cáo phiên](../tests/cmake-ninja-ci-2026-11-15.md). Chưa chạy GitHub Actions, chưa publish/deploy/flash. Bước tiếp theo là người dùng review rồi yêu cầu commit/push nếu muốn kích hoạt CI; sau lượt runner thật mới chốt digest/tool versions và required checks.
