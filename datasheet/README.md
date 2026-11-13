# Tài liệu tham khảo phần cứng

Các tài liệu này phục vụ đối chiếu khi thử nghiệm bộ ESP32-S3-CAM OV3660. Thông tin bộ sản phẩm và bảng chân ngoại vi lấy từ [trang của nhà bán](https://ycnp6l8ow4h6.feishu.cn/wiki/Xkxrwv9pQi35yXkeBnPcKH3onEb); chưa được kiểm chứng trên thiết bị thực tế.

| Tệp | Nội dung và nguồn |
| --- | --- |
| [esp32-s3.pdf](esp32-s3.pdf) | Datasheet chip ESP32-S3, [Espressif](https://documentation.espressif.com/esp32-s3_datasheet_en.pdf). |
| [esp32-s3-cam-pinout.png](esp32-s3-cam-pinout.png) | Hình sơ đồ chân bo chính từ [mục bo mạch của nhà bán](https://ycnp6l8ow4h6.feishu.cn/wiki/Xkxrwv9pQi35yXkeBnPcKH3onEb#GGe0dIKBOoHBHqx7nmzccdUNn4b), có các tín hiệu camera; cần đối chiếu với bo thực tế. |
| [ov3660.pdf](ov3660.pdf) | Datasheet sơ bộ cảm biến OV3660, [bản lưu của Seeed Studio](https://files.seeedstudio.com/wiki/SeeedStudio-XIAO-ESP32S3/res/OV3660_datasheet.pdf). |
| [OV3660-2125(8080)-Model(1).pdf](<OV3660-2125(8080)-Model(1).pdf>) | Bản vẽ mô-đun camera một trang và bảng đầu nối 24 chân, đính kèm trên trang sản phẩm. |
| [inmp441.pdf](inmp441.pdf) | Datasheet micro INMP441, [bản lưu trên GitHub](https://github.com/SebGalina/FPVSoundLogger/blob/main/resources/datasheet/INMP441.pdf); [nguồn TDK](https://product.tdk.com/system/files/dam/doc/product/sw_piezo/mic/mems-mic/data_sheet/inmp441.pdf). |
| [max98357a-max98357b.pdf](max98357a-max98357b.pdf) | Datasheet bộ khuếch đại MAX98357A/B, [bản lưu của Adafruit](https://cdn-shop.adafruit.com/product-files/3006/MAX98357A-MAX98357B.pdf). |
| [st7789v.pdf](st7789v.pdf) | Datasheet bộ điều khiển ST7789V, [bản lưu của Newhaven Display](https://newhavendisplay.com/content/datasheets/ST7789V.pdf). Trang sản phẩm ghi ST7789, chưa xác định hậu tố của chip thực tế. |

Theo trang sản phẩm, các chân được sử dụng như sau:

| Ngoại vi | Kết nối GPIO |
| --- | --- |
| INMP441 | WS: 1; SCK: 2; SD: 42 |
| MAX98357A | DIN: 39; BCLK: 40; LRC: 41 |
| LCD SPI | SCL: 19; SDA: 20; RST: 21; DC: 47; CS: 45; BLK: 38 |

Datasheet của chip không thay thế sơ đồ của bo mạch. Hình sơ đồ chân của nhà bán ghi ánh xạ các tín hiệu camera đến GPIO ESP32; bản vẽ camera mô tả riêng đầu nối mô-đun. Cả hai chưa được xác minh trên thiết bị thực tế. Mã bo chính xác, flash/PSRAM và sơ đồ nguồn hoặc bo mở rộng cũng chưa được xác nhận; cần đối chiếu phần cứng và tài liệu đúng phiên bản trước khi đấu nối, đặc biệt khi chọn GPIO điều khiển khóa.
