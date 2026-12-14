#pragma once
#include "face_store.hpp"

namespace kit {
struct alignas(16) SealedFace {
    std::array<uint8_t, kFaceStoreRecordBytes> data;
    std::array<uint8_t, 12> nonce;
    std::array<uint8_t, 16> tag;
    std::array<uint8_t, 4> reserved{};
};
static_assert(sizeof(SealedFace) == 2160);
static_assert(kFaceStoreHeaderBytes + kDefaultMaxTemplates * sizeof(SealedFace) +
                  kFaceStoreFooterBytes <=
              kFaceStoreSlotBytes);
bool seal_face(const FaceKey &key, const uint8_t *header, const uint8_t *plain, SealedFace &out);
bool open_face(const FaceKey &key, const uint8_t *header, const SealedFace &in, uint8_t *plain);
bool face_cipher_self_test();
} // namespace kit
