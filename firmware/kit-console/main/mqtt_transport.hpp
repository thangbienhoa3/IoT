#pragma once
#include "mqtt_delivery.hpp"
#include "mqtt_protocol.hpp"
#include "sdkconfig.h"

namespace mqtt_transport {
struct DeliveryStats {
    size_t pending = 0;
    kit::mqtt::PendingResults::Counters counters;
    unsigned mqtt_stack_free = 0;
    size_t events_pending = 0;
    kit::mqtt::PendingEvents::Counters events;
};
DeliveryStats diagnostics();
void init();
#ifdef CONFIG_KIT_FACE_AI
void face_route(const kit::mqtt::Config &config);
#endif
bool online();
// Chỉ gọi từ task chính; HTTP phải gửi yêu cầu qua queue của app.
bool test_event(uint64_t now_ms);
void stop(bool network_available, bool reset_backoff = false);
const char *tick(const kit::mqtt::Config &config, const std::string &boot_id, uint64_t now_ms);
bool clock_synced();
unsigned dropped();
} // namespace mqtt_transport
