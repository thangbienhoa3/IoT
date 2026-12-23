#include "mqtt_protocol.hpp"
#include "mqtt_json.hpp"
#include "state.hpp"
#include <charconv>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <tuple>

namespace kit::mqtt {
void Assembler::reset() {
    memset(message_.bytes, 0, message_.length);
    message_.length = 0;
    message_.connection = 0;
    message_.received_ms = 0;
    expected_ = 0;
}

const Message *Assembler::feed(std::string_view expected_topic, const char *topic, int topic_length,
                               bool retained, const char *data, int length, int offset, int total,
                               uint32_t connection, uint64_t received_ms) {
    rejected_ = false;
    if (offset == 0 && (topic || !expected_)) {
        reset();
        if (!retained && topic && topic_length > 0 &&
            std::string_view(topic, topic_length) == expected_topic && total > 0 &&
            total <= static_cast<int>(max_payload))
            expected_ = total;
    }
    const bool empty_initial_fragment = offset == 0 && topic && length == 0;
    if (!expected_ || retained || (offset > 0 && (topic || topic_length)) ||
        (!topic && message_.connection != connection) ||
        (!empty_initial_fragment && (!data || length <= 0)) || offset < 0 ||
        total != static_cast<int>(expected_) || static_cast<size_t>(offset) != message_.length ||
        static_cast<size_t>(length) > expected_ - message_.length) {
        reset();
        rejected_ = true;
        return nullptr;
    }
    if (length != 0)
        memcpy(message_.bytes + message_.length, data, length);
    message_.connection = connection;
    message_.length += length;
    if (message_.length != expected_)
        return nullptr;
    expected_ = 0;
    message_.received_ms = received_ms;
    return &message_;
}

namespace {
using detail::decode;
using detail::digit;
using detail::Json;
bool letter(char c) { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'); }
bool id(std::string_view s) {
    return !s.empty() && s.size() <= 64 && std::all_of(s.begin(), s.end(), [](char c) {
        return letter(c) || digit(c) || c == '-' || c == '_';
    });
}
bool whitespace(uint32_t c) {
    return c == ' ' || (c >= 9 && c <= 13) || c == 0x85 || c == 0xa0 || c == 0x1680 ||
           (c >= 0x2000 && c <= 0x200a) || c == 0x2028 || c == 0x2029 || c == 0x202f ||
           c == 0x205f || c == 0x3000 || c == 0xfeff;
}
bool valid_string(std::string_view s, bool require_visible, bool reject_controls) {
    bool visible = false;
    for (size_t i = 0; i < s.size();) {
        uint32_t cp;
        if (!next_utf8(s, i, cp) || cp == 0 ||
            (reject_controls && (cp < 32 || (cp >= 0x7f && cp <= 0x9f))))
            return false;
        visible |= !whitespace(cp);
    }
    return !require_visible || visible;
}
bool hostname(std::string_view name) {
    while (!name.empty()) {
        const auto dot = name.find('.');
        const auto label = name.substr(0, dot);
        if (label.empty() || label.size() > 63 || label.front() == '-' || label.back() == '-' ||
            !std::all_of(label.begin(), label.end(),
                         [](char c) { return letter(c) || digit(c) || c == '-'; }))
            return false;
        if (dot == name.npos)
            return true;
        name.remove_prefix(dot + 1);
    }
    return false;
}
template <size_t N> std::string_view bounded(const char (&field)[N]) {
    return {field, static_cast<size_t>(std::find(field, field + N, '\0') - field)};
}
template <size_t N> bool copy_field(char (&field)[N], std::string_view value) {
    if (value.size() >= N || value.find('\0') != value.npos)
        return false;
    memcpy(field, value.data(), value.size());
    field[value.size()] = 0;
    return true;
}
std::string quote(std::string_view value) {
    std::string out = "\"";
    for (char c : value) {
        if (c == '"' || c == '\\')
            out += '\\';
        out += c; // Callers supply identifiers, dates, or validated config strings.
    }
    return out + '"';
}
bool instant(std::string_view value, int64_t &epoch) {
    constexpr std::string_view format = "0000-00-00T00:00:00Z";
    if (value.size() != format.size())
        return false;
    for (size_t i = 0; i < format.size(); ++i)
        if (format[i] == '0' ? !digit(value[i]) : value[i] != format[i])
            return false;
    auto pair = [&](size_t i) { return (value[i] - '0') * 10 + value[i + 1] - '0'; };
    int year = pair(0) * 100 + pair(2);
    const int month = pair(5), day = pair(8), hour = pair(11), minute = pair(14), second = pair(17);
    constexpr int month_days[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    const bool leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    if (month < 1 || month > 12 || day < 1 || day > month_days[month - 1] + (month == 2 && leap) ||
        hour > 23 || minute > 59 || second > 59)
        return false;
    // Count days with March as month one, so leap day is last in its year.
    year -= month <= 2;
    const int era = (year >= 0 ? year : year - 399) / 400;
    const int year_in_era = year - era * 400;
    const int march_month = month + (month > 2 ? -3 : 9);
    const int days = era * 146097 + year_in_era * 365 + year_in_era / 4 - year_in_era / 100 +
                     (153 * march_month + 2) / 5 + day - 1 - 719468;
    epoch = static_cast<int64_t>(days) * 86400 + hour * 3600 + minute * 60 + second;
    return true;
}
std::string timestamp(bool synced, int64_t now) {
    const time_t seconds = now;
    std::tm utc{};
    char date[32];
    if (!synced || !gmtime_r(&seconds, &utc) ||
        !strftime(date, sizeof(date), "%Y-%m-%dT%H:%M:%SZ", &utc))
        return "null";
    return quote(date);
}
bool payload_text(std::string_view payload, std::string &value) {
    size_t count = 0;
    const bool parsed = Json(payload).object([&](std::string_view key, std::string_view raw) {
        ++count;
        if (key == "text")
            value = decode(raw);
    });
    return parsed && count == 1 && value.size() <= 128 && valid_string(value, true, true);
}
} // namespace

bool valid_config(const Config &cfg) {
    const auto host = bounded(cfg.hostname), device = bounded(cfg.device_id);
    const auto user = bounded(cfg.username), password = bounded(cfg.password);
    return host.size() < sizeof(cfg.hostname) && hostname(host) && id(device) &&
           user.size() < sizeof(cfg.username) && valid_string(user, true, true) &&
           password.size() < sizeof(cfg.password) && !password.empty() &&
           valid_string(password, false, true);
}
bool decode_config(const void *data, size_t length, Config &config) {
    if (!data || length != sizeof(Config))
        return false;
    Config candidate;
    memcpy(&candidate, data, length);
    if (!valid_config(candidate))
        return false;
    config = candidate;
    return true;
}
bool parse_config(std::string_view input, Config &config) {
    Config candidate;
    unsigned seen = 0;
    bool valid = true;
    const bool parsed = Json(input).object([&](std::string_view key, std::string_view raw) {
        auto value = decode(raw);
        unsigned bit = 0;
        bool copied = false;
        if (key == "hostname") {
            bit = 1;
            copied = copy_field(candidate.hostname, value);
        }
        if (key == "device_id") {
            bit = 2;
            copied = copy_field(candidate.device_id, value);
        }
        if (key == "username") {
            bit = 4;
            copied = copy_field(candidate.username, value);
        }
        if (key == "password") {
            bit = 8;
            copied = copy_field(candidate.password, value);
        }
        valid = valid && copied && !(seen & bit);
        seen |= bit;
    });
    if (!parsed || !valid || seen != 15 || !valid_config(candidate))
        return false;
    config = candidate;
    return true;
}
std::string public_config(const Config &config, bool clock_synced) {
    return "{\"hostname\":" + quote(config.hostname) + ",\"device_id\":" + quote(config.device_id) +
           ",\"username\":" + quote(config.username) +
           ",\"clock_synced\":" + (clock_synced ? "true}" : "false}");
}
std::string presence(std::string_view device, std::string_view boot, bool online, bool synced,
                     int64_t now) {
    return "{\"v\":1,\"device_id\":" + quote(device) + ",\"boot_id\":" + quote(boot) +
           ",\"status\":" + (online ? "\"online\"" : "\"offline\"") +
           ",\"timestamp\":" + timestamp(synced, now) + "}";
}

namespace {
template <size_t N>
bool exact_fields(std::string_view input, const std::array<std::string_view, N> &keys,
                  std::array<std::string_view, N> &values, bool *ota = nullptr) {
    bool valid = true;
    const bool parsed = Json(input).object([&](std::string_view key, std::string_view value) {
        if (ota && key == "type" && decode(value) == "ota.update")
            *ota = true;
        const auto index =
            static_cast<size_t>(std::find(keys.begin(), keys.end(), key) - keys.begin());
        if (index == N || !values[index].empty())
            valid = false;
        else
            values[index] = value;
    });
    return parsed && valid &&
           std::none_of(values.begin(), values.end(), [](auto v) { return v.empty(); });
}
template <typename Enum, size_t N>
std::string_view name_of(Enum value, const std::array<std::string_view, N> &names) {
    const auto index = static_cast<size_t>(value);
    return index < names.size() ? names[index] : std::string_view{};
}

constexpr std::array<std::string_view, 6> face_commands{
    "", "face.enroll", "face.delete_template", "face.delete_user", "face.wipe", "face.sync"};
constexpr std::array<std::string_view, 9> store_health{
    "healthy",        "recovered_untrusted",
    "commit_unknown", "wipe_pending",
    "model_mismatch", "corrupt",
    "io_error",       "legacy_migration_required",
    "key_missing"};
constexpr std::array<std::string_view, 6> face_events{
    "", "device.test", "face.command_result", "face.recognized", "face.unknown", "face.ambiguous"};
constexpr std::array<std::string_view, 4> face_outcomes{"", "completed", "failed", "uncertain"};
constexpr std::array<std::string_view, 4> test_sources{"", "button_short", "portal", "uart"};

bool uint_field(std::string_view raw, uint64_t &out, uint64_t max = json_max_integer) {
    if (raw.empty())
        return false;
    const auto parsed = std::from_chars(raw.data(), raw.data() + raw.size(), out);
    return parsed.ec == std::errc{} && parsed.ptr == raw.data() + raw.size() && out <= max;
}

bool valid_stamp(uint64_t epoch, uint64_t generation) {
    return epoch <= json_max_integer && generation <= json_max_integer;
}

std::string bool_json(bool value) { return value ? "true" : "false"; }

std::string bounded_message(std::string message) {
    return message.size() <= max_payload ? std::move(message) : std::string{};
}

std::string optional_id(std::string_view value) { return value.empty() ? "null" : quote(value); }

std::string optional_uint(std::optional<uint32_t> value) {
    return value ? std::to_string(*value) : "null";
}

std::string optional_metric(const std::optional<double> &value) {
    if (!value)
        return "null";
    char buffer[64];
    const auto encoded = std::to_chars(buffer, buffer + sizeof(buffer), *value);
    return encoded.ec == std::errc{} ? std::string(buffer, encoded.ptr) : "null";
}

std::string event_prefix(std::string_view device, const FaceEventId &event, std::string_view type,
                         std::optional<int64_t> time) {
    const auto event_id = event.wire();
    if (!id(device) || event_id.empty())
        return {};
    const auto at = timestamp(time.has_value(), time.value_or(0));
    int64_t parsed;
    if (time && (at.size() != 22 || !instant(std::string_view(at).substr(1, 20), parsed)))
        return {};
    return "{\"v\":1,\"device_id\":" + quote(device) + ",\"boot_id\":" + quote(event.boot_id) +
           ",\"timestamp\":" + at + ",\"event_id\":" + quote(event_id) +
           ",\"type\":" + quote(type) + ",\"payload\":{";
}
bool ota_url(std::string_view url) {
    constexpr std::string_view scheme = "https://", path = "/api/ota/downloads/";
    if (url.size() > 320 || url.substr(0, scheme.size()) != scheme)
        return false;
    url.remove_prefix(scheme.size());
    const auto slash = url.find('/');
    if (slash == url.npos)
        return false;
    auto authority = url.substr(0, slash);
    const auto colon = authority.find(':');
    if (!hostname(authority.substr(0, colon)))
        return false;
    if (colon != authority.npos) {
        auto port = authority.substr(colon + 1);
        unsigned number = 0;
        const auto parsed = std::from_chars(port.data(), port.data() + port.size(), number);
        if (parsed.ec != std::errc{} || parsed.ptr != port.data() + port.size() || !number ||
            number > 65535)
            return false;
    }
    const auto tail = url.substr(slash);
    return tail.size() == path.size() + 64 && tail.substr(0, path.size()) == path &&
           std::all_of(tail.begin() + path.size(), tail.end(),
                       [](char c) { return digit(c) || (c >= 'a' && c <= 'f'); });
}
bool ota_version(std::string_view version) {
    return !version.empty() && version.size() <= 31 &&
           (letter(version.front()) || digit(version.front())) &&
           std::all_of(version.begin(), version.end(), [](char c) {
               return letter(c) || digit(c) || c == '.' || c == '-' || c == '_';
           });
}
int nibble(char c) {
    if (digit(c))
        return c - '0';
    if (c >= 'a' && c <= 'f')
        return c - 'a' + 10;
    return -1;
}
} // namespace

OtaParse ota_command(std::string_view input, std::string_view device, std::string_view boot,
                     bool synced, int64_t now) {
    OtaParse out;
    if (input.size() > max_payload)
        return out;
    constexpr std::array<std::string_view, 8> keys = {"v",          "device_id",      "command_id",
                                                      "type",       "target_boot_id", "issued_at",
                                                      "expires_at", "payload"};
    std::array<std::string_view, 8> fields{};
    const bool valid = exact_fields(input, keys, fields, &out.handled);
    if (!out.handled || !valid || decode(fields[1]) != device || !id(decode(fields[2])))
        return out;
    out.command.id = decode(fields[2]);
    constexpr std::array<std::string_view, 4> payload = {"version", "url", "sha256", "size"};
    std::array<std::string_view, 4> args{};
    int64_t issued = 0;
    if (fields[0] != "1" || decode(fields[4]) != boot || !instant(decode(fields[5]), issued) ||
        !instant(decode(fields[6]), out.command.expires) || out.command.expires <= issued ||
        out.command.expires - issued > 60 || !exact_fields(fields[7], payload, args))
        out.error = "OTA_EXPIRED";
    else if (!synced)
        out.error = "OTA_CLOCK_UNSYNCED";
    else if (now >= out.command.expires || issued - 2 > now)
        out.error = "OTA_EXPIRED";
    if (out.error)
        return out;
    out.command.version = decode(args[0]);
    out.command.url = decode(args[1]);
    if (!ota_version(out.command.version))
        out.error = "OTA_VERSION_INVALID";
    else if (!ota_url(out.command.url))
        out.error = "OTA_URL_INVALID";
    if (out.error)
        return out;
    const auto size = args[3];
    const auto length = std::from_chars(size.data(), size.data() + size.size(), out.command.size);
    if (length.ec != std::errc{} || length.ptr != size.data() + size.size() ||
        out.command.size < kit::ota::ota_prefix_size ||
        out.command.size > kit::ota::max_image_size) {
        out.error = "OTA_SIZE_INVALID";
        return out;
    }
    const auto digest = decode(args[2]);
    if (digest.size() != 64)
        out.error = "OTA_SHA256_MISMATCH";
    else
        for (size_t i = 0; i < out.command.sha256.size(); ++i) {
            const int hi = nibble(digest[2 * i]), lo = nibble(digest[2 * i + 1]);
            if (hi < 0 || lo < 0) {
                out.error = "OTA_SHA256_MISMATCH";
                break;
            }
            out.command.sha256[i] = static_cast<uint8_t>((hi << 4) | lo);
        }
    return out;
}

std::string ota_result(std::string_view device, std::string_view boot, std::string_view command,
                       const char *status, unsigned progress, const char *error, bool synced,
                       int64_t now) {
    return "{\"v\":1,\"type\":\"ota.update\",\"device_id\":" + quote(device) +
           ",\"command_id\":" + quote(command) + ",\"boot_id\":" + quote(boot) +
           ",\"status\":" + quote(status) + ",\"progress\":" + std::to_string(progress) +
           ",\"error_code\":" + (error ? quote(error) : "null") +
           ",\"timestamp\":" + timestamp(synced, now) + "}";
}

std::string ota_presence(std::string_view device, std::string_view boot, bool synced, int64_t now,
                         const char *partition, const char *version, const char *state) {
    auto body = presence(device, boot, true, synced, now);
    if (!ota_version(version) ||
        (std::string_view(partition) != "ota_0" && std::string_view(partition) != "ota_1"))
        return body;
    body.pop_back();
    return body + ",\"running_partition\":" + quote(partition) +
           ",\"app_version\":" + quote(version) + ",\"ota_state\":" + quote(state) + "}";
}

std::string ota_presence(std::string_view device, std::string_view boot, bool synced, int64_t now,
                         const char *partition, const char *version, const char *state,
                         const FacePresence *face, const char *profile, uint8_t security_floor) {
    auto body = ota_presence(device, boot, synced, now, partition, version, state);
    if (profile && security_floor >= 1 &&
        (std::string_view(profile) == "mqtt" || std::string_view(profile) == "face" ||
         std::string_view(profile) == "secure") &&
        body.find("\"ota_state\":") != std::string::npos) {
        body.pop_back();
        body += ",\"profile\":" + quote(profile) +
                ",\"security_floor\":" + std::to_string(security_floor) + "}";
    }
    if (face && !name_of(face->health, store_health).empty() &&
        face->capacity == kDefaultMaxTemplates && face->count <= face->capacity &&
        valid_stamp(face->epoch, face->generation) && face->outbox_pending <= 32 &&
        face->outbox_dropped <= json_max_integer && (face->proto_v == 1 || face->proto_v == 2)) {
        body.pop_back();
        body += ",\"face\":{\"proto_v\":" + std::to_string(face->proto_v) +
                (face->access_notice ? ",\"access_notice\":1" : "") +
                ",\"health\":" + quote(name_of(face->health, store_health)) +
                ",\"count\":" + std::to_string(face->count) +
                ",\"capacity\":" + std::to_string(face->capacity) +
                ",\"epoch\":" + std::to_string(face->epoch) +
                ",\"generation\":" + std::to_string(face->generation) +
                ",\"camera_ok\":" + bool_json(face->camera_ok) +
                ",\"outbox_pending\":" + std::to_string(face->outbox_pending) +
                ",\"outbox_dropped\":" + std::to_string(face->outbox_dropped) + "}}";
    }
    return body;
}

bool FaceCommand::same_content(const FaceCommand &other) const {
    const auto content = [](const FaceCommand &c) {
        return std::tie(c.device, c.boot, c.kind, c.issued, c.expires, c.user_id, c.display_name,
                        c.template_id, c.capture_timeout_s, c.enroll_mode, c.expected_epoch,
                        c.expected_generation, c.allow_recovery, c.cursor);
    };
    return content(*this) == content(other);
}

std::string_view face_error_name(FaceError error) {
    constexpr std::array<std::string_view, 26> errors{"",
                                                      "invalid_command",
                                                      "wrong_boot_id",
                                                      "clock_unsynced",
                                                      "expired",
                                                      "duplicate_conflict",
                                                      "unsupported_type",
                                                      "OTA_BUSY",
                                                      "OTA_PENDING_VERIFY",
                                                      "FACE_BUSY",
                                                      "STATE_CONFLICT",
                                                      "STORE_UNHEALTHY",
                                                      "CAMERA_ERROR",
                                                      "capture_timeout",
                                                      "commit_unknown",
                                                      "cleanup_failed",
                                                      "invalid_embedding",
                                                      "no_space",
                                                      "database_full",
                                                      "user_limit",
                                                      "not_found",
                                                      "io_error",
                                                      "verify_failed",
                                                      "counter_exhausted",
                                                      "outbox_full",
                                                      "cancelled"};
    return name_of(error, errors);
}

namespace {
using detail::FixedString;

struct TimedEnvelope {
    bool handled = false, valid = false;
    std::array<std::string_view, 8> fields{};
};

TimedEnvelope timed_envelope(std::string_view input, std::string_view device,
                             std::string_view prefix) {
    TimedEnvelope out;
    if (input.empty() || input.size() > max_payload || !valid_string(input, false, false))
        return out;
    constexpr std::array<std::string_view, 8> keys{
        "v",         "device_id",          "command_id", "type", "target_boot_id",
        "issued_at", "command_expires_at", "payload"};
    auto &fields = out.fields;
    bool ambiguous_route = false;
    out.valid = true;
    if (!Json(input).object<FixedString<18>>([&](std::string_view key, std::string_view raw) {
            if (key == "type") {
                const auto type = decode<FixedString<70>>(raw);
                if (type.prefix().substr(0, prefix.size()) == prefix)
                    out.handled = true;
            }
            const auto index =
                static_cast<size_t>(std::find(keys.begin(), keys.end(), key) - keys.begin());
            if (index < fields.size() && fields[index].empty())
                fields[index] = raw;
            else {
                out.valid = false;
                if (index == 1 || index == 2) {
                    const auto first = decode<FixedString<64>>(fields[index]);
                    const auto second = decode<FixedString<64>>(raw);
                    ambiguous_route |= std::string_view(first) != std::string_view(second);
                }
            }
        }) ||
        !out.handled || ambiguous_route || !id(device) ||
        std::string_view(decode<FixedString<64>>(fields[1])) != device)
        return {out.handled};
    return out;
}

bool command_times(const TimedEnvelope &env, std::string_view boot, int64_t ttl, int64_t &issued,
                   int64_t &expires) {
    const auto &fields = env.fields;
    return env.valid && fields[0] == "1" && id(boot) && !fields[7].empty() &&
           fields[7].front() == '{' && instant(decode<FixedString<20>>(fields[5]), issued) &&
           instant(decode<FixedString<20>>(fields[6]), expires) && expires > issued &&
           expires - issued <= ttl;
}
} // namespace

std::string_view door_error_name(door::Error error) {
    constexpr std::array<std::string_view, 13> names{"",
                                                     "invalid_command",
                                                     "wrong_boot_id",
                                                     "clock_unsynced",
                                                     "expired",
                                                     "duplicate_conflict",
                                                     "unsupported_type",
                                                     "busy",
                                                     "DOOR_DISABLED",
                                                     "DOOR_BUSY",
                                                     "DOOR_COOLDOWN",
                                                     "OTA_BUSY",
                                                     "OTA_PENDING_VERIFY"};
    return name_of(error, names);
}

DoorParse door_command(std::string_view input, std::string_view device, std::string_view boot,
                       bool synced, int64_t now) {
    using door::Error;
    const auto env = timed_envelope(input, device, "door.");
    const auto &fields = env.fields;
    DoorParse out{env.handled, {}};
    const auto command_id = decode<FixedString<64>>(fields[2]);
    if (!id(command_id))
        return out;

    auto &cmd = out.command;
    copy_field(cmd.id, command_id);
    copy_field(cmd.device, device);
    const auto type = decode<FixedString<70>>(fields[3]);
    cmd.lock = std::string_view(type) == "door.lock";
    const auto target = decode<FixedString<64>>(fields[4]);
    out.error = Error::kInvalidCommand;
    if (!command_times(env, target, 10, cmd.issued, cmd.expires))
        return out;
    if (!cmd.lock && std::string_view(type) != "door.unlock") {
        out.error = Error::kUnsupportedType;
        return out;
    }
    bool valid = true;
    if (!Json(fields[7]).object<FixedString<14>>([&](std::string_view key, std::string_view raw) {
            if (!cmd.lock && key == "face_event_id") {
                const auto event = decode(raw);
                valid = valid && !cmd.face_event_id[0] && id(event);
                if (valid)
                    copy_field(cmd.face_event_id, event);
                return;
            }
            valid = false;
        }) ||
        !valid)
        return out;
    if (std::string_view(target) != boot)
        out.error = Error::kWrongBootId;
    else if (!synced)
        out.error = Error::kClockUnsynced;
    else if (cmd.issued - 2 <= now)
        out.error = now >= cmd.expires ? Error::kExpired : Error::kNone;
    return out;
}

std::string door_result(std::string_view device, std::string_view boot, std::string_view command,
                        door::Status status, door::Error error, bool synced, int64_t now,
                        bool lock) {
    constexpr std::array<std::string_view, 3> statuses{"triggered", "completed", "failed"};
    const auto state = name_of(status, statuses);
    const auto reason = door_error_name(error);
    if (!id(device) || !id(boot) || !id(command) || state.empty() ||
        ((status == door::Status::kFailed) != !reason.empty()))
        return {};
    return "{\"v\":1,\"device_id\":" + quote(device) + ",\"boot_id\":" + quote(boot) +
           ",\"timestamp\":" + timestamp(synced, now) + ",\"command_id\":" + quote(command) +
           ",\"type\":" + quote(lock ? "door.lock" : "door.unlock") +
           ",\"status\":" + quote(state) + ",\"error_code\":" + optional_id(reason) + "}";
}

std::string door_presence(std::string body, DoorPresence door) {
    body.pop_back();
    body += ",\"door\":{\"proto_v\":2,\"enabled\":" + bool_json(door.enabled);
    if (door.unlocked && id(door.open_command_id))
        body += ",\"open_command_id\":" + quote(door.open_command_id);
    body += door.unlocked ? ",\"state\":\"unlocked\"}}" : ",\"state\":\"locked\"}}";
    return body;
}

FaceParse face_command(std::string_view input, std::string_view device, std::string_view boot,
                       bool synced, int64_t now) {
    const auto env = timed_envelope(input, device, "face.");
    const auto &fields = env.fields;
    FaceParse out{env.handled};
    if (fields[2].empty())
        return out;

    auto &cmd = out.command;
    cmd.id = decode(fields[2]);
    if (!id(cmd.id))
        return {true};
    cmd.device = device;
    cmd.boot = decode(fields[4]);
    const auto type = decode(fields[3]);
    const auto tag = std::find(face_commands.begin(), face_commands.end(), type);
    if (tag != face_commands.end())
        cmd.kind = static_cast<FaceCommandKind>(tag - face_commands.begin());
    else if (type.compare(0, 5, "face.") == 0 && id(std::string_view(type).substr(5)))
        cmd.unknown_type = type;
    out.error = FaceError::kInvalidCommand;
    if (!command_times(env, cmd.boot, 30, cmd.issued, cmd.expires))
        return out;
    if (cmd.kind == FaceCommandKind::kNone) {
        out.error = FaceError::kUnsupportedType;
        return out;
    }
    constexpr std::array<std::string_view, 9> payload_keys{
        "expected_epoch", "expected_generation", "user_id", "display_name", "capture_timeout_s",
        "template_id",    "allow_recovery",      "cursor",  "enroll_mode"};
    constexpr std::array<unsigned, 6> masks{0, 31, 35, 7, 67, 128};
    constexpr unsigned enroll_mode_bit = 256;
    std::array<std::string_view, payload_keys.size()> args{};
    unsigned seen = 0;
    bool valid = true;
    if (!Json(fields[7]).object([&](std::string_view key, std::string_view raw) {
            const auto index = static_cast<size_t>(
                std::find(payload_keys.begin(), payload_keys.end(), key) - payload_keys.begin());
            if (index >= args.size() || !args[index].empty())
                valid = false;
            else {
                args[index] = raw;
                seen |= 1u << index;
            }
        }) ||
        !valid || (seen & ~enroll_mode_bit) != masks[static_cast<size_t>(cmd.kind)] ||
        ((seen & enroll_mode_bit) && cmd.kind != FaceCommandKind::kEnroll))
        return out;
    if (cmd.kind == FaceCommandKind::kSync) {
        if (!uint_field(args[7], cmd.cursor))
            return out;
    } else if (!uint_field(args[0], cmd.expected_epoch) ||
               !uint_field(args[1], cmd.expected_generation))
        return out;
    if (!args[2].empty()) {
        cmd.user_id = decode(args[2]);
        if (!id(cmd.user_id))
            return out;
    }
    if (cmd.kind == FaceCommandKind::kEnroll) {
        cmd.display_name = decode(args[3]);
        // Chỉ hai dạng wire: 5 khóa single (10..60 s) hoặc 6 khóa "enroll_mode":"multi_5" (10..90
        // s).
        if (!args[8].empty()) {
            if (decode(args[8]) != "multi_5")
                return out;
            cmd.enroll_mode = FaceEnrollMode::kMulti5;
        }
        const uint64_t max_seconds = cmd.enroll_mode == FaceEnrollMode::kMulti5 ? 90 : 60;
        uint64_t seconds;
        if (cmd.display_name.empty() || cmd.display_name.size() > 64 ||
            !valid_string(cmd.display_name, false, false) ||
            !uint_field(args[4], seconds, max_seconds) || seconds < 10)
            return out;
        cmd.capture_timeout_s = static_cast<unsigned>(seconds);
    } else if (cmd.kind == FaceCommandKind::kDeleteTemplate) {
        uint64_t template_id;
        if (!uint_field(args[5], template_id, UINT32_MAX) || !template_id)
            return out;
        cmd.template_id = static_cast<uint32_t>(template_id);
    } else if (cmd.kind == FaceCommandKind::kWipe) {
        if (args[6] != "true" && args[6] != "false")
            return out;
        cmd.allow_recovery = args[6] == "true";
    }
    if (cmd.boot != boot)
        out.error = FaceError::kWrongBootId;
    else if (!synced)
        out.error = FaceError::kClockUnsynced;
    else if (cmd.issued - 2 > now)
        out.error = FaceError::kInvalidCommand;
    else
        out.error = now >= cmd.expires ? FaceError::kExpired : FaceError::kNone;
    return out;
}

std::string face_result(std::string_view device, std::string_view boot, const FaceCommand &command,
                        FaceCommandState state, FaceError error, bool synced, int64_t now) {
    auto type = name_of(command.kind, face_commands);
    if (type.empty() && command.unknown_type.compare(0, 5, "face.") == 0 &&
        id(std::string_view(command.unknown_type).substr(5)))
        type = command.unknown_type;
    const auto reason = face_error_name(error);
    const bool capturing = state == FaceCommandState::kCapturing;
    if (!id(device) || !id(boot) || !id(command.id) || type.empty() ||
        (capturing && (command.kind != FaceCommandKind::kEnroll || error != FaceError::kNone)) ||
        (!capturing && (state != FaceCommandState::kFailed || reason.empty())))
        return {};
    return "{\"v\":1,\"device_id\":" + quote(device) + ",\"boot_id\":" + quote(boot) +
           ",\"timestamp\":" + timestamp(synced, now) + ",\"command_id\":" + quote(command.id) +
           ",\"type\":" + quote(type) +
           ",\"status\":" + (capturing ? "\"capturing\"" : "\"failed\"") +
           ",\"error_code\":" + optional_id(reason) + "}";
}

std::string FaceEventId::wire() const {
    if (!seq || seq > 2147483647U || boot_id.size() > 19 || !id(boot_id))
        return {};
    return boot_id + "-" + std::to_string(seq);
}

FaceEventIds::FaceEventIds(std::string_view boot) : boot_(boot) {}

std::optional<FaceEventId> FaceEventIds::next() {
    if (seq_ >= 2147483647U || boot_.size() > 19 || !id(boot_))
        return std::nullopt;
    return FaceEventId{boot_, ++seq_};
}

bool valid_face_event(const FaceEvent &e) {
    if (e.id.wire().empty() || name_of(e.kind, face_events).empty() ||
        !valid_stamp(e.epoch, e.generation) ||
        (e.timestamp && (*e.timestamp < -62135596800LL || *e.timestamp > 253402300799LL)))
        return false;
    if (e.kind == FaceEventKind::kDeviceTest)
        return !name_of(e.source, test_sources).empty();
    if (e.kind == FaceEventKind::kCommandResult) {
        const bool completed = e.outcome == FaceOutcome::kCompleted;
        return id(e.command_id) && (e.user_id.empty() || id(e.user_id)) &&
               !name_of(e.command_type, face_commands).empty() &&
               e.command_type != FaceCommandKind::kSync &&
               !name_of(e.outcome, face_outcomes).empty() &&
               !name_of(e.health, store_health).empty() &&
               (completed ? e.error == FaceError::kNone : !face_error_name(e.error).empty()) &&
               (!e.template_id || *e.template_id != 0) && e.count <= kDefaultMaxTemplates &&
               (e.enrolled_count <= 1 ||
                (e.enrolled_count == kFaceMultiEnrollCount &&
                 e.command_type == FaceCommandKind::kEnroll && completed && e.template_id &&
                 !e.removed && *e.template_id <= UINT32_MAX - (kFaceMultiEnrollCount - 1)));
    }
    const bool recognized = e.kind == FaceEventKind::kRecognized;
    return (recognized ? (id(e.user_id) && e.template_id.value_or(0) != 0)
                       : (e.user_id.empty() && !e.template_id)) &&
           (!e.score || (*e.score >= -1 && *e.score <= 1)) &&
           (!e.margin || (*e.margin >= 0 && *e.margin <= 2 && e.kind != FaceEventKind::kUnknown));
}

std::string face_event(std::string_view device, const FaceEvent &e) {
    if (!valid_face_event(e))
        return {};
    if (e.kind == FaceEventKind::kDeviceTest)
        return device_test(device, e.id.boot_id, e.id.wire(), name_of(e.source, test_sources),
                           e.id.seq, e.timestamp.has_value(), e.timestamp.value_or(0));
    auto body = event_prefix(device, e.id, name_of(e.kind, face_events), e.timestamp);
    if (body.empty())
        return {};
    body += "\"store_epoch\":" + std::to_string(e.epoch) +
            ",\"generation\":" + std::to_string(e.generation);
    if (e.kind == FaceEventKind::kCommandResult) {
        body += ",\"store_health\":" + quote(name_of(e.health, store_health)) +
                ",\"command_id\":" + quote(e.command_id) +
                ",\"command_type\":" + quote(name_of(e.command_type, face_commands)) +
                ",\"outcome\":" + quote(name_of(e.outcome, face_outcomes)) +
                ",\"error_code\":" + optional_id(face_error_name(e.error)) +
                ",\"removed\":" + optional_uint(e.removed) +
                ",\"count\":" + std::to_string(e.count);
    } else {
        body += ",\"score\":" + optional_metric(e.score) +
                ",\"margin\":" + optional_metric(e.margin) + ",\"seq\":" + std::to_string(e.id.seq);
    }
    body += ",\"template_id\":" + optional_uint(e.template_id);
    if (e.enrolled_count > 1) {
        // Thứ tự pose cố định của phiên multi_5: front, left, right, up, down.
        body += ",\"template_ids\":[";
        for (uint32_t i = 0; i < e.enrolled_count; ++i)
            body += (i ? "," : "") + std::to_string(*e.template_id + i);
        body += "],\"pose_tags\":[\"front\",\"left\",\"right\",\"up\",\"down\"]";
    }
    return bounded_message(body + ",\"user_id\":" + optional_id(e.user_id) + "}}");
}

std::string face_catalog(std::string_view device, const FaceEventId &event_id,
                         std::optional<int64_t> time, const FaceCatalog &page) {
    auto prefix = event_prefix(device, event_id, "face.catalog", time);
    const auto health = name_of(page.health, store_health);
    if (prefix.empty() || health.empty() || !id(page.command_id) || !page.next_template_id ||
        !valid_stamp(page.epoch, page.generation) || page.cursor > json_max_integer ||
        (page.next_cursor &&
         (*page.next_cursor <= page.cursor || *page.next_cursor > json_max_integer)))
        return {};
    prefix += "\"command_id\":" + quote(page.command_id) + ",\"store_health\":" + quote(health) +
              ",\"store_epoch\":" + std::to_string(page.epoch) +
              ",\"generation\":" + std::to_string(page.generation) +
              ",\"next_template_id\":" + std::to_string(page.next_template_id) +
              ",\"cursor\":" + std::to_string(page.cursor);
    std::string items;
    std::string fitting;
    const auto limit = std::min<size_t>(8, page.items.size());
    for (size_t i = 0; i <= limit; ++i) {
        if (i) {
            const auto &item = page.items[i - 1];
            if (!item.template_id || item.template_id >= page.next_template_id || !id(item.user_id))
                return {};
            if (i > 1)
                items += ',';
            items += "{\"template_id\":" + std::to_string(item.template_id) +
                     ",\"user_id\":" + quote(item.user_id) + "}";
        }
        const auto remaining = i != page.items.size();
        if (remaining && (!i || i > json_max_integer - page.cursor))
            continue;
        const auto next = remaining ? std::optional<uint64_t>(page.cursor + i) : page.next_cursor;
        if (auto candidate = bounded_message(
                prefix + ",\"next_cursor\":" + (next ? std::to_string(*next) : "null") +
                ",\"items\":[" + items + "]}}");
            !candidate.empty())
            fitting = std::move(candidate);
    }
    return fitting;
}

std::string Commands::receive(std::string_view input, std::string_view device,
                              std::string_view boot, bool synced, int64_t (*now)(),
                              bool (*display)(const char *)) {
    if (input.empty() || input.size() > max_payload || !valid_string(input, false, false))
        return {};
    constexpr std::array<std::string_view, 8> keys = {"v",          "device_id",      "command_id",
                                                      "type",       "target_boot_id", "issued_at",
                                                      "expires_at", "payload"};
    std::array<std::string_view, keys.size()> fields{};
    bool schema = true, ambiguous_id = false, duplicate_device = false;
    std::string command_id;
    if (!Json(input).object([&](std::string_view key, std::string_view raw) {
            const auto index = std::find(keys.begin(), keys.end(), key) - keys.begin();
            if (key == "command_id") {
                auto candidate = decode(raw);
                if (id(candidate)) {
                    ambiguous_id |= !command_id.empty() && command_id != candidate;
                    command_id = candidate;
                }
            }
            if (static_cast<size_t>(index) >= fields.size()) {
                schema = false;
            } else if (!fields[index].empty()) {
                schema = false;
                duplicate_device |= key == "device_id";
            } else {
                fields[index] = raw;
            }
        }) ||
        command_id.empty() || ambiguous_id)
        return {};

    const auto incoming_device = decode(fields[1]);
    if (!duplicate_device && id(incoming_device) && incoming_device != device)
        return {};
    auto result = [&](const char *error) {
        return "{\"v\":1,\"device_id\":" + quote(device) + ",\"command_id\":" + quote(command_id) +
               ",\"boot_id\":" + quote(boot) +
               ",\"status\":" + (error ? "\"failed\"" : "\"flushed\"") +
               ",\"error_code\":" + (error ? quote(error) : "null") +
               ",\"timestamp\":" + timestamp(synced, now()) + "}";
    };
    const auto type = decode(fields[3]), target_boot = decode(fields[4]);
    int64_t issued, expires;
    if (!schema || fields[0] != "1" || !id(incoming_device) || !valid_string(type, true, false) ||
        !id(target_boot) || fields[7].empty() || fields[7].front() != '{' ||
        !instant(decode(fields[5]), issued) || !instant(decode(fields[6]), expires) ||
        expires <= issued || expires - issued > 30)
        return result("invalid_command");
    if (type != "display.set")
        return result("unsupported_type");
    std::string text;
    if (!payload_text(fields[7], text))
        return result("invalid_command");
    if (target_boot != boot)
        return result("wrong_boot_id");
    if (!synced)
        return result("clock_unsynced");
    const auto current = now();
    if (issued - 2 > current)
        return result("invalid_command");

    Entry *free = nullptr;
    for (auto &entry : cache_) {
        if (!entry.result.empty() && current >= entry.expires)
            entry = {};
        if (entry.id.empty()) {
            if (!free)
                free = &entry;
        } else if (entry.device == device && entry.id == command_id) {
            if (entry.issued != issued || entry.expires != expires || entry.text != text)
                return result("duplicate_conflict");
            return entry.result;
        }
    }
    if (current >= expires)
        return result("expired");
    if (!free)
        return result("busy");
    // The remaining validated fields are fixed for this device and boot.
    *free = {std::string(device), command_id, text, "", issued, expires};
    if (now() >= expires)
        free->result = result("expired");
    else
        free->result = result(display(text.c_str()) ? nullptr : "display_error");
    return free->result;
}

std::string device_test(std::string_view device, std::string_view boot, std::string_view event,
                        std::string_view source, uint32_t seq, bool synced, int64_t now) {
    if (!id(device) || !id(boot) || !id(event) || seq == 0 || seq > 2147483647U ||
        (source != "button_short" && source != "portal" && source != "uart"))
        return {};
    const auto at = timestamp(synced, now);
    int64_t parsed;
    if (at != "null" && (at.size() != 22 || !instant(std::string_view(at).substr(1, 20), parsed)))
        return {};
    const auto body =
        "{\"v\":1,\"event_id\":" + quote(event) + ",\"device_id\":" + quote(device) +
        ",\"boot_id\":" + quote(boot) + ",\"type\":\"device.test\",\"timestamp\":" + at +
        ",\"payload\":{\"source\":" + quote(source) + ",\"seq\":" + std::to_string(seq) + "}}";
    return body.size() <= max_payload ? body : std::string{};
}

std::string event_ack(std::string_view input, std::string_view device, Access *access) {
    if (input.empty() || input.size() > 512 || !valid_string(input, false, false))
        return {};
    constexpr std::array<std::string_view, 7> keys = {
        "v", "device_id", "event_id", "status", "timestamp", "access", "deny_reason"};
    std::array<std::string_view, keys.size()> fields{};
    bool valid = true;
    if (!Json(input).object([&](std::string_view key, std::string_view raw) {
            const auto index = std::find(keys.begin(), keys.end(), key) - keys.begin();
            if (static_cast<size_t>(index) >= fields.size() || !fields[index].empty())
                valid = false;
            else
                fields[index] = raw;
        }) ||
        !valid || fields[0] != "1" || decode(fields[1]) != device || !id(device) ||
        decode(fields[3]) != "accepted")
        return {};
    int64_t epoch;
    const auto event = decode(fields[2]);
    if (!id(event) || !instant(decode(fields[4]), epoch))
        return {};
    if (access) {
        const auto value = decode(fields[5]);
        const auto reason = decode(fields[6]);
        *access = Access::kAlert;
        if (fields[5].empty() && fields[6].empty())
            *access = Access::kNone;
        else if (value == "granted" && (fields[6].empty() || fields[6] == "null"))
            *access = Access::kGranted;
        else if (value == "denied") {
            if (reason == "AUTO_UNLOCK_DISABLED")
                *access = Access::kGreeting;
            else if (reason == "PERMISSION_DENIED" || reason == "PERMISSION_EXPIRED" ||
                     reason == "USER_DISABLED")
                *access = Access::kDenied;
        }
    }
    return event;
}
} // namespace kit::mqtt
