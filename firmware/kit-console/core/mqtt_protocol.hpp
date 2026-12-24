#pragma once
#include "door_lock.hpp"
#include "face_runtime_state.hpp"
#include "face_store.hpp"
#include "ota_image.hpp"
#include <array>
#include <cstdint>
#include <optional>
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
std::string event_ack(std::string_view input, std::string_view device, Access *access = nullptr);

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
struct FacePresence {
    uint64_t epoch = 0, generation = 0, outbox_dropped = 0;
    uint16_t count = 0, capacity = kDefaultMaxTemplates, outbox_pending = 0;
    StoreHealth health = StoreHealth::kIoError;
    bool camera_ok = false;
    // 1: chỉ enroll single; 2: thêm enroll multi_5 (MQTT Face v1.2).
    uint8_t proto_v = 1;
    bool access_notice = false;
};

std::string ota_presence(std::string_view device, std::string_view boot, bool synced, int64_t now,
                         const char *partition, const char *version, const char *state);
std::string ota_presence(std::string_view device, std::string_view boot, bool synced, int64_t now,
                         const char *partition, const char *version, const char *state,
                         const FacePresence *face, const char *profile = nullptr,
                         uint8_t security_floor = 0);

struct DoorPresence {
    bool enabled, unlocked;
    char open_command_id[65] = {};
};
struct DoorCommand {
    char id[65] = {};
    int64_t issued = 0, expires = 0;
    bool lock = false;
    char face_event_id[65] = {};
    char device[65] = {};
};
struct DoorParse {
    bool handled = false;
    DoorCommand command;
    door::Error error = door::Error::kNone;
};

DoorParse door_command(std::string_view input, std::string_view device, std::string_view boot,
                       bool synced, int64_t now);
std::string_view door_error_name(door::Error error);
std::string door_result(std::string_view device, std::string_view boot, std::string_view command,
                        door::Status status, door::Error error, bool synced, int64_t now,
                        bool lock);
std::string door_presence(std::string body, DoorPresence door);

inline constexpr uint64_t json_max_integer = (uint64_t{1} << 53) - 1;

enum class FaceCommandKind : uint8_t { kNone, kEnroll, kDeleteTemplate, kDeleteUser, kWipe, kSync };
enum class FaceError : uint8_t {
    kNone,
    kInvalidCommand,
    kWrongBootId,
    kClockUnsynced,
    kExpired,
    kDuplicateConflict,
    kUnsupportedType,
    kOtaBusy,
    kOtaPendingVerify,
    kFaceBusy,
    kStateConflict,
    kStoreUnhealthy,
    kCameraError,
    kCaptureTimeout,
    kCommitUnknown,
    kCleanupFailed,
    kInvalidEmbedding,
    kNoSpace,
    kDatabaseFull,
    kUserLimit,
    kNotFound,
    kIoError,
    kVerifyFailed,
    kCounterExhausted,
    kOutboxFull,
    kCancelled
};

enum class FaceEnrollMode : uint8_t { kSingle = 0, kMulti5 = 1 };
inline constexpr std::size_t kFaceMultiEnrollCount = 5;

enum class FaceCommandState { kQueued, kCapturing, kFailed, kFinished };
struct FaceCommand {
    FaceCommandKind kind = FaceCommandKind::kNone;
    std::string id, device, boot, user_id, display_name, unknown_type;
    int64_t issued = 0, expires = 0;
    uint64_t expected_epoch = 0, expected_generation = 0, cursor = 0;
    uint32_t template_id = 0;
    unsigned capture_timeout_s = 30;
    FaceEnrollMode enroll_mode = FaceEnrollMode::kSingle;
    bool allow_recovery = false;

    bool same_content(const FaceCommand &other) const;
};

struct FaceParse {
    bool handled = false;
    // ID rỗng nghĩa là bỏ bản tin. Trường đã xác thực vẫn có mặt khi mã là expired.
    FaceCommand command{};
    FaceError error = FaceError::kNone;
};

FaceParse face_command(std::string_view input, std::string_view device, std::string_view boot,
                       bool synced, int64_t now);
std::string_view face_error_name(FaceError error);
std::string face_result(std::string_view device, std::string_view boot, const FaceCommand &command,
                        FaceCommandState state, FaceError error, bool synced, int64_t now);

enum class FaceEventKind : uint8_t {
    kDeviceTest = 1,
    kCommandResult,
    kRecognized,
    kUnknown,
    kAmbiguous
};
enum class FaceOutcome : uint8_t { kCompleted = 1, kFailed, kUncertain };
enum class DeviceTestSource : uint8_t { kButton = 1, kPortal, kUart };

struct FaceEventId {
    std::string boot_id;
    uint32_t seq = 0;
    std::string wire() const;
};

class FaceEventIds {
  public:
    explicit FaceEventIds(std::string_view boot);
    std::optional<FaceEventId> next();

  private:
    std::string boot_;
    uint32_t seq_ = 0;
};

struct FaceEvent {
    FaceEventKind kind = FaceEventKind::kDeviceTest;
    FaceEventId id{};
    std::optional<int64_t> timestamp{};
    uint64_t epoch = 0, generation = 0;
    std::optional<uint32_t> template_id{}, removed{};
    std::optional<double> score{}, margin{};
    std::string user_id{}, command_id{};
    uint16_t count = 0;
    // > 1 chỉ cho enroll multi_5 hoàn tất: template_id..template_id+4 theo thứ tự pose cố định.
    uint8_t enrolled_count = 0;
    FaceCommandKind command_type = FaceCommandKind::kNone;
    FaceOutcome outcome = FaceOutcome::kFailed;
    FaceError error = FaceError::kNone;
    StoreHealth health = StoreHealth::kIoError;
    DeviceTestSource source = DeviceTestSource::kPortal;
};

bool valid_face_event(const FaceEvent &event);
std::string face_event(std::string_view device, const FaceEvent &event);

struct FaceCatalogItem {
    uint32_t template_id = 0;
    std::string user_id;
};

struct FaceCatalog {
    std::string command_id;
    StoreHealth health = StoreHealth::kIoError;
    uint64_t epoch = 0, generation = 0, cursor = 0;
    uint32_t next_template_id = 1;
    std::optional<uint64_t> next_cursor;
    std::vector<FaceCatalogItem> items;
};

std::string face_catalog(std::string_view device, const FaceEventId &event_id,
                         std::optional<int64_t> time, const FaceCatalog &page);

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
