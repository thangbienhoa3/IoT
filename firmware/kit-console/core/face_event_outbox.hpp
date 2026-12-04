#pragma once

#include "mqtt_protocol.hpp"

namespace kit {

struct FaceOutboxClock {
    uint64_t monotonic_ms = 0;
    std::optional<int64_t> unix_s{};
};

struct FaceOutboxUsage {
    uint64_t dropped = 0;
    // Khôi phục số lượt đã ghi từ record mới nhất khi khởi động lại.
    uint64_t offline_started_ms = 0;
    uint32_t offline_writes = 0, offline_day = 0;
};

enum class FaceOutboxStatus {
    kOk,
    kInvalid,
    kKeyMissing,
    kIoError,
    kFull,
    kRateLimited,
    kConflict
};

class FaceEventOutbox {
  public:
    static constexpr std::size_t record_bytes = 256, body_bytes = 240, marker_bytes = 16;
    static constexpr std::size_t capacity = 32, result_capacity = 4;
    static constexpr uint64_t lifetime_ms = 24 * 60 * 60 * uint64_t{1000};

    FaceEventOutbox(FaceStorageBackend &storage, FaceMacProvider mac, FaceOutboxUsage &usage,
                    uint32_t offline_limit = 200)
        : storage_(storage), mac_(mac), usage_(usage), offline_limit_(offline_limit) {}

    FaceOutboxStatus load(FaceOutboxClock clock);
    bool ready() const { return ready_; }
    bool needs_reclaim() const;
    bool fully_acked() const;
    FaceOutboxStatus reserve_result(FaceOutboxClock clock) const;
    FaceOutboxStatus enqueue(const mqtt::FaceEvent &event, FaceOutboxClock clock, bool online);
    std::optional<mqtt::FaceEvent> due(FaceOutboxClock clock);
    FaceOutboxStatus ack(std::string_view event_id, FaceOutboxClock clock);
    FaceOutboxStatus reclaim(FaceOutboxClock clock);
    std::size_t pending(FaceOutboxClock clock) const;
    uint64_t dropped() const { return usage_.dropped; }

  private:
    using Record = std::array<uint8_t, record_bytes>;
    enum class Slot : uint8_t { kEmpty, kDirty, kPending, kTornAck, kAcked };
    struct Position {
        Slot state = Slot::kEmpty;
        bool result = false, expired_seen = false;
        uint8_t attempts = 0;
        uint64_t record_seq = 0, first_seen_ms = 0, next_ms = 0;
        mqtt::FaceEventId id{};
        std::optional<int64_t> timestamp{};
    };
    static constexpr std::size_t sector_slots = capacity / 2;
    static_assert(sector_slots * record_bytes == kFaceStoreSectorBytes);

    bool expired(const Position &entry, FaceOutboxClock clock) const;
    std::size_t representative(std::size_t index) const;
    bool read(std::size_t index, Record &record);
    bool copy(std::size_t from, std::size_t to);
    bool write_marker(std::size_t index);
    bool erase(std::size_t sector);
    void record_expiry(FaceOutboxClock clock);
    void reset_budget(FaceOutboxClock clock);
    FaceOutboxStatus io_error();

    FaceStorageBackend &storage_;
    FaceMacProvider mac_;
    FaceOutboxUsage &usage_;
    uint32_t offline_limit_;
    bool ready_ = false;
    uint64_t last_seq_ = 0;
    std::array<Position, capacity> positions_{};
};

class FaceCatalogDelivery {
  public:
    // Một lệnh mới thay trang cũ, kể cả khi trang mới không qua kiểm hợp đồng.
    bool replace(std::string_view device, const mqtt::FaceEventId &id,
                 std::optional<int64_t> timestamp, const mqtt::FaceCatalog &page, uint64_t now_ms,
                 uint64_t lifetime_ms);
    std::string_view due(uint64_t now_ms, uint64_t epoch, uint64_t generation);
    bool ack(std::string_view event_id, uint64_t now_ms);
    void invalidate_if_changed(uint64_t epoch, uint64_t generation);

  private:
    std::string id_, body_;
    uint64_t epoch_ = 0, generation_ = 0, created_ms_ = 0, lifetime_ms_ = 0;
    uint64_t last_ms_ = 0;
    uint8_t attempts_ = 0;
};
} // namespace kit
