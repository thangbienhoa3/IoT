#pragma once

#include <cstddef>
#include <cstdint>

namespace kit {
// OOM chỉ giữ mức CRIT trong cửa sổ gần nhất để không khóa vĩnh viễn đường OTA vá lỗi từ xa.
constexpr uint64_t kOomRecentWindowMs = 60000;

// Một mẫu heap đọc ở vòng lặp chính; giữ thuần C++ để kiểm thử trên máy.
struct MemorySample {
    std::size_t free_internal = 0, min_internal = 0, largest_internal = 0, largest_dma = 0;
    std::size_t free_psram = 0, min_psram = 0;
    unsigned oom_count = 0;
    bool oom_recent = false;
};

enum class MemoryPressure { kNormal, kWarning, kCritical };

constexpr bool oom_is_recent(unsigned oom_count, uint64_t now_ms, uint64_t last_oom_ms) {
    return oom_count > 0 && now_ms >= last_oom_ms && (now_ms - last_oom_ms) < kOomRecentWindowMs;
}

constexpr const char *pressure_name(MemoryPressure pressure) {
    return pressure == MemoryPressure::kCritical  ? "CRIT"
           : pressure == MemoryPressure::kWarning ? "WARN"
                                                  : "NORMAL";
}

constexpr MemoryPressure evaluate_memory_pressure(const MemorySample &s) {
    if (s.free_internal < 32768 || s.largest_internal < 20480 || s.largest_dma < 16384 ||
        s.free_psram < 524288 || s.oom_recent)
        return MemoryPressure::kCritical;
    if (s.free_internal < 65536 || s.largest_internal < 36864 || s.largest_dma < 32768 ||
        s.free_psram < 1048576)
        return MemoryPressure::kWarning;
    return MemoryPressure::kNormal;
}

// Bất biến của ota_updater: đủ heap nội tổng và một khối liền cho stack task OTA.
constexpr bool ota_memory_ready(std::size_t free_internal, std::size_t largest_internal,
                                std::size_t stack_bytes) {
    return free_internal >= 64000 && largest_internal >= stack_bytes + 2048;
}

// Trước khi tắt camera: chỉ xét điều kiện mà việc trả DMA camera không cải thiện được.
constexpr bool ota_prepause_ready(const MemorySample &s) {
    return !s.oom_recent && s.free_psram >= 1048576;
}

// Sau khi camera đã trả DMA: từ chối ở cả WARN và CRIT.
constexpr bool ota_postpause_ready(const MemorySample &s, std::size_t stack_bytes) {
    return evaluate_memory_pressure(s) == MemoryPressure::kNormal &&
           ota_memory_ready(s.free_internal, s.largest_internal, stack_bytes);
}
} // namespace kit
