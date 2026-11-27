# Báo cáo và bằng chứng kiểm thử

Các báo cáo dưới đây ghi nhận bằng chứng hiện hành của hệ thống **MQTT/TLS + MariaDB v5 + Web Console + OTA qua Wi-Fi**. Log thô, CSV chi tiết, database và bản sao lưu flash nằm ngoài Git dưới `.local/`.

| Mốc | Báo cáo | Phạm vi đã xác minh |
| --- | --- | --- |
| 27/11/2026 — OTA `0.2.1` & Auto-test | [Nghiệm thu OTA qua Wi-Fi và live verify](ota-and-live-verify-2026-11-27.md) | `auto-test.sh --mode local` (62/62 MariaDB + host C++), OTA thật `0.2.0` → `0.2.1`, `--mode live` 17/17 ca (`p95=1.926 ms`) |
| 25/11/2026 — D1.2 & D6 | [Domain HTTPS và điều khiển 4G/5G khác mạng](mqtt-d6-domain-4g-2026-11-25.md) | Chốt Phương án B (Cloudflare Named Tunnel), 10/10 lệnh 4G/5G + `device.test` + restart/reconnect + runbook |
| 24/11/2026 — D5 & Bo thật `0.2.0` | [Kiểm thử D5 và nạp app-only `0.2.0`](mqtt-d5-hardware-2026-11-24.md) | Auth/CSRF/ownership, nạp app-only bảo toàn vùng `0x00000–0x1FFFF`, 2/2 LCD thật + `device.test` |
| 23/11/2026 — D4.2 | [Sự kiện `device.test` và ACK sau commit DB](mqtt-d4-2-2026-11-23.md) | Kiểm thử tích hợp local (47/47 ca) và wire contract `events`/`event-acks` |
| 23/11/2026 — D4.1 | [Backend MQTT adapter và outbox](mqtt-d4-1-2026-11-23.md) | Kiểm thử local broker TLS giả lập + simulator D2.2 + MariaDB tạm |
| 20/11/2026 — D3.2 | [Firmware MQTT/TLS trên ESP32-S3](mqtt-d3-2-2026-11-20.md) | Nạp app-only an toàn, UART, EMQX TLS, 20/20 `flushed` qua MQTTX |
| 19/11/2026 — D2.2 | [Simulator và ACL EMQX](mqtt-d2-2-2026-11-19.md) ([transcript](mqtt-d2-2-transcript-2026-11-19.md)) | 31/31 logic local, 10/10 vòng EMQX TLS + kiểm thử chặn sai ACL |
| 19/11/2026 — D1.1 | [Thử nghiệm EMQX Serverless bằng MQTTX](mqttx-d1-1-2026-11-19.md) | Pub/sub hai chiều qua TLS 8883 |

Đọc mục giới hạn trong từng báo cáo: host test, simulator, ACK `flushed` và quan sát LCD vật lý là các mức bằng chứng khác nhau.
