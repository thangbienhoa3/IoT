#include "face_cipher.hpp"
#ifdef ESP_PLATFORM
#include <esp_random.h>
#include <mbedtls/gcm.h>
#include <mbedtls/platform_util.h>
#else
#include <openssl/evp.h>
#include <openssl/rand.h>
#endif

namespace kit {
namespace {
bool gcm(bool encrypt, const FaceKey &key, const uint8_t *nonce, const uint8_t *aad, int aad_len,
         const uint8_t *src, int len, uint8_t *dst, uint8_t *tag) {
#ifdef ESP_PLATFORM
    mbedtls_gcm_context ctx;
    mbedtls_gcm_init(&ctx);
    const bool ok = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key.data(), 256) == 0 &&
                    (encrypt ? mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, len, nonce, 12,
                                                         aad, aad_len, src, dst, 16, tag)
                             : mbedtls_gcm_auth_decrypt(&ctx, len, nonce, 12, aad, aad_len, tag, 16,
                                                        src, dst)) == 0;
    mbedtls_gcm_free(&ctx);
    if (!ok)
        mbedtls_platform_zeroize(dst, len);
#else
    auto *ctx = EVP_CIPHER_CTX_new();
    int n = 0, tail = 0;
    const bool ok =
        ctx &&
        EVP_CipherInit_ex(ctx, EVP_aes_256_gcm(), nullptr, key.data(), nonce, encrypt) == 1 &&
        (encrypt || EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, 16, tag) == 1) &&
        (!aad_len || EVP_CipherUpdate(ctx, nullptr, &n, aad, aad_len) == 1) &&
        EVP_CipherUpdate(ctx, dst, &n, src, len) == 1 && n == len &&
        EVP_CipherFinal_ex(ctx, dst + n, &tail) == 1 && tail == 0 &&
        (!encrypt || EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, 16, tag) == 1);
    EVP_CIPHER_CTX_free(ctx);
    if (!ok)
        OPENSSL_cleanse(dst, len);
#endif
    return ok;
}
} // namespace

bool seal_face(const FaceKey &key, const uint8_t *header, const uint8_t *plain, SealedFace &out) {
#ifdef ESP_PLATFORM
    esp_fill_random(out.nonce.data(), out.nonce.size());
#else
    if (RAND_bytes(out.nonce.data(), out.nonce.size()) != 1)
        return false;
#endif
    return gcm(true, key, out.nonce.data(), header, 144, plain, out.data.size(), out.data.data(),
               out.tag.data());
}

bool open_face(const FaceKey &key, const uint8_t *header, const SealedFace &in, uint8_t *plain) {
    auto tag = in.tag;
    return gcm(false, key, in.nonce.data(), header, 144, in.data.data(), in.data.size(), plain,
               tag.data());
}

bool face_cipher_self_test() {
    // AES-256-GCM, khóa và IV bằng 0, một khối 0, không AAD.
    const FaceKey key{};
    std::array<uint8_t, 16> zero{}, cipher{}, tag{}, out{};
    constexpr std::array<uint8_t, 16> expected{0xce, 0xa7, 0x40, 0x3d, 0x4d, 0x60, 0x6b, 0x6e,
                                               0x07, 0x4e, 0xc5, 0xd3, 0xba, 0xf3, 0x9d, 0x18};
    constexpr std::array<uint8_t, 16> auth{0xd0, 0xd1, 0xc8, 0xa7, 0x99, 0x99, 0x6b, 0xf0,
                                           0x26, 0x5b, 0x98, 0xb5, 0xd4, 0x8a, 0xb9, 0x19};
    return gcm(true, key, zero.data(), nullptr, 0, zero.data(), 16, cipher.data(), tag.data()) &&
           cipher == expected && tag == auth &&
           gcm(false, key, zero.data(), nullptr, 0, cipher.data(), 16, out.data(), tag.data()) &&
           out == zero;
}
} // namespace kit
