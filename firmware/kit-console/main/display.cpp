#include "display.hpp"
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
#ifdef CONFIG_KIT_FACE_AI
#include "face_labels.hpp"
#include <algorithm>
#include <array>
#include <cstdlib>
#include <string>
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
#ifdef CONFIG_KIT_FACE_AI
namespace {
using face_worker::Icon;
using kit::FaceDisplayPriority;

void hide(lv_obj_t *object, bool hidden) {
    if (hidden)
        lv_obj_add_flag(object, LV_OBJ_FLAG_HIDDEN);
    else
        lv_obj_remove_flag(object, LV_OBJ_FLAG_HIDDEN);
}

class FaceIdIndicator {
  public:
    void init(lv_obj_t *screen);
    void set(Icon mode, unsigned progress);
    void guide(unsigned step, unsigned total, kit::PoseCue cue);
    bool animated() const { return active_; }

  private:
    static void animate(void *object, int32_t value);
    static void done(lv_anim_t *animation);
    void play(int32_t from, int32_t to, uint32_t duration, uint32_t playback = 0);
    void corner_bar(int x, int y, int width, int height);
    void eye(int x, int y, int width, int height);
    void pulse(lv_opa_t opacity);
    lv_obj_t *plain(lv_obj_t *parent, int x, int y, int width, int height);
    lv_obj_t *line(lv_obj_t *parent, const lv_point_precise_t *points, unsigned count);
    lv_obj_t *arc(lv_obj_t *parent, int size);
    lv_obj_t *arrow(lv_obj_t *screen, const lv_point_precise_t *points, int x, int y);
    static constexpr int kIndicatorY = -46;
    lv_obj_t *root_ = nullptr, *frame_ = nullptr, *face_ = nullptr, *ring_ = nullptr,
             *tick_ = nullptr, *error_ = nullptr, *lock_ = nullptr, *alert_ = nullptr,
             *dots_ = nullptr;
    // Mũi tên vector theo thứ tự PoseCue kLeft, kRight, kUp, kDown (không dùng glyph Unicode).
    std::array<lv_obj_t *, 4> arrows_{};
    lv_point_precise_t tick_points_[3]{{24, 45}, {38, 58}, {38, 58}};
    Icon mode_ = Icon::kText;
    int progress_ = 0;
    unsigned target_ = 0;
    unsigned frame_parts_ = 0;
    bool active_ = false;
};

lv_obj_t *FaceIdIndicator::plain(lv_obj_t *parent, int x, int y, int width, int height) {
    auto *obj = lv_obj_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_pos(obj, x, y);
    lv_obj_set_size(obj, width, height);
    return obj;
}

void FaceIdIndicator::corner_bar(int x, int y, int width, int height) {
    auto *part = plain(frame_, x, y, width, height);
    ++frame_parts_;
    lv_obj_set_style_radius(part, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(part, lv_color_hex(0x74bdff), 0);
    lv_obj_set_style_bg_opa(part, LV_OPA_COVER, 0);
}

void FaceIdIndicator::eye(int x, int y, int width, int height) {
    auto *part = plain(face_, x, y, width, height);
    lv_obj_set_style_radius(part, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(part, lv_color_hex(0xf5f8ff), 0);
    lv_obj_set_style_bg_opa(part, LV_OPA_COVER, 0);
}

void FaceIdIndicator::pulse(lv_opa_t opacity) {
    for (unsigned i = 0; i < frame_parts_; ++i)
        lv_obj_set_style_bg_opa(lv_obj_get_child(frame_, i), opacity, 0);
}

lv_obj_t *FaceIdIndicator::line(lv_obj_t *parent, const lv_point_precise_t *points,
                                unsigned count) {
    auto *obj = lv_line_create(parent);
    lv_line_set_points(obj, points, count);
    lv_obj_set_style_line_width(obj, 4, 0);
    lv_obj_set_style_line_rounded(obj, true, 0);
    lv_obj_set_style_line_color(obj, lv_color_hex(0xf5f8ff), 0);
    return obj;
}

lv_obj_t *FaceIdIndicator::arc(lv_obj_t *parent, int size) {
    auto *obj = lv_arc_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_size(obj, size, size);
    lv_obj_center(obj);
    lv_obj_set_style_arc_width(obj, 4, LV_PART_MAIN);
    lv_obj_set_style_arc_width(obj, 4, LV_PART_INDICATOR);
    lv_obj_set_style_arc_rounded(obj, true, LV_PART_INDICATOR);
    lv_obj_set_style_arc_color(obj, lv_color_hex(0x2b5158), LV_PART_MAIN);
    return obj;
}

lv_obj_t *FaceIdIndicator::arrow(lv_obj_t *screen, const lv_point_precise_t *points, int x, int y) {
    auto *box = plain(screen, 0, 0, 24, 24);
    lv_obj_align(box, LV_ALIGN_CENTER, x, y);
    auto *chevron = line(box, points, 3);
    lv_obj_set_style_line_color(chevron, lv_color_hex(0x0a84ff), 0);
    lv_obj_add_flag(box, LV_OBJ_FLAG_HIDDEN);
    return box;
}

void FaceIdIndicator::guide(unsigned step, unsigned total, kit::PoseCue cue) {
    const bool multi = mode_ != Icon::kText && total > 1;
    hide(dots_, !multi);
    for (unsigned i = 0; multi && i < kit::kMultiAngleCount; ++i) {
        const auto color = i < step ? 0x30d158 : i == step ? 0xf5f8ff : 0x2b5158;
        lv_obj_set_style_bg_color(lv_obj_get_child(dots_, i), lv_color_hex(color), 0);
    }
    constexpr kit::PoseCue cues[]{kit::PoseCue::kLeft, kit::PoseCue::kRight, kit::PoseCue::kUp,
                                  kit::PoseCue::kDown};
    for (std::size_t i = 0; i < arrows_.size(); ++i)
        hide(arrows_[i], !multi || mode_ != Icon::kAligning || cue != cues[i]);
}

void FaceIdIndicator::init(lv_obj_t *screen) {
    root_ = plain(screen, 0, 0, 88, 88);
    lv_obj_align(root_, LV_ALIGN_CENTER, 0, kIndicatorY);
    ring_ = arc(root_, 86);
    lv_arc_set_bg_angles(ring_, 0, 360);
    lv_arc_set_rotation(ring_, 270);

    frame_ = plain(root_, 0, 0, 88, 88);
    for (const int x : {5, 65}) {
        for (const int y : {5, 65}) {
            corner_bar(x, y == 5 ? y : y + 14, 18, 4);
            corner_bar(x == 5 ? x : x + 14, y, 4, 18);
        }
    }

    face_ = plain(root_, 0, 0, 88, 88);
    eye(27, 28, 5, 9);
    eye(56, 28, 5, 9);
    static constexpr lv_point_precise_t nose[]{{43, 33}, {40, 45}, {47, 45}};
    line(face_, nose, 3);
    auto *smile = arc(face_, 34);
    lv_obj_align(smile, LV_ALIGN_CENTER, 0, 5);
    lv_obj_set_style_arc_opa(smile, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_arc_color(smile, lv_color_hex(0xf5f8ff), LV_PART_INDICATOR);
    lv_arc_set_angles(smile, 26, 154);

    tick_ = line(root_, tick_points_, 3);
    lv_obj_set_size(tick_, 88, 88);
    lv_line_set_points_mutable(tick_, tick_points_, 3);
    static constexpr lv_point_precise_t cross_a[]{{31, 31}, {57, 57}};
    static constexpr lv_point_precise_t cross_b[]{{57, 31}, {31, 57}};
    error_ = plain(root_, 0, 0, 88, 88);
    line(error_, cross_a, 2);
    line(error_, cross_b, 2);
    lock_ = plain(root_, 0, 0, 88, 88);
    auto *shackle = arc(lock_, 26);
    lv_obj_align(shackle, LV_ALIGN_CENTER, 0, -6);
    lv_obj_set_style_arc_opa(shackle, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_arc_color(shackle, lv_color_hex(0xf5f8ff), LV_PART_INDICATOR);
    lv_arc_set_angles(shackle, 160, 380);
    auto *body = plain(lock_, 26, 40, 36, 25);
    lv_obj_set_style_radius(body, 5, 0);
    lv_obj_set_style_border_color(body, lv_color_hex(0xf5f8ff), 0);
    lv_obj_set_style_border_width(body, 4, 0);
    alert_ = plain(root_, 0, 0, 88, 88);
    static constexpr lv_point_precise_t mark[]{{44, 26}, {44, 48}}, dot[]{{44, 58}, {44, 60}};
    line(alert_, mark, 2);
    line(alert_, dot, 2);
    lv_obj_add_flag(root_, LV_OBJ_FLAG_HIDDEN);

    // 5 chấm tiến độ ở đáy màn hình, tránh chồng nhãn 2 dòng phía dưới indicator.
    dots_ = plain(screen, 0, 0, 82, 10);
    lv_obj_align(dots_, LV_ALIGN_BOTTOM_MID, 0, -10);
    for (unsigned i = 0; i < kit::kMultiAngleCount; ++i) {
        auto *dot = plain(dots_, static_cast<int>(i) * 18, 0, 10, 10);
        lv_obj_set_style_radius(dot, LV_RADIUS_CIRCLE, 0);
        lv_obj_set_style_bg_opa(dot, LV_OPA_COVER, 0);
    }
    lv_obj_add_flag(dots_, LV_OBJ_FLAG_HIDDEN);
    static constexpr lv_point_precise_t left[]{{16, 2}, {6, 12}, {16, 22}};
    static constexpr lv_point_precise_t right[]{{8, 2}, {18, 12}, {8, 22}};
    static constexpr lv_point_precise_t up[]{{2, 16}, {12, 6}, {22, 16}};
    static constexpr lv_point_precise_t down[]{{2, 8}, {12, 18}, {22, 8}};
    arrows_ = {arrow(screen, left, -72, kIndicatorY), arrow(screen, right, 72, kIndicatorY),
               arrow(screen, up, 0, kIndicatorY - 58), arrow(screen, down, 0, kIndicatorY + 58)};
}

void FaceIdIndicator::animate(void *object, int32_t value) {
    auto &self = *static_cast<FaceIdIndicator *>(object);
    if (self.mode_ == Icon::kAligning) {
        self.pulse(static_cast<lv_opa_t>(value));
    } else if (self.mode_ == Icon::kHolding) {
        self.progress_ = value;
        lv_arc_set_value(self.ring_, value);
        lv_obj_set_style_arc_color(
            self.ring_,
            lv_color_mix(lv_color_hex(0x30d158), lv_color_hex(0x0a84ff), value * 255 / 100),
            LV_PART_INDICATOR);
    } else if (self.mode_ == Icon::kChecking) {
        lv_arc_set_rotation(self.ring_, value);
    } else if (self.mode_ == Icon::kDenied || self.mode_ == Icon::kAlert) {
        lv_arc_set_value(self.ring_, std::min<int32_t>(100, value * 100 / 250));
        if (self.mode_ == Icon::kDenied && value >= 250) {
            const auto t = value - 250;
            const int amplitude = t < 160 ? 8 : t < 320 ? 4 : 2;
            lv_obj_align(self.root_, LV_ALIGN_CENTER,
                         amplitude * (20 - std::abs((t + 20) % 80 - 40)) / 20, kIndicatorY);
        }
    } else if (self.mode_ == Icon::kSuccess) {
        const auto t = std::min<int32_t>(350, value);
        lv_arc_set_value(self.ring_, 100 - (350 - t) * (350 - t) / 1225);
        value = std::max<int32_t>(0, value - 350) * 100 / 250;
        const auto short_stroke = std::min<int32_t>(value, 35);
        const auto long_stroke = std::max<int32_t>(0, value - 35);
        self.tick_points_[1] =
            lv_point_precise_t{24 + 14 * short_stroke / 35, 45 + 13 * short_stroke / 35};
        self.tick_points_[2] = lv_point_precise_t{self.tick_points_[1].x + 26 * long_stroke / 65,
                                                  self.tick_points_[1].y - 28 * long_stroke / 65};
        lv_obj_invalidate(self.tick_);
    } else if (self.mode_ == Icon::kError) {
        const auto phase = (value + 6) % 24;
        lv_obj_align(self.root_, LV_ALIGN_CENTER, 6 - std::abs(12 - phase), kIndicatorY);
    }
}

void FaceIdIndicator::done(lv_anim_t *animation) {
    auto &self = *static_cast<FaceIdIndicator *>(animation->var);
    self.active_ = false;
    if (self.mode_ == Icon::kAligning)
        self.pulse(LV_OPA_COVER);
}

void FaceIdIndicator::play(int32_t from, int32_t to, uint32_t duration, uint32_t playback) {
    lv_anim_delete(this, animate);
    lv_anim_t animation;
    lv_anim_init(&animation);
    lv_anim_set_var(&animation, this);
    lv_anim_set_values(&animation, from, to);
    lv_anim_set_duration(&animation, duration);
    lv_anim_set_exec_cb(&animation, animate);
    lv_anim_set_path_cb(&animation,
                        mode_ == Icon::kHolding || mode_ == Icon::kAligning || mode_ == Icon::kError
                            ? lv_anim_path_ease_in_out
                            : lv_anim_path_linear);
    if (mode_ == Icon::kChecking)
        lv_anim_set_repeat_count(&animation, LV_ANIM_REPEAT_INFINITE);
    lv_anim_set_completed_cb(&animation, done);
    lv_anim_set_playback_duration(&animation, playback);
    active_ = lv_anim_start(&animation) != nullptr;
}

void FaceIdIndicator::set(Icon mode, unsigned progress) {
    const bool changed = mode != mode_;
    if (changed) {
        lv_anim_delete(this, animate);
        active_ = false;
        mode_ = mode;
        hide(root_, mode == Icon::kText);
        if (mode == Icon::kText)
            return;
        lv_obj_align(root_, LV_ALIGN_CENTER, 0, kIndicatorY);
        pulse(LV_OPA_COVER);
        hide(frame_, mode != Icon::kAligning);
        hide(face_, mode != Icon::kAligning && mode != Icon::kHolding && mode != Icon::kChecking);
        hide(lock_, mode != Icon::kDenied);
        hide(alert_, mode != Icon::kAlert);
        lv_arc_set_rotation(ring_, 270);
        hide(ring_, mode == Icon::kAligning);
        hide(tick_, mode != Icon::kSuccess);
        hide(error_, mode != Icon::kError);
    }
    if (mode == Icon::kHolding) {
        if (changed || progress < target_) {
            lv_anim_delete(this, animate);
            active_ = false;
            animate(this, 0);
            target_ = 0;
        }
        if (progress != target_) {
            target_ = progress;
            play(progress_, target_, 120);
        }
    } else if (changed && mode == Icon::kChecking) {
        lv_obj_set_style_arc_color(ring_, lv_color_hex(0xffd60a), LV_PART_INDICATOR);
        lv_arc_set_value(ring_, 25);
        play(0, 360, 900);
    } else if (changed && (mode == Icon::kDenied || mode == Icon::kAlert)) {
        lv_obj_set_style_arc_color(ring_, lv_color_hex(0xff453a), LV_PART_INDICATOR);
        const int duration = mode == Icon::kDenied ? 650 : 250;
        play(0, duration, duration);
    } else if (changed && mode == Icon::kAligning) {
        play(170, 255, 850, 850);
    } else if (changed && (mode == Icon::kSuccess || mode == Icon::kError)) {
        lv_obj_set_style_arc_color(
            ring_, lv_color_hex(mode == Icon::kSuccess ? 0x30d158 : 0xff453a), LV_PART_INDICATOR);
        lv_arc_set_value(ring_, 100);
        if (mode == Icon::kSuccess)
            play(0, 600, 600);
        else
            play(0, 48, 250);
    }
}

FaceIdIndicator indicator;
std::string idle_text = "Kit Console";
std::string shown_text, web_text;
std::string ota_text;
Icon shown_icon = Icon::kText;
unsigned shown_step = 0, shown_total = 0;
kit::PoseCue shown_cue = kit::PoseCue::kNone;
uint64_t web_until = 0, ota_until = 0, next_anim = 0;
bool ota_lock = false;

bool render(const char *text, Icon icon = Icon::kText, unsigned progress = 0, unsigned step = 0,
            unsigned total = 0, kit::PoseCue cue = kit::PoseCue::kNone) {
    if (!label || lcd_faulted)
        return false;
    const bool mode_changed = shown_icon != icon;
    const bool changed = mode_changed || shown_text != text || shown_step != step ||
                         shown_total != total || shown_cue != cue;
    indicator.set(icon, progress);
    if (!changed)
        return true;
    indicator.guide(step, total, cue);
    shown_icon = icon;
    shown_text = text;
    shown_step = step;
    shown_total = total;
    shown_cue = cue;
    char fitted[sizeof(face_worker::Notice::text)];
    if (icon == Icon::kSuccess) {
        const auto letter_space = lv_obj_get_style_text_letter_space(label, LV_PART_MAIN);
        const auto line_space = lv_obj_get_style_text_line_space(label, LV_PART_MAIN);
        const auto max_height = 3 * lv_font_get_line_height(&kit_font_vi) + 2 * line_space;
        const std::string_view source(text);
        auto capacity = std::min(sizeof(fitted), source.size() + 1);
        lv_point_t size;
        do {
            kit::copy_face_text(fitted, capacity--, source);
            lv_text_get_size(&size, fitted, &kit_font_vi, letter_space, line_space,
                             CONFIG_KIT_LCD_WIDTH - 24, LV_TEXT_FLAG_NONE);
        } while (size.y > max_height && capacity);
        text = fitted;
    }
    lv_label_set_text(label, text);
    lv_obj_set_style_text_align(label,
                                icon == Icon::kText ? LV_TEXT_ALIGN_AUTO : LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_align(label, LV_ALIGN_CENTER, 0, icon == Icon::kText ? 0 : 48);
    if (mode_changed)
        lv_obj_invalidate(lv_screen_active());
    flush_ok = true;
    lv_refr_now(nullptr);
    return flush_ok;
}
} // namespace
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
    dma_buffer =
        static_cast<uint8_t *>(heap_caps_malloc(buffer_size, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
    auto buffer = heap_caps_malloc(buffer_size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!dma_buffer || !buffer)
        return false;
#else
    auto buffer = heap_caps_malloc(buffer_size, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
    if (!buffer)
        return false;
#endif
    lv_display_set_buffers(d, buffer, nullptr, buffer_size, LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(d, flush);
    auto screen = lv_screen_active();
    lv_obj_set_style_bg_color(screen, lv_color_hex(0x102627), 0);
    lv_obj_set_style_bg_opa(screen, LV_OPA_COVER, 0);
    label = lv_label_create(screen);
    lv_obj_set_width(label, CONFIG_KIT_LCD_WIDTH - 24);
    lv_obj_set_style_text_color(label, lv_color_hex(0xc2ebcf), 0);
    lv_obj_set_style_text_font(label, &kit_font_vi, 0);
    lv_obj_align(label, LV_ALIGN_CENTER, 0, 0);
#ifdef CONFIG_KIT_FACE_AI
    indicator.init(screen);
    return render("Kit Console\nĐang khởi động...");
#else
    return display_text("Kit Console\nĐang khởi động...");
#endif
}
bool display_text(const char *text) {
#ifdef CONFIG_KIT_FACE_AI
    idle_text = text;
    return label && !lcd_faulted;
#else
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
#endif
}

#ifdef CONFIG_KIT_FACE_AI
bool display_web(const char *text, uint64_t now) {
    const auto face = face_worker::snapshot();
    const auto &notice = face.notice;
    if (ota_lock || now < ota_until || face.enrolling ||
        (notice.enroll && kit::face_notice_current(notice.stamp, face.stamp, now, notice.until)))
        return false;
    if (!render(text))
        return false;
    web_text = text;
    web_until = now + 5000;
    return true;
}

void display_ota(const char *text, uint64_t now, bool failed) {
    ota_text = text;
    ota_lock = !failed;
    ota_until = failed ? now + 3000 : 0;
    render(ota_text.c_str());
}

bool display_ready() { return label && !lcd_faulted; }

void display_tick(uint64_t now, bool ota_active, bool ota_verifying,
                  const face_worker::Snapshot &face) {
    if (!label || lcd_faulted)
        return;
    if (!ota_active && !ota_verifying && ota_lock) {
        ota_lock = false;
        ota_text.clear();
    }
    const auto &notice = face.notice;
    const bool current = kit::face_notice_current(notice.stamp, face.stamp, now, notice.until,
                                                  face.enrolling && notice.enroll);
    const auto priority =
        kit::face_display_priority(ota_active || ota_verifying || now < ota_until,
                                   face.enrolling || (current && notice.enroll), now, web_until,
                                   current && !notice.enroll ? notice.until : 0);
    switch (priority) {
    case FaceDisplayPriority::kOta:
        render(ota_verifying      ? "Đang tự kiểm bản cập nhật..."
               : ota_text.empty() ? "Đang tải bản cập nhật..."
                                  : ota_text.c_str());
        break;
    case FaceDisplayPriority::kEnroll:
        if (current && notice.enroll)
            render(notice.text, notice.icon, notice.progress, notice.step, notice.total_steps,
                   notice.cue);
        else
            render("Đưa mặt vào giữa khung", Icon::kAligning);
        break;
    case FaceDisplayPriority::kWeb:
        render(web_text.c_str());
        break;
    case FaceDisplayPriority::kWatch:
        render(notice.text, notice.icon);
        break;
    case FaceDisplayPriority::kIdle:
        render(idle_text.c_str());
        break;
    }
    if (!lcd_faulted && indicator.animated() && now >= next_anim) {
        next_anim = now + 40;
        lv_timer_handler();
        if (!lcd_faulted && !indicator.animated())
            lv_refr_now(nullptr);
    }
}
#endif
