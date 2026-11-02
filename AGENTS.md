# Hướng dẫn cho agent

## Bối cảnh dự án

- Đây là đồ án kiểm soát cửa bằng ESP32-S3, nhận diện khuôn mặt cục bộ và MQTT. Đọc [README.md](README.md) và tài liệu liên quan trong `docs/` trước khi thay đổi hành vi.
- Hiện repository chỉ có tài liệu kế hoạch. Không coi phần cứng, firmware, backend hoặc các lệnh build và test là đã tồn tại.
- Giữ tài liệu và thông báo hướng tới người dùng bằng tiếng Việt, trừ khi yêu cầu cụ thể có quy định khác.

## Khi thay đổi

- Giữ phạm vi theo yêu cầu; bảo toàn các thay đổi sẵn có. Khi triển khai, cập nhật tài liệu liên quan nếu thiết kế hoặc cách vận hành thay đổi.
- Kiểm tra phù hợp với thay đổi và báo rõ những gì chưa thể kiểm chứng, đặc biệt là thử nghiệm trên thiết bị thật.
- Không đưa mật khẩu, PIN, khóa truy cập, ảnh mặt hay mẫu sinh trắc học thật vào repository. Không coi nhận diện là chống giả mạo; chú ý hành vi khi mất mạng, mất điện và đồng bộ quyền khi thiết kế điều khiển cửa.
- Không commit, push hoặc thực hiện thao tác Git khác thay đổi repository trừ khi người dùng yêu cầu.

## Quy trình dùng lại

Các skill của dự án được đặt tại `.agents/skills/`: `code-review`, `debug` và `testing`. Codex có thể phát hiện và chọn skill phù hợp với công việc.
