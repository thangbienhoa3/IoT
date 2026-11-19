# Tài liệu đồ án

Điểm bắt đầu cho tài liệu thiết kế, hướng dẫn và bằng chứng kiểm thử. Nội dung viết bằng tiếng Việt; tên thư mục dùng chữ thường, tên file dùng kebab-case không dấu để dễ dùng trong URL và công cụ dòng lệnh.

## Đọc theo nhu cầu

| Nhu cầu | Điểm bắt đầu |
| --- | --- |
| Hiểu mục tiêu, kiến trúc | [Tổng quan](explanation/tong-quan.md), [nhận diện và truy cập](explanation/nhan-dien-va-truy-cap.md), [kết nối và vận hành](explanation/ket-noi-va-van-hanh.md) |
| Tra yêu cầu và hợp đồng hiện hành | [Đặc tả dự án](reference/dac-ta.md), [database MariaDB](reference/database.md), [giao thức Kit Console v1](reference/kit-console-protocol.md) |
| Chạy, chuyển dữ liệu, kiểm thử | [Hướng dẫn theo tác vụ](how-to/README.md) |
| Build CMake/Ninja và CI/CD | [Hướng dẫn](how-to/build-va-ci.md), [kế hoạch và tiến độ](plans/ke-hoach-cmake-ninja-ci-cd.md) |
| Triển khai MQTT, cloud và nhận diện khuôn mặt | [Kế hoạch chính mới](plans/ke-hoach-mqtt-cloud-va-nhan-dien.md): kiến trúc, topic/ACK, phân công song song và nghiệm thu |
| Thực hiện tuần đầu MQTT và LCD | [Kế hoạch 7 ngày](plans/ke-hoach-mqtt-cloud-7-ngay.md): 14 task, phụ thuộc, đầu ra, trạng thái và ma trận nghiệm thu; broker free không thẻ, domain Mắt Bão |
| Tra tiến độ Kit Console và kế hoạch cloud cũ | [Sổ tiến độ cũ](plans/ke-hoach-ket-noi-server-rieng.md), [cloud/WSS cũ](plans/ke-hoach-cloud-va-nhan-dien-khuon-mat.md): đã bị thay thế, chỉ dùng để tra cứu |
| Xem bằng chứng đã chạy | [Báo cáo kiểm thử](tests/README.md), [nghiên cứu và benchmark](benchmarks/README.md) |
| Tra phương án hoặc bản bàn giao cũ | [Tài liệu lịch sử](archive/README.md) |

Server Kit Console hiện dùng MariaDB; MQTT, nhận diện và điều khiển cửa là phần còn cần triển khai. Báo cáo kiểm thử theo ngày không thay thế hướng dẫn vận hành hiện hành. Build/host test, ACK của thiết bị và quan sát LCD thật là các mức bằng chứng khác nhau.

## Quy ước tổ chức

Áp dụng cách phân loại theo nhu cầu đọc của [Diátaxis](https://diataxis.fr/): giải thích (`explanation/`), tham chiếu (`reference/`), hướng dẫn tác vụ (`how-to/`); chỉ thêm tutorial khi có bài thực hành dẫn dắt đầy đủ. `plans/`, `tests/`, `benchmarks/` và `archive/` là phần bổ sung của dự án để lưu quyết định, tiến độ và bằng chứng, không phải các nhóm do Diátaxis quy định.

Theo [Google Documentation Best Practices](https://google.github.io/styleguide/docguide/best_practices.html), cập nhật tài liệu cùng thay đổi mã, giữ một nguồn hướng dẫn chính và dùng liên kết thay cho sao chép. README cạnh component giữ lệnh build/chạy của component đó. Tài liệu trong `docs/` cung cấp mục lục, bối cảnh và hợp đồng dùng chung. Đây là quy ước nội bộ tham khảo các nguồn trên, không phải chứng nhận tuân thủ tiêu chuẩn tổ chức.

- Tài liệu hiện hành: cập nhật khi thiết kế/cách vận hành đổi; ghi rõ phần dự kiến và phần đã triển khai.
- Kế hoạch: giữ tiến độ/quyết định có ngày và liên kết bằng chứng; không coi một đề xuất là tính năng đã có.
- Báo cáo: ghi ngày, phiên bản/commit/hash nếu có, môi trường, lệnh tái hiện, kết quả và phần chưa thử. Giữ snapshot lịch sử; thêm báo cáo mới khi chạy lại, không cập nhật hash cũ thành hash hiện tại.
- Tài liệu hết hiệu lực: chuyển `archive/`, ghi lý do và liên kết nguồn thay thế; không dùng làm runbook. Báo cáo cũ vẫn ở `tests/` vì còn giá trị truy vết.
- Dùng liên kết tương đối trong repository. Khi đổi vị trí, cập nhật liên kết đến và đi, cả README và `AGENTS.md`; giữ nguyên các đường dẫn/hash mô tả lần chạy lịch sử trong manifest.
- Chủ sở hữu bảo trì là người thay đổi component liên quan; hiện chưa có quy trình phê duyệt tài liệu riêng của tổ chức.

## Chọn nội dung đưa vào Git

| Loại nội dung | Quyết định | Vị trí/quy tắc |
| --- | --- | --- |
| Markdown do người viết: kiến trúc, đặc tả, protocol, hướng dẫn, kế hoạch, báo cáo, tài liệu lịch sử | Đưa vào commit cùng thay đổi liên quan | Các nhóm trong `docs/`, README cạnh component |
| JSON tóm tắt bằng chứng, manifest nguồn/model, phiên bản, kích thước, SHA-256 | Đưa vào commit sau khi rà soát | `docs/tests/*-evidence.json`, `docs/benchmarks/*.json`; giữ các file hiện có |
| Hình/sơ đồ minh họa đã biên tập, dữ liệu giả tối thiểu để tái hiện | Có thể commit sau khi kiểm tra nội dung, kích thước và quyền sử dụng | Đặt cạnh tài liệu liên quan; không ignore toàn bộ PNG/PDF/JSON |
| Log thô, serial/TAP, API dump, screenshot tự động, coverage và kết quả test mỗi lần chạy | Bỏ qua Git | Ưu tiên `.local/<component>/<session>/`; các thư mục output dự phòng ở `.gitignore` |
| Database chạy thật/test, bản dump/backup, flash/NVS thiết bị | Bỏ qua Git và bảo vệ truy cập riêng | `.local/` hoặc kho lưu trữ được kiểm soát bên ngoài repository |
| SDK/toolchain tải về, dependency, model weights, binary build và archive nhà bán | Bỏ qua Git | Giữ manifest nguồn/phiên bản/hash thay cho binary trong lịch sử Git |
| Mật khẩu, PIN, token, private key, ảnh mặt và embedding thật | Không đưa vào Git, kể cả trong báo cáo/log | Lưu ngoài repository hoặc vùng local được bảo vệ; ví dụ tài liệu chỉ dùng placeholder |

JSON được chương trình tạo ra vẫn có thể là bằng chứng cần quản lý phiên bản. Tiêu chí là giá trị truy vết và nội dung đã lọc, không phải chỉ phần mở rộng hoặc việc file được sinh tự động. Các JSON hiện có là snapshot báo cáo/manifest; không chuyển chúng sang ignore chỉ vì có thể tạo bằng script. Đường dẫn local, ID kit/MAC và IP trong bằng chứng cũ là metadata môi trường, không phải thông tin xác thực; rà soát và lược bỏ định danh không cần thiết trước khi công bố ra ngoài.

Theo [GitHub về ignore file](https://docs.github.com/en/get-started/git-basics/ignoring-files), `.gitignore` quản lý file chưa được theo dõi; không tự loại file đã tracked và không xóa bí mật khỏi lịch sử. Không dùng `git add -f` cho artifact hoặc secrets. Ignore không thay thế phân quyền, mã hóa hay backup độc lập. Thay đổi cấu trúc này không xóa/untrack dữ liệu và không tự stage/commit.

## Kiểm tra trước khi gửi thay đổi

1. Đọc diff, kiểm tra liên kết tương đối và nguồn thay thế cho tài liệu lịch sử.
2. Xác nhận báo cáo mô tả đúng phiên chạy; kiểm tra JSON hợp lệ và không chứa credential/dữ liệu sinh trắc học thật.
3. Dùng `git check-ignore -v <đường-dẫn>` để kiểm tra artifact; dùng `git status --short` để kiểm tra file dự định commit. Chỉ stage theo phạm vi yêu cầu, không stage toàn bộ workspace có thay đổi khác.
4. Kiểm tra `git diff --check`; với thay đổi chỉ tài liệu không coi đó là lần kiểm thử lại backend/firmware hoặc phần cứng.
