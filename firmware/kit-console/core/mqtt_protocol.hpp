#pragma once
#include "ota_image.hpp"
#include <array>
#include <cstdint>
#include <string>
#include <string_view>

namespace kit::mqtt {
constexpr size_t max_payload = 1024;

struct Message {
    uint32_t connection = 0;
    uint64_t received_ms = 0; // Lúc nhận đủ bản tin, độc lập thời điểm main xử lý.
    size_t length = 0;
    char bytes[max_payload];
};

class Assembler {
  public:
    const Message *feed(std::string_view expected_topic, const char *topic, int topic_length,
                        bool retained, const char *data, int length, int offset, int total,
                        uint32_t connection = 0, uint64_t received_ms = 0);
    void reset();
    bool rejected() const { return rejected_; }
    bool pending() const { return expected_ != 0; }

  private:
    Message message_{};
    size_t expected_ = 0;
    bool rejected_ = false;
};

inline constexpr char config_key[] = "mqtt_v1";
struct Config {
    char hostname[254] = {};
    char device_id[65] = "kit-01";
    char username[129] = {};
    char password[257] = {};
};

bool parse_config(std::string_view input, Config &config);
bool valid_config(const Config &config);
bool decode_config(const void *data, size_t length, Config &config);
std::string public_config(const Config &config, bool clock_synced);
std::string presence(std::string_view device, std::string_view boot, bool online, bool synced,
                     int64_t now);

std::string device_test(std::string_view device, std::string_view boot, std::string_view event,
                        std::string_view source, uint32_t seq, bool synced, int64_t now);
// Trả event_id khi ACK ứng dụng hợp lệ; chuỗi rỗng nghĩa là bỏ bản tin.
std::string event_ack(std::string_view input, std::string_view device);

struct OtaCommand {
    std::string id, version, url;
    kit::ota::Digest sha256{};
    size_t size = 0;
    int64_t expires = 0;
};
struct OtaParse {
    bool handled = false;
    const char *error = nullptr;
    OtaCommand command;
};
OtaParse ota_command(std::string_view input, std::string_view device, std::string_view boot,
                     bool synced, int64_t now);
std::string ota_result(std::string_view device, std::string_view boot, std::string_view command,
                       const char *status, unsigned progress, const char *error, bool synced,
                       int64_t now);
std::string ota_presence(std::string_view device, std::string_view boot, bool synced, int64_t now,
                         const char *partition, const char *version, const char *state);

class Commands {
  public:
    // Called serially by the single LCD owner. An empty result means drop.
    std::string receive(std::string_view input, std::string_view device, std::string_view boot,
                        bool synced, int64_t (*now)(), bool (*display)(const char *));

  private:
    struct Entry {
        std::string device, id, text, result;
        int64_t issued = 0, expires = 0;
    };
    std::array<Entry, 32> cache_{};
};
} // namespace kit::mqtt
