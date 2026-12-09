#pragma once

#include "face_service.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <string_view>

namespace kit {
enum class FacePose : uint8_t { kFront = 0, kLeft = 1, kRight = 2, kUp = 3, kDown = 4 };
constexpr std::size_t kMultiAngleCount = 5;
// Theo đo trên OV3660 (hmirror=0, vflip=0), quay sang trái của người dùng làm mũi dịch sang
// trái ảnh. Đảo dấu độ lệch ảnh để yaw dương tương ứng với kLeft.
constexpr float kYawSign = -1.0f;

std::string_view face_pose_tag(FacePose pose);

// Hướng người dùng cần di chuyển đầu, nhìn từ phía người dùng.
enum class PoseCue : uint8_t { kNone, kCenter, kLeft, kRight, kUp, kDown, kLevelHead };

enum class PoseGuidance : uint8_t {
    kInvalidLandmarks,
    kTiltHead,
    kAlignYawCenter,
    kAlignPitchCenter,
    kTurnLeft,
    kTurnLeftMore,
    kTurnLeftLess,
    kTurnRight,
    kTurnRightMore,
    kTurnRightLess,
    kLookUp,
    kLookUpLess,
    kLookDown,
    kLookDownLess,
    kInTarget
};

// Đúng thứ tự MSRMNP_S8_V1 (ESP-DL): eye_l, mouth_l, nose, eye_r, mouth_r.
struct FaceLandmarks {
    int eye_l_x, eye_l_y;
    int mouth_l_x, mouth_l_y;
    int nose_x, nose_y;
    int eye_r_x, eye_r_y;
    int mouth_r_x, mouth_r_y;
};

struct PoseMetrics {
    bool valid = false;
    float yaw = 0.0f;   // > 0: người dùng quay sang trái của họ.
    float pitch = 0.0f; // < 0: ngẩng đầu; > 0: cúi đầu.
    float roll_deg = 0.0f;
    float inter_ocular = 0.0f;
    float eye_to_mouth = 0.0f;
};

class PoseSmoother {
  public:
    static constexpr float kAlpha = 0.45f;

    void reset();
    PoseMetrics update(const PoseMetrics &raw);

  private:
    PoseMetrics state_{};
};

struct PoseAssessment {
    PoseGuidance guidance = PoseGuidance::kInvalidLandmarks;
    PoseCue cue = PoseCue::kNone;
    PoseMetrics metrics{};
};

PoseMetrics estimate_pose(const FaceLandmarks &lm, int frame_width = 320, int frame_height = 240);
PoseAssessment evaluate_pose_guidance(FacePose target, const FaceLandmarks &lm, bool was_in_target,
                                      int frame_width = 320, int frame_height = 240);
PoseAssessment evaluate_pose_guidance(FacePose target, const PoseMetrics &metrics,
                                      bool was_in_target, float baseline_pitch = 0.0f);

// Nhãn LCD chỉ dùng glyph có trong main/kit_font_vi.c (kiểm trên host).
const char *pose_guidance_text(FacePose target, PoseGuidance guidance, bool waiting_boot);
const char *pose_step_done_text(FacePose pose);

enum class MultiStepEvent : uint8_t {
    kNone,
    kStepCaptured,
    kStepUnstable,
    kIdentityMismatch,
    kAllCompleted
};

const char *multi_step_event_text(MultiStepEvent event);

// Phiên 5 góc all-or-nothing: mẫu chỉ nằm trong đối tượng này (Worker trên PSRAM) tới khi đủ 5.
class MultiAngleEnrollTracker {
  public:
    static constexpr uint64_t kStepHoldMs = 900;
    static constexpr uint64_t kSampleGapMs = 350;
    static constexpr unsigned kMaxMissFrames = 2;
    static constexpr float kIntraPoseMinCosine = 0.65f;
    static constexpr float kCrossPoseMinCosine = 0.40f;

    void start(uint64_t now_ms);
    void reset();
    void confirm_boot(uint64_t now_ms);
    bool active() const { return active_; }
    bool boot_confirmed() const { return boot_confirmed_; }
    std::size_t current_step() const { return step_; }
    FacePose target_pose() const { return static_cast<FacePose>(step_); }
    bool holding() const { return holding_; }
    void set_baseline_pitch(float pitch);
    float baseline_pitch() const { return baseline_pitch_; }
    unsigned hold_progress(uint64_t now_ms) const;
    bool needs_embedding(uint64_t now_ms) const;
    MultiStepEvent observe_frame(EnrollGuidance frame_guidance, PoseGuidance pose_guidance,
                                 uint64_t now_ms);
    MultiStepEvent observe_embedding(const Embedding &raw, uint64_t now_ms);
    const std::array<Embedding, kMultiAngleCount> &embeddings() const { return results_; }

  private:
    void restart_hold();

    std::array<Embedding, kMultiAngleCount> results_{};
    Embedding first_sample_{};
    uint64_t hold_start_ms_ = 0, first_sample_ms_ = 0;
    std::size_t step_ = 0;
    float baseline_pitch_ = 0.0f;
    unsigned miss_frames_ = 0;
    bool active_ = false, boot_confirmed_ = false, holding_ = false, has_first_sample_ = false;
};
} // namespace kit
