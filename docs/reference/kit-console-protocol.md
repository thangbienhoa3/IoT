# Hợp đồng Kit Console v1

Bản demo LAN HTTP/WS. Hai phía mới, không tương thích giao thức dịch vụ XiaoZhi. Mọi JSON UTF-8; định danh dùng `[A-Za-z0-9_-]{1,64}`. ID kit thật `kit-<MAC hex>`, simulator `sim-...`. MAC không xác thực thiết bị.

## Đăng ký, ghép nối và xác thực

`POST /api/v1/register`, body `{"device_id":"kit-demo"}`. Thành công HTTP 200 trả `device_id`, `token` ngẫu nhiên 256 bit, `code` 8 chữ số và `expires_in:300`. Token không được đưa vào log/repository. Registry tối đa 100 kit. ID trùng trả 409; mất token cần quản trị xóa đăng ký rồi kit ghép nối lại.

Kit lưu token trước khi mở `ws://<server>/api/v1/device-channel?device_id=<id>`, header `Authorization: Bearer <token>`. Token thiếu/sai trả HTTP 401 trước upgrade; không gửi token qua query. Token pending được nâng quyền tại server sau ghép nối, giữ nguyên giá trị để không mất token khi rớt phản hồi. Server chỉ lưu SHA-256 token.

Frame đầu trong 5 giây:

```json
{"v":1,"type":"hello","boot_id":"boot-example","firmware":"0.1.0","ip":"192.168.1.20","session_id":""}
```

Server trả `welcome`, `v:1`, `session_id` ngẫu nhiên và `paired`. Với kit pending, có thêm mã `code` mới; mã trả lúc register có thể đã thay khi hello. LCD phải dùng mã welcome mới nhất. Mã hạn 5 phút, dùng một lần, tối đa 5 lần sai cho mỗi mã. Web gửi `POST /api/admin/pair` với `device_id`, `code`. Thành công gửi welcome `paired:true` trên cùng phiên; kit chuyển ONLINE. Pending hết hạn bị đóng phiên, reconnect nhận mã mới.

Kết nối mới thay kết nối cũ, cấp session mới. Frame ngoài hello phải có `v:1` và đúng session. JSON sai, binary frame, phiên sai, version sai hoặc type không hỗ trợ đóng socket với code 1008; tầng WS giới hạn frame 4096 byte. Firmware giới hạn phản hồi từ server 1024 byte và lắp lại các chunk thuộc cùng text frame; frame WebSocket bị phân mảnh độc lập ở cấp giao thức chưa được test trên bo.

## Heartbeat, lệnh và kết quả

Kit gửi `{"v":1,"type":"heartbeat","session_id":"..."}` mỗi 10 giây. Server xác nhận cùng type/session, cập nhật last_seen; quá 30 giây offline và đóng phiên. `status` cũng cập nhật last_seen. Backend restart giữ ghép nối/token; kit phải mở phiên mới. Lệnh chưa hoàn tất được đánh dấu `interrupted`, không tự phát lại.

Web quản trị gửi `POST /api/admin/devices/<id>/display`:

```json
{"request_id":"example-1","text":"Xin chào Việt Nam"}
```

Server gửi:

```json
{"v":1,"type":"display.set","session_id":"...","request_id":"example-1","text":"Xin chào Việt Nam","ttl_ms":5000}
```

- Text không rỗng/trắng, không NUL hoặc surrogate UTF-16 lẻ, tối đa 128 byte UTF-8. Font hỗ trợ Latin/tiếng Việt thông dụng, không đảm bảo mọi emoji.
- HTTP tiếp nhận trả `status:sent`; chưa phải đã hiển thị.
- Kit gửi `command.result` cùng v/session/request ID với `status:received`, sau đó `display_flushed` hoặc `failed`. Server timeout 5 giây; ACK muộn không đổi kết quả timeout.
- TTL trên kit được tính từ lúc nhận đủ message vào queue, không chứng minh deadline tuyệt đối từ server nếu đường truyền trì hoãn. Không dùng cơ chế này làm thời hạn cho lệnh điều khiển khóa.
- Retry cùng ID và text nhận lại kết quả đã lưu, không gửi lại; ID cùng nội dung khác trả `ID_CONFLICT` (409). Firmware cache 64 kết quả trong phiên.
- Kit offline/chưa ghép nối trả `OFFLINE` (409). Không giữ lệnh gửi sau. Tối đa 64 lệnh pending/kit, 256 toàn server; vượt trả `QUEUE_FULL`. Lịch sử lưu trong `device_commands`, không tự xóa; API demo trả 100 lệnh `display_text` mới nhất.

ACK flush chỉ xác nhận driver; simulator trả cùng ACK nhưng không có LCD thật.

## API quản trị và portal

- Quản trị: `GET /api/admin/session` lấy token RAM từ loopback, Host localhost/127.0.0.1/[::1]; Origin nếu có phải đúng origin. Các API khác yêu cầu `X-Admin-Token`. Không bật CORS. Chưa có tài khoản quản trị từ máy khác.
- `GET /api/admin/devices`: devices, tối đa 200 event trong RAM, 100 command gần nhất. Không trả token/hash/code/mật khẩu.
- `POST /api/admin/devices/<id>/reset`: thu hồi token/ghép nối, đóng phiên, token cũ không xác thực được; giữ hàng `devices`, quyền và sự kiện. Giữ lịch sử lệnh. UI có xác nhận trước khi xóa.
- UI lấy snapshot mỗi 1,5 giây; chưa triển khai WebSocket riêng cho UI.
- API portal chỉ mở khi AP bật và có `X-Portal-Token` nhúng trong trang cùng origin. `GET /api/v1/wifi/scan` xếp yêu cầu quét; đọc danh sách ở `GET /api/v1/status`. SSID tối đa 32 byte; password trống cho mạng mở hoặc 8–63 byte WPA Personal; chưa hỗ trợ Enterprise/captive login của router.
- `POST /api/v1/provision`: `ssid`, `password`, `server`, `reset_auth` tùy chọn. Server URL giới hạn HTTP IPv4 có port, không localhost/path/query/credentials. HTTP 202 nghĩa đã vào queue, không đảm bảo cấu hình thành công; theo dõi attempt_id và wifi/error qua status. Không gửi mật khẩu tới backend.

## Giới hạn vận hành

HTTP/WS không mã hóa; token có thể bị nghe lén trên LAN. Đăng ký mở giới hạn 100 bản ghi có thể bị chiếm ID/làm đầy nếu LAN không tin cậy. Bản này một người quản trị cho mục đích học; trước khi đưa Internet cần TLS, bảo vệ enrollment và tài khoản quản trị. Không thực hiện lệnh khóa hoặc truyền dữ liệu sinh trắc học.


## Lưu trữ chung với project

`device_id` là chính `devices.id` (text), không đổi sang UUID trung gian. `device_commands` giữ UUID hàng lệnh; `request_id` từ giao thức có UNIQUE(device_id,request_id). Loại `display_text` chỉ kiểm thử, không có bảng LCD/Wi-Fi riêng. `display_flushed` ánh xạ `acknowledged` + timestamp; timeout thành `expired`; disconnected/interrupted thành `failed` + error tương ứng. API giữ các tên kết quả v1. Server hiện chỉ gửi `display_text`, không gửi lệnh nhận diện chưa có adapter. Thiết bị disabled không được xác thực/đăng ký/ghép nối hoặc nhận lệnh mới.


Server MariaDB dùng bảng trong database đã cấu hình (không hardcode door schema); mọi Date/timestamp theo UTC. Giao thức kit v1 giữ nguyên. Mốc PostgreSQL đã được lưu trong commit `1e0140a`.
