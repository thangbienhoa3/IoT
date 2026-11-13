# Kit Console — server và web quản lý

Bản demo LAN cho kit ESP32-S3, độc lập dịch vụ XiaoZhi. Node.js >=22.13 (đã chạy với 22.23.3; `node:sqlite` còn cảnh báo experimental). TypeScript strict, dependency ghim bằng package-lock. Không dùng database PostgreSQL của đồ án cửa.

Từ gốc repository:

```sh
npm ci --prefix tools/kit-console
npm run build --prefix tools/kit-console
npm start --prefix tools/kit-console
```

Mở `http://localhost:8080` trên laptop. Kit cấu hình địa chỉ `http://<IP-LAN-laptop>:8080`; router không được bật client isolation. Server listen `0.0.0.0`, có thể đổi `KIT_HOST`, `KIT_PORT`. Trang/API quản trị chỉ nhận yêu cầu loopback với Host hợp lệ, Origin cùng origin và token phiên trong RAM; kit dùng bearer token riêng. HTTP/WS dành cho LAN thử nghiệm, chưa mã hóa đường truyền; không mở port Internet.

SQLite nằm trong `.local/kit-console/console.sqlite`, token chỉ lưu hash ở server; thư mục cục bộ không đưa vào Git. Không đưa mật khẩu Wi-Fi vào backend. UI dùng polling 1,5 giây để lấy trạng thái, thiết bị dùng WebSocket.

## Chạy không cần bo

Mở terminal thứ hai:

```sh
npm run simulate --prefix tools/kit-console
```

Simulator tạo ID `sim-...`, in mã ghép nối tạm, giữ token trong RAM. Chọn kit trên web, nhập mã, gửi chữ. `SIMULATOR-0.1` và `simulated:true` trong log xác định đây là giả lập; `display_flushed` từ simulator không chứng minh phần cứng. Dừng simulator để thử offline. Dừng rồi chạy lại tạo kit mới; có thể xóa đăng ký mô phỏng cũ trên UI.

## Kiểm tra

```sh
npm run build --prefix tools/kit-console
npm test --prefix tools/kit-console
bash scripts/kit-console.sh test-core
```

Tests tích hợp dùng HTTP/WebSocket loopback và SQLite bộ nhớ/tạm riêng; không ghi đè DB đang chạy. Chi tiết đầu vào, mong đợi và bằng chứng tại [báo cáo](../../docs/tests/kit-console.md). Hợp đồng tại [protocol](../../docs/kit-console-protocol.md).
