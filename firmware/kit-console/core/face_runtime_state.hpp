#pragma once

#include <cstdint>
#include <string>
#include <string_view>

namespace kit {
enum class BootPress { kNone, kShort, kPortal };

class BootButton {
  public:
    BootPress update(bool down, uint64_t now) {
        if (!down) {
            const auto elapsed = now - since_;
            const bool short_press = pressed_ && !long_press_ && elapsed >= 50 && elapsed <= 800;
            pressed_ = long_press_ = false;
            return short_press ? BootPress::kShort : BootPress::kNone;
        }
        if (!pressed_) {
            pressed_ = true;
            since_ = now;
        }
        if (now - since_ >= 3000) {
            long_press_ = true;
            since_ = now;
            return BootPress::kPortal;
        }
        return BootPress::kNone;
    }
    uint64_t pressed_at() const { return since_; }

  private:
    uint64_t since_ = 0;
    bool pressed_ = false, long_press_ = false;
};

// Mốc khung đạt chuẩn chờ BOOT; về 0 khi khung lệch để cú bấm sớm không tự kích chụp.
constexpr uint64_t face_boot_phase(bool ready, uint64_t phase_since, uint64_t now) {
    return !ready ? 0 : (phase_since ? phase_since : now);
}

constexpr bool face_boot_confirms(uint64_t phase_since, uint64_t pressed_at) {
    return phase_since && pressed_at >= phase_since;
}

struct FaceDisplayStamp {
    uint64_t epoch = 0, generation = 0, session = 0;
    constexpr bool operator==(const FaceDisplayStamp &other) const {
        return epoch == other.epoch && generation == other.generation && session == other.session;
    }
};

constexpr bool face_notice_current(const FaceDisplayStamp &notice, const FaceDisplayStamp &current,
                                   uint64_t now, uint64_t expires, bool active = false) {
    return notice == current && (active || now < expires);
}

enum class FaceIcon : uint8_t {
    kText,
    kAligning,
    kHolding,
    kSuccess,
    kError,
    kChecking,
    kDenied,
    kAlert
};

enum class Access { kNone, kChecking, kGranted, kGreeting, kDenied, kAlert, kTimeout };

constexpr uint64_t access_wait_ms = 3000, access_result_ms = 2500;
struct AccessWait {
    std::string id;
    uint64_t since = 0;
    void start(std::string_view event, uint64_t now) {
        id = event;
        since = now;
    }
    void cancel() { id.clear(); }
    bool expired(uint64_t now) const { return !id.empty() && now - since >= access_wait_ms; }
    bool take(std::string_view event, uint64_t now) {
        if (id.empty() || event != id || expired(now))
            return false;
        cancel();
        return true;
    }
};

// Không ghi đè kết quả nhận diện (tick/lỗi) hoặc thông báo đăng ký khi vẫn còn hạn hiển thị.
constexpr bool face_watch_can_show_detect(const FaceDisplayStamp &notice_stamp,
                                          const FaceDisplayStamp &current_stamp, bool notice_enroll,
                                          FaceIcon notice_icon, uint64_t now,
                                          uint64_t notice_until) {
    if (!(notice_stamp == current_stamp) || now >= notice_until)
        return true;
    if (notice_enroll)
        return false;
    return notice_icon == FaceIcon::kText || notice_icon == FaceIcon::kAligning ||
           notice_icon == FaceIcon::kHolding;
}

constexpr bool face_firmware_healthy(bool models, uint64_t now, uint64_t ready_since,
                                     uint64_t heartbeat) {
    return models && now >= ready_since && now >= heartbeat && now - ready_since >= 5000 &&
           now - heartbeat < 8000;
}

constexpr bool face_status_led_on(bool ota_active, bool ota_verifying, bool enrolling,
                                  FaceIcon icon, uint64_t now_ms, uint64_t activity_until_ms) {
    if (ota_active || ota_verifying)
        return false;
    if (enrolling && icon == FaceIcon::kHolding)
        return now_ms % 300 < 150;
    if (enrolling && icon == FaceIcon::kAligning)
        return now_ms % 1000 < 500;
    return now_ms < activity_until_ms;
}

enum class FaceDisplayPriority { kIdle, kWatch, kWeb, kEnroll, kOta };

constexpr FaceDisplayPriority face_display_priority(bool ota, bool enroll, uint64_t now,
                                                    uint64_t web_until, uint64_t watch_until) {
    if (ota)
        return FaceDisplayPriority::kOta;
    if (enroll)
        return FaceDisplayPriority::kEnroll;
    if (now < web_until)
        return FaceDisplayPriority::kWeb;
    return now < watch_until ? FaceDisplayPriority::kWatch : FaceDisplayPriority::kIdle;
}
} // namespace kit
