#pragma once

#include <cstdint>

namespace kit::door {

enum class Error : uint8_t {
    kNone,
    kInvalidCommand,
    kWrongBootId,
    kClockUnsynced,
    kExpired,
    kDuplicateConflict,
    kUnsupportedType,
    kBusy,
    kDisabled,
    kDoorBusy,
    kCooldown,
    kOtaBusy,
    kOtaPendingVerify
};
enum class Status : uint8_t { kTriggered, kCompleted, kFailed };
enum class Action : uint8_t { kNone, kUnlock, kLock };

class Lock {
  public:
    Error check(uint64_t now, bool enabled, bool ota_busy, bool pending_verify) const {
        if (!enabled)
            return Error::kDisabled;
        if (ota_busy)
            return Error::kOtaBusy;
        if (pending_verify)
            return Error::kOtaPendingVerify;
        return now < cooldown_until_ ? Error::kCooldown : Error::kNone;
    }

    Action unlock() {
        if (unlocked_)
            return Action::kNone;
        unlocked_ = true;
        ++triggers;
        return Action::kUnlock;
    }

    Action lock(uint64_t now) {
        if (!unlocked_)
            return Action::kNone;
        unlocked_ = false;
        cooldown_until_ = now + 2000;
        return Action::kLock;
    }

    bool unlocked() const { return unlocked_; }

    unsigned triggers = 0;

  private:
    bool unlocked_ = false;
    uint64_t cooldown_until_ = 0;
};
} // namespace kit::door
