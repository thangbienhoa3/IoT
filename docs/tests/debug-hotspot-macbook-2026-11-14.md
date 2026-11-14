# Debug hotspot Kit Console trên MacBook — 14/11/2026

## 1. Phạm vi và kết luận

Hiện tượng người dùng báo: MacBook kết nối hotspot kit lần đầu được, sau đó chuyển sang Wi-Fi khác; kết nối ở phiên sau có thể thất bại. Mục tiêu là giữ mật khẩu hotspot ổn định qua reboot, cho phép đổi trong web console và tăng độ ổn định của phiên cấu hình.

Báo cáo dựa trên trace tĩnh source và bằng chứng lịch sử; chưa tái hiện trên MacBook/bo trong phiên này. Chưa thay firmware, flash, NVS hoặc cấu hình mạng máy. Không kết luận mạng khác “chiếm sóng”: cần phân biệt AP bị đóng, client tự chuyển mạng và lỗi xác thực.

Hai cơ chế đã xác nhận trong code: mật khẩu AP đổi mỗi boot dù SSID giữ nguyên; AP đang mở sẽ bị đóng theo timer khi STA đã có IP. Đây là các nguyên nhân ứng viên phù hợp hiện tượng, chưa phải kết luận từ log tại thời điểm lỗi.

## 2. Bằng chứng và số liệu hiện có

| Nội dung | Giá trị từ code/báo cáo | Ý nghĩa |
| --- | --- | --- |
| SSID | `Kit-` + 4 ký tự cuối device ID | Giữ nguyên qua reboot cùng thiết bị; hậu tố ngắn có thể trùng giữa các kit |
| Mật khẩu AP | `random_hex(8)` = 16 ký tự hex, tạo ở `app_main` mỗi boot | MacBook có thể giữ mật khẩu cũ cho cùng SSID |
| Bảo mật AP | WPA2-PSK | Không đề xuất mở AP không mật khẩu |
| Client AP tối đa | 2 | Không có bằng chứng số client là nguyên nhân |
| Sau `GOT_IP` | deadline = hiện tại + 30.000 ms | `tick()` đặt portal=false khi LAN_READY hết hạn |
| Giữ BOOT | 3.000 ms; mở portal và đặt deadline +30.000 ms | Nếu đang LAN_READY, portal mở lại cũng chỉ còn khoảng 30 giây |
| Thử STA/candidate | 60.000 ms | Thất bại candidate có rollback cấu hình đã lưu |
| Retry STA | 1, 2, 4, 8, 16, 30 giây + jitter 0–250 ms | Là retry kit→router, không phải MacBook→kit |
| Kiểm thử lịch sử 12/11 | Scan thấy 11 mạng; nhận IP; rollback mạng giả 62,45 giây | Không đo độ ổn định hotspot MacBook |
| Kiểm thử LCD lịch sử | 100/100 ACK flush | Không dùng làm tỷ lệ thành công Wi-Fi |
| Phiên điều tra này | 0 lần thử trên bo, 0 lần đổi mật khẩu | Chưa có tỷ lệ lỗi, p50/p95 hoặc mức cải thiện thực đo |

Nguồn: [app.cpp](../../firmware/kit-console/main/app.cpp), [state.hpp](../../firmware/kit-console/core/state.hpp), [báo cáo phần cứng](kit-console-hardware-2026-11-12.md). Hàm `random_hex` tạo hai ký tự cho mỗi byte. Mở/đóng portal trong cùng boot không tự tạo mật khẩu mới; thay đổi diễn ra khi khởi động lại.

## 3. Phân tích nguyên nhân

### 3.1. Mật khẩu cũ với SSID giữ nguyên

Luồng có thể xảy ra: boot A tạo mật khẩu A → MacBook lưu mạng → reboot kit tạo mật khẩu B → MacBook thử mật khẩu A cho cùng SSID → xác thực thất bại. Đây là suy luận từ code; cần log AP và thao tác client để xác nhận. Nếu không reboot và chưa đổi mật khẩu, cơ chế này không giải thích được lỗi.

### 3.2. AP bị tắt theo thiết kế

`WifiMachine::got_ip()` đặt deadline 30 giây; `tick()` trong LAN_READY đóng portal khi hết hạn; `portal(false)` chuyển APSTA sang STA. MacBook mất AP rồi có thể kết nối mạng đã lưu khác. Vì vậy việc thấy MacBook chuyển mạng không đủ chứng minh macOS chủ động bỏ một AP còn hoạt động.

Ví dụ: kit nhận IP lúc t=10 giây thì AP sẽ đóng khoảng t=40 giây. Nếu người dùng đang nhập cấu hình trong khoảng đó, browser mất đường tới 192.168.4.1. Đây là ví dụ tính theo timer, không phải phép đo.

### 3.3. Các giả thuyết chưa xác minh

MacBook tự chọn mạng khác khi AP vẫn còn; APSTA đổi kênh khi STA kết nối router; scan đồng bộ làm task điều phối chờ; nguồn yếu/reboot, RSSI thấp hoặc client thứ ba. Không quy kết các yếu tố này khi chưa có log. Lỗi backend 8080 trước đây thuộc lớp khác, không chứng minh nguyên nhân rớt hotspot.

## 4. Phương án đề xuất

### 4.1. Mật khẩu cố định theo thiết bị

Tạo ngẫu nhiên 16 ký tự hex đúng một lần khi chưa có khóa `ap_password` trong namespace NVS ứng dụng; commit thành công rồi mới dùng. Các boot sau đọc lại. Không dùng một mật khẩu mặc định chung hoặc suy ra từ MAC. NVS lỗi thì báo lỗi rõ ràng, không tự sinh mật khẩu mới mỗi boot và không erase toàn NVS. NVS không mặc nhiên được mã hóa; đây là lưu trữ bền vững, không phải bảo vệ trước người đọc flash.

Giữ SSID hiện tại ở đợt sửa đầu để giảm thay đổi. Nếu phát hiện nhiều kit trùng SSID, cân nhắc tăng hậu tố trong một thay đổi riêng. `portal_token` tiếp tục đổi theo phiên; không biến token chống yêu cầu giả thành mật khẩu cố định.

### 4.2. Đổi mật khẩu trong web console

Ưu tiên trang cấu hình chạy trực tiếp trên kit tại 192.168.4.1; thêm mục “Mật khẩu hotspot”, hai ô nhập mới/xác nhận và nút áp dụng. Nếu “web console” là dashboard backend, bổ sung command có xác thực và ACK riêng ở giai đoạn sau; không gửi mật khẩu qua kênh HTTP/WS LAN hiện tại. Đề xuất bản đầu không phụ thuộc backend để khôi phục truy cập.

API dự kiến `POST /api/v1/hotspot/password`, xác thực phiên portal, yêu cầu mật khẩu hiện tại và giới hạn thử sai; chỉ nhận 8–63 ký tự ASCII in được, không NUL, không cắt chuỗi âm thầm. Không trả mật khẩu đã lưu qua status, không ghi URL/log/database backend. Thêm xác nhận hai lần ở UI; firmware vẫn tự validate.

Quy trình: validate → lưu bản pending có version vào NVS → trả thông báo “kết nối sẽ ngắt” → sau 5 giây áp cấu hình AP mới → đánh dấu active sau khi driver chấp nhận. Giữ bản active cũ để phục hồi khi áp driver lỗi. Khi mất điện giữa các bước, boot chọn bản active hợp lệ hoặc hoàn tất pending theo quy tắc đã kiểm thử; không dựa vào nhiều khóa ghi rời như thể một transaction. Nếu phản hồi bị mất, LCD hiển thị mật khẩu đang thực sự dùng để khôi phục. Sau đổi thành công, người dùng cập nhật mật khẩu mạng đã lưu trên MacBook.

### 4.3. Giữ portal ổn định

Tách timer STA retry khỏi timer portal; phân biệt portal mở do chưa cấu hình, do mất mạng và do người dùng giữ BOOT. Portal mở thủ công không bị `GOT_IP` đóng sau 30 giây.

Đề xuất timeout không hoạt động 10 phút, gia hạn bằng thao tác người dùng hợp lệ, không gia hạn bằng polling status tự động; giới hạn phiên 30 phút. Sau cấu hình thành công vẫn giữ AP ít nhất 120 giây để đọc kết quả; có nút “Hoàn tất và đóng hotspot”. Giao diện hiển thị thời gian còn lại và trạng thái Wi-Fi/router/backend riêng. Không hứa firmware ngăn được macOS chọn mạng khác. Tắt Auto-Join mạng khác chỉ là biện pháp thử đối chứng trên client, không phải sửa nguyên nhân firmware.

## 5. Trace cần bổ sung

Log có timestamp đơn điệu, boot ID, nguyên nhân bật/tắt AP, mode, kênh AP/STA, STA reason dạng số, AP client connect/disconnect, RSSI khi lấy được, kết quả driver/NVS và trạng thái portal. Callback chỉ đưa sự kiện vào queue; xử lý/log có giới hạn ngoài callback. Không ghi mật khẩu, token, SSID thật hoặc MAC client nguyên dạng vào báo cáo công khai.

Đồng bộ quan sát MacBook với UART kit: AP còn xuất hiện không; thời điểm rời mạng; xác thực thành công chưa; đã nhận DHCP chưa; HTTP 192.168.4.1 phản hồi không. Nếu AP tắt trước client rời thì ưu tiên timer/mode; nếu AP còn và không reboot thì kiểm tra client/kênh/RF; nếu reboot rồi auth fail thì kiểm tra mật khẩu cũ.

## 6. Output nghiệm thu định lượng — mục tiêu, chưa đo

| Phép thử | Cỡ mẫu | Tiêu chí đề xuất |
| --- | ---: | --- |
| Reboot không đổi mật khẩu | 30 boot | 30/30 giữ đúng credential; không công bố giá trị/hash mật khẩu |
| MacBook kết nối lại, có mạng khác đã lưu | 50 lần | Ít nhất 49/50 vào AP và HTTP; báo riêng thời gian xác thực, DHCP và HTTP |
| Thời gian từ chọn kết nối tới HTTP thành công | 50 lần | p95 ≤15 giây, đo tự động nếu có thể; lần fail ghi riêng, không loại khỏi tỷ lệ |
| Portal mở thủ công, STA đang có IP | 3 phiên ×10 phút, có thao tác trước timeout | 0 lần firmware tự đóng ngoài chính sách; ghi riêng mọi lần client rời |
| Đổi mật khẩu | 20 lần | 20/20 mật khẩu mới dùng được sau reboot; mật khẩu cũ không xác thực được sau áp dụng |
| Cắt nguồn lúc lưu/áp dụng | 10 lần mỗi điểm: trước commit, sau commit, trước áp AP | Mỗi lần boot có đúng một credential hợp lệ, LCD và AP nhất quán, không mất saved STA/token |
| Dừng backend | 5 lần | Không đóng AP chỉ vì backend lỗi |
| Quên mật khẩu, dùng BOOT/LCD | 5 lần | 5/5 lấy lại quyền cấu hình mà không erase NVS |

49/50 = 98% là ngưỡng smoke đề xuất, không chứng minh độ tin cậy 99,99%. Với n=50, p95 theo nearest-rank là mẫu thứ ceil(0,95×50)=48 sau sắp xếp thời gian thành công; luôn công bố số fail đi kèm. So sánh trước/sau bằng cùng MacBook, firmware, vị trí, nguồn, router và điều kiện Auto-Join; ghi phiên bản macOS. Không đưa số cải thiện phần trăm khi baseline chưa đo.

Mẫu output cần điền sau chạy: `firmware_sha, macos_version, test_id, attempts, successes, failures, ap_shutdowns, client_disconnects, dhcp_failures, http_failures, p50_ms, p95_ms`. Hiện tất cả kết quả mới là **chưa đo**, không điền 0 cho các trường chưa quan sát.

## 7. Thứ tự triển khai và giới hạn

1. Thêm trace và đo baseline, tái hiện cả cùng boot và sau reboot.
2. Tách timer portal, lưu credential bền vững và bổ sung UI/API.
3. Host test timer, NVS lỗi/credential migration, validation và pending recovery; build firmware.
4. Nạp có backup, chạy bảng nghiệm thu thật và đối chiếu log MacBook/kit.

Giữ nguyên pinout LCD/loa, saved Wi-Fi, token ghép nối và database. Phiên này chỉ viết báo cáo, không triển khai các bước trên; không có kết quả build hoặc phần cứng mới.


## 8. Triển khai phần mềm — 14/11/2026

Đã triển khai sau khi người dùng yêu cầu và kết nối board:

- Mật khẩu AP sinh một lần, commit khóa `ap_password` trong NVS; boot sau dùng lại. Lỗi đọc/ghi dừng rõ ràng, không tự erase cấu hình.
- Web portal có ô nhập/xác nhận mật khẩu mới; API có token phiên, giới hạn body 256 byte và validation 8–63 ASCII. Chỉ lưu cho boot tiếp theo, không đổi mật khẩu AP hiện hành hoặc tự reboot. Khác phương án pending ở mục 4: một khóa NVS là giá trị của boot sau; RAM giữ giá trị đang dùng. Không có chuỗi cập nhật driver giữa phiên.
- Portal giữ mở đến reboot, bỏ tự đóng sau GOT_IP. Đây là quyết định thay timeout 10/30 phút đề xuất để đáp ứng yêu cầu không tự ngắt khi nhập liệu. AP tiếp tục phát cả khi không có người dùng; ai biết mật khẩu có thể truy cập portal, không coi token nhúng trong trang là đăng nhập quản trị độc lập.
- Đổi cấu hình STA/rollback chỉ disconnect STA và dùng event barrier, không stop/start toàn Wi-Fi. APSTA vẫn dùng chung radio nên đổi kênh/scan có thể ảnh hưởng đường truyền; chưa bảo đảm không rớt khi submit cấu hình router. Không thể ép macOS giữ mạng hoặc loại trừ mất nguồn/nhiễu.
- Chưa thêm toàn bộ trace và command đổi mật khẩu từ dashboard backend; giao diện thay đổi là portal trực tiếp trên kit.

Kết quả mới: 10/10 nhóm kiểm thử core đạt (gồm giữ portal qua 1 giờ thời gian giả lập và đổi cấu hình); build ESP-IDF thành công, image size báo 1.127.734 byte. Thời gian giả lập không phải soak test 1 giờ trên bo. `git diff --check` đạt.

Bo xuất hiện ở `/dev/cu.usbmodem5C931537861`, nhưng esptool bị từ chối mở cổng: `Operation not permitted`. Dừng ở bước backup, chưa ghi flash, chưa thay NVS trên bo. Chưa có kết quả kết nối MacBook, DHCP, p95, mất nguồn hoặc kiểm tra mật khẩu mới trên phần cứng. Log build/backup ở `.local/kit-console/`, không đưa dữ liệu dump vào Git.

Bước tiếp theo: khôi phục quyền truy cập USB–UART, sao lưu và kiểm tra layout/OTA trước khi chỉ nạp app; chạy bảng mục 6 và kiểm tra đồng thời UART/MacBook. Bản backup trước phiên nạp chưa tạo được; tuyệt đối không ghi flash dựa trên một backup thất bại.


## 9. Sửa đăng ký và phục hồi token — 14/11/2026

Người dùng báo xóa đăng ký trên server rồi đăng ký lại thành công, sau đó gặp AUTH_REJECTED. Trace xác nhận: `reset_auth` hoặc đổi chuỗi server từng xóa token NVS khi GOT_IP, trong khi backend giữ token_hash. Đăng ký mới bị 409 ALREADY_REGISTERED, trước đây firmware gộp thành REGISTER_FAILED. Ngược lại, thu hồi phía server mà kit còn token cũ dẫn tới handshake 401. Chưa thu được HTTP response của lần lỗi người dùng, nên không coi trace này là log tái hiện chính xác phiên cũ.

Đã sửa:

- Lưu mạng/đổi IP giữ token. Bỏ checkbox reset_auth; backend firmware bỏ qua trường này từ trang cũ.
- Thêm `/api/v1/auth/retry` và `/api/v1/auth/recover`, đều yêu cầu token portal và đưa thao tác qua queue task điều phối. Không disconnect Wi-Fi/AP khi thực hiện hai thao tác.
- Retry dùng token hiện có. Recover yêu cầu xác nhận UI, gọi đăng ký mới nhưng giữ token cũ cho đến khi nhận token mới hợp lệ. Không erase NVS và không tự thu hồi trên backend. Thành công vẫn cần ghép nối mới.
- Phân biệt conflict, thiết bị disabled, registry full, HTTP forbidden, HTTP lỗi khác, phản hồi không hợp lệ và mạng/server tạm lỗi. Lỗi đăng ký cố định dừng tự thử tới khi người dùng can thiệp; lỗi mạng/server tạm thời giữ lịch thử lại 5 giây. AUTH_REJECTED vẫn chặn tự thử vô hạn, nhưng có nút retry ngay, không cần reboot.
- Backend runtime không đổi: vẫn từ chối ghi đè token bằng ID và token đã thu hồi không được dùng lại. Không sửa database đang chạy.

Kiểm chứng: 11/11 nhóm core đạt; PORTAL01 chạy JavaScript trong DOM giả đạt (submit mạng giữ đăng ký; thông báo conflict; cancel/confirm recover; retry). TypeScript/Vite và ESP-IDF build đạt; `git diff --check` đạt. Các test host không chạy adapter ESP-IDF/NVS hoặc sóng Wi-Fi thật.

Đã thêm AUTH01 tích hợp: duplicate trả 409 và token cũ còn hợp lệ → thu hồi → token cũ bị từ chối → cấp token mới → kết nối và ghép nối lại. **Chưa chạy được**: MariaDB tạm dừng trước test vì bind Unix socket bị Operation not permitted; không có số pass cho bộ tích hợp phiên này. Log `/tmp/kit-auth-tests.log`, `/private/tmp/kit-console-maria.IAUMvA/server.log`.

Chưa nạp bo hoặc thử NVS/HTTP/WebSocket thật sau thay đổi auth. Giới hạn còn lại: nếu server đã cấp token nhưng response mất hoặc NVS ghi thất bại, cần quản trị thu hồi rồi recover; chưa có giao dịch cấp token idempotent xuyên hai thiết bị. Không tự đăng ký lại sau 401 vì có thể bỏ qua ý định thu hồi của quản trị. Khi đổi địa chỉ sang server khác, người dùng phải kiểm tra đích và chủ động đăng ký lại.

Bước tiếp theo: chạy AUTH01 và toàn bộ test backend trong môi trường cho phép socket; sao lưu/nạp app theo layout đã kiểm chứng, thử giữ ghép nối khi đổi Wi-Fi/IP, HTTP409, thu hồi→401→retry/recover, reboot và kiểm tra hotspot vẫn truy cập được. Không kết luận lỗi trên board đã hết chỉ từ build.
