#include "door_output.hpp"

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "mqtt_delivery.hpp"
#include "sdkconfig.h"
#include "speaker.hpp"
#include <cstring>
#include <ctime>

namespace door_output {
namespace {
using namespace kit::door;
constexpr int pin = CONFIG_KIT_DOOR_LOCK_GPIO;
constexpr auto gpio = static_cast<gpio_num_t>(pin);
#ifdef CONFIG_KIT_DOOR_LOCK_ACTIVE_HIGH
constexpr bool active_level = true;
#else
constexpr bool active_level = false;
#endif

constexpr bool available_pin(int number) {
    // Các chân vendor đã dành cho LCD, loa, camera, flash/PSRAM, BOOT, UART và strapping.
    constexpr int reserved[] = {0, 2, 3, 19, 20, 21, 38, 39, 40, 41, 43, 44, 45, 46, 47};
    for (const int used : reserved)
        if (number == used)
            return false;
#ifdef CONFIG_KIT_FACE_AI
    if (number == CONFIG_KIT_FACE_STATUS_LED_GPIO)
        return false;
#endif
    return GPIO_IS_VALID_OUTPUT_GPIO(number) && (number < 4 || number > 13) &&
           (number < 15 || number > 18) && (number < 26 || number > 37);
}
static_assert(pin == -1 || available_pin(pin), "GPIO khóa không dùng được hoặc bị trùng");

StaticSemaphore_t mutex_storage;
SemaphoreHandle_t mutex;
bool enabled;
Lock lock;
char open_command_id[65] = {};
kit::mqtt::DoorCommandDedupCache cache;

struct Guard {
    Guard() { xSemaphoreTake(mutex, portMAX_DELAY); }
    ~Guard() { xSemaphoreGive(mutex); }
};

uint64_t now_ms() { return esp_timer_get_time() / 1000; }

void apply_lock(Action action) {
    if (action != Action::kLock)
        return;
    gpio_set_level(gpio, !active_level);
}
} // namespace

void init() {
    mutex = xSemaphoreCreateMutexStatic(&mutex_storage);
    configASSERT(mutex);
    if constexpr (pin < 0) {
        return;
    } else {
        gpio_config_t config{};
        config.pin_bit_mask = 1ULL << pin;
        config.mode = GPIO_MODE_OUTPUT;
        config.pull_up_en = active_level ? GPIO_PULLUP_DISABLE : GPIO_PULLUP_ENABLE;
        config.pull_down_en = active_level ? GPIO_PULLDOWN_ENABLE : GPIO_PULLDOWN_DISABLE;
        config.intr_type = GPIO_INTR_DISABLE;
        if (gpio_set_level(gpio, !active_level) != ESP_OK || gpio_config(&config) != ESP_OK) {
            ESP_LOGE("kit_door", "Không khởi tạo được ngõ ra khóa");
            return;
        }
        enabled = true;
    }
}

Report command(const kit::mqtt::DoorParse &parsed, bool ota_busy, bool pending_verify) {
    const auto &cmd = parsed.command;
    Report report;
    report.lock = cmd.lock;
    std::memcpy(report.id, cmd.id, sizeof(report.id));
    report.error = parsed.error;
    // Điểm thoát duy nhất: mọi nhánh trả kết quả đều phát chuông qua chính sách trong core/.
    const auto finish = [&](bool duplicate) {
        if (!cmd.face_event_id[0])
            speaker::play(kit::door_chime(report.status, report.error, duplicate));
        return report;
    };
    if (parsed.error != Error::kNone && parsed.error != Error::kExpired) {
        report.status = Status::kFailed;
        return finish(false);
    }

    Guard guard;
    const auto reservation = cache.reserve(cmd, time(nullptr));
    switch (reservation.outcome) {
    case kit::mqtt::ReserveOutcome::kInserted:
        break;
    case kit::mqtt::ReserveOutcome::kDuplicate:
        report.status = reservation.entry->status;
        report.error = reservation.entry->error;
        return finish(true);
    case kit::mqtt::ReserveOutcome::kRejected:
        report.status = Status::kFailed;
        report.error = reservation.error;
        return finish(false);
    }

    auto &entry = *reservation.entry;
    const auto now = now_ms();
    entry.error = cmd.lock ? Error::kNone : lock.check(now, enabled, ota_busy, pending_verify);
    if (parsed.error == Error::kExpired || time(nullptr) >= cmd.expires)
        entry.error = Error::kExpired;
    if (entry.error == Error::kNone) {
        cache.remember_trigger(entry);
        if (cmd.lock)
            apply_lock(lock.lock(now));
        else if (lock.unlock() == Action::kUnlock) {
            std::memcpy(open_command_id, cmd.id, sizeof(open_command_id));
            gpio_set_level(gpio, active_level);
        }
    }
    report.status = entry.status;
    report.error = entry.error;
    return finish(false);
}

void force_lock() {
    if (!enabled)
        return;
    Guard guard;
    apply_lock(lock.lock(now_ms()));
}

Snapshot snapshot() {
    Guard guard;
    Snapshot result{{enabled, lock.unlocked()}, lock.triggers};
    if (lock.unlocked())
        std::memcpy(result.presence.open_command_id, open_command_id, sizeof(open_command_id));
    return result;
}
} // namespace door_output
