# Database khuôn mặt ESP-DL: đánh giá từng byte

Ngày kiểm tra: 12/11/2026. Đây là phân tích mã nguồn và cấu trúc dữ liệu, chưa phải kết quả chạy trên bo.

## Phiên bản và bằng chứng

Phân tích ESP-DL tại commit `512ed0b0dc5f5320f3d9ca5a5aea189803f87f31`, trùng [manifest smoke test](esp-face-source.json). Bản checkout cục bộ `.local/face-smoke-session/esp-dl/` sạch khi kiểm tra. Không suy rộng kết quả sang ESP-FACE/ESP-WHO cũ, thư viện Arduino khác hoặc firmware đóng của nhà bán.

Nguồn chính, đường dẫn tương đối trong repository Espressif tại commit trên:

- [Định nghĩa cấu trúc](https://github.com/espressif/esp-dl/blob/512ed0b0dc5f5320f3d9ca5a5aea189803f87f31/esp-dl/vision/recognition/dl_recognition_define.hpp).
- [Database: đọc, ghi, xóa, so khớp](https://github.com/espressif/esp-dl/blob/512ed0b0dc5f5320f3d9ca5a5aea189803f87f31/esp-dl/vision/recognition/dl_recognition_database.cpp).
- [Recognizer: đăng ký, ngưỡng mặc định](https://github.com/espressif/esp-dl/blob/512ed0b0dc5f5320f3d9ca5a5aea189803f87f31/models/human_face_recognition/human_face_recognition.cpp).
- [Hậu xử lý float và chuẩn hóa L2](https://github.com/espressif/esp-dl/blob/512ed0b0dc5f5320f3d9ca5a5aea189803f87f31/esp-dl/vision/recognition/dl_feat_postprocessor.cpp).
- [Ví dụ ứng dụng](https://github.com/espressif/esp-dl/blob/512ed0b0dc5f5320f3d9ca5a5aea189803f87f31/examples/human_face_recognition/main/app_main.cpp).
- [Model, benchmark và cấu hình](https://github.com/espressif/esp-dl/blob/512ed0b0dc5f5320f3d9ca5a5aea189803f87f31/models/human_face_recognition/README.md).
- [Workshop chính thức](https://developer.espressif.com/workshops/edge-ai-with-esp32-s3/assignment-3/) xác nhận luồng căn chỉnh, trích xuất và database bền vững. Khi mô tả khái quát khác chi tiết mã, báo cáo này lấy mã tại commit đã ghim làm chuẩn.

Các URL commit không tải được bằng công cụ web trong phiên kiểm tra; nội dung chi tiết được đọc trực tiếp từ checkout cục bộ. Workshop và tài liệu FATFS chính thức đã truy cập được qua web.

## 1. Một người, một mẫu tốn bao nhiêu?

Đọc trực tiếp FlatBuffers của cả hai file model S3, theo schema `esp-dl/fbs_loader/espdl.fbs`, xác nhận:

| Model | Input | Output | File trọng số |
| --- | --- | --- | ---: |
| MFN_S8_V1 | `[1,112,112,3]` | `[1,1,1,512]` | 1.295.168 byte |
| MBF_S8_V1 | `[1,112,112,3]` | `[1,512]` | 3.522.784 byte |

SHA-256 MFN khớp manifest. SHA-256 MBF: `764610814b63924c61ca6029f47c5f775ceb6acaf501bd39591e178d89415c33`.

`FeatPostprocessor` chuyển output sang `DATA_TYPE_FLOAT`, chuẩn hóa L2. `DataBase::enroll_feat()` chỉ chấp nhận float. Vì vậy `S8` trong tên model không có nghĩa mỗi tọa độ lưu trong database chỉ tốn 1 byte.

- Đặc trưng: `512 × 4 = 2.048 byte/mẫu`.
- Bản ghi file: `2 byte ID + 2.048 byte đặc trưng = 2.050 byte/mẫu`.
- Header chung: 6 byte cho cả database.
- Một người, một mẫu, database mới: **2.056 byte**.
- Một người, ba mẫu, database mới: **6.156 byte**. Ba mẫu có ba ID khác nhau; thư viện không tự nhóm chúng thành một người.

Công thức dung lượng file là `6 + 2.050 × T`, với `T` là số slot đã từng thêm kể từ lần tạo database, kể cả slot đã xóa. Chỉ khi chưa xóa thì `T` bằng số mẫu đang dùng.

| Số mẫu, chưa xóa | File logic (byte) | Vector trong PSRAM (byte) | Vector + node danh sách (byte), chưa tính allocator |
| ---: | ---: | ---: | ---: |
| 1 | 2.056 | 2.048 | 2.064 |
| 3 | 6.156 | 6.144 | 6.192 |
| 10 | 20.506 | 20.480 | 20.640 |
| 50 | 102.506 | 102.400 | 103.200 |
| 100 | 205.006 | 204.800 | 206.400 |
| 300 | 615.006 | 614.400 | 619.200 |
| 500 | 1.025.006 | 1.024.000 | 1.032.000 |
| 1.000 | 2.050.006 | 2.048.000 | 2.064.000 |

Ví dụ 100 người × 3 mẫu cần 615.006 byte file logic và 614.400 byte chỉ riêng vector PSRAM. Đây là tính toán dung lượng, chưa chứng minh tốc độ/độ chính xác.

### Flash vật lý khác số byte trong file

Ví dụ Espressif dùng một file `face.db` qua VFS, chọn FATFS trên flash mặc định, hoặc SPIFFS/SD qua cấu hình. Đây không phải SQLite, không phải mỗi mẫu là một NVS key. Phân vùng storage trong `examples/human_face_recognition/partitions.csv` là 1 MiB; đây không phải phân vùng database đã triển khai cho đồ án.

Với FATFS, dung lượng dữ liệu được cấp theo cluster: `ceil(file_bytes / cluster_bytes) × cluster_bytes`, cộng metadata filesystem và wear levelling dùng chung. Ví dụ nếu cluster 4.096 byte, file 2.056 byte chiếm một cluster dữ liệu 4.096 byte; file 6.156 byte chiếm 8.192 byte. Các bản ghi nằm chung một file nên không làm tròn từng mẫu riêng.

Nếu bỏ qua mọi overhead thì 1 MiB chứa tối đa `floor((1.048.576−6)/2.050) = 511` slot. Đây chỉ là chặn trên toán học; số thực tế thấp hơn và cần dự phòng cho cập nhật/khôi phục. Không coi 16 MiB flash của bo là 16 MiB database: firmware, model và các phân vùng khác cũng chiếm flash.

Chưa có filesystem chứa database thật để đo chính xác cluster, FAT, directory, vùng WL và flash page đã ghi. Cần đọc cấu hình và metadata volume thực tế. Không thể từ kích thước struct suy ra số byte vật lý đã bị lập trình/xóa sau mỗi thao tác. Tham khảo [tài liệu FATFS của Espressif](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/storage/fatfs.html); các giá trị cụ thể phải đối chiếu đúng ESP-IDF 5.4.3 đang dùng.

## 2. Ảnh có bị lưu lại không?

Luồng `enroll()` là: ảnh → phát hiện mặt và 5 điểm mốc → căn chỉnh input 112×112 RGB → suy luận → float vector → chuẩn hóa L2 → `enroll_feat()`.

Database chỉ ghi header, ID và 512 float. Không có JPEG, bitmap, thumbnail, tên, UUID backend, thời gian hay độ tin cậy trong bản ghi. `recognize()` trích xuất và truy vấn; không tự thêm vector mới vào file.

Ảnh vẫn cần ở RAM/PSRAM để xử lý. Một buffer RGB888 112×112 cần `112×112×3 = 37.632 byte`; ảnh camera 640×480 RGB888 là 921.600 byte hoặc RGB565 là 614.400 byte, chưa kể stride, số framebuffer, tensor và buffer trung gian. Kích thước JPEG biến thiên. Đây là số byte payload buffer tính từ định dạng, không khẳng định mọi bước đều có một bản sao riêng.

Trả framebuffer về camera là cho phép dùng lại buffer, không đồng nghĩa xóa sạch dữ liệu. Lớp database không quyết định vòng đời ảnh của ứng dụng gọi nó. Khi tích hợp cần không có đường ghi ảnh camera ra flash/SD, upload hay log ảnh ngoài chủ đích.

Ngoại lệ quan trọng: ví dụ Espressif nhúng sẵn bốn JPEG mẫu trong firmware bằng CMake; smoke harness đồ án cũng nhúng một JPEG mẫu phục vụ kiểm thử. Các ảnh mẫu này tồn tại trong flash dưới dạng dữ liệu app, độc lập với `face.db`. Không được kết luận firmware hoàn toàn không chứa ảnh chỉ vì database không lưu ảnh đăng ký. Không đưa ảnh mặt thật vào binary sản phẩm hoặc repository.

## 3. Sơ đồ byte của file

ESP32-S3 little-endian, `float` 32 bit. Header được ghi nguyên struct `database_meta` 6 byte; từng record ghi riêng ID rồi dãy float, không ghi struct có con trỏ.

| Offset từ đầu file | Số byte | Nội dung |
| ---: | ---: | --- |
| 0–1 | 2 | `uint16_t num_feats_total`: tổng slot đã thêm |
| 2–3 | 2 | `uint16_t num_feats_valid`: mẫu còn hiệu lực |
| 4–5 | 2 | `uint16_t feat_len`: 512 |
| 6–7 | 2 | ID slot 1 |
| 8–2055 | 2.048 | 512 float của slot 1 |
| 2056–2057 | 2 | ID slot 2 |
| 2058–4105 | 2.048 | 512 float của slot 2 |

Slot thứ `k` (đếm từ 1) bắt đầu tại `6 + 2050×(k−1)`. Tọa độ vector thứ `j` (đếm từ 0) bắt đầu tại `8 + 2050×(k−1) + 4×j`.

Ví dụ database mới có một mẫu, header và ID mở đầu:

```text
Offset: 00 01 | 02 03 | 04 05 | 06 07 | 08 ...
Hex:    01 00 | 01 00 | 00 02 | 01 00 | vector float32...
        total  valid   len512   id1
```

Không có padding giữa ID và vector trên file; record 2 tiếp tục ngay tại offset 2056. Không được dùng `sizeof(database_feat)` làm kích thước record file.

### Bố trí trong RAM

Database nạp tất cả mẫu còn hiệu lực vào `std::list<database_feat>`. Mỗi vector cấp riêng bằng `heap_caps_malloc(..., MALLOC_CAP_SPIRAM)`.

Đã biên dịch các `static_assert` với đúng header Espressif và toolchain Xtensa GCC 14.2.0 đang có cho S3:

| Thành phần | Byte với ABI/toolchain đã kiểm tra |
| --- | ---: |
| `database_meta` | 6 |
| `database_feat` | 8: ID 2 + padding 2 + con trỏ 4 |
| `std::_List_node<database_feat>` | 16: liên kết 8 + payload 8 |
| Bản thân `std::list<database_feat>` | 12, dùng chung |
| `result_t` | 8: ID 2 + padding 2 + similarity 4 |

Mỗi mẫu hợp lệ cần payload vector 2.048 + node 16 = 2.064 byte trước overhead cấp phát. Node dùng allocator C++ mặc định nên không khẳng định tất cả node nằm trong PSRAM; vector được yêu cầu nằm trong PSRAM. Còn đối tượng database, chuỗi đường dẫn, allocator header/alignment, phân mảnh, kết quả query, filesystem buffer và model/tensor cần đo riêng. Số liệu ABI này không phải đo mức giảm heap runtime.

### Truy xuất và thay đổi dữ liệu

- Khởi tạo: nếu file tồn tại, đọc header rồi duyệt tuần tự tất cả `total` slot. ID 0 bị bỏ qua bằng seek 2.048 byte; slot hợp lệ được chép vào PSRAM. Không có index trên flash.
- Thêm: sao chép vector vào PSRAM, thêm node, tăng bộ đếm, ghi lại header rồi append ID/vector cuối file. Mỗi lần gọi `enroll()` là một mẫu mới, không tự trung bình hay khử trùng lặp.
- Query: duyệt mọi mẫu hợp lệ trong RAM; tính tổng `Σ a[i]×b[i]`, tương đương cosine với vector chuẩn hóa. Chỉ giữ điểm **lớn hơn** ngưỡng; mặc định `0,5`, `top_k=1`. Sau đó sort mọi kết quả vượt ngưỡng rồi cắt top-k. Chi phí khoảng `512×N` phép nhân và cộng, cộng sort `O(M log M)` với M kết quả đạt ngưỡng. `top_k=1` vẫn quét hết N, không phải index tìm kiếm gần đúng.
- Xóa: duyệt danh sách RAM tìm ID, giải phóng vector/node, ghi ID 0 tại vị trí slot và giảm `valid`. Không truncate, không tái sử dụng slot, không xóa 2.048 byte đặc trưng cũ. Dữ liệu cũ vẫn ở file; xóa logic không phải xóa sinh trắc học an toàn.
- Xóa tất cả: remove file và tạo lại header. Đây cũng không bảo đảm dữ liệu cũ trên flash đã được xóa vật lý do filesystem/WL.

## Các giới hạn phải xử lý trước khi điều khiển cửa

1. **ID query không ổn định sau xóa:** tại commit này, `query_feat()` comment `results.emplace_back(it->id, sim)` và dùng `results.emplace_back(i, sim)` với i là thứ tự trong danh sách mẫu hợp lệ. Có ID `[1,2,3]`, xóa 2, query trúng mẫu 3 sẽ trả 2. Nếu dùng kết quả này để tra quyền theo ID đã đăng ký, có thể tra nhầm người. Đây là kết luận từ mã, chưa phải tái hiện trên bo. Cần sửa/bao lớp với ID bền vững và kiểm thử trước khi dùng cho cửa.
2. ID và tổng/valid đều `uint16_t`, ID 0 là tombstone: tối đa 65.535 slot có ID khác 0 về mặt biểu diễn; mã chưa chặn overflow. Xóa rồi thêm vẫn tiến tới giới hạn vì total không giảm. Không coi đây là sức chứa khả dụng trên phần cứng.
3. Không có UUID người dùng hoặc nhóm nhiều mẫu/người. Cần ánh xạ bền vững `template_id → user_id`, tách quyền khỏi nhận diện; nếu có nhiều mẫu phải xóa đủ mẫu của người đó. Phần ánh xạ/quyền chưa nằm trong phép tính 2.050 byte.
4. Header không có magic, phiên bản định dạng, checksum hay định danh model. Load chỉ so chiều vector và một số kiểm tra đọc/đếm; hai model cùng 512 chiều không có nghĩa embedding tương thích. Không trộn MFN/MBF hoặc đổi model mà giữ nguyên database không được kiểm chứng.
5. Thêm thay đổi RAM trước khi ghi file, ghi header trước record; xóa cũng đổi RAM trước ghi file. Lỗi I/O/mất điện có thể làm bộ đếm, file và RAM lệch nhau; không có transaction/rollback ở lớp này. Hàm khởi tạo cũng không truyền lỗi load/create ra caller theo kiểu `esp_err_t`. Cần cơ chế khôi phục và từ chối cấp quyền khi dữ liệu không hợp lệ.
6. Hai đường cấp vector chưa kiểm tra NULL trước memcpy/fread. Hết PSRAM cần xử lý rõ; không chỉ lấy dung lượng flash để quyết định sức chứa.
7. Ví dụ mount FATFS bật `format_if_mount_failed=true`; không chép nguyên hành vi tự format vào sản phẩm chứa dữ liệu. `DataBase::print()` in toàn bộ vector ra stdout, nên không dùng với dữ liệu sinh trắc học thật.

## Độ chính xác và quyết định khả thi

Theo README model tại commit đã ghim và workshop chính thức: MFN đạt TAR 90,03%, MBF 93,94% tại FAR `10^-4` trên IJB-C. Đây là chỉ số benchmark của hãng ở một điểm vận hành, không phải tỷ lệ đúng cho một ảnh đăng ký tại cửa và không chứng minh ngưỡng mặc định 0,5 đạt FAR đó trên bo.

README ghim báo S3 MFN: preprocess 3,9 ms, model 252,1 ms, postprocess 0,1 ms; MBF: 3,9 + 464,7 + 0,1 ms trong cấu hình benchmark hãng. Workshop báo thời gian MBF khác; không trộn các cấu hình thành một dự báo runtime. Các con số này chưa gồm toàn luồng camera/detector/query/quyền/MQTT của đồ án.

Hai model đều lưu 512 float nên đổi sang model chính xác hơn không làm record tăng kích thước, nhưng model và chi phí suy luận tăng. Không tự cắt chiều hoặc chuyển vector sang int8 để tiết kiệm: cần đổi database/so khớp và đánh giá lại sai số.

Đề xuất bắt đầu đo 1 mẫu và 3 mẫu/người ở 10, 50, 100 người; 100 người × 3 mẫu chỉ cần khoảng 600,6 KiB file logic nên đáng thử trên bo đã xác nhận 16 MiB flash, 8 MiB PSRAM. Đây là cấu hình ứng viên, chưa phải sức chứa được bảo đảm. Nếu dùng max điểm trên nhiều mẫu, khả năng có một so khớp sai cũng thay đổi; phải hiệu chỉnh ngưỡng theo toàn database.

Cần đo ảnh đăng ký và ảnh thử ở các lần/phiên riêng, sáng/tối/ngược sáng, các góc, khoảng cách, kính và chất lượng thực tế. Báo tỷ lệ nhận đúng người đã đăng ký, từ chối nhầm, nhận nhầm người lạ hoặc nhầm người khác trong danh sách; đo p50/p95 thời gian toàn luồng, heap/PSRAM tối thiểu và block trống lớn nhất. Nhận diện không tự chống giả mạo bằng ảnh/video.

Để khẳng định FAR thấp cần đủ phép thử độc lập; 0 nhận nhầm trong vài chục lần không chứng minh FAR `10^-4`. Với giả định các lần thử độc lập, xấp xỉ 30.000 lần âm tính không lỗi mới cho chặn trên một phía khoảng `10^-4` ở mức tin cậy 95% (quy tắc 3/n); nhiều frame liên tiếp của cùng một người không đáp ứng giả định đó.

## Đã kiểm tra và chưa kiểm tra

Đã đọc nguồn ghim và cấu hình ví dụ, xác nhận checkout sạch; giải mã metadata model để xác nhận input/output; đối chiếu SHA-256; cross-compile kiểm tra sizeof/offsetof/endian; tính độc lập bảng dung lượng. Không tạo database chứa mặt thật, không flash/reset bo, không thay firmware hay schema PostgreSQL.

Chưa chạy database/nhận diện trên S3, chưa đo heap thực, chưa đo overhead volume thật, chưa tái hiện xóa/ID bằng runtime, chưa thử mất điện/hỏng file, chưa đánh giá độ chính xác camera hoặc chống giả mạo. Smoke harness hiện tại chưa tạo database mặt; xem [phạm vi smoke test](esp-face-smoke.md).
