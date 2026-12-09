#include "face_pose.hpp"

#include <cassert>
#include <cmath>
#include <cstdio>
#include <limits>

namespace {
using namespace kit;

constexpr float kPi = 3.14159265358979f;

// s_std_ldks_112 của ESP-DL theo thứ tự eye_l, mouth_l, nose, eye_r, mouth_r.
constexpr float kStd[10] = {38.2946f, 51.6963f, 41.5493f, 92.3655f, 56.0252f,
                            71.7366f, 73.5318f, 51.5014f, 70.7299f, 92.2041f};

FaceLandmarks from_points(const float (&p)[10]) {
    int v[10];
    for (int i = 0; i < 10; ++i)
        v[i] = static_cast<int>(std::lround(p[i]));
    return {v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9]};
}

// Mặt chuẩn ESP-DL phóng 2x đặt giữa khung 320x240, xoay quanh tâm mặt roll_deg độ.
FaceLandmarks canonical(float roll_deg = 0.0f) {
    const float c = std::cos(roll_deg * kPi / 180.0f), s = std::sin(roll_deg * kPi / 180.0f);
    float p[10];
    for (int i = 0; i < 5; ++i) {
        const float x = (kStd[2 * i] - 56.0f) * 2.0f, y = (kStd[2 * i + 1] - 72.0f) * 2.0f;
        p[2 * i] = 160.0f + x * c - y * s;
        p[2 * i + 1] = 120.0f + x * s + y * c;
    }
    return from_points(p);
}

// Mặt tổng hợp: khoảng cách mắt 100 px, mắt-miệng 80 px, tọa độ nguyên chính xác.
FaceLandmarks synthetic(float yaw, float pitch) {
    const float nose_x = 160.0f + kYawSign * yaw * 100.0f;
    const float p[10] = {110.0f, 80.0f, 130.0f, 160.0f, nose_x, 80.0f + (pitch + 0.5f) * 80.0f,
                         210.0f, 80.0f, 190.0f, 160.0f};
    return from_points(p);
}

void canonical_front() {
    const auto m = estimate_pose(canonical());
    assert(m.valid);
    assert(std::fabs(m.yaw) < 0.02f && std::fabs(m.pitch) < 0.02f && std::fabs(m.roll_deg) < 1.0f);
    const auto a = evaluate_pose_guidance(FacePose::kFront, canonical(), false);
    assert(a.guidance == PoseGuidance::kInTarget && a.cue == PoseCue::kNone);
}

void roll_invariance() {
    const auto base = estimate_pose(canonical());
    const auto rolled = estimate_pose(canonical(9.0f));
    assert(rolled.valid);
    assert(std::fabs(rolled.roll_deg - 9.0f) < 1.5f);
    assert(std::fabs(rolled.yaw - base.yaw) < 0.02f &&
           std::fabs(rolled.pitch - base.pitch) < 0.02f);
    assert(evaluate_pose_guidance(FacePose::kFront, canonical(9.0f), false).guidance ==
           PoseGuidance::kInTarget);
    for (auto target :
         {FacePose::kFront, FacePose::kLeft, FacePose::kRight, FacePose::kUp, FacePose::kDown}) {
        const auto a = evaluate_pose_guidance(target, canonical(24.0f), false);
        assert(a.guidance == PoseGuidance::kTiltHead && a.cue == PoseCue::kLevelHead);
    }
}

void target_poses() {
    auto check = [](FacePose target, float yaw, float pitch, PoseGuidance g, PoseCue cue) {
        const auto a = evaluate_pose_guidance(target, synthetic(yaw, pitch), false);
        assert(a.metrics.valid);
        assert(a.guidance == g && a.cue == cue);
    };
    check(FacePose::kFront, 0.14f, -0.13f, PoseGuidance::kInTarget, PoseCue::kNone);
    check(FacePose::kLeft, 0.16f, 0.17f, PoseGuidance::kInTarget, PoseCue::kNone);
    check(FacePose::kLeft, 0.52f, 0.0f, PoseGuidance::kInTarget, PoseCue::kNone);
    check(FacePose::kRight, -0.52f, -0.17f, PoseGuidance::kInTarget, PoseCue::kNone);
    check(FacePose::kUp, 0.19f, -0.33f, PoseGuidance::kInTarget, PoseCue::kNone);
    check(FacePose::kDown, -0.19f, 0.35f, PoseGuidance::kInTarget, PoseCue::kNone);
    // Chưa đủ góc.
    check(FacePose::kLeft, 0.0f, 0.0f, PoseGuidance::kTurnLeft, PoseCue::kLeft);
    check(FacePose::kRight, 0.0f, 0.0f, PoseGuidance::kTurnRight, PoseCue::kRight);
    check(FacePose::kUp, 0.0f, 0.0f, PoseGuidance::kLookUp, PoseCue::kUp);
    check(FacePose::kDown, 0.0f, 0.0f, PoseGuidance::kLookDown, PoseCue::kDown);
    check(FacePose::kRight, -0.12f, 0.0f, PoseGuidance::kTurnRightMore, PoseCue::kRight);
    // Quá góc.
    check(FacePose::kLeft, 0.54f, 0.0f, PoseGuidance::kTurnLeftLess, PoseCue::kRight);
    check(FacePose::kRight, -0.54f, 0.0f, PoseGuidance::kTurnRightLess, PoseCue::kLeft);
    check(FacePose::kUp, 0.0f, -0.38f, PoseGuidance::kLookUpLess, PoseCue::kDown);
    check(FacePose::kDown, 0.0f, 0.40f, PoseGuidance::kLookDownLess, PoseCue::kUp);
    // Lệch trục phụ và lệch khỏi chính diện.
    check(FacePose::kLeft, 0.28f, 0.20f, PoseGuidance::kAlignPitchCenter, PoseCue::kUp);
    check(FacePose::kUp, 0.25f, -0.16f, PoseGuidance::kAlignYawCenter, PoseCue::kRight);
    check(FacePose::kFront, -0.20f, 0.0f, PoseGuidance::kAlignYawCenter, PoseCue::kLeft);
    check(FacePose::kFront, 0.0f, -0.15f, PoseGuidance::kAlignPitchCenter, PoseCue::kDown);
}

void hysteresis() {
    const auto lm = synthetic(0.11f, 0.0f);
    assert(evaluate_pose_guidance(FacePose::kLeft, lm, false).guidance ==
           PoseGuidance::kTurnLeftMore);
    assert(evaluate_pose_guidance(FacePose::kLeft, lm, true).guidance == PoseGuidance::kInTarget);
    // Giữ trong biên nới 0.06, từ chối khi vượt biên.
    assert(evaluate_pose_guidance(FacePose::kLeft, synthetic(0.09f, 0.0f), true).guidance ==
           PoseGuidance::kTurnLeftMore);
    assert(evaluate_pose_guidance(FacePose::kFront, synthetic(0.19f, 0.19f), true).guidance ==
           PoseGuidance::kInTarget);
    assert(evaluate_pose_guidance(FacePose::kFront, synthetic(0.19f, 0.0f), false).guidance ==
           PoseGuidance::kAlignYawCenter);
    assert(evaluate_pose_guidance(FacePose::kFront, synthetic(0.0f, 0.21f), true).guidance ==
           PoseGuidance::kAlignPitchCenter);
    PoseMetrics metrics{true, 0.0f, 0.0f, 20.0f};
    assert(evaluate_pose_guidance(FacePose::kFront, metrics, true).guidance ==
           PoseGuidance::kInTarget);
    assert(evaluate_pose_guidance(FacePose::kFront, metrics, false).guidance ==
           PoseGuidance::kTiltHead);
    metrics.roll_deg = 21.0f;
    assert(evaluate_pose_guidance(FacePose::kFront, metrics, true).guidance ==
           PoseGuidance::kTiltHead);
}

void smooths_pose_jitter() {
    PoseSmoother smoother;
    const PoseMetrics steady{true, 0.20f, -0.10f, 2.0f, 50.0f, 40.0f};
    const PoseMetrics jitter{true, 0.24f, -0.15f, 4.0f, 52.0f, 39.0f};
    assert(smoother.update(steady).yaw == steady.yaw);
    const auto smoothed = smoother.update(jitter);
    assert(smoothed.valid);
    assert(std::fabs(smoothed.yaw - 0.218f) < 1e-4f);
    assert(std::fabs(smoothed.pitch + 0.1225f) < 1e-4f);
    assert(std::fabs(smoothed.roll_deg - 2.9f) < 1e-4f);
    assert(std::fabs(smoothed.inter_ocular - 50.9f) < 1e-4f);
    assert(std::fabs(smoothed.eye_to_mouth - 39.55f) < 1e-4f);
    assert(std::fabs(smoother.update(steady).yaw - 0.2099f) < 1e-4f);

    const auto invalid = smoother.update(PoseMetrics{false, 0.0f, 0.0f, 0.0f, 20.0f});
    assert(!invalid.valid && invalid.inter_ocular == 20.0f);
    assert(smoother.update(jitter).yaw == jitter.yaw);
    smoother.reset();
    assert(smoother.update(steady).pitch == steady.pitch);
}

void compensates_baseline_pitch() {
    MultiAngleEnrollTracker t;
    assert(t.baseline_pitch() == 0.0f);
    t.set_baseline_pitch(0.08f);
    const PoseMetrics up{true, 0.0f, -0.02f};
    assert(evaluate_pose_guidance(FacePose::kUp, up, false).guidance == PoseGuidance::kLookUp);
    const auto corrected = evaluate_pose_guidance(FacePose::kUp, up, false, t.baseline_pitch());
    assert(corrected.guidance == PoseGuidance::kInTarget && corrected.metrics.pitch == up.pitch);
    const PoseMetrics tilted{true, 0.24f, 0.22f};
    assert(evaluate_pose_guidance(FacePose::kLeft, tilted, false, t.baseline_pitch()).guidance ==
           PoseGuidance::kInTarget);
    const PoseMetrics down{true, 0.0f, 0.10f};
    assert(evaluate_pose_guidance(FacePose::kDown, down, false, t.baseline_pitch()).guidance ==
           PoseGuidance::kLookDown);
    const PoseMetrics front{true, 0.0f, 0.18f};
    assert(evaluate_pose_guidance(FacePose::kFront, front, false, t.baseline_pitch()).guidance ==
           PoseGuidance::kAlignPitchCenter);

    t.set_baseline_pitch(0.25f);
    assert(t.baseline_pitch() == 0.10f);
    t.set_baseline_pitch(-0.25f);
    assert(t.baseline_pitch() == -0.10f);
    t.set_baseline_pitch(std::numeric_limits<float>::infinity());
    t.set_baseline_pitch(std::numeric_limits<float>::quiet_NaN());
    assert(t.baseline_pitch() == -0.10f);
    t.reset();
    assert(t.baseline_pitch() == 0.0f);
}

void invalid_geometry() {
    auto invalid = [](FaceLandmarks lm, int w = 320, int h = 240) {
        assert(!estimate_pose(lm, w, h).valid);
        const auto a = evaluate_pose_guidance(FacePose::kFront, lm, false, w, h);
        assert(a.guidance == PoseGuidance::kInvalidLandmarks);
    };
    auto lm = canonical();
    std::swap(lm.eye_l_x, lm.eye_r_x);
    invalid(lm);
    invalid({150, 100, 150, 140, 160, 120, 170, 100, 170, 140}); // inter_ocular 20 px
    invalid({140, 100, 150, 116, 160, 108, 180, 100, 170, 116}); // eye_to_mouth 16 px
    lm = canonical();
    lm.mouth_r_y = 241;
    invalid(lm);
    lm = canonical();
    lm.eye_l_x = -1;
    invalid(lm);
    invalid(canonical(), 0, 240);
    assert(estimate_pose(canonical(), 320, 240).valid);
}

void pose_tags() {
    assert(face_pose_tag(FacePose::kFront) == "front");
    assert(face_pose_tag(FacePose::kLeft) == "left");
    assert(face_pose_tag(FacePose::kRight) == "right");
    assert(face_pose_tag(FacePose::kUp) == "up");
    assert(face_pose_tag(FacePose::kDown) == "down");
    assert(kMultiAngleCount == 5 && kYawSign == -1.0f);
    const auto left = synthetic(0.28f, 0.0f);
    assert(left.nose_x < 160 && estimate_pose(left).yaw > 0.0f);
    assert(evaluate_pose_guidance(FacePose::kLeft, left, false).guidance ==
           PoseGuidance::kInTarget);
    assert(evaluate_pose_guidance(FacePose::kFront, left, false).cue == PoseCue::kRight);
}
Embedding person(std::size_t axis, float noise_axis_weight = 0.0f, std::size_t noise_axis = 100) {
    Embedding v{};
    v[axis] = 1.0f;
    v[noise_axis] += noise_axis_weight;
    return v;
}

float dot(const Embedding &a, const Embedding &b) {
    float sum = 0.0f;
    for (std::size_t i = 0; i < a.size(); ++i)
        sum += a[i] * b[i];
    return sum;
}

// Giữ bước hiện tại cho tới khi ra sự kiện; trả sự kiện của mẫu thứ hai.
MultiStepEvent capture_step(MultiAngleEnrollTracker &t, uint64_t &now, const Embedding &a,
                            const Embedding &b) {
    assert(t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, now) ==
           MultiStepEvent::kNone);
    assert(t.holding() && !t.needs_embedding(now));
    assert(!t.needs_embedding(now + 349));
    now += 350;
    assert(t.needs_embedding(now));
    assert(t.observe_embedding(a, now) == MultiStepEvent::kNone);
    assert(!t.needs_embedding(now));
    now += 549;
    assert(t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, now) ==
           MultiStepEvent::kNone);
    assert(t.hold_progress(now) == 99 && !t.needs_embedding(now));
    ++now;
    assert(t.hold_progress(now) == 100);
    assert(t.needs_embedding(now));
    const auto event = t.observe_embedding(b, now);
    now += 50;
    return event;
}

void tracker_waits_for_boot() {
    MultiAngleEnrollTracker t;
    assert(!t.active());
    t.start(1000);
    assert(t.active() && !t.boot_confirmed() && t.current_step() == 0);
    assert(t.target_pose() == FacePose::kFront);
    assert(t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, 1000) ==
           MultiStepEvent::kNone);
    assert(!t.holding() && !t.needs_embedding(5000));
    assert(t.observe_embedding(person(0), 5000) == MultiStepEvent::kNone);
    t.confirm_boot(5000);
    assert(t.boot_confirmed() && !t.holding());
}

void tracker_spaces_delayed_samples() {
    MultiAngleEnrollTracker t;
    t.start(1000);
    t.confirm_boot(1000);
    t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, 1000);
    assert(t.needs_embedding(1700));
    assert(t.observe_embedding(person(0), 1700) == MultiStepEvent::kNone);
    assert(t.hold_progress(1900) == 100 && !t.needs_embedding(1900));
    assert(!t.needs_embedding(2049) && t.needs_embedding(2050));
    assert(t.observe_embedding(person(0), 2050) == MultiStepEvent::kStepCaptured);
}

void tracker_full_session() {
    MultiAngleEnrollTracker t;
    uint64_t now = 1000;
    t.start(now);
    t.confirm_boot(now);
    const FacePose order[] = {FacePose::kFront, FacePose::kLeft, FacePose::kRight, FacePose::kUp,
                              FacePose::kDown};
    for (std::size_t step = 0; step < kMultiAngleCount; ++step) {
        assert(t.current_step() == step && t.target_pose() == order[step]);
        const auto event =
            capture_step(t, now, person(0, 0.3f, 10 + step), person(0, 0.2f, 20 + step));
        assert(event == (step + 1 < kMultiAngleCount ? MultiStepEvent::kStepCaptured
                                                     : MultiStepEvent::kAllCompleted));
    }
    assert(!t.active());
    for (const auto &e : t.embeddings())
        assert(std::fabs(dot(e, e) - 1.0f) < 1e-4f);
    assert(dot(t.embeddings()[0], t.embeddings()[4]) > 0.9f);
}

void tracker_unstable_and_mismatch() {
    MultiAngleEnrollTracker t;
    uint64_t now = 0;
    t.start(now);
    t.confirm_boot(now);
    // Hai mẫu cùng bước lệch nhau: cosine 0 < 0.65.
    assert(capture_step(t, now, person(0), person(1)) == MultiStepEvent::kStepUnstable);
    assert(t.current_step() == 0);
    assert(capture_step(t, now, person(0), person(0)) == MultiStepEvent::kStepCaptured);
    assert(capture_step(t, now, person(0, 0.5f), person(0, 0.5f)) == MultiStepEvent::kStepCaptured);
    const auto anchor = t.embeddings()[0], left = t.embeddings()[1];
    // Người khác chen vào bước 3 (index 2): ổn định nội bộ nhưng cosine với mốc front < 0.40.
    assert(capture_step(t, now, person(2), person(2)) == MultiStepEvent::kIdentityMismatch);
    assert(t.current_step() == 2 && t.active());
    assert(t.embeddings()[0] == anchor && t.embeddings()[1] == left);
    assert(capture_step(t, now, person(0), person(0)) == MultiStepEvent::kStepCaptured);
    assert(t.current_step() == 3);
}

void tracker_misalignment_keeps_step() {
    MultiAngleEnrollTracker t;
    uint64_t now = 0;
    t.start(now);
    t.confirm_boot(now);
    for (int i = 0; i < 3; ++i)
        assert(capture_step(t, now, person(0), person(0)) == MultiStepEvent::kStepCaptured);
    assert(t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, now) ==
           MultiStepEvent::kNone);
    now += 350;
    assert(t.observe_embedding(person(0), now) == MultiStepEvent::kNone);
    now += 550;
    assert(t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kLookUp, now) ==
           MultiStepEvent::kNone);
    assert(t.holding() && t.hold_progress(now) == 100 && !t.needs_embedding(now));
    now += 120;
    assert(t.observe_frame(EnrollGuidance::kCenterFace, PoseGuidance::kInvalidLandmarks, now) ==
           MultiStepEvent::kNone);
    assert(t.holding() && t.hold_progress(now) == 100 && !t.needs_embedding(now));
    assert(t.observe_embedding(person(0), now) == MultiStepEvent::kNone);
    now += 120;
    t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, now);
    assert(t.needs_embedding(now) && t.current_step() == 3);

    // Khung đạt xóa bộ đếm lệch. Chỉ khung lệch thứ ba liên tiếp hủy giữ và loại mẫu cũ.
    for (int i = 0; i < 3; ++i) {
        now += 120;
        t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kLookUp, now);
        assert(t.holding() == (i < 2) && !t.needs_embedding(now));
    }
    assert(!t.holding() && t.hold_progress(now) == 0 && t.current_step() == 3);
    assert(t.observe_frame(EnrollGuidance::kCenterFace, PoseGuidance::kInTarget, now) ==
           MultiStepEvent::kNone);
    assert(!t.holding() && t.current_step() == 3);
    // Mẫu cũ trước khi lệch không được dùng lại.
    assert(capture_step(t, now, person(0), person(0)) == MultiStepEvent::kStepCaptured);
    assert(t.current_step() == 4);

    t.reset();
    assert(!t.active() && !t.boot_confirmed() && !t.holding() && t.current_step() == 0);
    for (const auto &e : t.embeddings())
        assert(dot(e, e) == 0.0f);
    assert(t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, now) ==
           MultiStepEvent::kNone);
    assert(!t.needs_embedding(now + 5000));
}

void tracker_resets_immediately() {
    MultiAngleEnrollTracker t;
    t.start(1000);
    t.confirm_boot(1000);
    for (auto guidance : {EnrollGuidance::kNoFace, EnrollGuidance::kMultipleFaces}) {
        t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, 1000);
        assert(t.needs_embedding(1350));
        t.observe_frame(guidance, PoseGuidance::kInvalidLandmarks, 1350);
        assert(!t.holding() && t.hold_progress(1350) == 0 && !t.needs_embedding(1350));
    }
    t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, 1000);
    assert(t.holding());
    t.observe_frame(EnrollGuidance::kHoldStill, PoseGuidance::kInTarget, 999);
    assert(!t.holding() && !t.needs_embedding(1900));
}
// Tập glyph đã biên dịch trong main/kit_font_vi.c (chữ dựng sẵn, không dùng dấu tổ hợp).
bool font_has(uint32_t cp) {
    return cp == 0x0a || (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || cp == 0x102 ||
           cp == 0x103 || cp == 0x110 || cp == 0x111 || cp == 0x128 || cp == 0x129 || cp == 0x168 ||
           cp == 0x169 || cp == 0x1a0 || cp == 0x1a1 || cp == 0x1af || cp == 0x1b0 ||
           (cp >= 0x1ea0 && cp <= 0x1ef9);
}

void check_lcd_text(const char *text) {
    assert(text && *text);
    const auto *p = reinterpret_cast<const unsigned char *>(text);
    std::size_t length = 0;
    while (p[length])
        ++length;
    assert(length < 128);
    for (std::size_t i = 0; i < length;) {
        uint32_t cp;
        std::size_t extra;
        if (p[i] < 0x80) {
            cp = p[i];
            extra = 0;
        } else if ((p[i] & 0xe0) == 0xc0) {
            cp = p[i] & 0x1f;
            extra = 1;
        } else if ((p[i] & 0xf0) == 0xe0) {
            cp = p[i] & 0x0f;
            extra = 2;
        } else {
            std::fprintf(stderr, "UTF-8 4 byte trong: %s\n", text);
            assert(false);
            return;
        }
        assert(i + extra < length);
        for (std::size_t k = 1; k <= extra; ++k) {
            assert((p[i + k] & 0xc0) == 0x80);
            cp = (cp << 6) | (p[i + k] & 0x3f);
        }
        if (!font_has(cp)) {
            std::fprintf(stderr, "Thiếu glyph U+%04X trong: %s\n", static_cast<unsigned>(cp), text);
            assert(false);
        }
        i += extra + 1;
    }
}

void lcd_texts() {
    for (int pose = 0; pose < static_cast<int>(kMultiAngleCount); ++pose) {
        check_lcd_text(pose_step_done_text(static_cast<FacePose>(pose)));
        for (int g = 0; g <= static_cast<int>(PoseGuidance::kInTarget); ++g) {
            for (bool waiting : {false, true})
                check_lcd_text(pose_guidance_text(static_cast<FacePose>(pose),
                                                  static_cast<PoseGuidance>(g), waiting));
        }
    }
    for (auto event : {MultiStepEvent::kStepUnstable, MultiStepEvent::kIdentityMismatch})
        check_lcd_text(multi_step_event_text(event));
    // Bộ kiểm tra phải bắt được ký tự ngoài font như dấu tick và gạch dài.
    assert(!font_has(0x2713) && !font_has(0x2014) && !font_has(0x25c0));
}
} // namespace

int main() {
    canonical_front();
    roll_invariance();
    target_poses();
    hysteresis();
    smooths_pose_jitter();
    compensates_baseline_pitch();
    invalid_geometry();
    pose_tags();
    tracker_waits_for_boot();
    tracker_spaces_delayed_samples();
    tracker_full_session();
    tracker_unstable_and_mismatch();
    tracker_misalignment_keeps_step();
    tracker_resets_immediately();
    lcd_texts();
    std::puts("face pose tests passed");
}
