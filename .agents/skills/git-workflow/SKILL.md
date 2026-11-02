---
name: git-workflow
description: Kiểm tra thay đổi Git, tạo hoặc đặt tên nhánh, chuẩn bị commit và pull request trong dự án IoT khi người dùng yêu cầu.
---

# Quy trình Git

Đọc và tuân thủ AGENTS.md ở gốc repository. Áp dụng các bước phù hợp với thao tác người dùng yêu cầu; dùng skill không tự cấp quyền commit, push hoặc tạo pull request.

## Kiểm tra hiện trạng

- Chạy `git status --short --branch`, `git diff` và `git diff --cached`.
- Kiểm tra nội dung các file untracked liên quan vì chúng không xuất hiện trong diff thông thường. Không coi file untracked là dữ liệu bỏ đi.
- Xác định thay đổi thuộc yêu cầu, thay đổi không liên quan và dữ liệu nhạy cảm; giữ nguyên công việc sẵn có.

## Tạo hoặc đặt tên nhánh

- Khi được yêu cầu tạo nhánh tính năng, dùng `features/<tên-mô-tả>` với phần tên bằng kebab-case; ví dụ `features/postgresql-schema`. Không dùng tiền tố `codex/`. Nếu người dùng chỉ định tên khác, làm theo tên được yêu cầu.
- Kiểm tra tên nhánh có tồn tại trước khi tạo. Không tự ghi đè hoặc xóa nhánh trùng tên.
- Nếu thao tác bị chặn quyền, báo rõ nhánh chưa được tạo hoặc đổi tên.

## Xác minh thay đổi

- Chạy kiểm tra phù hợp nếu có; với repository chỉ có tài liệu hoặc schema, không giả định đã có backend, firmware hay lệnh build.
- Xem diff và danh sách file dự kiến stage để tìm secrets, khóa riêng, thông tin MQTT, dữ liệu khuôn mặt, file database và bản sao lưu. Không in giá trị bí mật vào báo cáo.
- Kiểm tra thay đổi schema/database ngoài ý muốn và thao tác có thể mất dữ liệu. Kiểm tra diff hoặc script dò secrets không thay thế phân quyền và kiểm tra độc lập.
- Báo kiểm tra thất bại hoặc chưa chạy được trước khi commit; không bỏ qua Git hooks.

## Chuẩn bị commit và pull request

- Chỉ stage khi phù hợp với yêu cầu; chọn rõ các file hoặc hunk liên quan, không gom thay đổi không liên quan bằng `git add .`.
- Kiểm tra lại `git diff --cached` trước khi commit. Dùng Conventional Commits và nhóm thay đổi theo mục đích.
- Chỉ commit, push hoặc tạo pull request khi được yêu cầu. Mô tả pull request theo thay đổi cuối cùng và kết quả xác minh thực tế.
- Với thao tác phá hủy dữ liệu hoặc lịch sử, cần cho phép rõ ràng đối với thao tác đó theo AGENTS.md; không coi yêu cầu commit thông thường là sự cho phép.

## Báo cáo

Nêu thay đổi, nhánh thực tế, kết quả kiểm tra và giới hạn còn lại. Nếu chuẩn bị commit, nêu các file hoặc thay đổi đã loại khỏi commit. Không báo commit, push hoặc tạo nhánh thành công khi thao tác chưa hoàn tất.
