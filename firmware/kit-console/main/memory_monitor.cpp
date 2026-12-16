#include "memory_monitor.hpp"

#include "esp_attr.h"
#include "esp_err.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include <atomic>

namespace memory_monitor {
namespace {
DRAM_ATTR std::atomic<unsigned> failed{0};
DRAM_ATTR std::atomic<size_t> last_size{0};
DRAM_ATTR std::atomic<uint32_t> last_caps{0};
DRAM_ATTR std::atomic<uint64_t> last_oom_ms{0};

// Chạy ngay trong lời gọi cấp phát lỗi: chỉ ghi biến nguyên tử, không log hay cấp phát.
void IRAM_ATTR count_failed_allocation(size_t size, uint32_t caps, const char *) {
    last_size.store(size, std::memory_order_relaxed);
    last_caps.store(caps, std::memory_order_relaxed);
    last_oom_ms.store(static_cast<uint64_t>(esp_timer_get_time()) / 1000ULL,
                      std::memory_order_relaxed);
    failed.fetch_add(1, std::memory_order_release);
}
} // namespace

void init() { ESP_ERROR_CHECK(heap_caps_register_failed_alloc_callback(count_failed_allocation)); }

kit::MemorySample sample() {
    constexpr uint32_t internal = MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
    const unsigned count = failed.load(std::memory_order_acquire);
    const uint64_t last = last_oom_ms.load(std::memory_order_relaxed);
    const uint64_t now = static_cast<uint64_t>(esp_timer_get_time()) / 1000ULL;
    const bool recent = kit::oom_is_recent(count, now, last);
    return {heap_caps_get_free_size(internal),
            heap_caps_get_minimum_free_size(internal),
            heap_caps_get_largest_free_block(internal),
            heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA),
            heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
            heap_caps_get_minimum_free_size(MALLOC_CAP_SPIRAM),
            count,
            recent,
            heap_caps_get_largest_free_block(internal | MALLOC_CAP_DEFAULT)};
}

void log_heap_regions(const char *stage) {
    constexpr uint32_t internal = MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
    const auto free_internal = heap_caps_get_free_size(internal);
    const auto all_largest = heap_caps_get_largest_free_block(internal);
    const auto main_largest = heap_caps_get_largest_free_block(internal | MALLOC_CAP_DEFAULT);
    ESP_LOGI("kit_memory", "heap_stage=%s free_internal=%u largest_internal=%u largest_main=%u",
             stage ? stage : "unknown", static_cast<unsigned>(free_internal),
             static_cast<unsigned>(all_largest), static_cast<unsigned>(main_largest));
    heap_caps_print_heap_info(internal);
}

unsigned oom_count() { return failed.load(std::memory_order_acquire); }
std::size_t oom_last_size() { return last_size.load(std::memory_order_relaxed); }
uint32_t oom_last_caps() { return last_caps.load(std::memory_order_relaxed); }
} // namespace memory_monitor
