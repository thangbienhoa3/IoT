#include "face_labels.hpp"

#include "face_binary.hpp"
#include "state.hpp"

#include <algorithm>
#include <cstring>

namespace kit {
namespace {
constexpr uint8_t version = 1;

bool valid_name(std::string_view name) {
    if (name.empty() || name.size() > FaceLabels::kMaxNameBytes)
        return false;
    bool visible = false;
    for (std::size_t i = 0; i < name.size();) {
        uint32_t cp;
        if (!next_utf8(name, i, cp) || cp < 32 || (cp >= 0x7f && cp <= 0x9f) || cp == 0x2028 ||
            cp == 0x2029)
            return false;
        visible |= cp != ' ' && cp != 0xa0 && cp != 0x1680 && !(cp >= 0x2000 && cp <= 0x200a) &&
                   cp != 0x202f && cp != 0x205f && cp != 0x3000 && cp != 0xfeff;
    }
    return visible;
}

auto user_template(const std::vector<FaceTemplate> &templates, std::string_view user_id) {
    return std::find_if(templates.begin(), templates.end(),
                        [user_id](const auto &record) { return record.user_id == user_id; });
}
} // namespace

std::string_view FaceLabels::find(std::string_view user_id) const {
    for (std::size_t i = 0; i < count_; ++i)
        if (entries_[i].user_id == user_id)
            return entries_[i].name;
    return {};
}

bool FaceLabels::set(std::string_view user_id, std::string_view name) {
    if (user_id.empty() || user_id.size() > kMaxUserIdLength || user_id.find('\0') != user_id.npos)
        return false;
    std::size_t i = 0;
    while (i < count_ && entries_[i].user_id != user_id)
        ++i;
    if (!valid_name(name)) {
        if (i < count_)
            erase(i);
        return false;
    }
    if (i == entries_.size())
        return false;
    if (i == count_) {
        std::memcpy(entries_[i].user_id, user_id.data(), user_id.size());
        ++count_;
    }
    auto &stored = entries_[i].name;
    std::memmove(stored, name.data(), name.size());
    std::memset(stored + name.size(), 0, sizeof(stored) - name.size());
    return true;
}

void FaceLabels::erase(std::size_t index) {
    entries_[index] = entries_[--count_];
    entries_[count_] = {};
}

void FaceLabels::retain(const std::vector<FaceTemplate> &templates) {
    std::size_t i = 0;
    while (i < count_) {
        if (user_template(templates, entries_[i].user_id) != templates.end())
            ++i;
        else
            erase(i);
    }
}

void FaceLabels::clear() {
    while (count_)
        entries_[--count_] = {};
}

std::size_t FaceLabels::encode(Blob &blob, const StoreStatus &state,
                               const std::vector<FaceTemplate> &templates) const {
    blob[0] = version;
    blob[1] = 0;
    face_binary::put_le(blob.data() + 2, state.store_epoch);
    face_binary::put_le(blob.data() + 10, state.generation);
    std::size_t pos = kHeaderBytes;
    for (std::size_t i = 0; i < count_; ++i) {
        const auto record = user_template(templates, entries_[i].user_id);
        if (record == templates.end())
            continue;
        const std::string_view name = entries_[i].name;
        face_binary::put_le(blob.data() + pos, record->template_id);
        blob[pos + sizeof(uint32_t)] = name.size();
        pos += kRecordPrefix;
        std::memcpy(blob.data() + pos, name.data(), name.size());
        pos += name.size();
        ++blob[1];
    }
    return blob[1] ? pos : 0;
}

bool FaceLabels::decode(const Blob &blob, std::size_t size, const StoreStatus &state,
                        const std::vector<FaceTemplate> &templates) {
    clear();
    if (size < kHeaderBytes || size > blob.size() || blob[0] != version ||
        blob[1] > kDefaultMaxTemplates ||
        face_binary::get_le<uint64_t>(blob.data() + 2) != state.store_epoch ||
        face_binary::get_le<uint64_t>(blob.data() + 10) != state.generation)
        return false;
    std::size_t pos = kHeaderBytes;
    for (std::size_t i = 0; i < blob[1]; ++i) {
        if (size - pos < kRecordPrefix)
            break;
        const auto id = face_binary::get_le<uint32_t>(blob.data() + pos);
        const auto len = blob[pos + sizeof(uint32_t)];
        pos += kRecordPrefix;
        if (len > size - pos)
            break;
        const auto record = std::find_if(templates.begin(), templates.end(),
                                         [id](const auto &item) { return item.template_id == id; });
        const std::string_view name(reinterpret_cast<const char *>(blob.data() + pos), len);
        if (record == templates.end() || !find(record->user_id).empty() ||
            !set(record->user_id, name))
            break;
        pos += len;
    }
    if (count_ == blob[1] && pos == size)
        return true;
    clear();
    return false;
}

void copy_face_text(char *out, std::size_t capacity, std::string_view text) {
    if (!capacity)
        return;
    std::size_t length = text.size();
    const bool dots = length >= capacity && capacity > 3;
    if (length >= capacity) {
        length = capacity - 1 - (dots ? 3 : 0);
        while (length && (static_cast<unsigned char>(text[length]) & 0xc0) == 0x80)
            --length;
    }
    if (length)
        std::memcpy(out, text.data(), length);
    if (dots) {
        std::memcpy(out + length, "...", 3);
        length += 3;
    }
    out[length] = '\0';
}

void format_face_match(char *out, std::size_t capacity, std::string_view user_id,
                       std::string_view name) {
    const bool named = valid_name(name);
    const std::string_view prefix = named ? "Đã nhận diện\nTên: " : "Đã nhận diện\nID: ";
    if (capacity <= prefix.size()) {
        copy_face_text(out, capacity, prefix);
        return;
    }
    std::memcpy(out, prefix.data(), prefix.size());
    copy_face_text(out + prefix.size(), capacity - prefix.size(), named ? name : user_id);
}

} // namespace kit
