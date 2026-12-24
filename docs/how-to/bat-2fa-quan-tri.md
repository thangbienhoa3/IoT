# Bật xác thực hai lớp (TOTP) cho web quản trị Kit Console

Tài liệu này hướng dẫn cấu hình và vận hành 2FA TOTP bắt buộc cho mọi tài khoản quản trị Kit Console (mục 6.7 trong đặc tả audit bảo mật (lưu cục bộ)).

## Thông số kỹ thuật

- Chuẩn: RFC 6238 (HMAC-SHA1), 6 chữ số, chu kỳ 30 giây, chấp nhận lệch ±1 chu kỳ.
- Ứng dụng tương thích: Google Authenticator, Microsoft Authenticator, 2FAS, Aegis hoặc ứng dụng hỗ trợ TOTP chuẩn bất kỳ.
- Khóa TOTP của từng tài khoản (20 byte ngẫu nhiên) được mã hóa AES-256-GCM (IV 12 B + bản mã 20 B + tag 16 B = 48 B) trước khi lưu vào cột `admin_accounts.totp_secret` (`VARBINARY(64)`).
- Chống dùng lại mã: server cập nhật nguyên tử `admin_accounts.totp_last_step` và chỉ tạo phiên khi `affectedRows = 1`.
- Không có cờ bỏ qua TOTP cho môi trường dev hay test; không có mã dự phòng.

## 1. Sinh và bảo quản `KIT_TOTP_KEY`

`KIT_TOTP_KEY` là khóa mã hóa 32 byte (64 ký tự hex), dùng chung giữa CLI quản trị và server Kit Console.

Sinh khóa mới trên máy chủ (chỉ làm một lần khi triển khai mới):

```sh
openssl rand -hex 32
```

Hoặc bằng Node.js:

```sh
node -e "import('node:crypto').then(c => console.log(c.randomBytes(32).toString('hex')))"
```

Nguyên tắc cất giữ:

1. **Không** lưu `KIT_TOTP_KEY` trong repository Git, file mẫu, log terminal hoặc `.local/`.
2. Đặt khóa trong file môi trường ngoài repository (quyền `0600`, chỉ user vận hành backend đọc được) hoặc secret manager của máy chủ.
3. Tạo **một bản sao lưu mã hóa riêng** (ví dụ trình quản lý mật khẩu hoặc ổ USB mã hóa cất tách biệt).
4. Không dán khóa vào chat, ticket hay báo cáo kiểm thử.

Hành vi đóng khi lỗi (fail-closed):

- Khi đã có ít nhất một tài khoản đăng ký TOTP mà thiếu `KIT_TOTP_KEY`, server từ chối khởi động (`TOTP_KEY_REQUIRED`).
- Khi `KIT_TOTP_KEY` sai định dạng (không đủ 64 ký tự hex), server từ chối khởi động (`INVALID_TOTP_KEY`).
- Khi khóa đúng định dạng nhưng giải mã thất bại, server dừng ngay khi khởi động (`INVALID_TOTP_KEY`). Kiểm tra lại khóa từ bản sao lưu trước khi đặt lại tài khoản.

## 2. Yêu cầu đồng bộ thời gian (NTP)

Đồng hồ máy chủ **bắt buộc** đồng bộ NTP chính xác. TOTP chỉ chấp nhận cửa sổ ±1 chu kỳ (±30 giây); nếu đồng hồ máy chủ hoặc điện thoại lệch hơn 30 giây, ngay cả mã đúng vẫn bị từ chối.

Kiểm tra nhanh trạng thái đồng bộ trên Linux/macOS:

```sh
timedatectl status   # Linux (kiểm tra System clock synchronized: yes)
sntp time.apple.com  # macOS (chỉ kiểm tra độ lệch)
```

## 3. Thiết lập Google Authenticator trên web

**Chuẩn bị một lần trên máy chủ.** Dùng schema 12, đặt `KIT_TOTP_KEY` cho tiến trình backend và cấu hình đúng `KIT_WEB_ORIGIN`. Khi backend dừng, chạy lại `npm --prefix tools/kit-console run db:grant-local` bằng tài khoản quản trị DB với `KIT_DB_APP_USER` là người dùng runtime. Bước này cần quyền tạo view và cấp quyền, kể cả khi DB đã ở bản 12. Build web rồi khởi động lại backend. Chỉ mở đăng ký qua HTTPS hoặc localhost.

1. Đăng nhập bằng tên tài khoản và mật khẩu. Nếu chưa bật 2FA, trang sẽ hiện mã QR có hiệu lực trong 5 phút. Bạn chưa có phiên quản trị ở bước này.
2. Mở Google Authenticator, nhấn **+ → Quét mã QR**. Trên cùng điện thoại, mở **Không quét được? Nhập khóa thủ công**, rồi chọn khóa dựa trên thời gian. Không chia sẻ QR hoặc khóa.
3. Nhập 6 chữ số và chọn **Bật 2FA và đăng nhập**. Máy chủ lưu khóa đã mã hóa, thu hồi các phiên cũ và tạo phiên mới. Nếu QR hết hạn, đăng nhập lại và quét mã mới.
4. Đăng xuất rồi đăng nhập lại. Nhập mật khẩu và mã từ mục **Kit Console** trên điện thoại. Nếu mã vừa dùng vẫn còn hiển thị, chờ mã tiếp theo.

Ai biết mật khẩu trước khi bạn thiết lập lần đầu hoặc ngay sau khi reset đều có thể đăng ký điện thoại của họ. Hãy dùng mật khẩu riêng và hoàn tất đăng ký ngay khi tạo hoặc khôi phục tài khoản. Nếu nghi mật khẩu đã lộ, đổi mật khẩu trước khi mở lại dịch vụ. Web không cho đăng ký đè hoặc tắt 2FA.

### Đăng ký bằng CLI trên máy chủ

1. **Dừng backend** (CLI dùng chung named lock MariaDB với backend và migration).
2. Nạp biến môi trường `KIT_ADMIN_DATABASE_URL` (tài khoản DB quản trị có quyền ghi `admin_accounts`) và `KIT_TOTP_KEY` từ nơi lưu ngoài repo.
3. Chạy trên **terminal tương tác (TTY)** — lệnh tự từ chối nếu stdin là pipe hoặc không phải TTY:

```sh
npm --prefix tools/kit-console run admin -- totp-enroll <username>
```

4. Quét mã QR trên terminal bằng ứng dụng authenticator (hoặc nhập khóa thiết lập Base32 in kèm nếu không quét được).
5. Nhập **đúng 1 mã 6 chữ số** hiện tại từ ứng dụng để xác nhận:
   - Mã sai: CLI không lưu khóa và không thu hồi phiên hiện có.
   - Mã đúng: CLI mã hóa khóa lưu vào DB, ghi `totp_last_step` và **thu hồi toàn bộ phiên đăng nhập cũ** của tài khoản.
6. Xóa lịch sử màn hình terminal (`clear`) sau khi xong. **Không** chụp màn hình mã QR, khóa Base32 hoặc URI `otpauth://` vào báo cáo hay kho tài liệu.
7. Khởi động lại backend.

## 4. Đặt lại khi mất điện thoại (`totp-reset`)

Hệ thống không dùng mã dự phòng. Khi quản trị viên mất hoặc đổi điện thoại:

1. Dừng backend.
2. Đặt `KIT_ADMIN_DATABASE_URL` (lệnh `totp-reset` **không** cần `KIT_TOTP_KEY`).
3. Chạy:

```sh
npm --prefix tools/kit-console run admin -- totp-reset <username>
```

Lệnh xóa `totp_secret`, `totp_last_step` và thu hồi toàn bộ phiên của tài khoản. Sau khi reset, có thể thiết lập lại trên web hoặc CLI.

4. Chạy lại bước 3 (`totp-enroll <username>`) để gắn điện thoại mới, sau đó khởi động lại backend.

## 5. Quy trình khôi phục khi mất `KIT_TOTP_KEY`

Nếu mất cả `KIT_TOTP_KEY` lẫn bản sao lưu mã hóa (các khóa `totp_secret` trong DB không thể giải mã lại):

1. Dừng backend.
2. Sinh `KIT_TOTP_KEY` mới (mục 1), cập nhật vào cấu hình env ngoài repo và tạo bản sao lưu mã hóa mới.
3. Chạy `totp-reset <username>` cho **mọi tài khoản quản trị** trong bảng `admin_accounts`. Toàn bộ phiên hiện hành bị thu hồi.
4. Chạy `totp-enroll <username>` trên TTY cho từng tài khoản hoạt động để quét lại mã QR mới (mỗi tài khoản cần xóa mục Kit Console cũ trên ứng dụng xác thực trước khi quét mục mới để tránh nhầm).
5. Khởi động lại backend và kiểm tra đăng nhập thực tế cho từng tài khoản.

## 6. Giới hạn cần lưu ý

- TOTP chống rò rỉ mật khẩu đơn lẻ, **không** chống được tấn công trang giả mạo chuyển tiếp mã theo thời gian thực (real-time phishing relay).
- TOTP chỉ bảo vệ giao diện web quản trị; không bảo vệ kênh MQTT giữa backend/broker/kit.
- Tài khoản EMQX Cloud và Cloudflare phải bật 2FA riêng theo cơ chế của nhà cung cấp.
- Trước khi triển khai nâng cấp DB từ schema cũ lên schema 12, chạy `KIT_MIGRATION_UPGRADE=1 npm --prefix tools/kit-console run db:migrate` và cấp lại quyền cột bằng `db:grant-local` (hoặc tương đương). Tài khoản runtime chỉ được cấp `UPDATE (totp_last_step)` trên `admin_accounts`, chỉ được đặt khóa lần đầu qua view `admin_totp_enrollment` cho tài khoản active có khóa NULL.
