#include "face_pose.hpp"

#include <algorithm>
#include <cmath>

namespace kit {
namespace {
constexpr float kMinInterOcular = 22.0f;
constexpr float kMinEyeToMouth = 18.0f;
constexpr float kHoldWiden = 0.06f;
constexpr float kHoldRollWiden = 4.0f;

struct PoseRange {
    float yaw_lo, yaw_hi, pitch_lo, pitch_hi, roll_max;
};

// Thứ tự trùng FacePose. Các góc sau bước chính diện dùng pitch tương đối với bước 1.
constexpr PoseRange kRanges[kMultiAngleCount] = {{-0.14f, 0.14f, -0.14f, 0.14f, 16.0f},
                                                 {0.16f, 0.52f, -0.18f, 0.18f, 20.0f},
                                                 {-0.52f, -0.16f, -0.18f, 0.18f, 20.0f},
                                                 {-0.20f, 0.20f, -0.35f, -0.08f, 20.0f},
                                                 {-0.20f, 0.20f, 0.08f, 0.38f, 20.0f}};

float cosine(const Embedding &a, const Embedding &b) {
    float sum = 0.0f;
    for (std::size_t i = 0; i < a.size(); ++i)
        sum += a[i] * b[i];
    return sum;
}

bool inside(int x, int y, int width, int height) {
    return x >= 0 && y >= 0 && x <= width && y <= height;
}
} // namespace

std::string_view face_pose_tag(FacePose pose) {
    switch (pose) {
    case FacePose::kFront:
        return "front";
    case FacePose::kLeft:
        return "left";
    case FacePose::kRight:
        return "right";
    case FacePose::kUp:
        return "up";
    case FacePose::kDown:
        return "down";
    }
    return {};
}

PoseMetrics estimate_pose(const FaceLandmarks &lm, int frame_width, int frame_height) {
    PoseMetrics m;
    if (frame_width <= 0 || frame_height <= 0 ||
        !inside(lm.eye_l_x, lm.eye_l_y, frame_width, frame_height) ||
        !inside(lm.mouth_l_x, lm.mouth_l_y, frame_width, frame_height) ||
        !inside(lm.nose_x, lm.nose_y, frame_width, frame_height) ||
        !inside(lm.eye_r_x, lm.eye_r_y, frame_width, frame_height) ||
        !inside(lm.mouth_r_x, lm.mouth_r_y, frame_width, frame_height))
        return m;
    const float dx = static_cast<float>(lm.eye_r_x - lm.eye_l_x);
    const float dy = static_cast<float>(lm.eye_r_y - lm.eye_l_y);
    if (dx <= 0.0f)
        return m;
    m.inter_ocular = std::hypot(dx, dy);
    if (m.inter_ocular < kMinInterOcular)
        return m;
    const float roll = std::atan2(dy, dx);
    m.roll_deg = roll * 180.0f / 3.14159265358979f;

    // Khử nghiêng đầu: xoay -roll quanh trung điểm hai mắt.
    const float mx = 0.5f * static_cast<float>(lm.eye_l_x + lm.eye_r_x);
    const float my = 0.5f * static_cast<float>(lm.eye_l_y + lm.eye_r_y);
    const float c = std::cos(roll), s = std::sin(roll);
    auto rx = [&](int x, int y) { return (x - mx) * c + (y - my) * s; };
    auto ry = [&](int x, int y) { return -(x - mx) * s + (y - my) * c; };
    const float nose_x = rx(lm.nose_x, lm.nose_y), nose_y = ry(lm.nose_x, lm.nose_y);
    const float mouth_x = 0.5f * (rx(lm.mouth_l_x, lm.mouth_l_y) + rx(lm.mouth_r_x, lm.mouth_r_y));
    m.eye_to_mouth = 0.5f * (ry(lm.mouth_l_x, lm.mouth_l_y) + ry(lm.mouth_r_x, lm.mouth_r_y));
    if (m.eye_to_mouth < kMinEyeToMouth)
        return m;
    m.yaw = kYawSign * (nose_x - 0.5f * mouth_x) / m.inter_ocular;
    m.pitch = nose_y / m.eye_to_mouth - 0.50f;
    m.valid = std::isfinite(m.yaw) && std::isfinite(m.pitch) && std::isfinite(m.roll_deg);
    return m;
}

void PoseSmoother::reset() { state_ = {}; }

PoseMetrics PoseSmoother::update(const PoseMetrics &raw) {
    if (!raw.valid) {
        reset();
        return raw;
    }
    if (!state_.valid) {
        state_ = raw;
        return state_;
    }
    auto blend = [](float previous, float value) { return previous + kAlpha * (value - previous); };
    state_.yaw = blend(state_.yaw, raw.yaw);
    state_.pitch = blend(state_.pitch, raw.pitch);
    state_.roll_deg = blend(state_.roll_deg, raw.roll_deg);
    state_.inter_ocular = blend(state_.inter_ocular, raw.inter_ocular);
    state_.eye_to_mouth = blend(state_.eye_to_mouth, raw.eye_to_mouth);
    return state_;
}

PoseAssessment evaluate_pose_guidance(FacePose target, const FaceLandmarks &lm, bool was_in_target,
                                      int frame_width, int frame_height) {
    return evaluate_pose_guidance(target, estimate_pose(lm, frame_width, frame_height),
                                  was_in_target, 0.0f);
}

PoseAssessment evaluate_pose_guidance(FacePose target, const PoseMetrics &metrics,
                                      bool was_in_target, float baseline_pitch) {
    PoseAssessment a;
    a.metrics = metrics;
    const auto index = static_cast<std::size_t>(target);
    if (!a.metrics.valid || index >= kMultiAngleCount)
        return a;
    const auto &r = kRanges[index];
    const float w = was_in_target ? kHoldWiden : 0.0f;
    const float yaw = metrics.yaw;
    const float pitch = target == FacePose::kFront ? metrics.pitch : metrics.pitch - baseline_pitch;
    auto set = [&a](PoseGuidance g, PoseCue cue) {
        a.guidance = g;
        a.cue = cue;
        return a;
    };
    if (std::fabs(a.metrics.roll_deg) > r.roll_max + (was_in_target ? kHoldRollWiden : 0.0f))
        return set(PoseGuidance::kTiltHead, PoseCue::kLevelHead);
    const bool yaw_ok = yaw >= r.yaw_lo - w && yaw <= r.yaw_hi + w;
    const bool pitch_ok = pitch >= r.pitch_lo - w && pitch <= r.pitch_hi + w;
    // Hướng quay về vùng mục tiêu: yaw quá lớn (đang quay trái) thì quay về phải.
    const PoseCue yaw_cue = yaw > r.yaw_hi ? PoseCue::kRight : PoseCue::kLeft;
    const PoseCue pitch_cue = pitch > r.pitch_hi ? PoseCue::kUp : PoseCue::kDown;

    switch (target) {
    case FacePose::kFront:
        if (!yaw_ok)
            return set(PoseGuidance::kAlignYawCenter, yaw_cue);
        if (!pitch_ok)
            return set(PoseGuidance::kAlignPitchCenter, pitch_cue);
        break;
    case FacePose::kLeft:
        if (!pitch_ok)
            return set(PoseGuidance::kAlignPitchCenter, pitch_cue);
        if (yaw > r.yaw_hi + w)
            return set(PoseGuidance::kTurnLeftLess, PoseCue::kRight);
        if (!yaw_ok)
            return set(yaw < 0.5f * r.yaw_lo ? PoseGuidance::kTurnLeft
                                             : PoseGuidance::kTurnLeftMore,
                       PoseCue::kLeft);
        break;
    case FacePose::kRight:
        if (!pitch_ok)
            return set(PoseGuidance::kAlignPitchCenter, pitch_cue);
        if (yaw < r.yaw_lo - w)
            return set(PoseGuidance::kTurnRightLess, PoseCue::kLeft);
        if (!yaw_ok)
            return set(yaw > 0.5f * r.yaw_hi ? PoseGuidance::kTurnRight
                                             : PoseGuidance::kTurnRightMore,
                       PoseCue::kRight);
        break;
    case FacePose::kUp:
        if (!yaw_ok)
            return set(PoseGuidance::kAlignYawCenter, yaw_cue);
        if (pitch < r.pitch_lo - w)
            return set(PoseGuidance::kLookUpLess, PoseCue::kDown);
        if (!pitch_ok)
            return set(PoseGuidance::kLookUp, PoseCue::kUp);
        break;
    case FacePose::kDown:
        if (!yaw_ok)
            return set(PoseGuidance::kAlignYawCenter, yaw_cue);
        if (pitch > r.pitch_hi + w)
            return set(PoseGuidance::kLookDownLess, PoseCue::kUp);
        if (!pitch_ok)
            return set(PoseGuidance::kLookDown, PoseCue::kDown);
        break;
    }
    return set(PoseGuidance::kInTarget, PoseCue::kNone);
}

const char *pose_guidance_text(FacePose target, PoseGuidance guidance, bool waiting_boot) {
    switch (guidance) {
    case PoseGuidance::kInvalidLandmarks:
    case PoseGuidance::kTiltHead:
        return "Giữ thẳng đầu";
    case PoseGuidance::kAlignYawCenter:
        return "Nhìn thẳng về trước";
    case PoseGuidance::kAlignPitchCenter:
        return "Giữ đầu cân bằng";
    case PoseGuidance::kTurnLeft:
        return "Quay nhẹ sang trái";
    case PoseGuidance::kTurnLeftMore:
        return "Quay thêm sang trái";
    case PoseGuidance::kTurnRight:
        return "Quay nhẹ sang phải";
    case PoseGuidance::kTurnRightMore:
        return "Quay thêm sang phải";
    case PoseGuidance::kTurnLeftLess:
    case PoseGuidance::kTurnRightLess:
        return "Quay bớt lại";
    case PoseGuidance::kLookUp:
        return "Ngẩng đầu nhẹ";
    case PoseGuidance::kLookUpLess:
        return "Ngẩng bớt lại";
    case PoseGuidance::kLookDown:
        return "Cúi đầu nhẹ";
    case PoseGuidance::kLookDownLess:
        return "Cúi bớt lại";
    case PoseGuidance::kInTarget:
        return waiting_boot && target == FacePose::kFront
                   ? "1/5 Nhìn thẳng tốt!\nNhấn ngắn BOOT để bắt đầu"
                   : "Giữ yên...";
    }
    return "Giữ thẳng đầu";
}

const char *pose_step_done_text(FacePose pose) {
    switch (pose) {
    case FacePose::kFront:
        return "Xong 1/5 - Thẳng";
    case FacePose::kLeft:
        return "Xong 2/5 - Trái";
    case FacePose::kRight:
        return "Xong 3/5 - Phải";
    case FacePose::kUp:
        return "Xong 4/5 - Ngẩng";
    case FacePose::kDown:
        return "Xong 5/5 - Cúi";
    }
    return "Xong";
}

const char *multi_step_event_text(MultiStepEvent event) {
    return event == MultiStepEvent::kIdentityMismatch ? "Không khớp bước 1\nThử lại góc này"
                                                      : "Mẫu chưa ổn định\nGiữ yên góc này";
}

void MultiAngleEnrollTracker::start(uint64_t now_ms) {
    reset();
    active_ = true;
    hold_start_ms_ = now_ms;
}

void MultiAngleEnrollTracker::reset() {
    results_ = {};
    first_sample_ = {};
    hold_start_ms_ = first_sample_ms_ = 0;
    step_ = 0;
    baseline_pitch_ = 0.0f;
    miss_frames_ = 0;
    active_ = boot_confirmed_ = holding_ = has_first_sample_ = false;
}

void MultiAngleEnrollTracker::set_baseline_pitch(float pitch) {
    if (std::isfinite(pitch))
        baseline_pitch_ = std::clamp(pitch, -0.10f, 0.10f);
}

void MultiAngleEnrollTracker::confirm_boot(uint64_t) {
    if (!active_)
        return;
    boot_confirmed_ = true;
    restart_hold();
}

void MultiAngleEnrollTracker::restart_hold() {
    holding_ = has_first_sample_ = false;
    first_sample_ = {};
    miss_frames_ = 0;
}

unsigned MultiAngleEnrollTracker::hold_progress(uint64_t now_ms) const {
    if (!holding_ || now_ms < hold_start_ms_)
        return 0;
    const auto elapsed = now_ms - hold_start_ms_;
    return elapsed >= kStepHoldMs ? 100u : static_cast<unsigned>(elapsed * 100 / kStepHoldMs);
}

bool MultiAngleEnrollTracker::needs_embedding(uint64_t now_ms) const {
    if (!active_ || !boot_confirmed_ || !holding_ || miss_frames_ != 0 || now_ms < hold_start_ms_)
        return false;
    if (!has_first_sample_)
        return now_ms - hold_start_ms_ >= kSampleGapMs;
    return now_ms - hold_start_ms_ >= kStepHoldMs && now_ms >= first_sample_ms_ &&
           now_ms - first_sample_ms_ >= kSampleGapMs;
}

MultiStepEvent MultiAngleEnrollTracker::observe_frame(EnrollGuidance frame_guidance,
                                                      PoseGuidance pose_guidance, uint64_t now_ms) {
    if (!active_ || !boot_confirmed_)
        return MultiStepEvent::kNone;
    if (frame_guidance == EnrollGuidance::kNoFace ||
        frame_guidance == EnrollGuidance::kMultipleFaces || now_ms < hold_start_ms_) {
        restart_hold();
        return MultiStepEvent::kNone;
    }
    if (frame_guidance != EnrollGuidance::kHoldStill || pose_guidance != PoseGuidance::kInTarget) {
        if (holding_ && ++miss_frames_ > kMaxMissFrames)
            restart_hold();
        return MultiStepEvent::kNone;
    }
    miss_frames_ = 0;
    if (!holding_) {
        holding_ = true;
        hold_start_ms_ = now_ms;
    }
    return MultiStepEvent::kNone;
}

MultiStepEvent MultiAngleEnrollTracker::observe_embedding(const Embedding &raw, uint64_t now_ms) {
    if (!needs_embedding(now_ms))
        return MultiStepEvent::kNone;
    Embedding sample;
    if (!normalize_embedding(raw, sample)) {
        restart_hold();
        return MultiStepEvent::kStepUnstable;
    }
    if (!has_first_sample_) {
        first_sample_ = sample;
        first_sample_ms_ = now_ms;
        has_first_sample_ = true;
        return MultiStepEvent::kNone;
    }
    if (cosine(first_sample_, sample) < kIntraPoseMinCosine) {
        restart_hold();
        return MultiStepEvent::kStepUnstable;
    }
    for (std::size_t i = 0; i < sample.size(); ++i)
        sample[i] += first_sample_[i];
    Embedding averaged;
    if (!normalize_embedding(sample, averaged)) {
        restart_hold();
        return MultiStepEvent::kStepUnstable;
    }
    // Xác minh cùng người với mốc chính diện để không trộn embedding của hai người.
    if (step_ > 0 && cosine(averaged, results_[0]) < kCrossPoseMinCosine) {
        restart_hold();
        return MultiStepEvent::kIdentityMismatch;
    }
    results_[step_] = averaged;
    restart_hold();
    if (step_ + 1 == kMultiAngleCount) {
        active_ = false;
        return MultiStepEvent::kAllCompleted;
    }
    ++step_;
    return MultiStepEvent::kStepCaptured;
}
} // namespace kit
