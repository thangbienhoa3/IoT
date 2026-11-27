# Báo cáo nghiệm thu D1.2, D6.1 và D6.2: Domain HTTPS và điều khiển khác mạng 4G/5G — 25/11/2026

## 1. Quyết định phương án hosting và domain (D1.2)

Ngày 25/11/2026 đã kiểm tra thực tế gói **Cloud Hosting Mắt Bão** (`s88d124`, IP `103.138.88.124`) đang quản lý tên miền `vuquangthang.xyz`:

| Hạng mục kiểm tra | Kết quả thực tế | Đánh giá |
| --- | --- | --- |
| Quyền DNS & Nameserver trên Mắt Bão | Có toàn quyền xem/chỉnh bản ghi DNS và đổi Nameserver | Đạt |
| Setup Node.js App & SSL cho `iot.vuquangthang.xyz` | Có sẵn trên cPanel, SSL đã bật | Đạt |
| MariaDB / MySQL | Có sẵn | Đạt |
| Outbound TLS `8883` tới EMQX Serverless | `openssl s_client` báo `connect: Connection refused (errno=111)` | **Không đạt** |
| Tiến trình worker MQTT liên tục (không idle sleep) | Không thử tiếp vì outbound `8883` đã bị firewall chặn | **Không đạt** |

**Quyết định chốt:** Chọn **Phương án B — Backend Fastify + MariaDB trên máy Mac + Cloudflare Named Tunnel (Free)** cho `https://iot.vuquangthang.xyz`.

- **Sao lưu DNS gốc Mắt Bão trước khi chuyển Nameserver:**
  - `@` `A` `103.138.88.124`, `iot` `A` `103.138.88.124` (đã thay bằng CNAME của Tunnel trên Cloudflare).
  - `www`, `webmail`, `mail`, `ftp` `CNAME` `vuquangthang.xyz.` (trên Cloudflare giữ `mail`, `ftp` ở chế độ **DNS only**).
  - `@` `MX 10 mail.vuquangthang.xyz.`, `@` `TXT "v=spf1 mx include:103.138.88.124 -all"`.
  - Nameserver cũ: `ns1.matbao.com`, `ns2.matbao.com` (dùng để rollback nếu cần).
- **Điều kiện vận hành:** Vì backend và MariaDB chạy local trên máy Mac, **máy Mac và tiến trình `cloudflared` phải đang bật** khi truy cập `https://iot.vuquangthang.xyz`; đây không phải backend cloud 24/7.

## 2. Sơ đồ mạng thực tế

```mermaid
flowchart LR
    Phone["Điện thoại (4G/5G)<br/>https://iot.vuquangthang.xyz"]
    CF["Cloudflare Edge (HTTPS)<br/>Named Tunnel: kit-console-iot"]
    Mac["MacBook (Local)<br/>cloudflared → Fastify 127.0.0.1:8080<br/>MariaDB Unix socket (door_mqtt_local)"]
    EMQX["EMQX Serverless<br/>MQTT/TLS :8883"]
    Kit["ESP32-S3 (kit-01)<br/>Wi-Fi riêng + LCD thật"]

    Phone <-->|"HTTPS (cùng origin)"| CF
    CF <-->|"QUIC Tunnel"| Mac
    Mac <-->|"MQTT/TLS :8883"| EMQX
    EMQX <-->|"MQTT/TLS :8883"| Kit
```

## 3. Kiểm tra HTTPS cùng origin và bảo mật (D6.1)

- **Tunnel:** Named Tunnel `kit-console-iot` (`cloudflared 2026.11.2`), tạo bằng CLI không nhập thẻ thanh toán, 4 kết nối QUIC hoạt động (`hkg09`/`hkg13`/`hkg12`/`hkg01`/`hkg11`). Cấu hình lưu ngoài Git tại `.local/kit-console/cloudflared/config.yml` (`chmod 600`), chứng chỉ và credential lưu tại `~/.cloudflared/`.
- **Backend:** Bind `127.0.0.1:8080`, `KIT_WEB_ORIGIN=https://iot.vuquangthang.xyz`, `KIT_TRUST_PROXY=1`, `KIT_DB_NAME=door_mqtt_local`, `KIT_DB_USER=kit_mqtt_local` (schema `1,2,3,4,5`), `KIT_MQTT_ENABLED=1`.
- **MariaDB:** Chạy `--skip-networking`, chỉ nghe Unix socket `.local/kit-console/mariadb/server.sock` trong thư mục `0700`. Không mở công khai MariaDB, phpMyAdmin, portal Wi-Fi của kit hay admin loopback.
- **Kết quả kiểm tra trực tiếp từ Internet (`curl` qua `https://iot.vuquangthang.xyz`):**
  - `GET https://iot.vuquangthang.xyz/` → `HTTP/2 200`, `content-type: text/html; charset=utf-8` (tải Web Console cùng origin qua HTTPS hợp lệ).
  - `GET https://iot.vuquangthang.xyz/api/auth/me` (chưa đăng nhập) → `HTTP/2 401`, `cache-control: no-store`, `{"error":"UNAUTHORIZED",...}`.
  - `POST https://iot.vuquangthang.xyz/api/auth/login` với `Origin: https://evil.example` → `HTTP/2 403`, `{"error":"ORIGIN_INVALID",...}`.

## 4. Nghiệm thu điều khiển khác mạng 4G/5G (D6.2)

- **Điều kiện thử:** Điện thoại tắt Wi-Fi, dùng **4G/5G** truy cập `https://iot.vuquangthang.xyz` và đăng nhập tài khoản web (`thang`). Bo **ESP32-S3 (`kit-01`, firmware `0.2.0`)** kết nối Wi-Fi riêng và kết nối EMQX Serverless qua TLS `8883`.
- **Chiều Web (4G/5G) → Backend → EMQX → ESP32-S3 → LCD thật (`10/10` lệnh đạt `acknowledged` / `flushed`):**

| # | `request_id` | Nội dung gửi | `created_at` (UTC) | `sent_at` (UTC) | `acknowledged_at` (UTC) | Trạng thái DB |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `c437190a389dc94ed7efe0af80025f72` | `Hế lô` | `2026-11-25 10:27:41.000` | `10:27:41.883` | `10:27:42.959` | `acknowledged` |
| 2 | `ee660da236dce735f81b424b383ec564` | `Xin chaod thắng` | `2026-11-25 10:27:52.000` | `10:27:52.888` | `10:27:54.028` | `acknowledged` |
| 3 | `5bbc29f7da682504bcd546f8fb9d373c` | `Niểm gui` | `2026-11-25 10:28:00.000` | `10:28:00.358` | `10:28:01.496` | `acknowledged` |
| 4 | `022777345407c808bc07f6cd58bcf18e` | `Hi` | `2026-11-25 10:28:04.000` | `10:28:04.893` | `10:28:05.996` | `acknowledged` |
| 5 | `685aa25125117bcfab7a8241d080bf5e` | `Hello` | `2026-11-25 10:28:09.000` | `10:28:09.941` | `10:28:11.173` | `acknowledged` |
| 6 | `ed3c79dcf8810cdcf6160a867941945d` | `Hihi` | `2026-11-25 10:28:14.000` | `10:28:14.994` | `10:28:16.077` | `acknowledged` |
| 7 | `e1fb824cd9bfc14fe89a3008fe873483` | `Hêh` | `2026-11-25 10:28:20.000` | `10:28:20.337` | `10:28:21.473` | `acknowledged` |
| 8 | `a1c2d455d59f65f0365c5825ac7bb29c` | `Xin chó` | `2026-11-25 10:28:24.000` | `10:28:24.783` | `10:28:25.869` | `acknowledged` |
| 9 | `8d4db7c0f145f2647ce6e2f15db1f31a` | `Chó má` | `2026-11-25 10:28:29.000` | `10:28:29.927` | `10:28:31.104` | `acknowledged` |
| 10 | `ef959d123741193446291193f16ffe52` | `Xin chào` | `2026-11-25 10:28:34.000` | `10:28:34.262` | `10:28:35.426` | `acknowledged` |

  - Thời gian từ `sent_at` đến `acknowledged_at` dao động khoảng **1,08–1,23 giây** (đạt ngưỡng deadline 10 s và mục tiêu p95 ≤ 5 s). Người dùng xác nhận LCD thật hiển thị đúng nội dung và điện thoại cập nhật trạng thái `flushed`.

- **Chiều ESP32-S3 → EMQX → Backend → MariaDB → Web Console (4G/5G):**
  - Sự kiện `device.test` phát từ portal trên bo lúc `2026-11-25 10:29:26.000 UTC` đã lưu vào `door_mqtt_local.device_events` lúc `10:29:27.335 UTC` và hiển thị trên Event Feed của điện thoại:
    - `event_id`: `d5ff742b2f5192e0de1b7ddcd39bd80d-1`
    - `boot_id`: `d5ff742b2f5192e0de1b7ddcd39bd80d`
    - `payload`: `{"source":"portal","seq":1}`

- **Kiểm tra restart Backend + Tunnel và reconnect:**
  - Dừng cả tiến trình Fastify backend và tiến trình `cloudflared` lúc `10:30:24 UTC`, khởi động lại lúc `10:32:32 UTC`.
  - Xác minh lúc `10:32:49 UTC`: `GET https://iot.vuquangthang.xyz/` trả lại `HTTP/2 200`; `kit-01` cập nhật heartbeat `last_seen_at = 2026-11-25 10:32:44.278`; tổng số lệnh trong ngày giữ nguyên `10` (không replay lệnh cũ).

## 5. Runbook vận hành (khởi động, dừng, rollback)

### Cấu hình mẫu `.local/kit-console/cloudflared/config.yml` (lưu ngoài Git, `chmod 600`)

```yaml
tunnel: <TUNNEL_UUID>
credentials-file: /Users/<USER>/.cloudflared/<TUNNEL_UUID>.json

ingress:
  - hostname: iot.vuquangthang.xyz
    service: http://127.0.0.1:8080
  - service: http_status:404
```

### Khởi động hệ thống trên Mac

```bash
# 1. Đảm bảo MariaDB local đang chạy (chỉ Unix socket)
bash scripts/kit-console-local.sh database

# 2. Chạy Backend Kit Console (nạp biến EMQX từ file bí mật ngoài Git)
set -a && source .local/kit-console/mqtt-backend.env && set +a
KIT_DB_SOCKET="$PWD/.local/kit-console/mariadb/server.sock" \
KIT_DB_NAME=door_mqtt_local \
KIT_DB_USER=kit_mqtt_local \
KIT_DB_TLS=0 \
KIT_HOST=127.0.0.1 \
KIT_PORT=8080 \
KIT_WEB_ORIGIN=https://iot.vuquangthang.xyz \
KIT_TRUST_PROXY=1 \
npm start --prefix tools/kit-console

# 3. Ở terminal khác, chạy Cloudflare Named Tunnel
cloudflared tunnel --config .local/kit-console/cloudflared/config.yml run kit-console-iot
```

### Dừng hệ thống
- Nhấn `Ctrl+C` ở terminal chạy `cloudflared` và terminal chạy `npm start` (backend đóng kết nối MQTT và MariaDB sạch qua `SIGINT`/`SIGTERM`).
- Nếu cần dừng MariaDB local: `/opt/homebrew/opt/mariadb@10.6/bin/mariadb-admin --no-defaults --socket=.local/kit-console/mariadb/server.sock -u root shutdown`.

### Rollback DNS về Mắt Bão (nếu cần)
1. Dừng `cloudflared` trên Mac.
2. Tại panel tên miền Mắt Bão (`id.matbao.net`) → `vuquangthang.xyz` → đổi Nameserver trở lại `ns1.matbao.com` và `ns2.matbao.com`.
3. Kiểm tra lại các bản ghi gốc (`@`, `iot` → `103.138.88.124`, `MX`, `TXT SPF`) sau khi DNS cập nhật.

## 6. Giới hạn và bước tiếp theo

- Trong loạt 10 lệnh D6.2, lệnh #2 được người dùng chủ động gửi với nội dung `Xin chaod thắng`; khi quay video bàn giao cuối tuần (D7.2) sẽ bổ sung 1 lệnh đúng câu mẫu `Xin chào Thắng` kèm lưu bản video đối chứng điện thoại 4G/5G + LCD ngoài Git.
- Bước tiếp theo là **Ngày 7 (D7.1 & D7.2)**: chạy 100 lệnh / soak 2 giờ, kiểm tra các ca lỗi (mất Wi-Fi 30 s, broker/DB lỗi, duplicate/expiry/thu hồi credential), tổng hợp video 3–5 phút và lập backlog sang nhận diện khuôn mặt / PIN / khóa.
