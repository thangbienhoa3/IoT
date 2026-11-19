# Kế hoạch cloud và nhận diện khuôn mặt trên ESP32-S3

> **Hết hiệu lực từ 16/11/2026 theo yêu cầu người dùng.** Kế hoạch triển khai thay thế: [MQTT, cloud và nhận diện](ke-hoach-mqtt-cloud-va-nhan-dien.md). Không tiếp tục phương án WSS trực tiếp trong tài liệu này. Nội dung giữ tại đường dẫn cũ để bảo toàn căn cứ và liên kết; các kiểm tra hosting bên dưới vẫn là bằng chứng lịch sử, không phải nghiệm thu MQTT.

Ngày: 16/11/2026. Trạng thái: đề xuất để triển khai, chưa deploy, chưa nạp board trong phiên lập kế hoạch. Phạm vi: Kit Console cloud và nhận diện cục bộ bằng model Espressif có sẵn. Không huấn luyện model; không tự mở rộng sang điều khiển khóa thật, PIN, âm thanh hoặc OTA.

## 1. Hiện trạng và đích nghiệm thu

| Phần | Hiện trạng đã đối chiếu | Đích của đợt này |
| --- | --- | --- |
| Web/backend | React/Vite + Fastify + MariaDB; quản trị chỉ loopback; thiết bị dùng HTTP/WS LAN | Đăng nhập quản trị từ Internet; xem trạng thái, ghép nối và gửi chữ LCD qua HTTPS/WSS |
| Firmware kết nối | Portal/Wi-Fi/token/heartbeat; validator hiện giới hạn HTTP IPv4 có port | Tên miền, HTTPS/WSS có xác minh chứng chỉ, reconnect và chuyển server có chủ đích |
| Model khuôn mặt | Face smoke build được; MSR/MNP S8 V1 + MFN_S8_V1, embedding 512 float; chưa có bằng chứng runtime camera/nhận diện | Camera thật → phát hiện → căn chỉnh → embedding → so khớp mẫu cục bộ → người đã đăng ký/người lạ |
| Phần cứng | ESP32-S3, flash 16 MiB, PSRAM 8 MiB đã được đọc ở phiên trước | Kiểm tra lại đúng board, sensor ID, layout và bộ nhớ trước tích hợp/nạp |

Nguồn: [kế hoạch server riêng](ke-hoach-ket-noi-server-rieng.md), [giao thức](../reference/kit-console-protocol.md), [smoke](../benchmarks/esp-face-smoke.md), [database mẫu](../benchmarks/esp-face-database.md), [pinout vendor](../benchmarks/vendor-kit.md). Báo cáo lịch sử không thay thế việc đo firmware mới trên board.

Phát hiện mặt chỉ xác định vị trí mặt; nhận diện cần đăng ký mẫu và so khớp danh tính. Model có sẵn không có sẵn danh tính của người dùng. Không cam kết độ chính xác hoặc độ trễ trước khi đo thực tế; nhận diện không tự chống giả mạo bằng ảnh/video.

## 2. Kiến trúc đề xuất và giới hạn

- Giữ backend/web hiện có và MariaDB; một tiến trình backend vì phiên WebSocket và named lock đang gắn với một instance. Không bật nhiều replica khi chưa thiết kế lại.
- Đích cloud cần chạy Node.js liên tục, hỗ trợ WebSocket và lưu MariaDB bền vững. Nếu gói Mắt Bão chỉ hỗ trợ PHP/static thì chưa đủ cho backend hiện tại; có thể giữ frontend ở hosting và đặt backend ở VPS, nhưng ưu tiên cùng origin để giảm cấu hình.
- Reverse proxy kết thúc TLS; backend/DB chỉ mở nội bộ theo cấu hình triển khai. Chỉ tin proxy đã cấu hình, không tin tùy ý header forwarded. Đăng ký thiết bị public cần cửa sổ/mã cho phép hoặc cơ chế tương đương và giới hạn tốc độ; không để endpoint đăng ký mở bị chiếm ID/làm đầy registry.
- Nhận diện chạy tại board; mặc định không upload ảnh hay embedding lên cloud. Cloud quản lý mã người dùng, lệnh và sự kiện tối thiểu. Mẫu thật lưu ngoài Git; bảo vệ và vòng đời mẫu phải được thiết kế khi bật lưu bền vững.
- Giữ WebSocket cho Kit Console trong đợt này. MQTT trong đặc tả đồ án là công việc riêng, không chuyển giao thức đồng thời khi chưa có yêu cầu.
- Cloud và nhận diện phải ghép vào một firmware cuối cùng. Hai binary độc lập không chạy đồng thời trên một board; các ô OTA chỉ chứa các phiên bản app, không phải hai ứng dụng chạy song song.

## 3. Luồng A — đưa Kit Console lên cloud

| Mốc | Công việc | Điều kiện đạt |
| --- | --- | --- |
| A0 | Chốt nhà cung cấp/gói, quyền triển khai, tên miền, Node.js/WebSocket/DB và nơi giữ secrets; xác định dữ liệu cần mang từ local | Có đích triển khai cụ thể và đường kết nối thiết bị; không gửi secrets vào chat/Git |
| A1 | Tách cấu hình local/cloud; triển khai đăng nhập một quản trị viên, băm mật khẩu, phiên có hạn/đăng xuất, cookie an toàn, bảo vệ CSRF/origin và giới hạn thử đăng nhập/đăng ký | Truy cập chưa đăng nhập bị chặn; không thể lấy admin token tự do qua endpoint phiên cũ; local vẫn dùng được |
| A2 | Chuẩn bị gói chạy backend/web, reverse proxy TLS/WS, health/readiness, restart, log không chứa token; DB runtime quyền tối thiểu và sao lưu | Simulator ghép nối/gửi LCD qua HTTPS/WSS; restart giữ dữ liệu; thử khôi phục vào DB riêng |
| A3 | Bổ sung firmware: URL tên miền/HTTPS, DNS, CA bundle, đồng bộ thời gian cho kiểm tra chứng chỉ, WSS, retry; xử lý token gắn với đúng đích server | Không bỏ qua kiểm tra CA/hostname; CA sai/chứng chỉ không hợp lệ bị từ chối; lỗi DNS/giờ/TLS có trạng thái rõ |
| A4 | Cutover dữ liệu có backup nếu giữ ghép nối; hoặc đăng ký mới có chủ đích trên cloud. Không tự xóa NVS/DB để sửa lỗi | Board nối cloud; điều khiển từ mạng khác; mất mạng/restart/revoke/re-pair hoạt động đúng |

Không mở cổng backend LAN bằng port forwarding để thay cho xác thực/TLS. Không đưa phpMyAdmin development server hay root mật khẩu trống lên cloud. Migration chỉ chạy theo phương án đã xem xét trên đích phù hợp; không tự chạy DDL vào DB đang có dữ liệu.

## 4. Luồng B — tích hợp model và camera

| Mốc | Công việc | Điều kiện đạt |
| --- | --- | --- |
| B0 | Giữ ESP-IDF 5.4.3, phiên bản/hash ESP-DL/model đã ghim; đối chiếu board/backup/layout. Chuẩn bị cách kiểm thử model không ghi đè layout đang dùng ngoài ý muốn | Có artifact và kế hoạch vùng ghi hợp lệ; không dùng lệnh flash mặc định của face-smoke lên layout Kit Console |
| B1 | Chạy smoke ảnh mẫu trên board; kiểm tra detect/embedding hữu hạn và chuẩn hóa, đo p50/p95 và heap | Có log runtime SMOKE_PASS; build PASS không thay cho bước này |
| B2 | Driver camera theo pinout đã đối chiếu; đọc sensor ID, xác minh màu/hướng/định dạng; bắt đầu một framebuffer và độ phân giải thấp phù hợp | Camera cấp frame ổn định, giải phóng buffer đúng; thử không mặt/một mặt/nhiều mặt |
| B3 | Đóng gói face service: detect → landmark/căn chỉnh → MFN → matching. Enrollment cần thao tác rõ ràng, một mặt đạt chất lượng; inference không tự thêm mẫu | Mẫu đăng ký dùng được ở lần chụp khác; trả danh tính ổn định hoặc unknown; không log vector/ảnh |
| B4 | Thiết kế kho mẫu và ánh xạ template_id → user_id bền vững; model/version/checksum, giới hạn số mẫu, xử lý đầy/lỗi ghi và khởi động lại; không tự format khi mount lỗi | Kiểm thử ID sau xóa/thêm/reboot, file hỏng và lỗi I/O; lỗi dữ liệu không tạo kết quả nhận diện hợp lệ |
| B5 | Tách inference khỏi task mạng/LCD; queue hữu hạn, chỉ giữ frame cần thiết; thử nhiều lần, ánh sáng/góc/khoảng cách, tải đồng thời Wi-Fi/TLS | Báo nhận đúng/từ chối nhầm/nhận nhầm; p50/p95 toàn luồng, heap nội/PSRAM/khối trống lớn nhất; không watchdog hoặc mất heartbeat |

Chọn MFN_S8_V1 trước; chưa đổi MBF hoặc model khác cho đến khi đo ngân sách bộ nhớ/thời gian. Đề xuất demo đầu 3–5 người, 1–3 mẫu/người; tăng quy mô sau đo, không coi đây là sức chứa được bảo đảm.

Lưu ý bắt buộc: phân tích [database mẫu](../benchmarks/esp-face-database.md) đã phát hiện query ở commit ghim có thể trả vị trí danh sách thay vì ID bền vững sau xóa. Phải tái hiện bằng test và sửa/bao lớp matching đáng tin cậy; không ánh xạ trực tiếp kết quả đó thành user_id/quyền. Ưu tiên matcher có ID rõ ràng và test tái hiện trước khi dùng dữ liệu thật.

Layout Kit Console có mỗi ô app `0x3f0000` byte, còn face-smoke dùng app 8 MiB và offset khác. Build tích hợp phải kiểm tra kích thước app/model, tensor và kho mẫu; không giả định hai bản build riêng vừa đồng nghĩa bản ghép vừa. Phân vùng assets đang có không được coi là vùng trống. Nếu phải đổi layout, lập kế hoạch backup/khôi phục/migration riêng trước thao tác ghi.

## 5. Hợp đồng ghép hai luồng

Chốt trước khi sửa hai phía, cập nhật vào tài liệu giao thức khi triển khai. Các tên dưới đây là đề xuất, chưa phải API có sẵn:

| Thông điệp | Nội dung và quy tắc |
| --- | --- |
| capabilities/status | Phiên bản firmware/model, camera/face ready, dung lượng còn lại; backend không gửi lệnh face cho firmware chưa hỗ trợ |
| face.enroll | request_id, session_id, user_id, thời hạn cửa sổ đăng ký; chỉ quản trị đã xác thực, có xác nhận tại thiết bị. Khi mất kết nối, đóng/hủy enrollment từ xa chưa hoàn tất |
| face.delete | user_id/template_id và phiên bản dữ liệu; có ACK sau ghi bền vững. Retry cùng request_id không xóa nhầm mẫu mới |
| face.result | event_id, user_id hoặc unknown, model_version và thời gian/sequence phù hợp; điểm similarity nếu cần chẩn đoán, không coi là xác suất đúng |
| command.result | Tách accepted/processing/succeeded/failed và lỗi; chỉ báo lưu thành công sau khi lưu thật |

Không dùng timeout LCD 5 giây làm timeout enrollment; đăng ký cần cửa sổ riêng và thao tác người dùng. Chưa có lệnh mở khóa trong hợp đồng này.

Nhận diện mẫu đã lưu vẫn chạy khi cloud mất kết nối. Nếu cần lưu/gửi bù sự kiện: queue bền vững hữu hạn, ID chống trùng và chính sách khi đầy phải được triển khai/kiểm thử; WebSocket không tự cung cấp chức năng này. Quyền mở cửa ngoại tuyến/thu hồi là mốc sau, không suy ra từ một kết quả face.result.

## 6. Cách thực hiện song song

### Bạn và Codex

| Người | Việc có thể làm đồng thời |
| --- | --- |
| Bạn | Xác định/cấp quyền cloud và tên miền qua kênh phù hợp; nối board/camera/nguồn; quan sát LCD và điều kiện camera; thực hiện đăng ký và thử đúng người/người lạ |
| Codex | Viết backend/web/auth/deploy config, firmware HTTPS/WSS và face service; chạy build/host test/simulator; phân tích log; cập nhật tài liệu và chuẩn bị artifact kiểm thử |

Khi bạn cấu hình cloud, Codex làm A1 và chuẩn bị B0/B3 trên máy. Khi bạn thử board, Codex phân tích log hoặc tiếp tục backend; thao tác serial/nạp vẫn chỉ có một chủ sở hữu. Chờ thao tác vật lý không đồng nghĩa dừng mọi công việc phần mềm.

### Hai tác vụ Codex khi triển khai

Nếu triển khai song song bằng hai tác vụ/agent, chia phạm vi file và một người điều phối:

- Tác vụ cloud: `tools/kit-console/`, cấu hình triển khai mới và test backend/web.
- Tác vụ face: module camera/face mới và test riêng; không tự sửa transport hay main task dùng chung.
- Tác vụ điều phối: hợp đồng giao tiếp, `app.cpp`, CMake/dependency/sdkconfig/partition, transport TLS và ghép firmware. Các file chung được sửa lần lượt; không để hai tác vụ đồng thời ghi cùng file hoặc build cùng thư mục output.
- Không tạo nhánh/worktree/commit/push khi chưa có yêu cầu Git. Có thể làm song song ở các file tách biệt trong checkout hiện có; nếu dùng checkout riêng sau này, phải có yêu cầu phù hợp.
- Một board: smoke → camera/face → cloud trên board → firmware ghép; simulator giúp kiểm thử cloud trong lúc board đang chạy face. Không chạy hai phiên monitor/flasher tranh cùng cổng serial.

## 7. Thứ tự, thời gian và cổng nghiệm thu

Ước lượng sơ bộ 8–12 ngày làm việc có phiên kiểm thử với người dùng; phụ thuộc quyền cloud, phần cứng và nhu cầu đổi partition. Đây không phải lịch cam kết hoặc tác vụ đã lên lịch.

| Giai đoạn dự kiến | Luồng cloud | Luồng face | Điểm ghép |
| --- | --- | --- | --- |
| Ngày 1 | A0, thiết kế auth/deploy | B0, thiết kế face service | Chốt hợp đồng, bộ nhớ/layout và phân công file |
| Ngày 2–4 | A1–A2, simulator HTTPS/WSS | B1–B2, smoke và camera thật | Cloud và board được kiểm tra độc lập |
| Ngày 5–7 | A3–A4, nối cloud thật | B3–B4, enrollment/matching/storage | Các phiên phần cứng xếp lần lượt |
| Ngày 8–10 | UI/lệnh/sự kiện face | Ghép task, đo tài nguyên và B5 | Một firmware có cả cloud và nhận diện |
| Ngày 11–12 nếu cần | Sửa lỗi và backup/restore | Thử mất mạng/reboot, camera/tải lâu | Báo cáo nghiệm thu và giới hạn |

Cổng G1: simulator cloud qua TLS và đăng nhập đạt. G2: camera + nhận diện trên board đạt độc lập. G3: một firmware cùng chạy camera/model/Wi-Fi/TLS/LCD, không hồi quy và đủ vùng nhớ. G4: web trên mạng khác gửi lệnh, board ACK đúng, người dùng xác nhận hành vi thật; khởi động lại/mất mạng/thu hồi token được thử. Phải ghi riêng kết quả chưa chạy/không đạt.

Giữ LCD BL38/MOSI20/CLK19/DC47/RST21/CS45 và loa DOUT39/BCLK40/LRCK41. Không dùng GPIO19/20 làm native USB. Khi thao tác flash, đối chiếu đúng board/layout/backup và vùng ghi; không erase toàn flash hoặc NVS theo thói quen.

## 8. Đầu vào cần có và bước tiếp theo

1. Người dùng đã xác nhận Premium Cloud Hosting Mắt Bão và tên miền `vuquangthang.xyz`; kiểm tra thực tế Node.js/WebSocket/DB/quyền triển khai trước A2/A4, theo mục 9.
2. Thời điểm board sẵn sàng và cách nối USB-UART; xác nhận hình ảnh LCD/camera bằng quan sát thật khi kiểm thử.
3. Mặc định kế hoạch: demo nhận diện cục bộ 3–5 người, chưa điều khiển khóa; có thể điều chỉnh trước B3.

Phiên này chỉ đọc mã/tài liệu và lập kế hoạch; không chạy lại test runtime, không deploy/flash/migration/commit/push. Bắt đầu bằng A0 và hợp đồng chung; A1 và chuẩn bị module face có thể làm song song trong khi chờ cloud/board.

## 9. Kế hoạch cụ thể cho Mắt Bão và vuquangthang.xyz — 16/11/2026

Đầu vào đã xác nhận: Premium Cloud Hosting Mắt Bão, tên miền `vuquangthang.xyz`. Đề xuất subdomain `iot.vuquangthang.xyz` cho cả web/API, tránh thay website tại domain gốc; chưa tạo DNS/subdomain/SSL hoặc truy cập tài khoản trong phiên này.

### Căn cứ và điều kiện chốt kiến trúc

Đã đọc [hướng dẫn Node.js Premium Hosting chính thức](https://wiki.matbao.net/kb/huong-dan-su-dung-nodejs-va-xu-ly-cac-loi-co-ban/): có Node.js App, chọn phiên bản, application root/startup file và Terminal. [Thông báo 1-Click Code Deploy](https://www.matbao.net/tin-tuc/thong-bao-nang-cap-tinh-nang-1-click-code-deploy-tren-mat-bao-premium-hosting-144597) có cách upload ZIP và cấu hình SPA/static. Hai nguồn này không chứng minh tài khoản cụ thể có Node.js phù hợp hoặc WSS hoạt động bền vững; không dùng thành công deploy SPA làm bằng chứng backend IoT chạy được.

Kiểm tra trong panel thực tế trước khi chọn cách đóng gói:

1. Panel Plesk/DirectAdmin/cPanel và mục Node.js App; runtime phù hợp `engines` hiện tại (`>=22.13`), cách gọi startup, port/socket do hosting cấp, ESM và cài dependency từ lockfile.
2. WebSocket Upgrade qua HTTPS và truyền header Authorization tới ứng dụng; timeout, idle/sleep/recycle, tự khởi động lại và giới hạn tài nguyên. Backend hiện giữ phiên trong RAM và named lock MariaDB: phải bảo đảm một instance hoạt động theo cấu hình hỗ trợ; nếu panel tự nhân worker phải xử lý trước.
3. Host/version MariaDB, quyền database có prefix, kết nối local hay remote/TLS, cơ chế tạo tài khoản runtime/migration và backup.
4. Quyền tạo subdomain, DNS, chứng chỉ có đúng SAN và chuỗi CA; không thay bản ghi mail/domain gốc. IP đích lấy từ dịch vụ thực tế, không điền IP suy đoán.

### Địa chỉ dự kiến

| Thành phần | Địa chỉ/cách truy cập đề xuất |
| --- | --- |
| Web quản trị | `https://iot.vuquangthang.xyz/` |
| API quản trị | `https://iot.vuquangthang.xyz/api/admin/...`, yêu cầu đăng nhập |
| API đăng ký thiết bị | `https://iot.vuquangthang.xyz/api/v1/register`, bổ sung kiểm soát enrollment |
| Kênh thiết bị | `wss://iot.vuquangthang.xyz/api/v1/device-channel`, giữ device_id và bearer header theo protocol |
| Database | MariaDB nội bộ theo thông số panel, không cho browser/ESP32 kết nối trực tiếp |

TLS public do hosting cấp/điều phối; không giả định có quyền cài Nginx/Docker/systemd trên shared hosting. Backend nhận port/socket/startup theo cơ chế panel sau khi kiểm tra. Quy tắc tin proxy và bảo vệ admin phải phù hợp HTTPS public thực tế; không giả localhost bằng cách rewrite Host để bỏ xác thực.

### Các đợt triển khai

| Đợt | Phần làm trên máy | Phần làm trên hosting/board | Cổng nghiệm thu |
| --- | --- | --- | --- |
| 1 — kiểm tra nền tảng | App kiểm tra tối thiểu HTTP/WS, không chứa dữ liệu thật | Tạo subdomain/DNS/SSL, thử Node.js và WSS bằng simulator, xem timeout/restart | HTTP/TLS đúng, WS 101, heartbeat duy trì theo điều kiện provider; đủ cơ chế một instance |
| 2 — bản cloud có bảo vệ | Đăng nhập/session/CSRF/rate limit, quản lý enrollment; bổ sung health/readiness, cấu hình secrets và gói phát hành | Chuẩn bị app root riêng ngoài document root theo panel; cấu hình biến môi trường | API không đăng nhập bị chặn; lỗi không lộ DB/password/token; không chứa secrets trong gói |
| 3 — database và deploy | Build web và chuẩn bị server entry tương thích runtime; bảo đảm runtime có đủ dependency (hiện start dùng tsx trong devDependencies) | Tạo DB trống riêng, migration đã kiểm tra, cấp quyền runtime; upload và restart app bằng panel | Simulator ghép nối, gửi lệnh/ACK, restart giữ dữ liệu; backup/restore vào DB thử riêng |
| 4 — kit nối cloud | Firmware hỗ trợ tên miền/HTTPS/WSS, CA/hostname/time, token ràng buộc đích server | Đối chiếu backup/layout rồi nạp vùng app phù hợp; cấu hình URL HTTPS qua portal | Kit online; điện thoại 4G/5G gửi chữ, xác nhận LCD; mất mạng/reboot/revoke/re-pair đúng |
| 5 — ổn định và bàn giao | Runbook deploy/rollback và kết quả kiểm thử | Theo dõi tải/heartbeat lâu hơn, thử restart/recycle hosting, chứng chỉ và DB phục hồi | Ghi rõ thời gian quan sát, lỗi/reconnect và giới hạn; rollback artifact/config có hướng dẫn |

Build tại máy phát triển để giảm phụ thuộc compiler/build tools trên hosting. Không upload toàn bộ repo, node_modules của macOS, `.local`, dump/NVS/ảnh/model hoặc SDK. Gói backend phải bao gồm đúng mã/runtime dependency và web build; panel 1-Click chỉ dùng nếu đã xác nhận chạy được cả backend Fastify và WS, không chỉ static SPA. Chưa quy định filename startup cố định cho tới khi kiểm tra runtime thực tế.

Local và cloud dùng DB/secrets tách biệt. Nếu muốn giữ ghép nối cũ, cần backup và chuyển đúng đăng ký/token hash có đối soát; nếu đăng ký mới, thực hiện quy trình đổi server/enrollment có chủ đích. Không gửi token của server cũ sang một origin mới chưa được xác nhận. Không tự reset NVS hoặc overwrite DB để nối cloud.

### Nếu WSS của hosting không đạt

Ưu tiên xác minh với kỹ thuật Mắt Bão và thử thực tế trước. Nếu hạn chế là cố định, phương án dự phòng là chuyển backend + MariaDB cùng sang một VPS, trỏ subdomain IoT về VPS và giữ hosting cho website khác; tránh phụ thuộc remote MariaDB shared hosting chưa được cho phép. Chỉ chọn/mua thêm hạ tầng sau khi có kết quả kiểm tra và người dùng đồng ý. Không đổi sang polling/PHP chỉ để né giới hạn mà chưa phân tích ảnh hưởng giao thức.

Bước đầu cần từ người dùng: mở panel hosting đang đăng nhập để xác định Node.js App, phiên bản và giới hạn; có thể dùng ảnh trang cấu hình đã che dữ liệu nhạy cảm. Không yêu cầu gửi mật khẩu/token vào chat. Đây là cập nhật kế hoạch, chưa triển khai cloud hoặc kiểm thử hosting/board.

### Kiểm tra trực tiếp hosting — 16/11/2026

Đã dùng Computer Use trên cửa sổ DirectAdmin đăng nhập của người dùng và chỉ chạy lệnh đọc thông tin trong Terminal:

- Node.js chạy trực tiếp bằng đường dẫn bản cài CloudLinux: bản 22 trả `v22.18.0`, bản 24 trả `v24.6.0`. Bản 22 đáp ứng engines của Kit Console. `node`/`npm` chưa có trong PATH mặc định; chưa kiểm tra npm trong môi trường ứng dụng.
- `cloudlinux-selector --get-selector-status --interpreter nodejs --json` trả success và `selector_enabled:true`. Lệnh get-supported-versions cũng thành công, có 22.18.0/24.6.0 enabled và `default_version:null`.
- `mysql --version` trả client MariaDB 10.6.23 trên Linux x86_64. Đây là phiên bản client, chưa truy vấn phiên bản server hoặc thử kết nối database.
- Thư mục domain `domains/vuquangthang.xyz` tồn tại. Terminal active. Chưa đo CPU/RAM/quota hoặc xác minh DNS/SSL.
- Node.js App hiển thị `NO APPLICATIONS FOUND`; nút `CREATE APPLICATION` bị disabled cả lần vào đầu và lần vào lại sau kiểm tra CLI. Chưa xác định nguyên nhân; không kết luận Node.js bị tắt vì CLI báo enabled. Cần kiểm tra plugin/quyền tạo app hoặc cơ chế CLI được nhà cung cấp hỗ trợ, rồi thử HTTP/WSS thực tế.

Chưa tạo app/subdomain/database/tài khoản, chưa upload backend, sửa secrets, migration, deploy, flash hoặc commit/push. Chưa kiểm chứng WSS, tự restart, một instance, grants và kết nối DB. Không coi có binary Node.js là bằng chứng hosting đã chạy được toàn hệ thống.
