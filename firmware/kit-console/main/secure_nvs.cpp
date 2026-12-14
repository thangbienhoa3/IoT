#include "esp_efuse.h"
#include "esp_log.h"
#include "esp_rom_crc.h"
#include "face_cipher.hpp"
#include "mbedtls/aes.h"
#include "mbedtls/platform_util.h"
#include "mbedtls/sha256.h"
#include "nvs_flash.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <memory>

namespace {
constexpr size_t sector = 4096, bytes = 4 * sector, item = 32;

uint32_t word(const uint8_t *p) {
    uint32_t result;
    memcpy(&result, p, sizeof(result));
    return result;
}

void check(bool ok) { ESP_ERROR_CHECK(ok ? ESP_OK : ESP_ERR_INVALID_STATE); }

// ESP-IDF 5.4 NVS v2 dùng địa chỉ tương đối của từng entry 32 byte làm tweak XTS.
void crypt(mbedtls_aes_xts_context &ctx, int mode, uint32_t offset, const uint8_t *src,
           uint8_t *dst) {
    uint8_t tweak[16]{};
    memcpy(tweak, &offset, sizeof(offset));
    check(mbedtls_aes_crypt_xts(&ctx, mode, item, tweak, src, dst) == 0);
}

bool valid_item(const uint8_t *p) {
    auto crc = esp_rom_crc32_le(UINT32_MAX, p, 4);
    return esp_rom_crc32_le(crc, p + 8, 24) == word(p + 4);
}

void prepare(const esp_partition_t *part, nvs_sec_cfg_t &cfg) {
    std::unique_ptr<uint8_t[]> data(new uint8_t[bytes]);
    ESP_ERROR_CHECK(esp_partition_read(part, 0, data.get(), bytes));
    bool migrate = false;
#ifdef KIT_NVS_MIGRATION_SHA256
    uint8_t digest[32];
    char hex[65];
    check(mbedtls_sha256(data.get(), bytes, digest, 0) == 0);
    for (size_t i = 0; i < sizeof(digest); ++i)
        snprintf(hex + 2 * i, 3, "%02x", digest[i]);
    migrate = strcmp(hex, KIT_NVS_MIGRATION_SHA256) == 0;
#endif
    mbedtls_aes_xts_context dec, enc;
    mbedtls_aes_xts_init(&dec);
    mbedtls_aes_xts_init(&enc);
    const auto key = reinterpret_cast<const uint8_t *>(&cfg);
    check(mbedtls_aes_xts_setkey_dec(&dec, key, 512) == 0);
    if (migrate)
        check(mbedtls_aes_xts_setkey_enc(&enc, key, 512) == 0);
    unsigned namespaces = 0;
    uint8_t plain[item]{};
    for (size_t base = 0; base < bytes; base += sector) {
        auto page = data.get() + base;
        if (std::all_of(page, page + sector, [](uint8_t b) { return b == 0xff; }))
            continue;
        check((word(page) == 0xfffffffe || word(page) == 0xfffffffc || word(page) == 0xfffffff8) &&
              page[8] == 0xfe && esp_rom_crc32_le(UINT32_MAX, page + 4, 24) == word(page + 28));
        unsigned remaining = 0;
        for (size_t i = 0; i < 126; ++i) {
            const unsigned state = (page[32 + i / 4] >> (2 * (i % 4))) & 3;
            auto p = page + 64 + item * i;
            if (state != 2) {
                if (migrate) {
                    check(!remaining && state != 1);
                    memset(p, 0xff, item); // Loại cả dữ liệu cũ đã đánh dấu xóa.
                }
                remaining = 0;
                continue;
            }
            const auto offset = p - data.get();
            if (migrate) {
                uint8_t encrypted[item];
                crypt(enc, MBEDTLS_AES_ENCRYPT, offset, p, encrypted);
                crypt(dec, MBEDTLS_AES_DECRYPT, offset, encrypted, plain);
                check(memcmp(p, plain, item) == 0);
                memcpy(p, encrypted, item);
            } else {
                crypt(dec, MBEDTLS_AES_DECRYPT, offset, p, plain);
            }
            if (!remaining) {
                check(valid_item(plain) && plain[2] && plain[2] <= 126 - i);
                remaining = plain[2];
                if (!plain[0] && plain[1] == NVS_TYPE_U8) {
                    if (strncmp(reinterpret_cast<char *>(plain + 8), "kit_console", 16) == 0)
                        namespaces |= 1;
                    if (strncmp(reinterpret_cast<char *>(plain + 8), "face_sec", 16) == 0)
                        namespaces |= 2;
                }
            }
            --remaining;
        }
        check(!remaining);
    }
    mbedtls_platform_zeroize(plain, sizeof(plain));
    mbedtls_aes_xts_free(&dec);
    mbedtls_aes_xts_free(&enc);
    check(namespaces == 3);
    if (!migrate)
        return;
    std::unique_ptr<uint8_t[]> verify(new uint8_t[sector]);
    for (size_t base = 0; base < bytes; base += sector) {
        auto page = data.get() + base;
        if (word(page) == UINT32_MAX)
            continue;
        ESP_ERROR_CHECK(esp_partition_erase_range(part, base, sector));
        ESP_ERROR_CHECK(esp_partition_write(part, base, page, sector));
        ESP_ERROR_CHECK(esp_partition_read(part, base, verify.get(), sector));
        check(memcmp(page, verify.get(), sector) == 0);
    }
    ESP_LOGI("kit_nvs", "NVS migration verified");
}
} // namespace

void init_secure_nvs() {
    static_assert(CONFIG_NVS_SEC_HMAC_EFUSE_KEY_ID == 0);
    check(esp_efuse_get_key_purpose(EFUSE_BLK_KEY0) == ESP_EFUSE_KEY_PURPOSE_HMAC_UP &&
          esp_efuse_get_key_dis_read(EFUSE_BLK_KEY0) &&
          esp_efuse_get_key_dis_write(EFUSE_BLK_KEY0) &&
          esp_efuse_get_keypurpose_dis_write(EFUSE_BLK_KEY0) && kit::face_cipher_self_test());
    const auto part =
        esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_NVS, "nvs");
    check(part && part->address == 0x9000 && part->size == bytes && !part->encrypted);
    nvs_sec_cfg_t cfg{};
    ESP_ERROR_CHECK(nvs_flash_read_security_cfg_v2(nvs_flash_get_default_security_scheme(), &cfg));
    prepare(part, cfg);
    ESP_ERROR_CHECK(nvs_flash_secure_init(&cfg));
    mbedtls_platform_zeroize(&cfg, sizeof(cfg));
    ESP_LOGI("kit_nvs", "NVS HMAC_UP KEY0 encrypted=1");
}
