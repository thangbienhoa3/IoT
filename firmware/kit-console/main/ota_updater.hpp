#pragma once
#include "mqtt_protocol.hpp"

namespace ota_updater {
struct Report {
    char id[65]{};
    const char *status = nullptr;
    const char *error = nullptr;
    unsigned progress = 0;
};
void init();
void boot_health(bool lcd_ready, bool wifi_has_ip, bool mqtt_online, bool face_fw_ready,
                 uint64_t now_ms);
bool pending_verification();
const char *partition();
const char *version();
const char *state();
const char *profile();
uint8_t security_floor();
bool busy();
void cancel();
const char *preflight(const kit::mqtt::OtaCommand &command);
const char *start(kit::mqtt::OtaCommand command);
bool next(Report &report);
void restart_if_due(uint64_t now_ms);
} // namespace ota_updater
