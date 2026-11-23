#pragma once
#include "mqtt_protocol.hpp"
#include "mqtt_delivery.hpp"

namespace mqtt_transport {
struct DeliveryStats {
    size_t pending;
    kit::mqtt::PendingResults::Counters counters;
    unsigned mqtt_stack_free;
};
DeliveryStats diagnostics();
void init();
void stop(bool network_available, bool reset_backoff = false);
const char *tick(const kit::mqtt::Config &config, const std::string &boot_id, uint64_t now_ms);
bool clock_synced();
unsigned dropped();
} // namespace mqtt_transport
