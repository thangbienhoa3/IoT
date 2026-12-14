#pragma once
#include "mqtt_protocol.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <string_view>
#include <utility>

namespace kit::mqtt {
// Chỉ task chính sửa các bộ điều khiển này; callback đưa ACK vào queue.
struct Puback {
    uint32_t generation;
    int id;
    uint64_t at_ms;
};

inline bool event_subscriptions_granted(const char *data, int length) {
    return data && length == 2 && static_cast<unsigned char>(data[0]) == 1 &&
           static_cast<unsigned char>(data[1]) == 1;
}

class PresenceDelivery {
  public:
    static constexpr uint64_t ack_timeout_ms = 10000, heartbeat_ms = 15000;
    void begin(uint32_t generation, uint64_t now) {
        *this = {};
        generation_ = generation;
        deadline_ = now + ack_timeout_ms;
    }
    bool due(uint64_t now, bool changed = false) const {
        return id_ == 0 && (now >= next_ || (changed && !enqueue_failed_));
    }
    void sent(int id, uint64_t now) {
        if (id > 0) {
            id_ = id;
            deadline_ = now + ack_timeout_ms;
            next_ = now + heartbeat_ms;
        } else {
            next_ = now + 1000;
            // Khi đã online, lỗi enqueue heartbeat cũng có tối đa 10 giây.
            if (online_ && !enqueue_failed_)
                deadline_ = now + ack_timeout_ms;
            enqueue_failed_ = true;
        }
    }
    bool ack(const Puback &ack) {
        if (id_ <= 0 || ack.id != id_ || ack.generation != generation_ || ack.at_ms >= deadline_)
            return false;
        id_ = 0;
        online_ = true;
        enqueue_failed_ = false;
        return true;
    }
    bool timed_out(uint64_t now) const {
        return (!online_ || id_ > 0 || enqueue_failed_) && now >= deadline_;
    }
    bool online() const { return online_; }

  private:
    uint32_t generation_ = 0;
    int id_ = 0;
    uint64_t deadline_ = 0, next_ = 0;
    bool online_ = false, enqueue_failed_ = false;
};

class PendingResults {
  public:
    static constexpr size_t capacity = 8, max_result = 512;
    static constexpr unsigned max_attempts = 10;
    static constexpr uint64_t lifetime_ms = 60000, retry_ms = 250, ack_timeout_ms = 10000;
    struct Counters {
        unsigned enqueue_failed = 0, expired = 0, exhausted = 0, overflow = 0, discarded = 0,
                 delivered = 0, replays = 0;
    } counters;

    bool full() const { return size_ == capacity; }
    size_t size() const { return size_; }
    bool push(std::string_view payload, uint64_t now) {
        if (full() || payload.empty() || payload.size() > max_result) {
            ++counters.overflow;
            return false;
        }
        auto &entry = entries_[(head_ + size_) % capacity];
        entry = {};
        memcpy(entry.bytes.data(), payload.data(), payload.size());
        entry.length = payload.size();
        entry.expires = now + lifetime_ms;
        ++size_;
        return true;
    }
    void expire(uint64_t now) {
        // FIFO tạo theo đồng hồ đơn điệu, tuổi tăng cùng thứ tự hàng đợi.
        while (size_ && now >= front().expires) {
            ++counters.expired;
            pop();
        }
    }
    std::string_view due(uint64_t now) {
        expire(now);
        if (!size_)
            return {};
        auto &entry = front();
        if (now < entry.next)
            return {};
        if (entry.attempts >= max_attempts) {
            ++counters.exhausted;
            pop();
            return {};
        }
        return {entry.bytes.data(), entry.length};
    }
    void sent(int id, uint32_t generation, uint64_t now) {
        auto &entry = front();
        ++entry.attempts;
        entry.id = id > 0 ? id : 0;
        entry.generation = generation;
        entry.next = now + (id > 0 ? ack_timeout_ms : retry_ms);
        if (id <= 0)
            ++counters.enqueue_failed;
    }
    void ack(const Puback &ack) {
        if (size_ && front().id > 0 && front().id == ack.id &&
            front().generation == ack.generation && ack.at_ms < front().expires) {
            ++counters.delivered;
            pop();
        }
    }
    void disconnected() {
        if (size_ && front().id > 0)
            ++counters.replays;
        for (auto &entry : entries_) {
            entry.id = 0;
            entry.next = 0;
        }
    }
    void discard() {
        counters.discarded += size_;
        while (size_)
            pop();
    }

  private:
    struct Entry {
        std::array<char, max_result> bytes{};
        size_t length = 0;
        uint64_t expires = 0, next = 0;
        unsigned attempts = 0;
        int id = 0;
        uint32_t generation = 0;
    };
    std::array<Entry, capacity> entries_{};
    size_t head_ = 0, size_ = 0;
    Entry &front() { return entries_[head_]; }
    void pop() {
        front() = {};
        head_ = (head_ + 1) % capacity;
        --size_;
    }
};

class PendingEvents {
  public:
    static constexpr size_t capacity = 8, max_event = 512;
    static constexpr uint64_t retry_ms = 5000, lifetime_ms = 120000;
    static constexpr unsigned max_attempts = 10;
    struct Counters {
        unsigned created = 0, accepted = 0, enqueue_failed = 0, expired = 0, exhausted = 0,
                 overflow = 0, discarded = 0;
    } counters;
    size_t size() const { return size_; }
    bool push(std::string_view id, std::string_view payload, uint64_t now) {
        if (size_ == capacity || id.empty() || id.size() > 64 || payload.empty() ||
            payload.size() > max_event) {
            ++counters.overflow;
            return false;
        }
        auto &entry = entries_[(head_ + size_) % capacity];
        entry = {};
        memcpy(entry.id.data(), id.data(), id.size());
        entry.id_length = id.size();
        memcpy(entry.bytes.data(), payload.data(), payload.size());
        entry.length = payload.size();
        entry.expires = now + lifetime_ms;
        ++size_;
        ++counters.created;
        return true;
    }
    void expire(uint64_t now) {
        while (size_ && now >= front().expires) {
            ++counters.expired;
            pop();
        }
    }
    std::string_view due(uint64_t now) {
        expire(now);
        if (!size_ || now < front().next)
            return {};
        if (front().attempts >= max_attempts) {
            ++counters.exhausted;
            pop();
            return {};
        }
        return {front().bytes.data(), front().length};
    }
    void sent(int id, uint64_t now) {
        auto &entry = front();
        ++entry.attempts;
        entry.next = now + retry_ms;
        if (id <= 0)
            ++counters.enqueue_failed;
    }
    bool ack(std::string_view event, uint64_t now) {
        expire(now);
        if (!size_ || !front().attempts ||
            std::string_view(front().id.data(), front().id_length) != event)
            return false;
        ++counters.accepted;
        pop();
        return true;
    }
    void discard() {
        counters.discarded += size_;
        while (size_)
            pop();
    }
    // Không reset lịch retry khi reconnect: giãn tối thiểu 5 giây qua cả lỗi mạng.
  private:
    struct Entry {
        std::array<char, 64> id{};
        std::array<char, max_event> bytes{};
        size_t id_length = 0, length = 0;
        uint64_t expires = 0, next = 0;
        unsigned attempts = 0;
    };
    std::array<Entry, capacity> entries_{};
    size_t head_ = 0, size_ = 0;
    Entry &front() { return entries_[head_]; }
    void pop() {
        front() = {};
        head_ = (head_ + 1) % capacity;
        --size_;
    }
};

// Tách rõ lệnh trùng (QoS 1 gửi lại, im lặng) với lệnh mới bị từ chối (phải báo lỗi).
// Xử lý bằng switch không có default để -Wswitch bắt nhánh bị bỏ sót.
enum class ReserveOutcome : uint8_t { kInserted, kDuplicate, kRejected };

class FaceCommandDedupCache {
  public:
    struct Reservation {
        ReserveOutcome outcome = ReserveOutcome::kRejected;
        FaceCommandState state = FaceCommandState::kQueued;
        FaceError error = FaceError::kNone;
    };

    Reservation reserve(const FaceCommand &command, int64_t now) {
        Entry *free = nullptr;
        for (auto &entry : entries_) {
            if (terminal(entry.state) && now >= entry.retain_until)
                entry = {};
            if (entry.command.id.empty()) {
                if (!free)
                    free = &entry;
            } else if (entry.command.id == command.id && entry.command.device == command.device &&
                       entry.command.boot == command.boot) {
                if (!entry.command.same_content(command))
                    return {ReserveOutcome::kRejected, FaceCommandState::kFailed,
                            FaceError::kDuplicateConflict};
                return {ReserveOutcome::kDuplicate, entry.state, entry.error};
            }
        }
        const auto reject = [](FaceError error) -> Reservation {
            return {ReserveOutcome::kRejected, FaceCommandState::kFailed, error};
        };
        if (command.id.empty() || command.kind == FaceCommandKind::kNone)
            return reject(FaceError::kInvalidCommand);
        if (now >= command.expires)
            return reject(FaceError::kExpired);
        if (!free)
            return reject(FaceError::kFaceBusy);
        free->command = command;
        return {ReserveOutcome::kInserted};
    }

    bool update(const FaceCommand &command, FaceCommandState state, FaceError error, int64_t now) {
        for (auto &entry : entries_) {
            if (entry.command.id != command.id || !entry.command.same_content(command))
                continue;
            if (terminal(entry.state) || state == FaceCommandState::kQueued ||
                (state == FaceCommandState::kCapturing &&
                 (command.kind != FaceCommandKind::kEnroll || error != FaceError::kNone)) ||
                (state == FaceCommandState::kFailed && error == FaceError::kNone))
                return false;
            entry.state = state;
            entry.error = error;
            // Giữ thêm hai phút sau trạng thái cuối, kể cả khi hạn bắt đầu xử lý đã qua.
            entry.retain_until = now > INT64_MAX - 120 ? INT64_MAX : now + 120;
            return true;
        }
        return false;
    }

  private:
    static bool terminal(FaceCommandState state) {
        return state == FaceCommandState::kFailed || state == FaceCommandState::kFinished;
    }
    struct Entry {
        FaceCommand command{};
        FaceCommandState state = FaceCommandState::kQueued;
        FaceError error = FaceError::kNone;
        int64_t retain_until = 0;
    };
    std::array<Entry, 32> entries_{};
};

class DoorCommandDedupCache {
  public:
    struct Entry {
        DoorCommand command;
        door::Status status = door::Status::kFailed;
        door::Error error = door::Error::kBusy;
    };
    struct Reservation {
        ReserveOutcome outcome = ReserveOutcome::kRejected;
        Entry *entry = nullptr; // Khác null với kInserted và kDuplicate.
        door::Error error = door::Error::kNone;
    };

    Reservation reserve(const DoorCommand &command, int64_t now, const Entry *active = nullptr) {
        using door::Error;
        Entry *free = nullptr;
        for (auto &entry : entries_) {
            if (&entry != active && entry.status != door::Status::kTriggered &&
                now >= entry.command.expires + 2)
                entry = {};
            if (!entry.command.id[0]) {
                if (!free)
                    free = &entry;
            } else if (std::string_view(entry.command.id) == command.id) {
                if (entry.command.issued != command.issued ||
                    entry.command.expires != command.expires ||
                    entry.command.duration_ms != command.duration_ms ||
                    std::string_view(entry.command.face_event_id) != command.face_event_id ||
                    std::string_view(entry.command.device) != command.device)
                    return {ReserveOutcome::kRejected, nullptr, Error::kDuplicateConflict};
                return {ReserveOutcome::kDuplicate, &entry};
            }
        }
        if (now >= command.expires)
            return {ReserveOutcome::kRejected, nullptr, Error::kExpired};
        // Entry chưa hết hạn không bị dọn, nên trúng bloom ở đây là xung đột hoặc dương tính giả.
        if (seen(command.id))
            return {ReserveOutcome::kRejected, nullptr, Error::kDuplicateConflict};
        if (!free)
            return {ReserveOutcome::kRejected, nullptr, Error::kBusy};
        free->command = command;
        return {ReserveOutcome::kInserted, free};
    }

    void remember_trigger(Entry &entry) {
        for (const auto bit : bits(entry.command.id))
            triggered_[bit / 8] |= 1u << (bit % 8);
        entry.status = door::Status::kTriggered;
        entry.error = door::Error::kNone;
    }

  private:
    static auto bits(std::string_view id) -> std::array<unsigned, 4> {
        uint64_t hash = 14695981039346656037ULL;
        for (unsigned char c : id)
            hash = (hash ^ c) * 1099511628211ULL;
        hash ^= hash >> 33;
        hash *= 0xff51afd7ed558ccdULL;
        hash ^= hash >> 33;
        return {static_cast<unsigned>(hash & 8191), static_cast<unsigned>((hash >> 13) & 8191),
                static_cast<unsigned>((hash >> 26) & 8191),
                static_cast<unsigned>((hash >> 39) & 8191)};
    }

    bool seen(std::string_view id) const {
        for (const auto bit : bits(id))
            if (!(triggered_[bit / 8] & (1u << (bit % 8))))
                return false;
        return true;
    }

    std::array<Entry, 8> entries_{};
    // shortcut: bộ lọc theo boot có thể từ chối nhầm, tăng dung lượng nếu tần suất sử dụng yêu cầu.
    std::array<uint8_t, 1024> triggered_{};
};

class EventCooldown {
  public:
    bool ready(uint64_t now) const { return !used_ || now >= next_; }
    void accepted(uint64_t now) {
        used_ = true;
        next_ = now + 1000;
    }

  private:
    bool used_ = false;
    uint64_t next_ = 0;
};
} // namespace kit::mqtt
