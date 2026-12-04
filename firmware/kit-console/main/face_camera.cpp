#include "face_camera.hpp"
#include "board.hpp"
#include "camera_ov3660.hpp"

namespace {
constexpr bool camera_pins_disjoint() {
    constexpr int reserved[] = {board::lcd_bl,       board::lcd_mosi,     board::lcd_clk,
                                board::lcd_dc,       board::lcd_rst,      board::lcd_cs,
                                board::speaker_dout, board::speaker_bclk, board::speaker_lrck};
    for (int camera : cam::guard::camera_pins) {
        for (int pin : reserved) {
            if (camera == pin)
                return false;
        }
    }
    return true;
}
static_assert(camera_pins_disjoint(), "GPIO camera trùng chân LCD hoặc loa");
} // namespace

esp_err_t init_face_camera() {
    cam::SensorInfo info;
    const auto result = cam::init(false, &info);
    if (result != ESP_OK)
        return result;
    if (!info.is_ov3660) {
        cam::deinit();
        return ESP_ERR_NOT_SUPPORTED;
    }
    return ESP_OK;
}
