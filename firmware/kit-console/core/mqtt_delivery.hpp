#pragma once
#include <array>
#include <cstdint>
#include <cstring>
#include <string_view>

namespace kit::mqtt {
// Chỉ task chính sửa các bộ điều khiển này; callback đưa ACK vào queue.
struct Puback {
    uint32_t generation;
    int id;
    uint64_t at_ms;
};

class PresenceDelivery {
  public:
    static constexpr uint64_t ack_timeout_ms = 10000, heartbeat_ms = 15000;
    void begin(uint32_t generation, uint64_t now) {
        *this = {};
        generation_ = generation;
        deadline_ = now + ack_timeout_ms;
    }
    bool due(uint64_t now) const { return id_ == 0 && now >= next_; }
    void sent(int id, uint64_t now) {
        if (id > 0) {
            id_ = id;
            deadline_ = now + ack_timeout_ms;
            next_ = now + heartbeat_ms;
        } else {
            next_ = now + 1000;
            // Khi đã online, lỗi enqueue heartbeat cũng có tối đa 10 giây.
            if (online_ && !enqueue_failed_) deadline_ = now + ack_timeout_ms;
            enqueue_failed_ = true;
        }
    }
    bool ack(const Puback &ack) {
        if (id_ <= 0 || ack.id != id_ || ack.generation != generation_ ||
            ack.at_ms >= deadline_)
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
        unsigned enqueue_failed = 0, expired = 0, exhausted = 0, overflow = 0,
                 discarded = 0, delivered = 0, replays = 0;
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
        if (!size_) return {};
        auto &entry = front();
        if (now < entry.next) return {};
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
        if (id <= 0) ++counters.enqueue_failed;
    }
    void ack(const Puback &ack) {
        if (size_ && front().id > 0 && front().id == ack.id &&
            front().generation == ack.generation && ack.at_ms < front().expires) {
            ++counters.delivered;
            pop();
        }
    }
    void disconnected() {
        if (size_ && front().id > 0) ++counters.replays;
        for (auto &entry : entries_) {
            entry.id = 0;
            entry.next = 0;
        }
    }
    void discard() {
        counters.discarded += size_;
        while (size_) pop();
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
} // namespace kit::mqtt
