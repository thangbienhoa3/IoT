#include "config.hpp"
#include "mqtt_delivery.hpp"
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
void presence_delivery_test() {
    PresenceDelivery presence;
    presence.begin(1, 100);
    assert(presence.due(100));
    presence.sent(10, 100);
    assert(!presence.online()); // MQTT_PRESENCE_PENDING dù enqueue thành công.
    assert(!presence.ack({1, 9, 101}));
    assert(!presence.ack({3, 10, 101}));
    assert(!presence.online());
    assert(presence.ack({1, 10, 102}));
    assert(presence.online() && !presence.timed_out(15100));
    assert(!presence.due(15099) && presence.due(15100));
    presence.sent(11, 15100);
    assert(presence.online()); // Heartbeat chậm nhẹ không làm tụt online.
    assert(!presence.ack({1, 10, 15101}));
    assert(!presence.timed_out(25099));
    assert(presence.timed_out(25100));
    assert(!presence.ack({1, 11, 25100}));
    presence.begin(3, 26000); // Disconnect/reconnect bỏ trạng thái phiên cũ.
    presence.sent(11, 26000); // Cùng msg_id nhưng generation mới.
    assert(!presence.ack({1, 11, 26001}) && !presence.online());
    assert(presence.ack({3, 11, 26002}) && presence.online());
    presence.begin(5, 0);
    presence.sent(-1, 0);
    assert(!presence.due(999) && presence.due(1000));
    presence.sent(-2, 1000);
    assert(presence.timed_out(10000));
    presence.begin(7, 0);
    presence.sent(20, 0);
    assert(presence.ack({7, 20, 1}));
    presence.sent(0, 15000);
    assert(presence.online() && !presence.timed_out(24999));
    presence.sent(-1, 16000);
    assert(presence.timed_out(25000)); // Lỗi enqueue lặp không dời deadline.
    std::cout << "MQTT06 presence chờ PUBACK, ACK cũ, generation, heartbeat và timeout\n";
}

void results_delivery_test() {
    PendingResults pending;
    Commands kit;
    clock_at();
    flush_ok = true;
    flushes = 0;
    const auto original = receive(kit, command());
    assert(flushes == 1);
    assert(pending.push(original, 0));
    assert(pending.due(0) == original);
    pending.sent(-2, 1, 0); // Outbox đầy sau khi LCD đã cập nhật.
    assert(pending.counters.enqueue_failed == 1 && pending.size() == 1);
    assert(pending.due(249).empty() && pending.due(250) == original);
    pending.sent(44, 1, 250);
    assert(pending.due(251).empty());
    pending.ack({3, 44, 252});
    pending.ack({1, 43, 252});
    assert(pending.size() == 1);
    pending.ack({1, 44, 253});
    assert(pending.size() == 0 && pending.counters.delivered == 1 && flushes == 1);

    assert(pending.push(original, 1000));
    pending.sent(-1, 1, 1000);
    pending.disconnected(); // Giữ cả kết quả chưa enqueue qua reconnect.
    assert(pending.due(1001) == original);
    pending.sent(45, 3, 1001);
    pending.disconnected(); // Giữ cả kết quả enqueue nhưng chưa PUBACK.
    assert(pending.counters.replays == 1 && pending.due(1002) == original);
    pending.ack({3, 45, 1002}); // ACK trước reconnect không còn hợp lệ.
    assert(pending.size() == 1);
    pending.sent(45, 5, 1002);
    pending.ack({3, 45, 1003});
    assert(pending.size() == 1);
    pending.ack({5, 45, 1003});
    assert(pending.size() == 0);

    assert(pending.push(original, 2000));
    for (unsigned i = 0; i < PendingResults::max_attempts; ++i) {
        const auto now = 2000 + i * PendingResults::retry_ms;
        assert(pending.due(now) == original);
        pending.sent(-1, 5, now);
    }
    assert(pending.due(2000 + PendingResults::max_attempts * PendingResults::retry_ms).empty());
    assert(pending.size() == 0 && pending.counters.exhausted == 1);
    for (size_t i = 0; i < PendingResults::capacity; ++i)
        assert(pending.push(original, 5000));
    assert(pending.full() && !pending.push(original, 5000));
    assert(pending.counters.overflow == 1);
    pending.disconnected();
    pending.expire(5000 + PendingResults::lifetime_ms);
    assert(!pending.full() && pending.size() == 0);
    assert(pending.counters.expired == PendingResults::capacity);
    assert(!pending.push(std::string(PendingResults::max_result + 1, 'x'), 70000));
    assert(pending.push(original, 70000));
    pending.sent(46, 7, 70000);
    assert(pending.due(79999).empty());
    assert(pending.due(80000) == original); // Không PUBACK: retry có giới hạn.
    pending.sent(47, 7, 80000);
    pending.discard();
    assert(pending.size() == 0 && pending.counters.discarded == 1);
    // Kết quả đầu sẵn sàng ngay ở thời điểm push, kết quả sau không vượt đầu FIFO.
    assert(pending.push("first", 90000));
    assert(pending.due(90000) == "first");
    pending.sent(50, 9, 90000);
    assert(pending.push("second", 90001));
    assert(pending.due(90001).empty());
    pending.ack({9, 50, 90002});
    assert(pending.due(90002) == "second");
    pending.sent(-1, 9, 90002);
    assert(pending.push("third", 90003));
    assert(pending.due(90003).empty());
    assert(pending.due(90252) == "second");
    pending.sent(51, 9, 90252);
    pending.ack({9, 51, 90253});
    assert(pending.due(90253) == "third");
    // Không cần gọi due() hay publish để cập nhật hết tuổi trong lúc chờ kết nối.
    pending.expire(150003);
    assert(pending.size() == 0);
    assert(pending.counters.expired == PendingResults::capacity + 1);
    // ACK đúng hạn được xử lý trước lượt quét TTL của tick đến muộn.
    const auto delivered_before = pending.counters.delivered;
    assert(pending.push("acked", 160000));
    pending.sent(52, 9, 160000);
    pending.ack({9, 52, 219999});
    pending.expire(220000);
    assert(pending.size() == 0 && pending.counters.delivered == delivered_before + 1);
    assert(pending.counters.expired == PendingResults::capacity + 1);
    std::cout << "MQTT07 results giữ payload gốc, retry, PUBACK, reconnect, tràn và giới hạn\n";
}

void events_test() {
    const auto body = device_test("kit-01", "boot-abc", "boot-abc-1", "portal", 1, true, base);
    assert(
        body ==
        R"({"v":1,"event_id":"boot-abc-1","device_id":"kit-01","boot_id":"boot-abc","type":"device.test","timestamp":"2026-11-20T07:00:00Z","payload":{"source":"portal","seq":1}})");
    assert(device_test("kit-01", "boot-abc", "boot-abc-2", "portal", 2, false, base)
               .find("\"timestamp\":null") != std::string::npos);
    assert(device_test("kit/+", "boot", "id", "portal", 1, true, base).empty());
    assert(device_test("kit-01", "boot", "id", "face", 1, true, base).empty());
    assert(device_test("kit-01", "boot", "id", "portal", 0, true, base).empty());
    assert(device_test("kit-01", "boot", "id", "portal", 1, true, 253402300800LL).empty());
    assert(device_test("kit-01", "boot", "id", "portal", 2147483648U, true, base).empty());
    assert(!device_test(std::string(64, 'a'), std::string(64, 'b'), std::string(64, 'c'),
                        "button_short", 2147483647, true, base)
                .empty());
    constexpr std::string_view ack =
        R"({"v":1,"device_id":"kit-01","event_id":"boot-abc-1","status":"accepted","timestamp":"2026-11-20T07:00:01Z"})";
    assert(event_ack(ack, "kit-01") == "boot-abc-1");
    assert(event_ack(ack, "kit-02").empty());
    for (const auto &bad :
         {replace(std::string(ack), "accepted", "failed"),
          replace(std::string(ack), "boot-abc-1", "bad/+"),
          replace(std::string(ack), "2026-11-20", "2026-02-30"),
          replace(std::string(ack), "\"v\":1", "\"v\":1,\"\\u0076\":1"),
          replace(std::string(ack), "\"v\":1", "\"v\":1,\"other\":null"),
          replace(std::string(ack), "\"timestamp\":\"2026-11-20T07:00:01Z\"", "\"timestamp\":null"),
          std::string(ack) + "x", std::string(ack) + std::string(1, '\0'), std::string(513, ' '),
          std::string("\xc0\x80")})
        assert(event_ack(bad, "kit-01").empty());
    const char granted[] = {1, 1}, denied[] = {1, static_cast<char>(0x80)}, downgraded[] = {1, 0};
    assert(event_subscriptions_granted(granted, 2));
    assert(!event_subscriptions_granted(granted, 1));
    assert(!event_subscriptions_granted(denied, 2));
    assert(!event_subscriptions_granted(downgraded, 2));
    assert(!event_subscriptions_granted(nullptr, 2));

    PendingEvents pending;
    assert(pending.push("boot-abc-1", body, 0));
    assert(pending.due(0) == body);
    assert(!pending.ack("boot-abc-1", 0)); // Chưa phát: không chấp nhận ACK đoán trước.
    pending.sent(22, 0); // PUBACK tầng MQTT không xóa hàng đợi ứng dụng.
    assert(pending.size() == 1);
    assert(pending.due(4999).empty());
    assert(pending.due(5000) == body); // Mất ACK: phát lại cùng JSON/ID/timestamp.
    pending.sent(-1, 5000);
    assert(pending.counters.enqueue_failed == 1);
    assert(!pending.ack("wrong-id", 5001));
    assert(pending.ack(event_ack(ack, "kit-01"), 5002));
    assert(!pending.ack("boot-abc-1", 5003)); // ACK trùng không cộng accepted lần nữa.
    assert(pending.counters.accepted == 1 && pending.size() == 0);
    assert(pending.push("next", body, 10000));
    for (unsigned i = 0; i < PendingEvents::max_attempts; ++i) {
        const auto at = 10000 + i * PendingEvents::retry_ms;
        assert(pending.due(at) == body);
        pending.sent(i % 2 ? -1 : 30, at);
    }
    assert(pending.due(60000).empty());
    assert(pending.counters.exhausted == 1 && pending.size() == 0);
    for (size_t i = 0; i < PendingEvents::capacity; ++i)
        assert(pending.push("queued", body, 70000));
    assert(!pending.push("full", body, 70001));
    assert(pending.counters.overflow == 1);
    pending.expire(190000);
    assert(pending.size() == 0 && pending.counters.expired == PendingEvents::capacity);
    assert(pending.push("route-change", body, 200000));
    pending.discard();
    assert(pending.size() == 0 && pending.counters.discarded == 1);
    EventCooldown cooldown;
    assert(cooldown.ready(0));
    cooldown.accepted(0);
    assert(!cooldown.ready(999) && cooldown.ready(1000));

    // ACK xen giữa hai mảnh command không reset bộ ghép command.
    Assembler commands, acks;
    constexpr char commands_topic[] = "door/v1/devices/kit-01/commands";
    constexpr char acks_topic[] = "door/v1/devices/kit-01/event-acks";
    assert(!commands.feed(commands_topic, commands_topic, sizeof(commands_topic) - 1, false, "ab",
                          2, 0, 4, 1));
    assert(commands.pending());
    assert(acks.feed(acks_topic, acks_topic, sizeof(acks_topic) - 1, false, ack.data(), ack.size(),
                     0, ack.size(), 1));
    assert(commands.pending() && !acks.pending());

    // ACK tới lúc 119,8s vẫn hợp lệ nếu main bị LCD giữ tới 120,5s.
    PendingEvents near_deadline;
    assert(near_deadline.push("boot-abc-1", body, 0));
    near_deadline.sent(40, 0);
    const auto received = acks.feed(acks_topic, acks_topic, sizeof(acks_topic) - 1, false,
                                    ack.data(), ack.size(), 0, ack.size(), 1, 119800);
    assert(received && received->received_ms == 119800);
    assert(near_deadline.ack(event_ack({received->bytes, received->length}, "kit-01"),
                             received->received_ms));
    near_deadline.expire(120500);
    assert(near_deadline.counters.accepted == 1 && near_deadline.counters.expired == 0);
    assert(near_deadline.push("boot-abc-1", body, 200000));
    near_deadline.sent(41, 200000);
    assert(!near_deadline.ack("boot-abc-1", 320000)); // Đúng hạn tuổi cuối là đã quá hạn.
    assert(near_deadline.counters.expired == 1);
    const auto complete = commands.feed(commands_topic, nullptr, 0, false, "cd", 2, 2, 4, 1);
    assert(complete && std::string_view(complete->bytes, complete->length) == "abcd");
    std::cout << "MQTT08 device.test/ACK chặt, hai SUBACK, retry ứng dụng, FIFO RAM, cooldown và "
                 "ghép mảnh riêng\n";
}

void ota_presence_test() {
    const auto mqtt_body = ota_presence("kit-01", "boot-abc", true, base, "ota_0", "0.3.0", "ready",
                                        nullptr, "mqtt", 1);
    assert(mqtt_body.find(R"("profile":"mqtt","security_floor":1)") != std::string::npos);
    const auto face_body = ota_presence("kit-01", "boot-abc", true, base, "ota_0", "0.3.0", "valid",
                                        nullptr, "face", 2);
    assert(face_body.find(R"("profile":"face","security_floor":2)") != std::string::npos);
    const auto secure_body = ota_presence("kit-01", "boot-abc", true, base, "ota_1", "0.3.0",
                                          "ready", nullptr, "secure", 255);
    assert(secure_body.find(R"("profile":"secure","security_floor":255)") != std::string::npos);
    const auto invalid_profile = ota_presence("kit-01", "boot-abc", true, base, "ota_0", "0.3.0",
                                              "ready", nullptr, "unknown", 1);
    assert(invalid_profile.find("profile") == std::string::npos);
    assert(invalid_profile.find("security_floor") == std::string::npos);
    const auto invalid_floor = ota_presence("kit-01", "boot-abc", true, base, "ota_0", "0.3.0",
                                            "ready", nullptr, "secure", 0);
    assert(invalid_floor.find("profile") == std::string::npos);
    assert(invalid_floor.find("security_floor") == std::string::npos);
    std::cout << "MQTT09 ota_presence gửi profile và security_floor hợp lệ, bỏ qua giá trị sai\n";
}
} // namespace

int main() {
    config_test();
    fragments_test();
    schema_test();
    deadlines_test();
    cache_test();
    presence_delivery_test();
    results_delivery_test();
    events_test();
    ota_presence_test();
}
