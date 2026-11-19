# Báo cáo và bằng chứng kiểm thử

Các file ở đây là snapshot theo phiên, cần đưa vào Git sau khi lọc thông tin nhạy cảm. Raw log, API dump, database và backup nằm ngoài Git trong `.local/` hoặc thư mục tạm được ghi trong báo cáo. Không sửa hash/kết quả cũ để trùng với source hiện tại; không coi việc kiểm tra JSON/hash là đã chạy lại test.

| Mốc | Báo cáo | Bằng chứng máy đọc |
| --- | --- | --- |
| CMake/Ninja và CI, 15/11/2026 | [Build và kiểm tra local](cmake-ninja-ci-2026-11-15.md) | JSON/log local; chưa chạy GitHub Actions hoặc thử bo |
| Debug hotspot MacBook, 14/11/2026 | [Phân tích và phương án](debug-hotspot-macbook-2026-11-14.md) | Trace tĩnh; chưa đo trên bo |
| MariaDB, 13/11/2026 — gỡ SQLite/PostgreSQL, 28/28 test | [Dọn phần database cũ](kit-console-mariadb-cleanup-2026-11-13.md) | Log local trong báo cáo |
| MariaDB, 13/11/2026 — mốc chuyển đổi | [Chuyển MariaDB và local](kit-console-mariadb.md) | [JSON](kit-console-mariadb-evidence.json) |
| PostgreSQL local, 13/11/2026 — lịch sử trước MariaDB | [Local và kit thật](kit-console-postgresql-local-2026-11-13.md) | Tham chiếu file local trong báo cáo |
| PostgreSQL schema project, 13/11/2026 — lịch sử trước MariaDB | [Host/SQL test](kit-console-postgresql.md) | [JSON](kit-console-postgresql-evidence.json) |
| Firmware trên bo, 12/11/2026 | [Backup, nạp, Wi-Fi và LCD](kit-console-hardware-2026-11-12.md) | [JSON](kit-console-hardware-2026-11-12-evidence.json) |
| Kit Console ban đầu, 12/11/2026 — backend SQLite lịch sử | [Host test trước nạp](kit-console.md) | [JSON](kit-console-evidence.json) |

Đọc cột giới hạn trong từng báo cáo: simulator, build/host test, ACK của kit thật và xác nhận LCD vật lý không thay thế lẫn nhau. Cách chạy hiện hành ở [README server](../../tools/kit-console/README.md) và [README firmware](../../firmware/kit-console/README.md); lệnh PostgreSQL/SQLite trong báo cáo lịch sử chỉ áp dụng cho mốc mã tương ứng.

[Quy tắc chọn file vào Git](../README.md#chọn-nội-dung-đưa-vào-git).
