#pragma once
#include "mqtt_protocol.hpp"

#include <cstdint>

namespace kit {
enum class Chime : uint8_t { kNone, kSuccess, kFail };

// Chính sách chuông duy nhất; main/ chỉ gọi speaker::play(door_chime(...)/face_chime(...)).
// Lệnh QoS 1 gửi lại (duplicate) luôn im lặng vì lần đầu đã kêu.
inline Chime door_chime(door::Status status, door::Error error, bool duplicate) {
    if (duplicate)
        return Chime::kNone;
    return status == door::Status::kTriggered && error == door::Error::kNone ? Chime::kSuccess
                                                                             : Chime::kFail;
}

// Chỉ face.enroll có chuông vì người dùng đứng trước camera chờ kết quả.
inline Chime face_chime(mqtt::FaceCommandKind kind, mqtt::FaceCommandState state,
                        mqtt::FaceError error, bool duplicate) {
    if (duplicate || kind != mqtt::FaceCommandKind::kEnroll)
        return Chime::kNone;
    switch (state) {
    case mqtt::FaceCommandState::kQueued:
    case mqtt::FaceCommandState::kCapturing:
        return Chime::kNone;
    case mqtt::FaceCommandState::kFinished:
        return error == mqtt::FaceError::kNone ? Chime::kSuccess : Chime::kFail;
    case mqtt::FaceCommandState::kFailed:
        return Chime::kFail;
    }
    return Chime::kFail;
}

// Nhận diện khuôn mặt (watch): người lạ/mơ hồ im lặng. Khớp đúng người chỉ kêu success khi
// kit không bật ngõ ra cửa; khi bật, chuông nhường cho kết quả door.unlock từ Backend.
inline Chime face_watch_chime(mqtt::FaceEventKind kind, bool door_enabled) {
    return kind == mqtt::FaceEventKind::kRecognized && !door_enabled ? Chime::kSuccess
                                                                     : Chime::kNone;
}
} // namespace kit
