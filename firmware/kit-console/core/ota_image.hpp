#pragma once
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <limits>

namespace kit::ota {
inline constexpr std::size_t max_image_size = 0x3f0000;
inline constexpr std::size_t image_header_size = 24;
// Sau header ảnh (24), header segment (8) và esp_app_desc_t (256).
inline constexpr std::size_t ota_descriptor_offset = 288;
inline constexpr std::array<std::uint8_t, 8> descriptor_magic{'K', 'I', 'T', 'O',
                                                              'T', 'A', '2', '\0'};
struct Descriptor {
    std::array<std::uint8_t, 8> magic{};
    std::uint8_t profile = 0;
    std::uint8_t floor = 0;
    std::array<std::uint8_t, 6> reserved{};
};
static_assert(sizeof(Descriptor) == 16);
inline constexpr std::size_t ota_prefix_size = ota_descriptor_offset + sizeof(Descriptor);

enum class Profile : std::uint8_t { mqtt = 1, face = 2, secure = 3 };
enum class Compatibility { ok, incompatible, downgrade };

constexpr const char *profile_name(Profile p) {
    switch (p) {
    case Profile::mqtt:
        return "mqtt";
    case Profile::face:
        return "face";
    case Profile::secure:
        return "secure";
    }
    return nullptr;
}

constexpr bool valid_descriptor(const Descriptor &d) {
    for (std::size_t i = 0; i < descriptor_magic.size(); ++i)
        if (d.magic[i] != descriptor_magic[i])
            return false;
    if (d.profile < static_cast<std::uint8_t>(Profile::mqtt) ||
        d.profile > static_cast<std::uint8_t>(Profile::secure))
        return false;
    if (d.floor == 0)
        return false;
    for (const auto byte : d.reserved)
        if (byte != 0)
            return false;
    return true;
}

inline bool parse_descriptor(const std::uint8_t *bytes, std::size_t length, Descriptor &out) {
    if (!bytes || length < sizeof(Descriptor))
        return false;
    Descriptor parsed{};
    std::memcpy(&parsed, bytes, sizeof(parsed));
    if (!valid_descriptor(parsed))
        return false;
    out = parsed;
    return true;
}

constexpr Compatibility compatible(const Descriptor &running, const Descriptor &incoming) {
    if (!valid_descriptor(running) || !valid_descriptor(incoming))
        return Compatibility::incompatible;
    if (running.profile != incoming.profile)
        return Compatibility::incompatible;
    if (incoming.floor < running.floor)
        return Compatibility::downgrade;
    return Compatibility::ok;
}

constexpr const char *compatibility_error(Compatibility result) {
    switch (result) {
    case Compatibility::ok:
        return nullptr;
    case Compatibility::downgrade:
        return "OTA_DOWNGRADE_REJECTED";
    case Compatibility::incompatible:
        return "OTA_IMAGE_INCOMPATIBLE";
    }
    return "OTA_IMAGE_INCOMPATIBLE";
}

constexpr Descriptor make_descriptor(Profile profile, std::uint8_t floor) {
    return {descriptor_magic, static_cast<std::uint8_t>(profile), floor, {}};
}

inline constexpr std::uint64_t cooldown_ms = 300000;
inline constexpr std::uint64_t rtc_cooldown_magic = 0x4b49544f54414344ULL;

constexpr bool cooldown_active(std::uint64_t now_ms, std::uint64_t until_ms) {
    return until_ms != 0 && now_ms < until_ms;
}

struct RtcCooldownFlag {
    std::uint64_t magic = 0;
    std::uint32_t failed = 0;
    std::uint32_t inverted = 0;

    void set_failed() {
        magic = rtc_cooldown_magic;
        failed = 1;
        inverted = ~std::uint32_t{1};
    }

    void clear() {
        magic = rtc_cooldown_magic;
        failed = 0;
        inverted = ~std::uint32_t{0};
    }

    bool consume_failed() {
        const bool triggered =
            magic == rtc_cooldown_magic && failed == 1 && inverted == ~std::uint32_t{1};
        clear();
        return triggered;
    }
};

struct Cooldown {
    std::uint64_t until_ms = 0;

    constexpr bool active(std::uint64_t now_ms) const { return cooldown_active(now_ms, until_ms); }

    constexpr void trigger(std::uint64_t now_ms) {
        constexpr auto max_u64 = std::numeric_limits<std::uint64_t>::max();
        until_ms = now_ms > max_u64 - cooldown_ms ? max_u64 : now_ms + cooldown_ms;
    }

    void arm_from_rtc(RtcCooldownFlag &rtc, std::uint64_t now_ms) {
        if (rtc.consume_failed())
            trigger(now_ms);
    }
};

using Digest = std::array<std::uint8_t, 32>;
enum class ImageError { ok, size_invalid, chip_invalid, sha256_mismatch };
enum class BootAction { wait, confirm, rollback };
constexpr BootAction boot_action(bool pending, bool lcd, bool ip, bool mqtt, std::uint64_t now,
                                 std::uint64_t deadline) {
    if (!pending)
        return BootAction::wait;
    if (now >= deadline)
        return BootAction::rollback;
    return lcd && ip && mqtt ? BootAction::confirm : BootAction::wait;
}

// Kiểm tra kích thước và header kể cả khi HTTP chia header thành nhiều chunk.
// Bên gọi vẫn phải kiểm tra toàn bộ ảnh bằng esp_ota_end trước khi sử dụng.
class ImageCheck {
  public:
    explicit ImageCheck(std::size_t declared_size) : declared_size_(declared_size) {
        if (declared_size < image_header_size || declared_size > max_image_size)
            error_ = ImageError::size_invalid;
    }

    ImageError feed(const std::uint8_t *bytes, std::size_t length) {
        if (error_ != ImageError::ok)
            return error_;
        if (length > declared_size_ - received_)
            return error_ = ImageError::size_invalid;
        for (std::size_t i = 0; i < length && received_ + i < header_.size(); ++i)
            header_[received_ + i] = bytes[i];
        const bool complete_header =
            received_ < header_.size() && received_ + length >= header_.size();
        received_ += length;
        // ESP-IDF esp_image_header_t: magic 0xE9, chip_id ESP32-S3 (9) ở byte 12–13.
        if (complete_header && (header_[0] != 0xe9 || header_[12] != 9 || header_[13] != 0))
            return error_ = ImageError::chip_invalid;
        return error_;
    }

    ImageError finish(const Digest &actual, const Digest &expected) const {
        if (error_ != ImageError::ok)
            return error_;
        if (received_ != declared_size_)
            return ImageError::size_invalid;
        return actual == expected ? ImageError::ok : ImageError::sha256_mismatch;
    }

  private:
    std::size_t declared_size_;
    std::size_t received_ = 0;
    std::array<std::uint8_t, image_header_size> header_{};
    ImageError error_ = ImageError::ok;
};
} // namespace kit::ota
