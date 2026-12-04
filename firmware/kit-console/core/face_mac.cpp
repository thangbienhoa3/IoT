#include "face_mac.hpp"

#ifdef ESP_PLATFORM
// Header này của ESP-IDF 5.4.3 không tự khai báo linkage C.
extern "C" {
#include <mbedtls/constant_time.h>
}
#else
#include <openssl/core_names.h>
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/params.h>
#endif

namespace kit {
FaceMacStream::~FaceMacStream() {
#ifdef ESP_PLATFORM
    mbedtls_md_free(&context_);
#else
    EVP_MAC_CTX_free(context_);
#endif
}

bool FaceMacStream::start(const uint8_t *key, std::size_t size) {
    active_ = false;
    if (!key || !size)
        return false;
#ifdef ESP_PLATFORM
    mbedtls_md_free(&context_);
    mbedtls_md_init(&context_);
    const auto *sha = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
    active_ = sha && mbedtls_md_setup(&context_, sha, 1) == 0 &&
              mbedtls_md_hmac_starts(&context_, key, size) == 0;
#else
    EVP_MAC_CTX_free(context_);
    auto *mac = EVP_MAC_fetch(nullptr, "HMAC", nullptr);
    context_ = mac ? EVP_MAC_CTX_new(mac) : nullptr;
    EVP_MAC_free(mac);
    char digest[] = "SHA256";
    const OSSL_PARAM params[] = {OSSL_PARAM_construct_utf8_string(OSSL_MAC_PARAM_DIGEST, digest, 0),
                                 OSSL_PARAM_construct_end()};
    active_ = context_ && EVP_MAC_init(context_, key, size, params) == 1;
#endif
    return active_;
}

bool FaceMacStream::update(const uint8_t *data, std::size_t size) {
#ifdef ESP_PLATFORM
    return active_ = active_ && (!size || mbedtls_md_hmac_update(&context_, data, size) == 0);
#else
    return active_ = active_ && (!size || EVP_MAC_update(context_, data, size) == 1);
#endif
}

bool FaceMacStream::finish(FaceTag &tag) {
    if (!active_)
        return false;
    active_ = false;
#ifdef ESP_PLATFORM
    return mbedtls_md_hmac_finish(&context_, tag.data()) == 0;
#else
    std::size_t length = 0;
    return EVP_MAC_final(context_, tag.data(), &length, tag.size()) == 1 && length == tag.size();
#endif
}

FaceMacStatus FaceMacProvider::status() const {
    constexpr FaceKey empty_key{};
    return key_ && !face_tags_equal(key_->data(), empty_key.data(), empty_key.size())
               ? FaceMacStatus::kOk
               : FaceMacStatus::kKeyMissing;
}

FaceMacStatus FaceMacProvider::start(FaceMacStream &stream, FaceMacDomain domain) const {
    if (status() != FaceMacStatus::kOk)
        return FaceMacStatus::kKeyMissing;
    const auto byte = static_cast<uint8_t>(domain);
    return stream.start(key_->data(), key_->size()) && stream.update(&byte, 1)
               ? FaceMacStatus::kOk
               : FaceMacStatus::kError;
}

bool face_tags_equal(const uint8_t *left, const uint8_t *right, std::size_t size) {
#ifdef ESP_PLATFORM
    return mbedtls_ct_memcmp(left, right, size) == 0;
#else
    return CRYPTO_memcmp(left, right, size) == 0;
#endif
}
} // namespace kit
