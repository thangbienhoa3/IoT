#pragma once

#include "face_pose.hpp"
#include "face_runtime_state.hpp"
#include "mqtt_protocol.hpp"

namespace face_worker {
using Icon = kit::FaceIcon;

struct Notice {
    kit::FaceDisplayStamp stamp{};
    uint64_t until = 0;
    bool enroll = false;
    Icon icon = Icon::kText;
    unsigned progress = 0;
    // Phiên multi_5: step 0..5 bước đã xong, total_steps 5; single để 0 nên ẩn chấm tiến độ.
    uint8_t step = 0, total_steps = 0;
    kit::PoseCue cue = kit::PoseCue::kNone;
    char text[128]{};
};

struct Snapshot {
    kit::mqtt::FacePresence presence{};
    kit::FaceDisplayStamp stamp{};
    Notice notice{};
    bool firmware_ready = false, enrolling = false;
    uint64_t led_activity_until = 0;
    unsigned stack_free = 0; // HWM stack task kit_face (byte).
};

struct Reply {
    kit::mqtt::FaceCommand command{};
    kit::mqtt::FaceCommandState state = kit::mqtt::FaceCommandState::kFailed;
    kit::mqtt::FaceError error = kit::mqtt::FaceError::kNone;
};

void start_after_wifi(std::string_view boot, bool pending_verify);
Snapshot snapshot();
void boot_verified();
void confirm_boot_press(uint64_t pressed_at);
bool pause_for_ota(uint32_t deadline_ms);
void resume_after_ota();

void route(std::string_view route, std::string_view device);
bool submit(kit::mqtt::FaceCommand command);
bool reply(Reply &reply);
bool test_event();
bool ack(std::string id, uint64_t received_ms, kit::Access access, bool door = false);
std::string next_event(bool online);
} // namespace face_worker
