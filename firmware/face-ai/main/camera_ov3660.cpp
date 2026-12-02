#include "camera_ov3660.hpp"
#include "esp_log.h"

namespace cam {
namespace {
constexpr char kTag[] = "cam_ov3660";
bool initialized = false;
} // namespace

esp_err_t init(bool vflip, SensorInfo *out_info) {
    if (initialized) return ESP_OK;

    camera_config_t cfg = {};
    cfg.pin_pwdn = Pinout::pwdn;
    cfg.pin_reset = Pinout::reset;
    cfg.pin_xclk = Pinout::xclk;
    cfg.pin_sccb_sda = Pinout::siod;
    cfg.pin_sccb_scl = Pinout::sioc;
    cfg.sccb_i2c_port = 0;

    cfg.pin_d7 = Pinout::d7;
    cfg.pin_d6 = Pinout::d6;
    cfg.pin_d5 = Pinout::d5;
    cfg.pin_d4 = Pinout::d4;
    cfg.pin_d3 = Pinout::d3;
    cfg.pin_d2 = Pinout::d2;
    cfg.pin_d1 = Pinout::d1;
    cfg.pin_d0 = Pinout::d0;
    cfg.pin_vsync = Pinout::vsync;
    cfg.pin_href = Pinout::href;
    cfg.pin_pclk = Pinout::pclk;

    cfg.xclk_freq_hz = Pinout::xclk_hz;
    cfg.ledc_timer = LEDC_TIMER_0;
    cfg.ledc_channel = LEDC_CHANNEL_0;

    cfg.pixel_format = PIXFORMAT_RGB565;
    cfg.frame_size = FRAMESIZE_QVGA; // 320x240 RGB565 = 153.600 B/frame trong PSRAM
    cfg.jpeg_quality = 12;
    cfg.fb_count = 2;
    cfg.fb_location = CAMERA_FB_IN_PSRAM;
    cfg.grab_mode = CAMERA_GRAB_LATEST;

    esp_err_t err = esp_camera_init(&cfg);
    if (err != ESP_OK) {
        ESP_LOGE(kTag, "esp_camera_init failed: %s (0x%x)", esp_err_to_name(err), unsigned(err));
        return err;
    }

    sensor_t *s = esp_camera_sensor_get();
    if (!s) {
        ESP_LOGE(kTag, "esp_camera_sensor_get returned null");
        esp_camera_deinit();
        return ESP_FAIL;
    }

    SensorInfo info{};
    info.pid = s->id.PID;
    info.midh = s->id.MIDH;
    info.midl = s->id.MIDL;
    info.ver = s->id.VER;
    info.is_ov3660 = (s->id.PID == OV3660_PID);

    s->set_hmirror(s, 0);
    s->set_vflip(s, vflip ? 1 : 0);
    if (info.is_ov3660) {
        s->set_brightness(s, 1);
        s->set_saturation(s, 0);
    }

    ESP_LOGI(kTag, "CAM_INIT_OK pid=0x%04x mid=0x%02x%02x ver=0x%02x ov3660=%d size=320x240 fmt=RGB565 fb_count=2 vflip=%d",
             unsigned(info.pid), unsigned(info.midh), unsigned(info.midl),
             unsigned(info.ver), info.is_ov3660 ? 1 : 0, vflip ? 1 : 0);

    if (out_info) *out_info = info;
    initialized = true;
    return ESP_OK;
}

bool set_vflip(bool enabled) {
    sensor_t *s = esp_camera_sensor_get();
    if (!s) return false;
    s->set_vflip(s, enabled ? 1 : 0);
    ESP_LOGI(kTag, "CAM_VFLIP=%d", enabled ? 1 : 0);
    return true;
}

Frame capture() {
    if (!initialized) return Frame{};
    return Frame(esp_camera_fb_get());
}

void deinit() {
    if (!initialized) return;
    esp_camera_deinit();
    initialized = false;
    ESP_LOGI(kTag, "CAM_DEINIT_OK");
}

} // namespace cam
