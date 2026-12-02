#pragma once

#include "esp_camera.h"
#include "esp_err.h"
#include <cstdint>

namespace cam {

// Pinout tham chieu tu source vendor bread-compact-wifi-s3cam.
// Giu nguyen chan LCD (38, 20, 19, 47, 21, 45) va loa (39, 40, 41).
struct Pinout {
    static constexpr int d0 = 11;
    static constexpr int d1 = 9;
    static constexpr int d2 = 8;
    static constexpr int d3 = 10;
    static constexpr int d4 = 12;
    static constexpr int d5 = 18;
    static constexpr int d6 = 17;
    static constexpr int d7 = 16;
    static constexpr int xclk = 15;
    static constexpr int pclk = 13;
    static constexpr int vsync = 6;
    static constexpr int href = 7;
    static constexpr int sioc = 5;
    static constexpr int siod = 4;
    static constexpr int pwdn = -1;
    static constexpr int reset = -1;
    static constexpr int xclk_hz = 20000000;
};

// Kiem tra tinh khong trung chan voi LCD/loa (board.hpp).
namespace guard {
constexpr int reserved_pins[] = {38, 20, 19, 47, 21, 45, 39, 40, 41};
constexpr int camera_pins[] = {
    Pinout::d0, Pinout::d1, Pinout::d2, Pinout::d3,
    Pinout::d4, Pinout::d5, Pinout::d6, Pinout::d7,
    Pinout::xclk, Pinout::pclk, Pinout::vsync, Pinout::href,
    Pinout::sioc, Pinout::siod,
};
constexpr bool pins_disjoint() {
    for (int c : camera_pins) {
        for (int r : reserved_pins) {
            if (c == r) return false;
        }
    }
    return true;
}
static_assert(pins_disjoint(), "Camera pinout conflicts with reserved LCD/speaker GPIOs");
} // namespace guard

struct SensorInfo {
    uint16_t pid = 0;
    uint8_t midh = 0;
    uint8_t midl = 0;
    uint8_t ver = 0;
    bool is_ov3660 = false;
};

// RAII bao dam moi frame lay ra deu duoc tra lai esp_camera_fb_return().
class Frame {
public:
    Frame() = default;
    explicit Frame(camera_fb_t *fb) : fb_(fb) {}
    ~Frame() { release(); }

    Frame(const Frame &) = delete;
    Frame &operator=(const Frame &) = delete;
    Frame(Frame &&other) noexcept : fb_(other.fb_) { other.fb_ = nullptr; }
    Frame &operator=(Frame &&other) noexcept {
        if (this != &other) {
            release();
            fb_ = other.fb_;
            other.fb_ = nullptr;
        }
        return *this;
    }

    void release() {
        if (fb_) {
            esp_camera_fb_return(fb_);
            fb_ = nullptr;
        }
    }

    explicit operator bool() const { return fb_ != nullptr; }
    const camera_fb_t *get() const { return fb_; }
    const camera_fb_t *operator->() const { return fb_; }

private:
    camera_fb_t *fb_ = nullptr;
};

esp_err_t init(bool vflip, SensorInfo *out_info);
bool set_vflip(bool enabled);
Frame capture();
void deinit();

} // namespace cam
