#pragma once
#include <array>
#include <cstddef>
#include <cstdint>

namespace kit::ota {
inline constexpr std::size_t max_image_size = 0x3f0000;
inline constexpr std::size_t image_header_size = 24;
// Sau header ảnh (24), header segment (8) và esp_app_desc_t (256).
inline constexpr std::size_t ota_descriptor_offset = 288;
inline constexpr char ota_descriptor[] = "KITOTA-MQTT-RB1";
inline constexpr std::size_t ota_prefix_size = ota_descriptor_offset + sizeof(ota_descriptor);
using Digest = std::array<std::uint8_t, 32>;
enum class ImageError { ok, size_invalid, chip_invalid, sha256_mismatch };
enum class BootAction { wait, confirm, rollback };
constexpr BootAction boot_action(bool pending, bool lcd, bool ip, bool mqtt,
                                 std::uint64_t now, std::uint64_t deadline) {
    if (!pending) return BootAction::wait;
    if (now >= deadline) return BootAction::rollback;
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
        if (error_ != ImageError::ok) return error_;
        if (length > declared_size_ - received_) return error_ = ImageError::size_invalid;
        for (std::size_t i = 0; i < length && received_ + i < header_.size(); ++i)
            header_[received_ + i] = bytes[i];
        const bool complete_header = received_ < header_.size() &&
                                     received_ + length >= header_.size();
        received_ += length;
        // ESP-IDF esp_image_header_t: magic 0xE9, chip_id ESP32-S3 (9) ở byte 12–13.
        if (complete_header && (header_[0] != 0xe9 || header_[12] != 9 || header_[13] != 0))
            return error_ = ImageError::chip_invalid;
        return error_;
    }

    ImageError finish(const Digest &actual, const Digest &expected) const {
        if (error_ != ImageError::ok) return error_;
        if (received_ != declared_size_) return ImageError::size_invalid;
        return actual == expected ? ImageError::ok : ImageError::sha256_mismatch;
    }

  private:
    std::size_t declared_size_;
    std::size_t received_ = 0;
    std::array<std::uint8_t, image_header_size> header_{};
    ImageError error_ = ImageError::ok;
};
} // namespace kit::ota
