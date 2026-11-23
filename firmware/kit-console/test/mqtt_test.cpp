#include "config.hpp"
#include "mqtt_protocol.hpp"
#include <cassert>
#include <cstring>
#include <iostream>

namespace {
using namespace kit::mqtt;
constexpr int64_t base = 1795158000; // 2026-11-20T07:00:00Z
constexpr char topic[] = "door/v1/devices/kit-01/commands";
int64_t seconds;
int clock_reads, advance_after;
unsigned flushes;
bool flush_ok;
std::string shown;

int64_t now() { return seconds + (clock_reads++ >= advance_after); }
bool flush(const char *text) {
    ++flushes;
    shown = text;
    return flush_ok;
}
void clock_at(int64_t time = base, int step_at = 100000) {
    seconds = time;
    clock_reads = 0;
    advance_after = step_at;
}
std::string command(std::string_view id = "lcd-001", std::string_view text = "Xin chào Thắng",
                    std::string_view issued = "2026-11-20T07:00:00Z",
                    std::string_view expires = "2026-11-20T07:00:10Z") {
    return "{\"v\":1,\"device_id\":\"kit-01\",\"command_id\":\"" + std::string(id) +
           "\",\"type\":\"display.set\",\"target_boot_id\":\"boot-abc\",\"issued_at\":\"" +
           std::string(issued) + "\",\"expires_at\":\"" + std::string(expires) +
           "\",\"payload\":{\"text\":\"" + std::string(text) + "\"}}";
}
std::string replace(std::string source, std::string_view from, std::string_view to) {
    const auto pos = source.find(from);
    assert(pos != source.npos);
    return source.replace(pos, from.size(), to);
}
std::string receive(Commands &kit, std::string_view input, bool synced = true) {
    return kit.receive(input, "kit-01", "boot-abc", synced, now, flush);
}
void error(const std::string &result, std::string_view code) {
    assert(result.find("\"status\":\"failed\"") != result.npos);
    assert(result.find("\"error_code\":\"" + std::string(code) + "\"") != result.npos);
}
void flushed(const std::string &result) {
    assert(result.find("\"status\":\"flushed\"") != result.npos);
    assert(result.find("\"error_code\":null") != result.npos);
}

void config_test() {
    constexpr char sample[] =
        R"({"hostname":"broker.example.com","device_id":"kit-01","username":"user\"-test","password":"synthetic-secret"})";
    Config original;
    assert(!valid_config(original));
    assert(std::strcmp(original.device_id, "kit-01") == 0);
    assert(std::strcmp(config_key, "config") != 0);
    assert(std::strcmp(config_key, "token") != 0);
    assert(std::strcmp(config_key, "ap_password") != 0);
    assert(parse_config(sample, original));
    assert(kit::valid_config("ssid-test", "", "", false));
    assert(!kit::valid_config("ssid-test", "", ""));
    char blob[sizeof(Config)];
    memcpy(blob, &original, sizeof(blob));
    Config restored;
    assert(decode_config(blob, sizeof(blob), restored));
    assert(!decode_config(blob, sizeof(blob) - 1, restored));
    assert(!decode_config(nullptr, 0, restored));
    assert(std::strcmp(restored.password, "synthetic-secret") == 0);
    memset(blob, 'a', sizeof(blob));
    assert(!decode_config(blob, sizeof(blob), restored));
    assert(
        public_config(restored, false) ==
        R"({"hostname":"broker.example.com","device_id":"kit-01","username":"user\"-test","clock_synced":false})");
    assert(!parse_config(replace(sample, "broker.example.com", "mqtts://broker.example.com"),
                         restored));
    assert(
        !parse_config(replace(sample, "broker.example.com", "broker.example.com:8883"), restored));
    assert(!parse_config(replace(sample, "kit-01", "kit/+"), restored));
    assert(!parse_config(replace(sample, "synthetic-secret", "p\\u0000q"), restored));
    assert(!parse_config(replace(sample, "synthetic-secret", ""), restored));
    assert(!parse_config(std::string(sample) + " trailing", restored));
    assert(!parse_config(replace(sample, "\"password\":", "\"password\":\"x\",\"passwo\\u0072d\":"),
                         restored));
    assert(std::strcmp(restored.password, "synthetic-secret") == 0);
    std::cout << "MQTT01 cấu hình, blob NVS riêng và trạng thái chỉ đọc trường công khai\n";
}

void fragments_test() {
    Assembler a;
    constexpr int topic_length = sizeof(topic) - 1;
    const std::string payload(max_payload, 'x');
    assert(!a.feed(topic, topic, topic_length, false, payload.data(), 512, 0, payload.size(), 7));
    assert(!a.rejected());
    auto r = a.feed(topic, nullptr, 0, false, payload.data() + 512, 512, 512, payload.size(), 7);
    assert(r && r->connection == 7 && std::string_view(r->bytes, r->length) == payload);
    assert(!a.feed(topic, topic, topic_length, false, "a", 1, 0, 1025) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, "a", 1, 0, 2));
    assert(!a.feed(topic, nullptr, 0, false, "b", 1, 2, 2) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, "a", 1, 0, 2));
    assert(!a.feed(topic, nullptr, 0, false, "b", 1, 1, 3) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, "a", 1, 0, 2));
    a.reset();
    assert(!a.feed(topic, nullptr, 0, false, "b", 1, 1, 2) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, "a", 1, 0, 2));
    assert(!a.feed(topic, "wrong", 5, false, "x", 1, 0, 2) && a.rejected());
    assert(!a.feed(topic, nullptr, 0, false, "b", 1, 1, 2) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, true, "xx", 2, 0, 2) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, "xx", 2, 0, 1) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, "x", -1, 0, 1) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, "x", 1, -1, 1) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, nullptr, 0, 0, 2) && !a.rejected());
    r = a.feed(topic, nullptr, 0, false, "xy", 2, 0, 2);
    assert(r && std::string_view(r->bytes, r->length) == "xy");
    assert(!a.feed(topic, topic, topic_length, false, "a", 1, 0, 2, 7));
    assert(!a.feed(topic, nullptr, 0, false, "b", 1, 1, 2, 9) && a.rejected());
    assert(!a.feed(topic, topic, topic_length, false, "a", 1, 0, 2));
    r = a.feed(topic, topic, topic_length, false, "z", 1, 0, 1);
    assert(r && std::string_view(r->bytes, r->length) == "z");
    std::cout << "MQTT02 mảnh 1.024 byte, topic, retain, offset, kích thước và mất kết nối\n";
}

void schema_test() {
    Commands kit;
    clock_at();
    flushes = 0;
    flush_ok = true;
    const auto valid = command();
    assert(receive(kit, valid + " xyz").empty());
    assert(receive(kit, valid + std::string(1, '\0')).empty());
    assert(receive(kit, replace(valid, "\"v\":1", "\"v\":01")).empty());
    assert(receive(kit, replace(valid, "Thắng", "\\z")).empty());
    assert(receive(kit, replace(valid, "kit-01", "kit-02")).empty());
    assert(receive(kit, replace(valid, "lcd-001", "lcd/+")).empty());
    assert(receive(kit, command("id", "\xc0\x80")).empty());
    error(receive(kit, replace(valid, "\"v\":1", "\"v\":1.5")), "invalid_command");
    error(receive(kit, replace(valid, "\"v\":1", "\"v\":1.0")), "invalid_command");
    error(receive(kit, replace(valid, "\"v\":1", "\"v\":1e0")), "invalid_command");
    error(receive(kit, replace(valid, "\"v\":1", "\"v\":\"1\"")), "invalid_command");
    error(receive(kit, replace(valid, "\"v\":1,", "")), "invalid_command");
    error(receive(kit, replace(valid, "\"v\":1", "\"v\":1,\"extra\":[{\"x\":[true,8e-2]}]")),
          "invalid_command");
    error(receive(kit, replace(valid, "\"v\":1", "\"v\":1,\"\\u0076\":1")), "invalid_command");
    error(
        receive(kit, replace(valid, "\"payload\":{", "\"payload\":{\"t\\u0065xt\":\"duplicate\",")),
        "invalid_command");
    error(receive(kit, replace(valid, "\"payload\":{", "\"payload\":{\"extra\":null,")),
          "invalid_command");
    error(receive(kit, replace(valid, "\"device_id\":\"kit-01\"", "\"device_id\":null")),
          "invalid_command");
    constexpr auto display_payload = R"({"text":"Xin chào Thắng"})";
    const auto clear = replace(valid, "display.set", "display.clear");
    const auto unlock = replace(valid, "display.set", "door.unlock");
    error(receive(kit, replace(clear, display_payload, "{}")), "unsupported_type");
    error(receive(kit, replace(unlock, display_payload, R"({"duration_ms":3000})")),
          "unsupported_type");
    error(receive(kit, replace(clear, display_payload, "[]")), "invalid_command");
    error(receive(kit, replace(valid, display_payload, "{}")), "invalid_command");
    error(receive(kit, replace(valid, "boot-abc", "boot-other")), "wrong_boot_id");
    const auto unsynced = receive(kit, valid, false);
    error(unsynced, "clock_unsynced");
    assert(unsynced.find("\"timestamp\":null") != unsynced.npos);
    for (auto bad : {"", "   ", "\\u00A0\\u3000", "\\uFEFF", "x\\u0000", "x\\n", "x\\u007f",
                     "x\\u009f", "\\uD800", "\\uDC00", "\\uD800x"})
        error(receive(kit, command("bad", bad)), "invalid_command");
    std::string text;
    for (unsigned i = 0; i < 42; ++i)
        text += "ắ";
    text += "ab";
    assert(text.size() == 128);
    error(receive(kit, command("long", text + 'x')), "invalid_command");
    assert(flushes == 0);
    flushed(receive(kit, command("max", text)));
    assert(shown == text);
    flushed(receive(kit, command("unicode", "\\uD83D\\uDE00")));
    assert(shown == "😀");
    auto padded = command("padded");
    padded.resize(max_payload, ' ');
    assert(receive(kit, padded + ' ').empty());
    flushed(receive(kit, padded));
    std::cout << "MQTT03 JSON chặt, định danh, phiên, SNTP và UTF-8 sau giải mã\n";
}

void deadlines_test() {
    Commands kit;
    clock_at();
    flushes = 0;
    error(receive(kit, command("late", "x", "2026-11-20T06:59:59Z", "2026-11-20T07:00:00Z")),
          "expired");
    error(receive(kit, command("long", "x", "2026-11-20T07:00:00Z", "2026-11-20T07:00:31Z")),
          "invalid_command");
    error(receive(kit, command("zero", "x", "2026-11-20T07:00:00Z", "2026-11-20T07:00:00Z")),
          "invalid_command");
    error(receive(kit, command("future", "x", "2026-11-20T07:00:03Z")), "invalid_command");
    error(receive(kit, command("date", "x", "2026-02-30T23:59:59Z")), "invalid_command");
    assert(flushes == 0);
    flushed(receive(kit, command("skew", "x", "2026-11-20T07:00:02Z", "2026-11-20T07:00:32Z")));
    clock_at(base, 1);
    error(receive(kit, command("expires-before-flush", "x", "2026-11-20T07:00:00Z",
                               "2026-11-20T07:00:01Z")),
          "expired");
    assert(flushes == 1);
    std::cout << "MQTT04 TTL 30 giây, giờ phát +2 giây và hết hạn ngay trước LCD\n";
}

void cache_test() {
    Commands kit;
    clock_at();
    flushes = 0;
    const auto first = receive(kit, command("first", "Xin chào"));
    assert(
        first ==
        R"({"v":1,"device_id":"kit-01","command_id":"first","boot_id":"boot-abc","status":"flushed","error_code":null,"timestamp":"2026-11-20T07:00:00Z"})");
    clock_at(base + 1);
    assert(receive(kit, " \n " + command("first", "Xin ch\\u00e0o")) == first);
    error(receive(kit, command("first", "different")), "duplicate_conflict");
    error(receive(kit, command("first", "Xin chào", "2026-11-20T07:00:01Z")), "duplicate_conflict");
    assert(flushes == 1);

    flush_ok = false;
    const auto bad = receive(kit, command("bad"));
    error(bad, "display_error");
    flush_ok = true;
    assert(receive(kit, command("bad")) == bad);
    assert(flushes == 2);
    for (int i = 0; i < 30; ++i)
        flushed(receive(kit, command("id" + std::to_string(i))));
    assert(flushes == 32);
    error(receive(kit, command("full")), "busy");
    assert(receive(kit, command("first", "Xin chào")) == first);
    assert(flushes == 32);
    clock_at(base + 10);
    error(receive(kit, command("first", "Xin chào")), "expired");
    flushed(receive(kit, command("next", "x", "2026-11-20T07:00:10Z", "2026-11-20T07:00:11Z")));
    assert(flushes == 33);
    assert(
        presence("kit-01", "boot-abc", false, false, base) ==
        R"({"v":1,"device_id":"kit-01","boot_id":"boot-abc","status":"offline","timestamp":null})");
    assert(
        presence("kit-01", "boot-abc", true, false, base) ==
        R"({"v":1,"device_id":"kit-01","boot_id":"boot-abc","status":"online","timestamp":null})");
    assert(
        presence("kit-01", "boot-abc", true, true, base) ==
        R"({"v":1,"device_id":"kit-01","boot_id":"boot-abc","status":"online","timestamp":"2026-11-20T07:00:00Z"})");
    std::cout << "MQTT05 cache 32 ID, replay, conflict, busy, flushed, display_error và presence\n";
}
} // namespace

int main() {
    config_test();
    fragments_test();
    schema_test();
    deadlines_test();
    cache_test();
}
