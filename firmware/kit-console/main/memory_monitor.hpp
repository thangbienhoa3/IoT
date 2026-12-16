#pragma once

#include "memory_guard.hpp"
#include <cstddef>
#include <cstdint>

// Đo heap và đếm cấp phát lỗi cho profile Face; dùng chung giữa app.cpp và ota_updater.cpp.
namespace memory_monitor {
void init(); // Đăng ký callback cấp phát lỗi; gọi đầu app_main().
kit::MemorySample sample();
void log_heap_regions(
    const char *stage); // In từng vùng RAM nội 8-bit để tách vùng giữ riêng khỏi heap chính.
unsigned oom_count();   // Rẻ: chỉ đọc biến nguyên tử, gọi được mỗi vòng lặp.
std::size_t oom_last_size();
uint32_t oom_last_caps();
} // namespace memory_monitor
