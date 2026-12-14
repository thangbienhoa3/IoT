#pragma once
#include "chime.hpp"
#include "face_labels.hpp"
#include <cstdlib>
#include <cstring>

namespace kit {
inline Chime face_watch_chime(FaceIcon icon) {
    if (icon == FaceIcon::kSuccess)
        return Chime::kSuccess;
    if (icon == FaceIcon::kDenied || icon == FaceIcon::kAlert)
        return Chime::kFail;
    return Chime::kNone;
}

inline FaceIcon access_text(Access access, std::string_view name, char (&text)[128]) {
    switch (access) {
    case Access::kChecking:
        std::strcpy(text, "Đang kiểm tra quyền...");
        return FaceIcon::kChecking;
    case Access::kGranted:
    case Access::kNone:
    case Access::kGreeting: {
        constexpr char prefix[] = "Xin chào ";
        const char *suffix = access == Access::kGranted ? "\nMời vào" : "";
        std::strcpy(text, prefix);
        copy_face_text(text + sizeof(prefix) - 1,
                       sizeof(text) - sizeof(prefix) + 1 - std::strlen(suffix), name);
        if (name.empty())
            text[sizeof(prefix) - 2] = 0;
        std::strcat(text, suffix);
        return FaceIcon::kSuccess;
    }
    case Access::kDenied:
        std::strcpy(text, "Không có quyền mở cửa này");
        return FaceIcon::kDenied;
    case Access::kTimeout:
    case Access::kAlert:
        std::strcpy(text, access == Access::kTimeout ? "Không liên lạc được máy chủ"
                                                     : "Chưa mở được cửa");
        return FaceIcon::kAlert;
    }
    std::abort();
}
} // namespace kit
