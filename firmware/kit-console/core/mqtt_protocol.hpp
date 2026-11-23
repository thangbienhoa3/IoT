#pragma once
#include <array>
#include <cstdint>
#include <string>
#include <string_view>

namespace kit::mqtt {
constexpr size_t max_payload = 1024;

struct Message {
    uint32_t connection = 0;
    size_t length = 0;
    char bytes[max_payload];
};

class Assembler {
  public:
    const Message *feed(std::string_view expected_topic, const char *topic, int topic_length,
                        bool retained, const char *data, int length, int offset, int total,
                        uint32_t connection = 0);
    void reset();
    bool rejected() const { return rejected_; }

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
