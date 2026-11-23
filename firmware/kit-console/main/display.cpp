#include "board.hpp"
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_heap_caps.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_vendor.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "lvgl.h"
#include "sdkconfig.h"
#ifdef CONFIG_KIT_TRANSPORT_MQTT
#include "esp_log.h"
#include <cstring>
#endif
#if !LV_USE_FONT_COMPRESSED
#error "kit_font_vi dung font nen: can bat CONFIG_LV_USE_FONT_COMPRESSED"
#endif
LV_FONT_DECLARE(kit_font_vi);
static esp_lcd_panel_handle_t panel;
static SemaphoreHandle_t transfer_done;
static lv_obj_t *label;
static bool flush_ok;
#ifdef CONFIG_KIT_TRANSPORT_MQTT
static uint8_t *dma_buffer;
static bool lcd_faulted;
#endif
static bool transfer_callback(esp_lcd_panel_io_handle_t, esp_lcd_panel_io_event_data_t *, void *) {
    BaseType_t wake = pdFALSE;
    xSemaphoreGiveFromISR(transfer_done, &wake);
    return wake == pdTRUE;
}
static void flush(lv_display_t *display, const lv_area_t *area, uint8_t *pixels) {
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    if (lcd_faulted) {
        flush_ok = false;
        lv_display_flush_ready(display);
        return;
    }
    // LVGL may reuse its pixels once notified. Keep its render buffer separate
    // from the buffer held by SPI so a DMA timeout can safely return an error.
    memcpy(dma_buffer, pixels, lv_area_get_size(area) * sizeof(uint16_t));
    pixels = dma_buffer;
#endif
    lv_draw_sw_rgb565_swap(pixels, lv_area_get_size(area));
    if (esp_lcd_panel_draw_bitmap(panel, area->x1, area->y1, area->x2 + 1, area->y2 + 1, pixels) !=
        ESP_OK)
        flush_ok = false;
    else if (xSemaphoreTake(transfer_done, pdMS_TO_TICKS(2000)) != pdTRUE) {
#ifdef CONFIG_KIT_TRANSPORT_MQTT
        lcd_faulted = true; // Do not reuse this DMA buffer until reboot.
        ESP_LOGE("kit_lcd", "LCD SPI DMA hết thời gian chờ (2000 ms), dừng cập nhật LCD");
        flush_ok = false;
#else
        // DMA may still own the pixel buffer. Stop rather than reuse it unsafely.
        abort();
#endif
    }
    lv_display_flush_ready(display);
}
static uint32_t ticks() { return esp_timer_get_time() / 1000; }
bool display_init() {
    transfer_done = xSemaphoreCreateBinary();
    if (!transfer_done)
        return false;
    spi_bus_config_t bus = {};
    bus.mosi_io_num = board::lcd_mosi;
    bus.miso_io_num = -1;
    bus.sclk_io_num = board::lcd_clk;
    bus.quadwp_io_num = -1;
    bus.quadhd_io_num = -1;
    bus.max_transfer_sz = CONFIG_KIT_LCD_WIDTH * 20 * 2;
    if (spi_bus_initialize(SPI3_HOST, &bus, SPI_DMA_CH_AUTO) != ESP_OK)
        return false;
    esp_lcd_panel_io_spi_config_t io = {};
    io.cs_gpio_num = board::lcd_cs;
    io.dc_gpio_num = board::lcd_dc;
    io.spi_mode = 0;
    io.pclk_hz = 40000000;
    io.trans_queue_depth = 1;
    io.lcd_cmd_bits = 8;
    io.lcd_param_bits = 8;
    io.on_color_trans_done = transfer_callback;
    esp_lcd_panel_io_handle_t handle;
    if (esp_lcd_new_panel_io_spi(SPI3_HOST, &io, &handle) != ESP_OK)
        return false;
    esp_lcd_panel_dev_config_t cfg = {};
    cfg.reset_gpio_num = board::lcd_rst;
    cfg.rgb_ele_order = LCD_RGB_ELEMENT_ORDER_RGB;
    cfg.bits_per_pixel = 16;
    if (esp_lcd_new_panel_st7789(handle, &cfg, &panel) != ESP_OK)
        return false;
    ESP_ERROR_CHECK(esp_lcd_panel_reset(panel));
    ESP_ERROR_CHECK(esp_lcd_panel_init(panel));
    ESP_ERROR_CHECK(esp_lcd_panel_set_gap(panel, CONFIG_KIT_LCD_OFFSET_X, CONFIG_KIT_LCD_OFFSET_Y));
#ifdef CONFIG_KIT_LCD_SWAP_XY
    ESP_ERROR_CHECK(esp_lcd_panel_swap_xy(panel, true));
#endif
    bool mirror_x = false, mirror_y = false;
#ifdef CONFIG_KIT_LCD_MIRROR_X
    mirror_x = true;
#endif
#ifdef CONFIG_KIT_LCD_MIRROR_Y
    mirror_y = true;
#endif
    ESP_ERROR_CHECK(esp_lcd_panel_mirror(panel, mirror_x, mirror_y));
#ifdef CONFIG_KIT_LCD_INVERT
    ESP_ERROR_CHECK(esp_lcd_panel_invert_color(panel, true));
#endif
    ESP_ERROR_CHECK(esp_lcd_panel_disp_on_off(panel, true));
    gpio_set_direction(static_cast<gpio_num_t>(board::lcd_bl), GPIO_MODE_OUTPUT);
    gpio_set_level(static_cast<gpio_num_t>(board::lcd_bl), 1);
    lv_init();
    lv_tick_set_cb(ticks);
    auto d = lv_display_create(CONFIG_KIT_LCD_WIDTH, CONFIG_KIT_LCD_HEIGHT);
    lv_display_set_color_format(d, LV_COLOR_FORMAT_RGB565);
    constexpr size_t buffer_size = CONFIG_KIT_LCD_WIDTH * 20 * sizeof(uint16_t);
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    dma_buffer = static_cast<uint8_t *>(
        heap_caps_malloc(buffer_size, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
    auto buffer = heap_caps_malloc(buffer_size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!dma_buffer || !buffer)
        return false;
#else
    auto buffer = heap_caps_malloc(buffer_size, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
    if (!buffer)
        return false;
#endif
    lv_display_set_buffers(d, buffer, nullptr, buffer_size,
                           LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(d, flush);
    auto screen = lv_screen_active();
    lv_obj_set_style_bg_color(screen, lv_color_hex(0x102627), 0);
    label = lv_label_create(screen);
    lv_obj_set_width(label, CONFIG_KIT_LCD_WIDTH - 24);
    lv_obj_set_style_text_color(label, lv_color_hex(0xc2ebcf), 0);
    lv_obj_set_style_text_font(label, &kit_font_vi, 0);
    lv_obj_align(label, LV_ALIGN_CENTER, 0, 0);
    return display_text("Kit Console\nĐang khởi động...");
}
bool display_text(const char *text) {
    if (!label)
        return false;
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    if (lcd_faulted)
        return false;
#endif
    flush_ok = true;
    lv_label_set_text(label, text);
    lv_refr_now(nullptr);
    return flush_ok;
}
