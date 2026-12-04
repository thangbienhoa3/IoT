#include "face_sec_nvs.hpp"

#include "esp_random.h"
#include "mbedtls/platform_util.h"
#include "mbedtls/sha256.h"

#include <cstring>

FaceSecurityNvs::~FaceSecurityNvs() {
    mbedtls_platform_zeroize(key_.data(), key_.size());
    if (handle_)
        nvs_close(handle_);
}

kit::FaceMacProvider FaceSecurityNvs::open_after_wifi(kit::FaceStorageBackend &storage) {
    if (nvs_open("face_sec", NVS_READWRITE, &handle_) != ESP_OK)
        return {};

    const auto usage = nvs_get_u64(handle_, "outbox_drop", &dropped_);
    usage_known_ = usage == ESP_OK || usage == ESP_ERR_NVS_NOT_FOUND;
    uint8_t required = 0;
    const auto marker = nvs_get_u8(handle_, "hmac_req", &required);
    if ((marker != ESP_OK && marker != ESP_ERR_NVS_NOT_FOUND) || required > 1)
        return {};
    required_ = required == 1;

    size_t size = key_.size();
    const auto key_status = nvs_get_blob(handle_, "hmac_k1", key_.data(), &size);
    if (key_status == ESP_OK && size == key_.size())
        return kit::FaceMacProvider(key_, required_);
    if (key_status != ESP_ERR_NVS_NOT_FOUND || required_)
        return {};
    for (const auto region : {kit::StoreRegion::kMetaA, kit::StoreRegion::kMetaB}) {
        alignas(16) uint8_t prefix[16]{};
        if (storage.read(region, 0, prefix, sizeof(prefix)) != kit::StorageIoStatus::kOk ||
            (std::memcmp(prefix, "KFDM", 4) == 0 && prefix[6] == 1))
            return {};
    }
    esp_fill_random(key_.data(), key_.size());
    const kit::FaceMacProvider provider(key_);
    if (provider.status() != kit::FaceMacStatus::kOk ||
        nvs_set_blob(handle_, "hmac_k1", key_.data(), key_.size()) != ESP_OK ||
        nvs_commit(handle_) != ESP_OK)
        return {};
    return provider;
}

bool FaceSecurityNvs::require_hmac() {
    if (!required_ && nvs_set_u8(handle_, "hmac_req", 1) == ESP_OK && nvs_commit(handle_) == ESP_OK)
        required_ = true;
    return required_;
}

void FaceSecurityNvs::save_dropped(uint64_t value) {
    if (usage_known_ && value > dropped_ && nvs_set_u64(handle_, "outbox_drop", value) == ESP_OK &&
        nvs_commit(handle_) == ESP_OK)
        dropped_ = value;
}

bool FaceSecurityNvs::bind_route(std::string_view route, bool fully_acked) {
    if (!handle_ || route.empty())
        return false;
    kit::FaceTag digest{}, saved{};
    if (mbedtls_sha256(reinterpret_cast<const uint8_t *>(route.data()), route.size(), digest.data(),
                       0) != 0)
        return false;
    size_t size = saved.size();
    const auto status = nvs_get_blob(handle_, "event_route", saved.data(), &size);
    if (status == ESP_OK && size == saved.size() &&
        kit::face_tags_equal(saved.data(), digest.data(), size))
        return true;
    return fully_acked && (status == ESP_ERR_NVS_NOT_FOUND || status == ESP_OK) &&
           nvs_set_blob(handle_, "event_route", digest.data(), digest.size()) == ESP_OK &&
           nvs_commit(handle_) == ESP_OK;
}
