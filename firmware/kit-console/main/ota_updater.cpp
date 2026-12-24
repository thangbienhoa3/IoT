#include "ota_updater.hpp"
#include "board.hpp"
#include "door_output.hpp"
#include "esp_app_desc.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "mbedtls/sha256.h"
#include "memory_guard.hpp"
#ifdef CONFIG_KIT_FACE_AI
#include "memory_monitor.hpp"
#endif
#include "sdkconfig.h"
#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <memory>
#include <new>

namespace ota_updater {
namespace {
constexpr char tag[] = "kit_ota";
#if defined(CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC) && defined(CONFIG_KIT_FACE_STORE_V2)
constexpr auto current_profile = kit::ota::Profile::secure;
#elif defined(CONFIG_KIT_FACE_AI)
constexpr auto current_profile = kit::ota::Profile::face;
#else
constexpr auto current_profile = kit::ota::Profile::mqtt;
#endif
#if defined(CONFIG_KIT_OTA_SECURITY_FLOOR)
static_assert(CONFIG_KIT_OTA_SECURITY_FLOOR >= 1 && CONFIG_KIT_OTA_SECURITY_FLOOR <= 255);
constexpr uint8_t current_floor = static_cast<uint8_t>(CONFIG_KIT_OTA_SECURITY_FLOOR);
#else
constexpr uint8_t current_floor = 1;
#endif
#if defined(CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE) &&                                              \
    !defined(CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK) && !defined(KIT_NVS_MIGRATION_SHA256)
#define KIT_OTA_HAS_DESCRIPTOR 1
static const kit::ota::Descriptor ota_image_descriptor
    __attribute__((section(".rodata_custom_desc"), used, aligned(1))) =
        kit::ota::make_descriptor(current_profile, current_floor);
static_assert(sizeof(ota_image_descriptor) == 16);
#endif
constexpr size_t stack_bytes = 12288;
constexpr size_t read_chunk = 4096;
constexpr uint64_t health_ms = 60000;
constexpr uint64_t download_ms = 180000;
constexpr uint64_t reboot_wait_ms = 3000;
RTC_NOINIT_ATTR kit::ota::RtcCooldownFlag rtc_cooldown;
kit::ota::Cooldown cooldown{};
std::atomic<bool> working{false}, cancelled{false}, restart_ready{false};
uint64_t restart_at = 0;
bool pending_verify = false;
bool valid = false;
uint64_t test_deadline = 0;
uint64_t next_health_call = 0;
const esp_partition_t *running = nullptr;
QueueHandle_t reports = nullptr;
uint64_t now() { return esp_timer_get_time() / 1000; }

bool expected_slot(const esp_partition_t *p) {
    return p && p->type == ESP_PARTITION_TYPE_APP && p->size == kit::ota::max_image_size &&
           ((p->subtype == ESP_PARTITION_SUBTYPE_APP_OTA_0 && p->address == 0x20000) ||
            (p->subtype == ESP_PARTITION_SUBTYPE_APP_OTA_1 && p->address == 0x410000));
}
bool expected_metadata() {
    const auto *meta =
        esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_OTA, nullptr);
    return meta && meta->address == 0xd000 && meta->size == 0x2000;
}
bool running_selected() {
    const auto *selected = esp_ota_get_boot_partition();
    return expected_slot(selected) && expected_slot(running) &&
           selected->address == running->address;
}
bool enabled() {
#if defined(CONFIG_KIT_OTA_ALLOW_ACTIVATION) && defined(KIT_OTA_HAS_DESCRIPTOR)
    return valid && expected_slot(running) && expected_metadata() && running_selected();
#else
    return false;
#endif
}
void report(const kit::mqtt::OtaCommand &cmd, const char *status, unsigned progress,
            const char *error = nullptr) {
    Report item{};
    std::snprintf(item.id, sizeof(item.id), "%s", cmd.id.c_str());
    item.status = status;
    item.progress = progress;
    item.error = error;
    // Một lượt có tối đa 14 mục; khi offline vẫn giữ trạng thái cuối.
    if (xQueueSend(reports, &item, 0) != pdTRUE)
        ESP_LOGW(tag, "Hàng đợi tiến độ OTA đầy");
}
struct Http {
    esp_http_client_handle_t handle = nullptr;
    ~Http() {
        if (handle)
            esp_http_client_cleanup(handle);
    }
};
struct Writer {
    esp_ota_handle_t handle = 0;
    bool active = false;
    ~Writer() {
        if (active)
            esp_ota_abort(handle);
    }
};
struct Sha {
    mbedtls_sha256_context context;
    Sha() { mbedtls_sha256_init(&context); }
    ~Sha() { mbedtls_sha256_free(&context); }
};

const char *stage(const kit::mqtt::OtaCommand &cmd, unsigned &progress) {
    if (std::time(nullptr) >= cmd.expires)
        return "OTA_EXPIRED";
    const auto target = esp_ota_get_next_update_partition(nullptr);
    if (!expected_slot(running) || !expected_slot(target) || target->address == running->address ||
        !expected_metadata())
        return "OTA_FLASH_ERROR";
    struct HeapFree {
        void operator()(char *p) const { heap_caps_free(p); }
    };
#ifdef CONFIG_KIT_FACE_AI
    // Profile Face ưu tiên PSRAM để giữ RAM nội cho Wi-Fi (đánh đổi tốc độ ghi flash);
    // stack kit_ota vẫn ở RAM nội vì ghi flash tắt cache PSRAM.
    std::unique_ptr<char, HeapFree> buffer(static_cast<char *>(
        heap_caps_malloc_prefer(read_chunk, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT,
                                MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)));
#else
    // esp_ota_write dùng đường ghi nhanh khi bộ đệm ở RAM nội (PSRAM làm phương án dự phòng).
    std::unique_ptr<char, HeapFree> buffer(static_cast<char *>(
        heap_caps_malloc_prefer(read_chunk, 2, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT,
                                MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)));
#endif
    if (!buffer)
        return "OTA_LOW_MEMORY";
    esp_http_client_config_t config{};
    config.url = cmd.url.c_str();
    config.transport_type = HTTP_TRANSPORT_OVER_SSL;
    config.crt_bundle_attach = esp_crt_bundle_attach;
    config.disable_auto_redirect = true;
    config.timeout_ms = 8000;
    config.buffer_size = read_chunk;
    Http http{esp_http_client_init(&config)};
    if (!http.handle || esp_http_client_open(http.handle, 0) != ESP_OK)
        return "OTA_HTTP_ERROR";
    const auto length = esp_http_client_fetch_headers(http.handle);
    if (esp_http_client_get_status_code(http.handle) != 200)
        return "OTA_HTTP_ERROR";
    if (length != static_cast<int64_t>(cmd.size) ||
        esp_http_client_is_chunked_response(http.handle))
        return "OTA_SIZE_INVALID";
    report(cmd, "downloading", 0);

    kit::ota::ImageCheck image(cmd.size);
    Writer writer;
    Sha sha;
    if (mbedtls_sha256_starts(&sha.context, 0) != 0)
        return "OTA_FLASH_ERROR";
    uint8_t prefix[kit::ota::ota_prefix_size]{};
    size_t consumed = 0;
    const auto deadline = now() + download_ms;
    while (consumed < cmd.size) {
        if (cancelled.load() || now() >= deadline)
            return "OTA_HTTP_ERROR";
        const int got = esp_http_client_read(http.handle, buffer.get(), read_chunk);
        if (got <= 0)
            return got < 0 ? "OTA_HTTP_ERROR" : "OTA_SIZE_INVALID";
        const auto size = static_cast<size_t>(got);
        const auto *bytes = reinterpret_cast<const uint8_t *>(buffer.get());
        const auto check = image.feed(bytes, size);
        if (check != kit::ota::ImageError::ok)
            return check == kit::ota::ImageError::chip_invalid ? "OTA_CHIP_INVALID"
                                                               : "OTA_SIZE_INVALID";
        if (mbedtls_sha256_update(&sha.context, bytes, size) != 0)
            return "OTA_FLASH_ERROR";

        size_t held = 0;
        if (!writer.active) {
            held = std::min(sizeof(prefix) - consumed, size);
            std::memcpy(prefix + consumed, bytes, held);
            if (consumed + held == sizeof(prefix)) {
                constexpr uint8_t descriptor_magic[]{0x32, 0x54, 0xcd, 0xab};
                if (std::memcmp(prefix + 32, descriptor_magic, sizeof(descriptor_magic)) != 0)
                    return "OTA_CHIP_INVALID";
                if (std::memcmp(prefix + 48, cmd.version.c_str(), cmd.version.size() + 1) != 0)
                    return "OTA_VERSION_INVALID";
#ifdef KIT_OTA_HAS_DESCRIPTOR
                kit::ota::Descriptor incoming{};
                if (!kit::ota::parse_descriptor(prefix + kit::ota::ota_descriptor_offset,
                                                sizeof(incoming), incoming))
                    return "OTA_IMAGE_INCOMPATIBLE";
                const auto compat = kit::ota::compatible(ota_image_descriptor, incoming);
                if (compat != kit::ota::Compatibility::ok)
                    return kit::ota::compatibility_error(compat);
#else
                return "OTA_IMAGE_INCOMPATIBLE";
#endif
                if (esp_ota_begin(target, cmd.size, &writer.handle) != ESP_OK)
                    return "OTA_FLASH_ERROR";
                writer.active = true;
                if (esp_ota_write(writer.handle, prefix, sizeof(prefix)) != ESP_OK)
                    return "OTA_FLASH_ERROR";
            }
        }
        if (writer.active && size > held &&
            esp_ota_write(writer.handle, bytes + held, size - held) != ESP_OK)
            return "OTA_FLASH_ERROR";
        consumed += size;
        const auto percent = static_cast<unsigned>((100 * consumed / cmd.size) / 10) * 10;
        if (percent > progress && percent < 100) {
            progress = percent;
            report(cmd, "downloading", progress);
        }
    }
    if (!writer.active || !esp_http_client_is_complete_data_received(http.handle))
        return "OTA_SIZE_INVALID";
    kit::ota::Digest actual{};
    if (mbedtls_sha256_finish(&sha.context, actual.data()) != 0)
        return "OTA_FLASH_ERROR";
    if (image.finish(actual, cmd.sha256) != kit::ota::ImageError::ok)
        return "OTA_SHA256_MISMATCH";
    const auto finalized = esp_ota_end(writer.handle);
    writer.active = false; // esp_ota_end consumes the handle even on failure.
    if (finalized != ESP_OK)
        return finalized == ESP_ERR_OTA_VALIDATE_FAILED ? "OTA_IMAGE_VALIDATION_FAILED"
                                                        : "OTA_FLASH_ERROR";
    progress = 100;
    report(cmd, "verified", 100);
    if (cancelled.load() || !expected_metadata() || !running_selected())
        return "OTA_FLASH_ERROR";
    if (esp_ota_set_boot_partition(target) != ESP_OK)
        return "OTA_FLASH_ERROR";
    report(cmd, "rebooting", 100);
    restart_at = now() + reboot_wait_ms;
    restart_ready.store(true);
    return nullptr;
}

void worker(void *argument) {
    {
        std::unique_ptr<kit::mqtt::OtaCommand> command(
            static_cast<kit::mqtt::OtaCommand *>(argument));
        unsigned progress = 0;
        report(*command, "accepted", 0);
        if (const char *error = stage(*command, progress)) {
            const auto failed_at = now();
            rtc_cooldown.set_failed();
            cooldown.trigger(failed_at);
            report(*command, "failed", progress, error);
#ifdef CONFIG_KIT_FACE_AI
            // Giữ working=true để vòng lặp chính không gọi resume_after_ota() bật lại camera trên
            // heap vụn trước khi reboot; otadata chưa đổi nên bo chạy lại slot cũ.
            ESP_LOGW(tag, "OTA lỗi %s, khởi động lại để làm sạch heap", error);
            restart_at = failed_at + reboot_wait_ms;
            restart_ready.store(true);
#else
            working.store(false);
#endif
        }
    }
    vTaskDelete(nullptr);
}
} // namespace

void init() {
#ifdef KIT_OTA_HAS_DESCRIPTOR
    // Giữ symbol sau garbage collection của linker để bên tải xác minh profile và sàn bảo mật.
    asm volatile("" : : "r"(&ota_image_descriptor));
#endif
    cooldown.arm_from_rtc(rtc_cooldown, now());
    if (cooldown.active(now()))
        ESP_LOGW(tag, "OTA tạm khóa %llu giây sau lần lỗi trước",
                 static_cast<unsigned long long>(kit::ota::cooldown_ms / 1000));
    static StaticQueue_t control;
    static uint8_t storage[16 * sizeof(Report)];
    reports = xQueueCreateStatic(16, sizeof(Report), storage, &control);
    running = esp_ota_get_running_partition();
    esp_ota_img_states_t image_state = ESP_OTA_IMG_UNDEFINED;
    const auto result = expected_slot(running) ? esp_ota_get_state_partition(running, &image_state)
                                               : ESP_ERR_NOT_FOUND;
    const char *label = image_state == ESP_OTA_IMG_PENDING_VERIFY ? "PENDING_VERIFY"
                        : image_state == ESP_OTA_IMG_VALID        ? "VALID"
                        : image_state == ESP_OTA_IMG_NEW          ? "NEW"
                                                                  : "OTHER";
    ESP_LOGI(tag,
             "running_partition=%s app_version=%s esp_ota_get_state_partition=%s state=%s (%d)",
             partition(), version(), esp_err_to_name(result), label, static_cast<int>(image_state));
#if defined(CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE) && !defined(CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK)
    pending_verify =
        result == ESP_OK && image_state == ESP_OTA_IMG_PENDING_VERIFY && expected_metadata();
    valid = result == ESP_OK && image_state == ESP_OTA_IMG_VALID;
    if (pending_verify)
        test_deadline = now() + health_ms;
#endif
}
const char *partition() { return expected_slot(running) ? running->label : ""; }
const char *version() { return esp_app_get_description()->version; }
const char *state() {
    if (pending_verify)
        return "pending_verify";
    if (working.load())
        return "busy";
    return enabled() ? "ready" : valid ? "valid" : "disabled";
}
const char *profile() {
#ifdef KIT_OTA_HAS_DESCRIPTOR
    return kit::ota::profile_name(current_profile);
#else
    return nullptr;
#endif
}
uint8_t security_floor() {
#ifdef KIT_OTA_HAS_DESCRIPTOR
    return current_floor;
#else
    return 0;
#endif
}
bool pending_verification() { return pending_verify; }
bool busy() { return working.load(); }
void cancel() {
    if (busy())
        cancelled.store(true);
}

void boot_health(bool lcd_ready, bool wifi_has_ip, bool mqtt_online, bool face_fw_ready,
                 uint64_t now_ms) {
#if defined(CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE) && !defined(CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK)
    if (!pending_verify || now_ms < next_health_call || !expected_metadata())
        return;
    const auto action = kit::ota::boot_action(pending_verify, lcd_ready, wifi_has_ip,
                                              mqtt_online && face_fw_ready, now_ms, test_deadline);
    if (action == kit::ota::BootAction::rollback) {
        next_health_call = now_ms + 5000;
        ESP_LOGE(tag, "Tự kiểm OTA quá hạn, yêu cầu quay lại app trước");
        const auto error = esp_ota_mark_app_invalid_rollback_and_reboot();
        ESP_LOGE(tag, "Không rollback được: %s", esp_err_to_name(error));
    } else if (action == kit::ota::BootAction::confirm) {
        const auto error = esp_ota_mark_app_valid_cancel_rollback();
        if (error == ESP_OK) {
            valid = true;
            pending_verify = false;
            ESP_LOGI(tag, "Tự kiểm OTA đạt: LCD, IP và MQTT/TLS");
        } else {
            next_health_call = now_ms + 1000;
            ESP_LOGE(tag, "Không xác nhận được app: %s", esp_err_to_name(error));
        }
    }
#else
    (void)lcd_ready;
    (void)wifi_has_ip;
    (void)mqtt_online;
    (void)face_fw_ready;
    (void)now_ms;
#endif
}
#ifdef CONFIG_KIT_FACE_AI
static const char *low_memory(const kit::MemorySample &s) {
    ESP_LOGW(tag,
             "OTA_LOW_MEMORY: pressure=%s reasons=0x%02x free_internal=%u largest_internal=%u "
             "largest_dma=%u free_psram=%u oom_cnt=%u",
             kit::pressure_name(kit::evaluate_memory_pressure(s)), kit::memory_pressure_reasons(s),
             static_cast<unsigned>(s.free_internal), static_cast<unsigned>(s.largest_internal),
             static_cast<unsigned>(s.largest_dma), static_cast<unsigned>(s.free_psram),
             s.oom_count);
    return "OTA_LOW_MEMORY";
}
#endif
const char *preflight(const kit::mqtt::OtaCommand &command) {
    if (busy() || pending_verify)
        return "OTA_BUSY";
    if (!enabled() || !reports)
        return "OTA_DISABLED";
    if (cooldown.active(now()))
        return "OTA_COOLDOWN";
    if (command.version == version())
        return "OTA_VERSION_INVALID";
#ifdef CONFIG_KIT_FACE_AI
    // Gọi trước pause_for_ota(): không tắt camera/LCD khi OOM hoặc PSRAM thiếu (tắt camera không
    // cải thiện được).
    const auto sample = memory_monitor::sample();
    if (!kit::ota_prepause_ready(sample))
        return low_memory(sample);
#endif
    return nullptr;
}

const char *start(kit::mqtt::OtaCommand command) {
    if (const auto error = preflight(command))
        return error;
#ifdef CONFIG_KIT_FACE_AI
    // Camera đã trả DMA trong pause_for_ota(): chỉ chặn CRIT; xTaskCreate() là kiểm tra cuối.
    const auto sample = memory_monitor::sample();
    if (!kit::ota_postpause_ready(sample, stack_bytes))
        return low_memory(sample);
#else
    const auto free_internal = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    const auto largest_internal =
        heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!kit::ota_memory_ready(free_internal, largest_internal, stack_bytes)) {
        ESP_LOGW(tag, "OTA_LOW_MEMORY: free_internal=%u largest_internal=%u",
                 static_cast<unsigned>(free_internal), static_cast<unsigned>(largest_internal));
        return "OTA_LOW_MEMORY";
    }
#endif
    auto *job = new (std::nothrow) kit::mqtt::OtaCommand(std::move(command));
    if (!job)
        return "OTA_LOW_MEMORY";
    door_output::force_lock();
    cancelled.store(false);
    working.store(true);
#ifdef CONFIG_KIT_FACE_AI
    const auto created =
        xTaskCreatePinnedToCore(worker, "kit_ota", stack_bytes, job, 4, nullptr, 0);
#else
    const auto created = xTaskCreate(worker, "kit_ota", stack_bytes, job, 4, nullptr);
#endif
    if (created == pdPASS)
        return nullptr;
    working.store(false);
    delete job;
    return "OTA_LOW_MEMORY";
}
bool next(Report &report) { return reports && xQueueReceive(reports, &report, 0) == pdTRUE; }
void restart_if_due(uint64_t now_ms) {
    if (!working.load() && cooldown.until_ms != 0 && !cooldown.active(now_ms)) {
        cooldown.until_ms = 0;
        rtc_cooldown.clear();
    }
    if (restart_ready.load() && now_ms >= restart_at)
        esp_restart();
}
} // namespace ota_updater
