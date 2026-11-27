#include "mqtt_protocol.hpp"
#include "state.hpp"
#include <charconv>
#include <cstdio>
#include <cstring>
#include <ctime>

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
    if (length != 0) memcpy(message_.bytes + message_.length, data, length);
    message_.connection = connection;
    message_.length += length;
    if (message_.length != expected_) return nullptr;
    expected_ = 0;
    message_.received_ms = received_ms;
    return &message_;
}

namespace {
bool digit(char c) { return c >= '0' && c <= '9'; }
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
void append_utf8(std::string &out, unsigned cp) {
    if (cp < 0x80) {
        out += static_cast<char>(cp);
    } else {
        if (cp >= 0x10000) {
            out += static_cast<char>(0xf0 | (cp >> 18));
            out += static_cast<char>(0x80 | ((cp >> 12) & 63));
        } else if (cp >= 0x800) {
            out += static_cast<char>(0xe0 | (cp >> 12));
        }
        out += static_cast<char>((cp < 0x800 ? 0xc0 : 0x80) | ((cp >> 6) & 63));
        out += static_cast<char>(0x80 | (cp & 63));
    }
}

// Strict JSON tokenization keeps duplicate keys, embedded NUL and escaped Unicode
// visible to the schema checks. Unknown values are traversed without recursion.
class Json {
  public:
    explicit Json(std::string_view input) : input_(input) {}

    bool string(std::string *out = nullptr) {
        if (!take('"')) return false;
        while (pos_ < input_.size()) {
            unsigned char c = input_[pos_++];
            if (c == '"') return true;
            if (c < 32) return false;
            if (c != '\\') {
                if (out) *out += static_cast<char>(c);
                continue;
            }
            if (pos_ == input_.size()) return false;
            c = input_[pos_++];
            constexpr std::string_view escapes = "\"\\/bfnrt";
            auto index = escapes.find(c);
            if (index != escapes.npos) {
                if (out) *out += "\"\\/\b\f\n\r\t"[index];
                continue;
            }
            unsigned cp;
            if (c != 'u' || !hex4(cp)) return false;
            if (cp >= 0xd800 && cp <= 0xdbff && input_.substr(pos_, 2) == "\\u") {
                const size_t after_high = pos_;
                pos_ += 2;
                unsigned low;
                if (hex4(low) && low >= 0xdc00 && low <= 0xdfff)
                    cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
                else
                    pos_ = after_high;
            }
            if (out) append_utf8(*out, cp); // A lone surrogate fails Unicode validation.
        }
        return false;
    }

    template <class Field> bool object(Field field) {
        space();
        if (!take('{')) return false;
        space();
        if (!take('}')) {
            do {
                space();
                std::string key;
                if (!string(&key)) return false;
                space();
                if (!take(':')) return false;
                space();
                const size_t start = pos_;
                if (!value()) return false;
                field(key, input_.substr(start, pos_ - start));
                space();
            } while (take(','));
            if (!take('}')) return false;
        }
        space();
        return pos_ == input_.size();
    }

  private:
    std::string_view input_;
    size_t pos_ = 0;
    char peek() const { return pos_ < input_.size() ? input_[pos_] : '\0'; }
    bool take(char c) {
        if (peek() != c) return false;
        ++pos_;
        return true;
    }
    void space() {
        while (peek() == ' ' || peek() == '\r' || peek() == '\n' || peek() == '\t')
            ++pos_;
    }
    bool hex4(unsigned &cp) {
        cp = 0;
        if (input_.size() - pos_ < 4) return false;
        for (unsigned i = 0; i < 4; ++i) {
            const char c = input_[pos_++];
            if (digit(c))
                cp = cp * 16 + c - '0';
            else if (c >= 'a' && c <= 'f')
                cp = cp * 16 + c - 'a' + 10;
            else if (c >= 'A' && c <= 'F')
                cp = cp * 16 + c - 'A' + 10;
            else
                return false;
        }
        return true;
    }
    bool digits() {
        const auto start = pos_;
        while (digit(peek()))
            ++pos_;
        return start != pos_;
    }
    bool atom() {
        if (peek() == '"') return string();
        for (std::string_view literal : {"null", "true", "false"}) {
            if (input_.substr(pos_, literal.size()) == literal) {
                pos_ += literal.size();
                return true;
            }
        }
        take('-');
        if (!take('0') && !digits()) return false;
        if (take('.') && !digits()) return false;
        if (take('e') || take('E')) {
            if (!take('+')) take('-');
            return digits();
        }
        return true;
    }
    bool value() {
        std::array<char, max_payload / 2> ends;
        size_t depth = 0;
        for (;;) {
            const char c = peek();
            if (c == '[' || c == '{') {
                ++pos_;
                const char end = c == '[' ? ']' : '}';
                space();
                if (!take(end)) {
                    if (depth == ends.size()) return false;
                    ends[depth++] = end;
                    if (end == '}' && !key()) return false;
                    continue;
                }
            } else if (!atom()) {
                return false;
            }
            while (depth != 0) {
                space();
                const char end = ends[depth - 1];
                if (take(end)) {
                    --depth;
                    continue;
                }
                if (!take(',')) return false;
                space();
                if (end == '}' && !key()) return false;
                break;
            }
            if (depth == 0) return true;
        }
    }
    bool key() {
        if (!string()) return false;
        space();
        if (!take(':')) return false;
        space();
        return true;
    }
};

std::string decode(std::string_view value) {
    std::string result;
    Json(value).string(&result); // value was already checked for JSON syntax.
    return result;
}
bool hostname(std::string_view name) {
    while (!name.empty()) {
        const auto dot = name.find('.');
        const auto label = name.substr(0, dot);
        if (label.empty() || label.size() > 63 || label.front() == '-' || label.back() == '-' ||
            !std::all_of(label.begin(), label.end(),
                         [](char c) { return letter(c) || digit(c) || c == '-'; }))
            return false;
        if (dot == name.npos) return true;
        name.remove_prefix(dot + 1);
    }
    return false;
}
template <size_t N> std::string_view bounded(const char (&field)[N]) {
    return {field, static_cast<size_t>(std::find(field, field + N, '\0') - field)};
}
template <size_t N> bool copy_field(char (&field)[N], std::string_view value) {
    if (value.size() >= N || value.find('\0') != value.npos) return false;
    memcpy(field, value.data(), value.size());
    field[value.size()] = 0;
    return true;
}
std::string quote(std::string_view value) {
    std::string out = "\"";
    for (char c : value) {
        if (c == '"' || c == '\\') out += '\\';
        out += c; // Callers supply identifiers, dates, or validated config strings.
    }
    return out + '"';
}
bool instant(std::string_view value, int64_t &epoch) {
    constexpr std::string_view format = "0000-00-00T00:00:00Z";
    if (value.size() != format.size()) return false;
    for (size_t i = 0; i < format.size(); ++i)
        if (format[i] == '0' ? !digit(value[i]) : value[i] != format[i]) return false;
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
    struct tm utc{};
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
        if (key == "text") value = decode(raw);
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
    if (!data || length != sizeof(Config)) return false;
    Config candidate;
    memcpy(&candidate, data, length);
    if (!valid_config(candidate)) return false;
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
    if (!parsed || !valid || seen != 15 || !valid_config(candidate)) return false;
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
template <size_t N> bool exact_fields(std::string_view input, const std::array<std::string_view,N> &keys,
                                       std::array<std::string_view,N> &values, bool *ota = nullptr) {
    bool valid = true;
    const bool parsed = Json(input).object([&](std::string_view key, std::string_view value) {
        if (ota && key == "type" && decode(value) == "ota.update") *ota = true;
        const auto index = static_cast<size_t>(std::find(keys.begin(), keys.end(), key) - keys.begin());
        if (index == N || !values[index].empty()) valid = false;
        else values[index] = value;
    });
    return parsed && valid && std::none_of(values.begin(), values.end(), [](auto v) { return v.empty(); });
}
bool ota_url(std::string_view url) {
    constexpr std::string_view scheme = "https://", path = "/api/ota/downloads/";
    if (url.size() > 320 || url.substr(0, scheme.size()) != scheme) return false;
    url.remove_prefix(scheme.size());
    const auto slash = url.find('/');
    if (slash == url.npos) return false;
    auto authority = url.substr(0, slash);
    const auto colon = authority.find(':');
    if (!hostname(authority.substr(0, colon))) return false;
    if (colon != authority.npos) {
        auto port = authority.substr(colon + 1);
        unsigned number = 0;
        const auto parsed = std::from_chars(port.data(), port.data() + port.size(), number);
        if (parsed.ec != std::errc{} || parsed.ptr != port.data() + port.size() || !number || number > 65535) return false;
    }
    const auto tail = url.substr(slash);
    return tail.size() == path.size() + 64 && tail.substr(0,path.size()) == path &&
        std::all_of(tail.begin()+path.size(),tail.end(),[](char c){ return digit(c) || (c >= 'a' && c <= 'f'); });
}
bool ota_version(std::string_view version) {
    return !version.empty() && version.size() <= 31 && (letter(version.front()) || digit(version.front())) &&
        std::all_of(version.begin(), version.end(), [](char c) {
            return letter(c) || digit(c) || c == '.' || c == '-' || c == '_';
        });
}
int nibble(char c) {
    if (digit(c)) return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}
} // namespace

OtaParse ota_command(std::string_view input, std::string_view device, std::string_view boot,
                     bool synced, int64_t now) {
    OtaParse out;
    if (input.size() > max_payload) return out;
    constexpr std::array<std::string_view,8> keys = {
        "v","device_id","command_id","type","target_boot_id","issued_at","expires_at","payload"};
    std::array<std::string_view,8> fields{};
    const bool valid = exact_fields(input, keys, fields, &out.handled);
    if (!out.handled || !valid || decode(fields[1]) != device || !id(decode(fields[2]))) return out;
    out.command.id = decode(fields[2]);
    constexpr std::array<std::string_view,4> payload = {"version","url","sha256","size"};
    std::array<std::string_view,4> args{};
    int64_t issued = 0;
    if (fields[0] != "1" || decode(fields[4]) != boot || !instant(decode(fields[5]), issued) ||
        !instant(decode(fields[6]), out.command.expires) ||
        out.command.expires <= issued || out.command.expires - issued > 60 ||
        !exact_fields(fields[7], payload, args))
        out.error = "OTA_EXPIRED";
    else if (!synced) out.error = "OTA_CLOCK_UNSYNCED";
    else if (now >= out.command.expires || issued - 2 > now) out.error = "OTA_EXPIRED";
    if (out.error) return out;
    out.command.version = decode(args[0]);
    out.command.url = decode(args[1]);
    if (!ota_version(out.command.version)) out.error = "OTA_VERSION_INVALID";
    else if (!ota_url(out.command.url)) out.error = "OTA_URL_INVALID";
    if (out.error) return out;
    const auto size = args[3];
    const auto length = std::from_chars(size.data(), size.data() + size.size(), out.command.size);
    if (length.ec != std::errc{} || length.ptr != size.data()+size.size() ||
        out.command.size < kit::ota::ota_prefix_size || out.command.size > kit::ota::max_image_size) {
        out.error = "OTA_SIZE_INVALID";
        return out;
    }
    const auto digest = decode(args[2]);
    if (digest.size() != 64) out.error = "OTA_SHA256_MISMATCH";
    else for (size_t i=0; i<out.command.sha256.size(); ++i) {
        const int hi=nibble(digest[2*i]), lo=nibble(digest[2*i+1]);
        if (hi < 0 || lo < 0) {
            out.error = "OTA_SHA256_MISMATCH";
            break;
        }
        out.command.sha256[i] = static_cast<uint8_t>((hi<<4)|lo);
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
    if (!ota_version(version) || (std::string_view(partition) != "ota_0" &&
                                  std::string_view(partition) != "ota_1")) return body;
    body.pop_back();
    return body + ",\"running_partition\":" + quote(partition) + ",\"app_version\":" +
        quote(version) + ",\"ota_state\":" + quote(state) + "}";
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
    if (!duplicate_device && id(incoming_device) && incoming_device != device) return {};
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
    if (type != "display.set") return result("unsupported_type");
    std::string text;
    if (!payload_text(fields[7], text)) return result("invalid_command");
    if (target_boot != boot) return result("wrong_boot_id");
    if (!synced) return result("clock_unsynced");
    const auto current = now();
    if (issued - 2 > current) return result("invalid_command");

    Entry *free = nullptr;
    for (auto &entry : cache_) {
        if (!entry.result.empty() && current >= entry.expires) entry = {};
        if (entry.id.empty()) {
            if (!free) free = &entry;
        } else if (entry.device == device && entry.id == command_id) {
            if (entry.issued != issued || entry.expires != expires || entry.text != text)
                return result("duplicate_conflict");
            return entry.result;
        }
    }
    if (current >= expires) return result("expired");
    if (!free) return result("busy");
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
        (source != "button_short" && source != "portal" && source != "uart")) return {};
    const auto at = timestamp(synced, now);
    int64_t parsed;
    if (at != "null" && (at.size() != 22 || !instant(std::string_view(at).substr(1, 20), parsed))) return {};
    const auto body = "{\"v\":1,\"event_id\":" + quote(event) + ",\"device_id\":" + quote(device) +
        ",\"boot_id\":" + quote(boot) + ",\"type\":\"device.test\",\"timestamp\":" + at +
        ",\"payload\":{\"source\":" + quote(source) + ",\"seq\":" + std::to_string(seq) + "}}";
    return body.size() <= max_payload ? body : std::string{};
}

std::string event_ack(std::string_view input, std::string_view device) {
    if (input.empty() || input.size() > 512 || !valid_string(input, false, false)) return {};
    constexpr std::array<std::string_view, 5> keys = {"v", "device_id", "event_id", "status", "timestamp"};
    std::array<std::string_view, keys.size()> fields{};
    bool valid = true;
    if (!Json(input).object([&](std::string_view key, std::string_view raw) {
        const auto index = std::find(keys.begin(), keys.end(), key) - keys.begin();
        if (static_cast<size_t>(index) >= fields.size() || !fields[index].empty()) valid = false;
        else fields[index] = raw;
    }) || !valid || fields[0] != "1" || decode(fields[1]) != device ||
        !id(device) || decode(fields[3]) != "accepted") return {};
    int64_t epoch;
    const auto event = decode(fields[2]);
    if (!id(event) || !instant(decode(fields[4]), epoch)) return {};
    return event;
}
} // namespace kit::mqtt
