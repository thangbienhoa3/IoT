#include "access_notice.hpp"
#include "chime.hpp"
#include "mqtt_delivery.hpp"
#include "mqtt_json.hpp"

#include <cassert>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <iterator>
#include <map>

namespace {
using namespace kit;
using namespace kit::mqtt;
using detail::decode;
using detail::Json;
using Object = std::map<std::string, std::string_view>;

Object object(std::string_view wire) {
    Object fields;
    assert(Json(wire).object([&](std::string_view key, std::string_view value) {
        assert(fields.emplace(key, value).second);
    }));
    return fields;
}

bool same_json(std::string_view a, std::string_view b) {
    if (a.empty() || b.empty() || a.front() != b.front())
        return false;
    if (a.front() == '{') {
        const auto left = object(a), right = object(b);
        if (left.size() != right.size())
            return false;
        for (const auto &[key, value] : left) {
            const auto it = right.find(key);
            if (it == right.end() || !same_json(value, it->second))
                return false;
        }
        return true;
    }
    if (a.front() == '[') {
        std::vector<std::string_view> left, right;
        assert(Json(a).array([&](auto value) { left.push_back(value); }));
        assert(Json(b).array([&](auto value) { right.push_back(value); }));
        return std::equal(left.begin(), left.end(), right.begin(), right.end(), same_json);
    }
    if (a.front() == '"')
        return decode(a) == decode(b);
    return a == b;
}

uint64_t uint_value(std::string_view raw) { return std::stoull(std::string(raw)); }

template <typename Enum>
Enum named(std::string_view value, std::initializer_list<const char *> names) {
    unsigned index = 0;
    for (const auto *name : names) {
        if (value == name)
            return static_cast<Enum>(index);
        ++index;
    }
    assert(false);
    return {};
}

StoreHealth health_from(std::string_view raw) {
    return named<StoreHealth>(decode(raw), {"healthy", "recovered_untrusted", "commit_unknown",
                                            "wipe_pending", "model_mismatch", "corrupt", "io_error",
                                            "legacy_migration_required", "key_missing"});
}

FaceError error_from(std::string_view value) {
    if (value.empty())
        return FaceError::kNone;
    for (unsigned i = 1; i <= 255; ++i) {
        const auto error = static_cast<FaceError>(i);
        if (face_error_name(error) == value)
            return error;
    }
    assert(false);
    return {};
}

FaceCommandKind kind_from(std::string_view raw) {
    return named<FaceCommandKind>(decode(raw), {"", "face.enroll", "face.delete_template",
                                                "face.delete_user", "face.wipe", "face.sync"});
}

std::string presence_fixture(std::string_view wire, int64_t now) {
    const auto fields = object(wire);
    FacePresence face;
    const auto found = fields.find("face");
    if (found != fields.end()) {
        const auto caps = object(found->second);
        face.epoch = uint_value(caps.at("epoch"));
        face.generation = uint_value(caps.at("generation"));
        face.outbox_dropped = uint_value(caps.at("outbox_dropped"));
        face.count = uint_value(caps.at("count"));
        face.capacity = uint_value(caps.at("capacity"));
        face.outbox_pending = uint_value(caps.at("outbox_pending"));
        face.health = health_from(caps.at("health"));
        face.camera_ok = caps.at("camera_ok") == "true";
        face.proto_v = static_cast<uint8_t>(uint_value(caps.at("proto_v")));
    }
    return ota_presence(
        decode(fields.at("device_id")), decode(fields.at("boot_id")), true, now,
        decode(fields.at("running_partition")).c_str(), decode(fields.at("app_version")).c_str(),
        decode(fields.at("ota_state")).c_str(), found != fields.end() ? &face : nullptr);
}

std::string result_fixture(std::string_view wire, int64_t now) {
    const auto fields = object(wire);
    FaceCommand command;
    command.id = decode(fields.at("command_id"));
    command.kind = kind_from(fields.at("type"));
    const auto state = decode(fields.at("status")) == "capturing" ? FaceCommandState::kCapturing
                                                                  : FaceCommandState::kFailed;
    return face_result(decode(fields.at("device_id")), decode(fields.at("boot_id")), command, state,
                       error_from(decode(fields.at("error_code"))), true, now);
}

std::string event_fixture(std::string_view wire, int64_t now) {
    const auto fields = object(wire);
    const auto payload = object(fields.at("payload"));
    const auto device = decode(fields.at("device_id"));
    mqtt::FaceEvent event;
    event.id.boot_id = decode(fields.at("boot_id"));
    auto event_id = decode(fields.at("event_id"));
    event.id.seq = uint_value(std::string_view(event_id).substr(event_id.rfind('-') + 1));
    if (fields.at("timestamp") != "null")
        event.timestamp = now;
    const auto type = decode(fields.at("type"));
    const auto number = [&](const char *key) -> std::optional<uint32_t> {
        return payload.at(key) == "null" ? std::nullopt
                                         : std::optional<uint32_t>(uint_value(payload.at(key)));
    };
    const auto metric = [&](const char *key) -> std::optional<double> {
        return payload.at(key) == "null"
                   ? std::nullopt
                   : std::optional<double>(std::stod(std::string(payload.at(key))));
    };
    if (type == "device.test") {
        event.kind = FaceEventKind::kDeviceTest;
        event.source = named<DeviceTestSource>(decode(payload.at("source")),
                                               {"", "button_short", "portal", "uart"});
        return face_event(device, event);
    }
    const auto epoch = uint_value(payload.at("store_epoch")),
               generation = uint_value(payload.at("generation"));
    if (type == "face.catalog") {
        FaceCatalog page;
        page.command_id = decode(payload.at("command_id"));
        page.health = health_from(payload.at("store_health"));
        page.epoch = epoch;
        page.generation = generation;
        page.next_template_id = *number("next_template_id");
        page.cursor = *number("cursor");
        page.next_cursor = number("next_cursor");
        assert(Json(payload.at("items")).array([&](auto value) {
            const auto item = object(value);
            page.items.push_back({static_cast<uint32_t>(uint_value(item.at("template_id"))),
                                  decode(item.at("user_id"))});
        }));
        return face_catalog(device, event.id, event.timestamp, page);
    }
    event.kind = named<FaceEventKind>(type, {"", "device.test", "face.command_result",
                                             "face.recognized", "face.unknown", "face.ambiguous"});
    event.epoch = epoch;
    event.generation = generation;
    event.user_id = decode(payload.at("user_id"));
    event.template_id = number("template_id");
    if (event.kind == FaceEventKind::kCommandResult) {
        event.removed = number("removed");
        event.count = *number("count");
        event.error = error_from(decode(payload.at("error_code")));
        event.outcome = named<FaceOutcome>(decode(payload.at("outcome")),
                                           {"", "completed", "failed", "uncertain"});
        event.health = health_from(payload.at("store_health"));
        event.command_type = kind_from(payload.at("command_type"));
        event.command_id = decode(payload.at("command_id"));
        const auto ids = payload.find("template_ids");
        if (ids != payload.end())
            assert(Json(ids->second).array([&](auto) { ++event.enrolled_count; }));
    } else {
        event.score = metric("score");
        event.margin = metric("margin");
    }
    return face_event(device, event);
}

void command_fields(const FaceCommand &command, std::string_view wire) {
    const auto fields = object(wire);
    const auto payload = object(fields.at("payload"));
    const auto string_matches = [&](const char *name, const std::string &value) {
        const auto it = payload.find(name);
        if (it != payload.end())
            assert(value == decode(it->second));
    };
    const auto num_matches = [&](const char *name, uint64_t value) {
        const auto it = payload.find(name);
        if (it != payload.end())
            assert(value == uint_value(it->second));
    };
    assert(command.kind == kind_from(fields.at("type")) &&
           command.id == decode(fields.at("command_id")));
    assert(command.device == decode(fields.at("device_id")) &&
           command.boot == decode(fields.at("target_boot_id")));
    string_matches("user_id", command.user_id);
    string_matches("display_name", command.display_name);
    num_matches("expected_epoch", command.expected_epoch);
    num_matches("expected_generation", command.expected_generation);
    num_matches("capture_timeout_s", command.capture_timeout_s);
    num_matches("template_id", command.template_id);
    num_matches("cursor", command.cursor);
    const auto mode = payload.find("enroll_mode");
    assert(command.enroll_mode == (mode != payload.end() && decode(mode->second) == "multi_5"
                                       ? FaceEnrollMode::kMulti5
                                       : FaceEnrollMode::kSingle));
    if (command.kind == FaceCommandKind::kWipe)
        assert(command.allow_recovery == (payload.at("allow_recovery") == "true"));
}

std::string replace(std::string text, std::string_view part, std::string_view value) {
    const auto found = text.find(part);
    assert(found != text.npos);
    text.replace(found, part.size(), value);
    return text;
}

void boundaries(std::string_view device, std::string_view boot, const std::string &enroll,
                int64_t now) {
    const auto parse = [&](std::string_view wire, bool synced = true) {
        return face_command(wire, device, boot, synced, now);
    };
    assert(parse(enroll, false).error == FaceError::kClockUnsynced);
    assert(parse(replace(enroll, "boot-abc", "boot-xyz")).error == FaceError::kWrongBootId);
    assert(parse(replace(enroll, "kit-01", "kit-02")).command.id.empty());
    assert(parse(replace(enroll, "face.enroll", "face.future")).error ==
           FaceError::kUnsupportedType);
    const auto unsupported = parse(replace(enroll, "face.enroll", "face.future"));
    const auto response = face_result(device, boot, unsupported.command, FaceCommandState::kFailed,
                                      unsupported.error, true, now);
    assert(decode(object(response).at("type")) == "face.future");
    assert(parse(replace(enroll, "Người thử", std::string(64, 'a'))).error == FaceError::kNone);
    assert(parse(replace(enroll, "Người thử", std::string(65, 'a'))).error ==
           FaceError::kInvalidCommand);
    assert(parse(replace(enroll, "Người thử", R"(\uD800)")).error == FaceError::kInvalidCommand);
    assert(parse(replace(enroll, "Người thử", R"(\uD83D\uDE80)")).command.display_name == "🚀");
    assert(parse(replace(enroll, "\"expected_epoch\":7", "\"expected_epoch\":9007199254740991"))
               .command.expected_epoch == json_max_integer);
    assert(parse(replace(enroll, "\"expected_epoch\":7", "\"expected_epoch\":9007199254740992"))
               .error == FaceError::kInvalidCommand);
    assert(parse(replace(enroll, "\"v\":1", "\"v\":2")).error == FaceError::kInvalidCommand);
    assert(parse(replace(enroll, "\"capture_timeout_s\":30", "\"capture_timeout_s\":10"))
               .command.capture_timeout_s == 10);
    assert(parse(replace(enroll, "\"capture_timeout_s\":30", "\"capture_timeout_s\":60"))
               .command.capture_timeout_s == 60);
    assert(parse(replace(enroll, "\"capture_timeout_s\":30", "\"capture_timeout_s\":9")).error ==
           FaceError::kInvalidCommand);

    FaceCommandDedupCache cache;
    const auto first = parse(enroll).command;
    assert(cache.reserve(first, now).outcome == ReserveOutcome::kInserted);
    const auto equivalent =
        parse(replace(enroll, R"("user_id":"u01")", R"("user_\u0069d" : "u\u00301")")).command;
    const auto queued = cache.reserve(equivalent, now);
    assert(queued.outcome == ReserveOutcome::kDuplicate &&
           queued.state == FaceCommandState::kQueued && queued.error == FaceError::kNone);
    assert(cache.update(first, FaceCommandState::kCapturing, FaceError::kNone, now));
    assert(cache.reserve(first, now + 31).state == FaceCommandState::kCapturing);
    const auto different = parse(replace(enroll, "u01", "u02")).command;
    const auto conflict = cache.reserve(different, now);
    assert(conflict.outcome == ReserveOutcome::kRejected &&
           conflict.error == FaceError::kDuplicateConflict);
    assert(cache.update(first, FaceCommandState::kFailed, FaceError::kFaceBusy, now + 35));
    // Lệnh trùng của entry đã thất bại vẫn là kDuplicate, không phải từ chối mới.
    const auto failed = cache.reserve(first, now + 60);
    assert(failed.outcome == ReserveOutcome::kDuplicate && failed.error == FaceError::kFaceBusy);
    const auto expired = cache.reserve(first, now + 155);
    assert(expired.outcome == ReserveOutcome::kRejected && expired.error == FaceError::kExpired);
    for (unsigned i = 0; i < 32; ++i) {
        auto command = first;
        command.id += std::to_string(i);
        assert(cache.reserve(command, now).outcome == ReserveOutcome::kInserted);
    }
    const auto full = cache.reserve(first, now);
    assert(full.outcome == ReserveOutcome::kRejected && full.error == FaceError::kFaceBusy);

    FaceEventIds ids(boot);
    const auto shared1 = *ids.next(), shared2 = *ids.next();
    assert(shared1.wire() == std::string(boot) + "-1" &&
           shared2.wire() == std::string(boot) + "-2");
    FaceCatalog page;
    page.command_id.assign(64, 'x');
    page.generation = page.epoch = json_max_integer;
    page.next_template_id = UINT32_MAX;
    for (uint32_t i = 1; i <= 9; ++i)
        page.items.push_back({i, std::string(64, 'u')});
    const auto catalog = face_catalog(std::string(64, 'd'), shared2, now, page);
    assert(!catalog.empty() && catalog.size() <= max_payload);
    const auto catalog_payload = object(object(catalog).at("payload"));
    std::size_t actual_items = 0;
    assert(Json(catalog_payload.at("items")).array([&](auto) { ++actual_items; }));
    assert(actual_items > 0 && actual_items < 8 &&
           uint_value(catalog_payload.at("next_cursor")) == actual_items);
}

void chimes() {
    const auto enroll = FaceCommandKind::kEnroll;
    assert(face_chime(enroll, FaceCommandState::kFinished, FaceError::kNone, false) ==
           Chime::kSuccess);
    for (const auto e : {FaceError::kExpired, FaceError::kDuplicateConflict, FaceError::kFaceBusy,
                         FaceError::kInvalidCommand, FaceError::kOtaBusy})
        assert(face_chime(enroll, FaceCommandState::kFailed, e, false) == Chime::kFail);
    // Đang chờ/chụp chưa kết thúc; lệnh trùng và lệnh không phải enroll luôn im lặng.
    assert(face_chime(enroll, FaceCommandState::kQueued, FaceError::kNone, false) == Chime::kNone);
    assert(face_chime(enroll, FaceCommandState::kCapturing, FaceError::kNone, false) ==
           Chime::kNone);
    assert(face_chime(enroll, FaceCommandState::kFailed, FaceError::kFaceBusy, true) ==
           Chime::kNone);
    assert(face_chime(enroll, FaceCommandState::kFinished, FaceError::kNone, true) == Chime::kNone);
    assert(face_chime(FaceCommandKind::kWipe, FaceCommandState::kFailed, FaceError::kFaceBusy,
                      false) == Chime::kNone);
    // Nhận diện (watch): chỉ phát success khi khớp đúng người; người lạ/mơ hồ im lặng.
    // Cửa tắt: khớp mặt kêu success ngay. Cửa bật: im, chuông do kết quả door.unlock phát
    // (tránh kêu 2 lần hoặc kêu nhầm khi Backend từ chối quyền).
    assert(kit::face_watch_chime(FaceEventKind::kRecognized, false) == Chime::kSuccess);
    assert(kit::face_watch_chime(FaceEventKind::kRecognized, true) == Chime::kNone);
    for (bool door : {false, true}) {
        assert(kit::face_watch_chime(FaceEventKind::kUnknown, door) == Chime::kNone);
        assert(kit::face_watch_chime(FaceEventKind::kAmbiguous, door) == Chime::kNone);
        assert(kit::face_watch_chime(FaceEventKind::kCommandResult, door) == Chime::kNone);
    }
}

void multi_angle(std::string_view device, std::string_view boot, const std::string &multi,
                 int64_t now) {
    const auto parse = [&](std::string_view wire) {
        return face_command(wire, device, boot, true, now);
    };
    const auto first = parse(multi).command;
    assert(first.enroll_mode == FaceEnrollMode::kMulti5 && first.capture_timeout_s == 60);
    // Cùng command_id nhưng đổi giữa 6 khóa multi_5 và 5 khóa single là nội dung khác.
    const auto single = parse(replace(multi, R"(,"enroll_mode":"multi_5")", "")).command;
    assert(single.enroll_mode == FaceEnrollMode::kSingle && single.id == first.id);
    assert(!first.same_content(single) && first.same_content(parse(multi).command));
    FaceCommandDedupCache cache;
    assert(cache.reserve(first, now).outcome == ReserveOutcome::kInserted);
    assert(cache.reserve(single, now).outcome == ReserveOutcome::kRejected);

    FacePresence face;
    face.proto_v = 2;
    const auto presence = ota_presence(device, boot, true, now, "ota_0", "0.4.0", "valid", &face);
    assert(presence.find(R"("face":{"proto_v":2,)") != presence.npos);
    face.proto_v = 3;
    assert(ota_presence(device, boot, true, now, "ota_0", "0.4.0", "valid", &face).find("face") ==
           std::string::npos);

    mqtt::FaceEvent event;
    event.kind = FaceEventKind::kCommandResult;
    event.id = {std::string(boot), 9};
    event.timestamp = now;
    event.epoch = 7;
    event.generation = 6;
    event.health = StoreHealth::kHealthy;
    event.command_id = std::string(64, 'c');
    event.command_type = FaceCommandKind::kEnroll;
    event.outcome = FaceOutcome::kCompleted;
    event.user_id = std::string(64, 'u');
    event.template_id = 11;
    event.count = 32;
    event.enrolled_count = 5;
    const auto wire = face_event(std::string(64, 'd'), event);
    assert(!wire.empty() && wire.size() <= max_payload);
    assert(wire.find(R"("template_id":11,)") != wire.npos);
    assert(wire.find(R"("template_ids":[11,12,13,14,15])") != wire.npos);
    assert(wire.find(R"("pose_tags":["front","left","right","up","down"])") != wire.npos);
    // Chỉ lệnh enroll hoàn tất đúng 5 mẫu mới được mang danh sách ID.
    for (auto change : {+[](mqtt::FaceEvent &e) { e.enrolled_count = 4; },
                        +[](mqtt::FaceEvent &e) {
                            e.outcome = FaceOutcome::kFailed;
                            e.error = FaceError::kCaptureTimeout;
                        },
                        +[](mqtt::FaceEvent &e) { e.command_type = FaceCommandKind::kDeleteUser; },
                        +[](mqtt::FaceEvent &e) { e.template_id = UINT32_MAX - 3; },
                        +[](mqtt::FaceEvent &e) { e.removed = 1; }}) {
        auto broken = event;
        change(broken);
        assert(face_event(device, broken).empty());
    }
    event.enrolled_count = 1;
    assert(face_event(device, event).find("template_ids") == std::string::npos);
}

std::size_t run_fixture(const char *path, std::string &enroll, std::string &deletion,
                        std::string &sync, std::string &multi) {
    std::ifstream input(path, std::ios::binary);
    assert(input);
    const std::string contents((std::istreambuf_iterator<char>(input)), {});
    const auto fixture = object(contents);
    assert(decode(fixture.at("now")) == "2026-12-04T07:00:00Z");
    constexpr int64_t now = 1796367600;
    const auto device = decode(fixture.at("device_id")), boot = decode(fixture.at("boot_id"));
    std::size_t count = 0;
    for (std::string_view group : {"presence", "commands", "results", "events", "event-acks"}) {
        assert(Json(fixture.at(std::string(group))).array([&](auto vec) {
            const auto fields = object(vec);
            const auto wire = decode(fields.at("wire")), expect = decode(fields.at("expect"));
            std::string actual;
            if (group == "commands") {
                const auto parsed = face_command(wire, device, boot, true, now);
                if (parsed.command.id.empty())
                    actual = "drop";
                else if (parsed.error != FaceError::kNone)
                    actual = face_error_name(parsed.error);
                else {
                    actual = "accept";
                    command_fields(parsed.command, wire);
                    const auto name = decode(fields.at("name"));
                    if (name == "face.enroll")
                        enroll = wire;
                    else if (name == "face.delete_template")
                        deletion = wire;
                    else if (name == "face.sync")
                        sync = wire;
                    else if (name == "multi_5 timeout 60")
                        multi = wire;
                }
            } else if (group == "event-acks") {
                const auto ack = event_ack(wire, device);
                actual = ack.empty() ? "drop" : "accept";
                if (!ack.empty())
                    assert(ack == decode(object(wire).at("event_id")));
            } else {
                const auto serialized = group == "presence"  ? presence_fixture(wire, now)
                                        : group == "results" ? result_fixture(wire, now)
                                                             : event_fixture(wire, now);
                actual = !serialized.empty() && serialized.size() <= max_payload &&
                                 same_json(serialized, wire)
                             ? "accept"
                             : "drop";
            }
            if (actual != expect)
                std::cerr << decode(fields.at("name")) << ": " << actual << '\n';
            assert(actual == expect);
            ++count;
        }));
    }
    return count;
}
} // namespace

int main(int argc, char **argv) {
    using A = kit::Access;
    using I = kit::FaceIcon;
    constexpr auto base_ack =
        R"({"v":1,"device_id":"kit-01","event_id":"ev","status":"accepted","timestamp":"2026-11-20T07:00:01Z")";
    auto parse = [&](std::string extra, A expected) {
        A result = A::kTimeout;
        assert(event_ack(base_ack + extra + "}", "kit-01", &result) == "ev");
        assert(result == expected);
    };
    parse("", A::kNone);
    parse(R"(,"access":"granted")", A::kGranted);
    parse(R"(,"access":"maybe")", A::kAlert);
    parse(R"(,"access":"denied")", A::kAlert);
    parse(R"(,"access":"granted","deny_reason":"FOO")", A::kAlert);
    assert(event_ack(std::string(base_ack) + R"(,"access":"granted","access":"granted"})", "kit-01")
               .empty());
    assert(event_ack(std::string(base_ack) + std::string(512, ' ') + "}", "kit-01").empty());
    assert(event_ack(std::string(base_ack) + "}", "kit-02").empty());
    auto deny = [&](std::string reason, A expected) {
        parse(R"(,"access":"denied","deny_reason":")" + reason + "\"", expected);
    };
    for (auto r : {"PERMISSION_DENIED", "PERMISSION_EXPIRED", "USER_DISABLED"})
        deny(r, A::kDenied);
    deny("AUTO_UNLOCK_DISABLED", A::kGreeting);
    for (auto r : {"CLOCK_UNSYNCED", "EVENT_STALE", "DEVICE_OFFLINE", "BOOT_MISMATCH",
                   "DOOR_DISABLED", "OTA_BUSY", "OTA_PENDING_VERIFY", "FACE_STORE_UNTRUSTED",
                   "DOOR_BUSY", "DOOR_RATE_LIMITED", "FOO", "", "bad\\n"})
        deny(r, A::kAlert);
    deny(std::string(65, 'x'), A::kAlert);
    assert(access_result_ms == 2500 && face_notice_current({}, {}, 2499, access_result_ms));
    assert(!face_notice_current({}, {}, 2500, access_result_ms));
    AccessWait wait;
    wait.start("ev", 0);
    assert(!wait.expired(2999) && wait.expired(3000) && !wait.take("ev", 3001));
    wait.start("ev", 100);
    assert(!wait.take("other", 500) && wait.take("ev", 500) && !wait.take("ev", 500));
    wait.start("ev", 100);
    wait.start("new", 200);
    assert(!wait.take("ev", 500) && wait.take("new", 501) && !wait.take("new", 502));
    wait.start("ev", UINT64_MAX - 1);
    assert(!wait.expired(2997) && wait.expired(2998) && !wait.take("ev", 2999));
    wait.start("ev", 100);
    wait.cancel();
    assert(!wait.take("ev", 200));
    char label[128];
    auto check = [&](A a, I icon, const char *text, Chime c) {
        assert(access_text(a, "An", label) == icon && std::string_view(label) == text);
        assert(face_watch_chime(icon) == c);
    };
    check(A::kChecking, I::kChecking, "Đang kiểm tra quyền...", Chime::kNone);
    check(A::kGranted, I::kSuccess, "Xin chào An\nMời vào", Chime::kSuccess);
    check(A::kGreeting, I::kSuccess, "Xin chào An", Chime::kSuccess);
    check(A::kDenied, I::kDenied, "Không có quyền mở cửa này", Chime::kFail);
    check(A::kAlert, I::kAlert, "Chưa mở được cửa", Chime::kFail);
    check(A::kTimeout, I::kAlert, "Không liên lạc được máy chủ", Chime::kFail);
    std::string long_name;
    for (int i = 0; i < 64; i++)
        long_name += "ệ";
    access_text(A::kGranted, long_name, label);
    assert(std::string(label) == "Xin chào " + long_name.substr(0, 102) + "...\nMời vào");
    assert(std::string(label).find("...\nMời vào") != std::string::npos);
    assert(argc == 3);
    constexpr int64_t now = 1796367600;
    const std::string device = "kit-01", boot = "boot-abc";
    std::string enroll, deletion, sync, multi;
    // Bộ v1 đóng băng đúng 49 vector; v1.2 nằm ở tệp riêng.
    const auto count = run_fixture(argv[1], enroll, deletion, sync, multi);
    assert(count == 49 && !enroll.empty() && multi.empty());
    const auto count_v2 = run_fixture(argv[2], enroll, deletion, sync, multi);
    assert(count_v2 >= 20 && !multi.empty());
    multi_angle(device, boot, multi, now);
    boundaries(device, boot, enroll, now);
    chimes();
    assert(face_command(replace(deletion, R"("template_id":4)", R"("template_id":0)"), device, boot,
                        true, now)
               .error == FaceError::kInvalidCommand);
    assert(face_command(replace(deletion, R"("template_id":4)", R"("template_id":4294967296)"),
                        device, boot, true, now)
               .error == FaceError::kInvalidCommand);
    assert(face_command(replace(sync, R"("cursor":0)", R"("cursor":-1)"), device, boot, true, now)
               .error == FaceError::kInvalidCommand);
    std::cout << "MQTT Face v1.1 PASS (" << count << " vector fixture và kiểm biên/dedup)\n";
    std::cout << "MQTT Face v1.2 PASS (" << count_v2 << " vector fixture multi_5)\n";
}
