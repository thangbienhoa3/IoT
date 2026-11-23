#pragma once
#include "mqtt_protocol.hpp"

namespace mqtt_transport {
void init();
void stop(bool network_available);
const char *tick(const kit::mqtt::Config &config, const std::string &boot_id, uint64_t now_ms);
bool clock_synced();
unsigned dropped();
} // namespace mqtt_transport
