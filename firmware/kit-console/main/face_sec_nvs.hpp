#pragma once

#include "face_store.hpp"
#include "nvs.h"

class FaceSecurityNvs {
  public:
    ~FaceSecurityNvs();
    kit::FaceMacProvider open_after_wifi(kit::FaceStorageBackend &storage);
    const kit::FaceKey *cipher() const { return encrypted_ ? &cipher_key_ : nullptr; }
    bool require_hmac();
    uint64_t dropped() const { return dropped_; }
    void save_dropped(uint64_t value);

    // Gắn log chưa giao với đích MQTT đã nhận dữ liệu của thiết bị này.
    bool bind_route(std::string_view route, bool fully_acked);

  private:
    nvs_handle_t handle_ = 0;
    kit::FaceKey key_{}, cipher_key_{};
    bool encrypted_ = false;
    bool required_ = false, usage_known_ = false;
    uint64_t dropped_ = 0;
};
