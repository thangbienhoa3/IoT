#pragma once

#include <algorithm>
#include <cstdint>

namespace kit::door {
inline constexpr unsigned kMinUnlockMs = 500, kMaxUnlockMs = 5000;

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
        if (unlocked())
            return Error::kDoorBusy;
        return now < cooldown_until_ ? Error::kCooldown : Error::kNone;
    }

    Action unlock(uint64_t now, unsigned duration_ms) {
        deadline_ = now + std::clamp(duration_ms, kMinUnlockMs, kMaxUnlockMs);
        ++triggers;
        return Action::kUnlock;
    }

    Action timer(uint64_t now) {
        return unlocked() && now >= deadline_ ? force_lock(now) : Action::kNone;
    }

    Action tick(uint64_t now) {
        if (!unlocked() || now < deadline_ + 200)
            return Action::kNone;
        ++late_locks;
        return force_lock(now);
    }

    Action force_lock(uint64_t now) {
        if (!unlocked())
            return Action::kNone;
        deadline_ = 0;
        cooldown_until_ = now + 2000;
        return Action::kLock;
    }

    bool unlocked() const { return deadline_ != 0; }

    unsigned triggers = 0, late_locks = 0;

  private:
    uint64_t deadline_ = 0, cooldown_until_ = 0;
};
} // namespace kit::door
