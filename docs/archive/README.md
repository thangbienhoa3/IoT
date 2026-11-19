# Tài liệu lịch sử

Giữ trong Git để truy vết quyết định và đọc lại mốc mã; không dùng làm hướng dẫn vận hành hiện hành.

| Tài liệu | Phạm vi lịch sử và nguồn thay thế |
| --- | --- |
| [Kế hoạch Wi-Fi–localhost, 12/11/2026](ke-hoach-wifi-localhost-2026-11-12.md) | Phương án UART ban đầu, sau đó chuyển sang portal/WebSocket; xem [kế hoạch đang dùng](../plans/ke-hoach-ket-noi-server-rieng.md) |
| [Đặc tả bàn giao Kit Console, 12/11/2026](dac-ta-ban-giao-kit-console.md) | Snapshot phân tích firmware và backend SQLite ban đầu. Phần tra firmware vẫn có ích khi đối chiếu hash; server hiện hành xem [README](../../tools/kit-console/README.md), hợp đồng xem [protocol v1](../reference/kit-console-protocol.md) |

Báo cáo kiểm thử PostgreSQL/SQLite cũ vẫn ở [tests/](../tests/README.md), tách theo phiên và có nhãn lịch sử. Không xóa bằng chứng hoặc thay hash chỉ để làm tài liệu có vẻ mới.

Hai [kế hoạch server riêng](../plans/ke-hoach-ket-noi-server-rieng.md) và [cloud/WSS trực tiếp](../plans/ke-hoach-cloud-va-nhan-dien-khuon-mat.md) đã hết hiệu lực từ 16/11/2026; nguồn triển khai thay thế là [kế hoạch MQTT/cloud/face](../plans/ke-hoach-mqtt-cloud-va-nhan-dien.md). Ngoại lệ về vị trí: giữ hai file tại đường dẫn cũ để bảo toàn sổ tiến độ/pinout và các liên kết từ AGENTS.md đang chỉ đọc; đầu mỗi file có nhãn hết hiệu lực, không dùng làm runbook mới.
