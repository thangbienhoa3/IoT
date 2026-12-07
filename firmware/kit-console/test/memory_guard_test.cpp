#include "memory_guard.hpp"

#include <cassert>
#include <cstdio>
#include <cstring>

using namespace kit;

namespace {
constexpr MemorySample normal{65536, 65536, 36864, 32768, 1048576, 1048576, 0};

MemoryPressure with(std::size_t MemorySample::*field, std::size_t value) {
    auto sample = normal;
    sample.*field = value;
    return evaluate_memory_pressure(sample);
}

void pressure_boundaries() {
    using P = MemoryPressure;
    assert(evaluate_memory_pressure(normal) == P::kNormal);
    // Mỗi tiêu chí độc lập: biên dưới WARN, biên CRIT và ngay dưới biên CRIT.
    const struct {
        std::size_t MemorySample::*field;
        std::size_t warn, critical;
    } cases[] = {
        {&MemorySample::free_internal, 65536, 32768},
        {&MemorySample::largest_internal, 36864, 20480},
        {&MemorySample::largest_dma, 32768, 16384},
        {&MemorySample::free_psram, 1048576, 524288},
    };
    for (const auto &c : cases) {
        assert(with(c.field, c.warn) == P::kNormal);
        assert(with(c.field, c.warn - 1) == P::kWarning);
        assert(with(c.field, c.critical) == P::kWarning);
        assert(with(c.field, c.critical - 1) == P::kCritical);
    }
    // min_* chỉ để log, không đổi mức áp lực.
    assert(with(&MemorySample::min_internal, 0) == P::kNormal);
    assert(with(&MemorySample::min_psram, 0) == P::kNormal);
    // OOM cũ (ngoài cửa sổ 60 s) không khóa kCritical vĩnh viễn; OOM gần đây phải vào kCritical.
    auto old_oom = normal;
    old_oom.oom_count = 1;
    old_oom.oom_recent = false;
    assert(evaluate_memory_pressure(old_oom) == P::kNormal);
    auto recent_oom = old_oom;
    recent_oom.oom_recent = true;
    assert(evaluate_memory_pressure(recent_oom) == P::kCritical);
    static_assert(!oom_is_recent(0, 1000, 1000));
    static_assert(oom_is_recent(1, 1000, 1000));
    static_assert(oom_is_recent(1, 60999, 1000));
    static_assert(!oom_is_recent(1, 61000, 1000));
    static_assert(!oom_is_recent(1, 999, 1000));
    assert(evaluate_memory_pressure(MemorySample{}) == P::kCritical);
    assert(std::strcmp(pressure_name(P::kNormal), "NORMAL") == 0);
    assert(std::strcmp(pressure_name(P::kWarning), "WARN") == 0);
    assert(std::strcmp(pressure_name(P::kCritical), "CRIT") == 0);
}

void ota_boundaries() {
    constexpr std::size_t stack = 12288;
    static_assert(ota_memory_ready(64000, stack + 2048, stack));
    assert(!ota_memory_ready(63999, stack + 2048, stack));
    assert(!ota_memory_ready(64000, stack + 2047, stack));
    assert(ota_memory_ready(200000, 200000, stack));
}

void ota_gates() {
    constexpr std::size_t stack = 12288;
    constexpr MemorySample healthy{98000, 90000, 65536, 40960, 3000000, 2900000, 0, false};
    static_assert(ota_prepause_ready(healthy) && ota_postpause_ready(healthy, stack));
    // Ca tái hiện: heap tổng đủ nhưng DMA phân mảnh -> CRIT, phải từ chối.
    auto reproduced = healthy;
    reproduced.largest_internal = 45000;
    reproduced.largest_dma = 15000;
    assert(evaluate_memory_pressure(reproduced) == MemoryPressure::kCritical);
    assert(ota_memory_ready(reproduced.free_internal, reproduced.largest_internal, stack));
    assert(!ota_postpause_ready(reproduced, stack));
    // WARN cũng bị từ chối dù ota_memory_ready() đạt.
    auto warning = healthy;
    warning.largest_dma = 32767;
    assert(evaluate_memory_pressure(warning) == MemoryPressure::kWarning);
    assert(!ota_postpause_ready(warning, stack));
    auto low_heap = healthy;
    low_heap.largest_internal = stack + 2047;
    assert(!ota_postpause_ready(low_heap, stack));
    // Pre-pause chỉ chặn OOM gần đây và PSRAM; DMA thấp để dành cho kiểm tra sau khi tắt camera.
    assert(ota_prepause_ready(reproduced));
    auto oom = healthy;
    oom.oom_count = 1;
    oom.oom_recent = true;
    assert(!ota_prepause_ready(oom));
    oom.oom_recent = false;
    assert(ota_prepause_ready(oom) && ota_postpause_ready(oom, stack));
    auto psram = healthy;
    psram.free_psram = 1048575;
    assert(!ota_prepause_ready(psram));
    psram.free_psram = 1048576;
    assert(ota_prepause_ready(psram));
}
} // namespace

int main() {
    pressure_boundaries();
    ota_boundaries();
    ota_gates();
    std::puts("memory_guard_test PASS");
}
