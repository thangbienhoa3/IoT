# Hướng dẫn cho agent

## Bối cảnh dự án

- Đây là đồ án kiểm soát cửa bằng ESP32-S3, nhận diện khuôn mặt cục bộ và MQTT. Đọc [README.md](README.md) và tài liệu liên quan trong `docs/` trước khi thay đổi hành vi.
- Repository có tài liệu, schema/kiểm thử SQL, face-smoke và demo Kit Console. Đọc README và báo cáo tương ứng để biết phần đã triển khai; không coi build/host test là bằng chứng phần cứng đã hoạt động.
- Giữ tài liệu và thông báo hướng tới người dùng bằng tiếng Việt, trừ khi yêu cầu cụ thể có quy định khác.

## Khi thay đổi

- Giữ phạm vi theo yêu cầu; bảo toàn các thay đổi sẵn có. Khi triển khai, cập nhật tài liệu liên quan nếu thiết kế hoặc cách vận hành thay đổi.
- Kiểm tra phù hợp với thay đổi và báo rõ những gì chưa thể kiểm chứng, đặc biệt là thử nghiệm trên thiết bị thật.
- Không đưa mật khẩu, PIN, khóa truy cập, ảnh mặt hay mẫu sinh trắc học thật vào repository. Không coi nhận diện là chống giả mạo; chú ý hành vi khi mất mạng, mất điện và đồng bộ quyền khi thiết kế điều khiển cửa.
- Không commit, push hoặc thực hiện thao tác Git khác thay đổi repository trừ khi người dùng yêu cầu.

## Quy trình dùng lại

Khi làm phần Wi-Fi, portal cấu hình, kết nối server riêng hoặc web quản lý kit, đọc [kế hoạch kết nối server riêng](docs/plans/ke-hoach-ket-noi-server-rieng.md) trước. Đối chiếu tiến độ cuối tài liệu, trạng thái repository và bằng chứng kiểm thử trước khi tiếp tục; phân biệt phần mềm đã build/test với phần cứng chưa kiểm chứng. Sau mỗi phiên triển khai, cập nhật tiến độ, quyết định mới và bước tiếp theo trong tài liệu này. Giữ nguyên pinout màn hình và loa đã ghi trong kế hoạch.

Các skill của dự án được đặt tại `.agents/skills/`: `code-review`, `debug`, `testing` và `git-workflow`. Khi tạo hoặc đặt tên nhánh, chuẩn bị commit hoặc pull request theo yêu cầu, đọc [git-workflow](.agents/skills/git-workflow/SKILL.md). Codex có thể phát hiện và chọn skill phù hợp với công việc.

## An toàn Git và dữ liệu

### Bảo toàn repository

- Không loại bỏ hoặc ghi đè thay đổi sẵn có của người dùng. Kiểm tra `git status` và diff liên quan trước khi sửa file đã được Git theo dõi.
- Không chạy `git reset --hard`, `git clean -fd`, force push, xóa nhánh/tag hoặc viết lại lịch sử khi chưa được người dùng cho phép rõ ràng đối với thao tác đó.
- Không amend commit trừ khi người dùng yêu cầu rõ ràng.
- Bảo toàn file untracked; chỉ xóa khi người dùng cho phép rõ ràng.

### Commit

- Chỉ commit hoặc push khi người dùng yêu cầu. Chỉ stage thay đổi thuộc phạm vi công việc được yêu cầu.
- Không stage secrets, thông tin xác thực, khóa riêng, file database, bản sao lưu hoặc dữ liệu sinh trắc học thật.
- Ưu tiên commit nhỏ, nhóm theo mục đích; dùng Conventional Commits cho thông điệp commit.
- Không bỏ qua Git hooks.

### Bảo vệ dữ liệu

- Không xóa hoặc ghi đè file database, bản sao lưu hay dữ liệu người dùng khi chưa có cho phép rõ ràng cho thao tác đó.
- Không sửa cấu hình production hoặc secrets khi chưa được cho phép rõ ràng.
- Trước khi chạy migration, kiểm tra các thao tác có khả năng mất dữ liệu, gồm DROP, TRUNCATE, DELETE, thay đổi kiểu và loại bỏ cột; làm rõ ảnh hưởng trước khi thực hiện thao tác mất dữ liệu.

### Kiểm tra và báo cáo

- Xem lại diff cuối cùng, gồm các file mới liên quan, trước khi báo hoàn tất.
- Báo các file đã sửa, kiểm tra đã thực hiện, kiểm tra chưa chạy được và rủi ro còn tồn tại.

Đây là hướng dẫn cho agent, không phải cơ chế khóa bảo mật. Việc bảo vệ thực tế cần dựa thêm vào phân quyền filesystem/database, phê duyệt thao tác và branch protection được cấu hình riêng.
