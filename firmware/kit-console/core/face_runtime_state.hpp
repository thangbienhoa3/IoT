#pragma once

#include <cstdint>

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

constexpr bool face_firmware_healthy(bool models, uint64_t now, uint64_t ready_since,
                                     uint64_t heartbeat) {
    return models && now >= ready_since && now >= heartbeat && now - ready_since >= 5000 &&
           now - heartbeat < 8000;
}

enum class FaceIcon : uint8_t { kText, kAligning, kHolding, kSuccess, kError };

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
