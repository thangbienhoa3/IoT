#include "face_runtime_state.hpp"

#include <cassert>
#include <cstdio>

using namespace kit;

namespace {
void button_edges() {
    BootButton key;
    const auto expect = [&](bool down, uint64_t at, BootPress action) {
        const auto observed = key.update(down, at);
        assert(observed == action);
    };
    expect(true, 0, BootPress::kNone);
    expect(false, 49, BootPress::kNone);
    expect(true, 100, BootPress::kNone);
    expect(false, 150, BootPress::kShort);
    assert(key.pressed_at() == 100);
    expect(true, 300, BootPress::kNone);
    expect(false, 1100, BootPress::kShort);
    expect(true, 1200, BootPress::kNone);
    expect(false, 2001, BootPress::kNone);
    expect(true, 3000, BootPress::kNone);
    expect(true, 5999, BootPress::kNone);
    expect(true, 6000, BootPress::kPortal);
    expect(true, 9000, BootPress::kPortal);
    expect(false, 9060, BootPress::kNone);
}

void display_priority_and_stamp() {
    using P = FaceDisplayPriority;
    assert(face_display_priority(true, true, 200, 5000, 3000) == P::kOta);
    assert(face_display_priority(false, true, 200, 5000, 3000) == P::kEnroll);
    assert(face_display_priority(false, false, 4999, 5000, 5100) == P::kWeb);
    assert(face_display_priority(false, false, 5000, 5000, 5100) == P::kWatch);
    assert(face_display_priority(false, false, 5100, 5000, 5100) == P::kIdle);
    constexpr FaceDisplayStamp now{7, 2, 3};
    assert(face_notice_current(now, now, 199, 200));
    assert(!face_notice_current(now, now, 200, 200));
    assert(face_notice_current(now, now, 3500, 200, true));
    assert(!face_notice_current({6, 2, 3}, now, 3500, 200, true));
    assert(!face_notice_current({6, 2, 3}, now, 199, 200));
    assert(!face_notice_current({7, 1, 3}, now, 199, 200));
    assert(!face_notice_current({7, 2, 2}, now, 199, 200));
}

void face_led_patterns() {
    using I = FaceIcon;
    assert(!face_status_led_on(false, false, false, I::kText, 0, 0));
    assert(face_status_led_on(false, false, false, I::kText, 1149, 1150));
    assert(!face_status_led_on(false, false, false, I::kText, 1150, 1150));
    assert(face_status_led_on(false, false, true, I::kAligning, 499, 0));
    assert(!face_status_led_on(false, false, true, I::kAligning, 500, 0));
    assert(face_status_led_on(false, false, true, I::kAligning, 1000, 0));
    assert(face_status_led_on(false, false, true, I::kHolding, 149, 0));
    assert(!face_status_led_on(false, false, true, I::kHolding, 150, 400));
    assert(face_status_led_on(false, false, true, I::kHolding, 300, 0));
    assert(!face_status_led_on(false, false, false, I::kHolding, 300, 0));
    assert(face_status_led_on(false, false, false, I::kSuccess, 1399, 1400));
    assert(!face_status_led_on(false, false, false, I::kSuccess, 1400, 1400));
    assert(!face_status_led_on(true, false, true, I::kHolding, 0, 400));
    assert(!face_status_led_on(false, true, false, I::kSuccess, 0, 400));
}

void firmware_health() {
    assert(!face_firmware_healthy(false, 6000, 1000, 5800));
    assert(!face_firmware_healthy(true, 10, 1000, 5800));
    assert(!face_firmware_healthy(true, 5999, 1000, 5800));
    assert(face_firmware_healthy(true, 6000, 1000, 5800));
    assert(face_firmware_healthy(true, 13799, 1000, 5800));
    assert(!face_firmware_healthy(true, 13800, 1000, 5800));
}
} // namespace

int main() {
    button_edges();
    display_priority_and_stamp();
    firmware_health();
    face_led_patterns();
    std::puts("Điều phối Face AI: 4 nhóm kiểm thử đạt");
}
