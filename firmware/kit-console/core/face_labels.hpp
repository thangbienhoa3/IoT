#pragma once

#include "face_store.hpp"

namespace kit {

class FaceLabels {
    static constexpr std::size_t kHeaderBytes = 18;
    static constexpr std::size_t kRecordPrefix = sizeof(uint32_t) + 1;

  public:
    static constexpr std::size_t kMaxNameBytes = 64;
    static constexpr std::size_t kMaxBlobBytes =
        kHeaderBytes + kDefaultMaxTemplates * (kRecordPrefix + kMaxNameBytes);
    using Blob = std::array<uint8_t, kMaxBlobBytes>;

    std::string_view find(std::string_view user_id) const;
    bool set(std::string_view user_id, std::string_view name);
    void retain(const std::vector<FaceTemplate> &templates);
    void clear();

    std::size_t encode(Blob &blob, const StoreStatus &state,
                       const std::vector<FaceTemplate> &templates) const;
    bool decode(const Blob &blob, std::size_t size, const StoreStatus &state,
                const std::vector<FaceTemplate> &templates);

  private:
    void erase(std::size_t index);

    struct Entry {
        char user_id[kMaxUserIdLength + 1]{};
        char name[kMaxNameBytes + 1]{};
    };
    std::array<Entry, kDefaultMaxTemplates> entries_{};
    std::size_t count_ = 0;
};

// Nguồn là UTF-8 hợp lệ. Giữ chỗ cho ký tự kết thúc và dấu ba chấm nếu đủ chỗ.
void copy_face_text(char *out, std::size_t capacity, std::string_view text);
void format_face_match(char *out, std::size_t capacity, std::string_view user_id,
                       std::string_view name);

} // namespace kit
