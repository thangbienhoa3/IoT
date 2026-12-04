#pragma once

#include <array>
#include <cstddef>
#include <cstdint>

#ifdef ESP_PLATFORM
#include <mbedtls/md.h>
#else
struct evp_mac_ctx_st;
#endif

namespace kit {
using FaceTag = std::array<uint8_t, 32>;
using FaceKey = std::array<uint8_t, 32>;

enum class FaceMacDomain : uint8_t {
    kMeta = 0x01,
    kHeader = 0x02,
    kPayload = 0x03,
    kFooter = 0x04,
    kEvent = 0x05
};

enum class FaceMacStatus { kOk, kKeyMissing, kError };

class FaceMacStream {
  public:
    FaceMacStream() = default;
    ~FaceMacStream();
    FaceMacStream(const FaceMacStream &) = delete;
    FaceMacStream &operator=(const FaceMacStream &) = delete;

    bool start(const uint8_t *key, std::size_t size);
    bool update(const uint8_t *data, std::size_t size);
    bool finish(FaceTag &tag);

  private:
#ifdef ESP_PLATFORM
    mbedtls_md_context_t context_{};
#else
    evp_mac_ctx_st *context_ = nullptr;
#endif
    bool active_ = false;
};

class FaceMacProvider {
  public:
    FaceMacProvider() = default;
    // Kho khóa sở hữu bộ nhớ và giữ khóa không đổi trong suốt phiên dùng provider.
    // Đặt hmac_required khi dấu mốc bền bên ngoài face_store xác nhận đã chuyển đổi.
    explicit FaceMacProvider(const FaceKey &key, bool hmac_required = false)
        : key_(&key), hmac_required_(hmac_required) {}
    FaceMacProvider(FaceKey &&, bool = false) = delete;
    bool legacy_migration_blocked() const { return hmac_required_; }

    FaceMacStatus status() const;
    FaceMacStatus start(FaceMacStream &stream, FaceMacDomain domain) const;

  private:
    const FaceKey *key_ = nullptr;
    bool hmac_required_ = false;
};

bool face_tags_equal(const uint8_t *left, const uint8_t *right, std::size_t size);
} // namespace kit
