#pragma once

#include "mqtt_protocol.hpp"

namespace door_output {
struct Report {
    char id[65] = {};
    kit::door::Status status = kit::door::Status::kFailed;
    kit::door::Error error = kit::door::Error::kNone;
};
struct Snapshot {
    kit::mqtt::DoorPresence presence;
    unsigned triggers = 0, late_locks = 0;
};

void init();
Report command(const kit::mqtt::DoorParse &parsed, bool ota_busy, bool pending_verify);
bool completed(Report &report);
void tick();
void force_lock();
Snapshot snapshot();
} // namespace door_output
