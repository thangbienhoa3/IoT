#include "chime.hpp"
#include "mqtt_delivery.hpp"
#include "mqtt_json.hpp"

#include <cassert>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <iterator>
#include <map>

namespace {
using namespace kit::door;
using namespace kit::mqtt;
using detail::decode;
using detail::Json;
using Fields = std::map<std::string, std::string_view>;

Fields fields(std::string_view wire) {
    Fields out;
    assert(Json(wire).object(
        [&](std::string_view key, auto value) { assert(out.emplace(key, value).second); }));
    return out;
}

void fixture(const char *path, const char *vectors) {
    std::ifstream file(path);
    const std::string json{std::istreambuf_iterator<char>(file), {}};
    const auto root = fields(json);
    constexpr int64_t now = 1796713200; // 2026-12-08T07:00:00Z
    auto device = decode(root.at("device_id")), boot = decode(root.at("boot_id"));
    auto wire = std::string(
        R"({"v":1,"device_id":"kit-01","command_id":"door-1","type":"door.unlock","target_boot_id":"boot-abc","issued_at":"2026-12-08T07:00:00Z","command_expires_at":"2026-12-08T07:00:10Z","payload":{"face_event_id":"boot-abc-1"}})");
    const auto linked = door_command(wire, device, boot, true, now);
    assert(linked.error == Error::kNone &&
           std::string_view(linked.command.face_event_id) == "boot-abc-1");
    assert(door_command(wire, device, boot, true, now + 9).error == Error::kNone);
    assert(door_command(wire, device, boot, true, now + 10).error == Error::kExpired);
    assert(door_command(wire, device, "boot-new", true, now).error == Error::kWrongBootId);
    std::ifstream invalid(vectors);
    unsigned count = 0;
    for (std::string name, hex; invalid >> name >> hex;) {
        std::string raw;
        for (size_t i = 0; i < hex.size(); i += 2)
            raw += static_cast<char>(std::stoul(hex.substr(i, 2), nullptr, 16));
        auto result = door_command(raw, device, boot, true, now);
        if (result.command.id[0] && result.error == Error::kNone)
            std::cerr << name << '\n';
        assert(!result.command.id[0] || result.error != Error::kNone);
        ++count;
    }
    assert(count >= 9);
    wire.insert(wire.size() - 2, R"(,"face_event_id":"other")");
    assert(door_command(wire, device, boot, true, now).error == Error::kInvalidCommand);
    unsigned cases = 0;
    assert(Json(root.at("commands")).array([&](auto raw) {
        const auto f = fields(raw);
        const bool synced = f.find("synced") == f.end() || f.at("synced") == "true";
        const auto parsed = door_command(decode(f.at("wire")), device, boot, synced, now);
        const auto actual = !parsed.command.id[0]          ? "drop"
                            : parsed.error == Error::kNone ? "accept"
                                                           : door_error_name(parsed.error);
        if (actual != decode(f.at("expect")))
            std::cerr << decode(f.at("name")) << ": " << actual << '\n';
        assert(actual == decode(f.at("expect")));
        ++cases;
    }));
    assert(Json(root.at("results")).array([&](auto raw) {
        const auto f = fields(raw);
        // Giữ dữ liệu JSON trên dây trong suốt bước so sánh.
        const auto body = decode(f.at("wire"));
        const auto expected = fields(body);
        const auto status = decode(expected.at("status"));
        const auto code = decode(expected.at("error_code"));
        auto result = Error::kNone;
        for (unsigned i = 1; i <= static_cast<unsigned>(Error::kOtaPendingVerify); ++i)
            if (door_error_name(static_cast<Error>(i)) == code)
                result = static_cast<Error>(i);
        const auto encoded = door_result(device, boot, decode(expected.at("command_id")),
                                         status == "triggered"   ? Status::kTriggered
                                         : status == "completed" ? Status::kCompleted
                                                                 : Status::kFailed,
                                         result, expected.at("timestamp") != "null", now,
                                         decode(expected.at("type")) == "door.lock");
        if (decode(f.at("expect")) == "drop")
            assert(encoded.empty());
        else
            assert(fields(encoded) == expected);
        ++cases;
    }));
    std::cout << "MQTT Door fixture: " << cases << " ca\n";
}

void lock_actions() {
    DoorPresence open{true, true, "door-1"};
    const auto wire = door_presence(R"({"online":true})", open);
    const auto door = fields(fields(wire).at("door"));
    assert(door.at("proto_v") == "2" && decode(door.at("open_command_id")) == "door-1");
    Lock lock;
    assert(lock.check(0, false, false, false) == Error::kDisabled);
    assert(lock.check(0, true, true, false) == Error::kOtaBusy);
    assert(lock.check(0, true, false, true) == Error::kOtaPendingVerify);
    assert(lock.check(0, true, false, false) == Error::kNone);
    assert(!lock.unlocked() && lock.lock(0) == Action::kNone);
    assert(lock.unlock() == Action::kUnlock);
    assert(lock.check(600001, true, false, false) == Error::kNone && lock.unlocked());
    assert(lock.unlock() == Action::kNone && lock.triggers == 1);
    assert(lock.lock(600002) == Action::kLock && !lock.unlocked());
    assert(lock.lock(600003) == Action::kNone);
    assert(lock.check(602001, true, false, false) == Error::kCooldown);
    assert(lock.check(602002, true, false, false) == Error::kNone);
    assert(lock.unlock() == Action::kUnlock && lock.triggers == 2);
    assert(lock.lock(602003) == Action::kLock);
}

void redelivery() {
    DoorCommandDedupCache cache;
    DoorCommand command{"door-1", 100, 110, false};
    Lock lock;
    for (unsigned i = 0; i < 3; ++i) {
        const auto r = cache.reserve(command, 100);
        assert(r.entry &&
               r.outcome == (i ? ReserveOutcome::kDuplicate : ReserveOutcome::kInserted));
        if (r.outcome == ReserveOutcome::kInserted) {
            cache.remember_trigger(*r.entry);
            assert(lock.unlock() == Action::kUnlock);
        } else
            assert(r.entry->status == Status::kTriggered);
    }
    assert(lock.triggers == 1);
    const auto active = cache.reserve(command, 100).entry;
    auto changed = command;
    changed.face_event_id[0] = 'x';
    assert(cache.reserve(changed, 100).error == Error::kDuplicateConflict);
    changed = command;
    changed.lock = true;
    const auto conflict = cache.reserve(changed, 100);
    assert(conflict.outcome == ReserveOutcome::kRejected &&
           conflict.error == Error::kDuplicateConflict);
    for (unsigned i = 2; i <= 8; ++i) {
        DoorCommand other{"", 100, 110, false};
        std::snprintf(other.id, sizeof(other.id), "door-%u", i);
        assert(cache.reserve(other, 100).outcome == ReserveOutcome::kInserted);
    }
    for (unsigned i = 9; i <= 17; ++i) {
        DoorCommand other{"", 100, 110, false};
        std::snprintf(other.id, sizeof(other.id), "door-%u", i);
        assert(cache.reserve(other, 105).error == Error::kBusy);
    }
    assert(cache.reserve(command, 105).outcome == ReserveOutcome::kDuplicate);
    assert(lock.triggers == 1);
    DoorCommand next{"door-9", 110, 120, false};
    const auto busy = cache.reserve(next, 111);
    assert(busy.outcome == ReserveOutcome::kRejected && busy.error == Error::kBusy);
    assert(cache.reserve(command, 111).entry == active);
    next.lock = true;
    const auto added = cache.reserve(next, 112);
    assert(added.outcome == ReserveOutcome::kInserted);
    cache.remember_trigger(*added.entry);
    assert(cache.reserve(next, 113).entry->status == Status::kCompleted);
    const auto expired = cache.reserve(command, 112);
    assert(expired.outcome == ReserveOutcome::kRejected && expired.error == Error::kExpired);
    changed.issued = 112;
    changed.expires = 122;
    assert(cache.reserve(changed, 112).error == Error::kDuplicateConflict);
}

void chimes() {
    using kit::Chime;
    using kit::door_chime;
    assert(door_chime(Status::kTriggered, Error::kNone, false) == Chime::kSuccess);
    assert(door_chime(Status::kCompleted, Error::kNone, false) == Chime::kSuccess);
    for (const auto e : {Error::kExpired, Error::kDuplicateConflict, Error::kBusy, Error::kDoorBusy,
                         Error::kInvalidCommand})
        assert(door_chime(Status::kFailed, e, false) == Chime::kFail);
    // Lệnh QoS 1 gửi lại im lặng dù lần đầu thành công hay thất bại.
    assert(door_chime(Status::kTriggered, Error::kNone, true) == Chime::kNone);
    assert(door_chime(Status::kFailed, Error::kBusy, true) == Chime::kNone);
}
} // namespace

int main(int argc, char **argv) {
    assert(argc == 3);
    fixture(argv[1], argv[2]);
    lock_actions();
    redelivery();
    chimes();
    std::cout << "Door lock: giữ mở, khóa, cooldown và dedup PASS\n";
}
