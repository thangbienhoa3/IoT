#include "face_event_outbox.hpp"
#include "face_binary.hpp"

#include <cstring>
#include <limits>

namespace kit {
namespace {
using namespace face_binary;
using namespace mqtt;
using OutboxRecord = std::array<uint8_t, FaceEventOutbox::record_bytes>;
constexpr std::size_t kHeader = 48, kPayload = 160, kTagOffset = kHeader + kPayload;
constexpr std::size_t kBody = FaceEventOutbox::body_bytes, kMarker = FaceEventOutbox::marker_bytes;
static_assert(kTagOffset + FaceTag{}.size() == kBody && kBody % kFaceStoreAlignment == 0 &&
              kBody + kMarker == OutboxRecord{}.size() && kMarker == kFaceStoreAlignment);

constexpr StoreRegion kLogs[]{StoreRegion::kEventLogA, StoreRegion::kEventLogB};
constexpr std::size_t kSectorSlots = kFaceStoreSectorBytes / OutboxRecord{}.size();
// Số thứ tự cao tăng từng bản ghi. Phần thấp giữ ngày UTC và số lượt ghi offline.
constexpr uint64_t kSequenceStep = uint64_t{1} << 32;
constexpr uint32_t kQuotaBits = 10, kQuotaMask = (1u << kQuotaBits) - 1;
constexpr uint64_t kUtcDaySeconds = 86400;
constexpr uint64_t kRetryMs[]{5000, 10000, 20000, 30000, 60000};
constexpr uint16_t kTime = 1, kScore = 2, kMargin = 4, kTemplate = 8, kRemoved = 16, kUser = 32,
                   kError = 64, kBatchCount = 128;

struct Location {
    StoreRegion region;
    std::size_t offset;
};
Location location(std::size_t index) {
    return {kLogs[index / kSectorSlots], (index % kSectorSlots) * OutboxRecord{}.size()};
}

void store_id(uint8_t *out, std::string_view value) {
    out[0] = static_cast<uint8_t>(value.size());
    std::copy(value.begin(), value.end(), out + 1);
}

bool read_id(const uint8_t *in, std::size_t capacity, std::string &value) {
    if (in[0] > capacity || !all_bytes(in + 1 + in[0], capacity - in[0], 0))
        return false;
    value.assign(reinterpret_cast<const char *>(in + 1), in[0]);
    return true;
}

void store_metric(uint8_t *out, double value) {
    static_assert(sizeof(double) == sizeof(uint64_t) && std::numeric_limits<double>::is_iec559);
    uint64_t bits;
    std::memcpy(&bits, &value, sizeof(bits));
    put_le(out, bits);
}

double read_metric(const uint8_t *in) {
    const auto bits = get_le<uint64_t>(in);
    double value;
    std::memcpy(&value, &bits, sizeof(value));
    return value;
}

bool event_tag(const FaceMacProvider &mac, const OutboxRecord &record, FaceTag &tag) {
    FaceMacStream stream;
    return mac.start(stream, FaceMacDomain::kEvent) == FaceMacStatus::kOk &&
           stream.update(record.data(), kTagOffset) && stream.finish(tag);
}

bool ack_tag(const FaceMacProvider &mac, const OutboxRecord &record, FaceTag &tag) {
    // Miền con bằng độ dài khác tag event. Marker không suy ra được từ tag lưu trên flash.
    constexpr uint8_t ack = 1;
    FaceMacStream stream;
    return mac.start(stream, FaceMacDomain::kEvent) == FaceMacStatus::kOk &&
           stream.update(record.data(), kBody) && stream.update(&ack, 1) && stream.finish(tag);
}

bool encode(const FaceMacProvider &mac, const FaceEvent &event, uint64_t seq,
            OutboxRecord &record) {
    std::copy_n("KFEO", 4, record.data());
    record[4] = 1;
    record[5] = static_cast<uint8_t>(event.kind);
    uint16_t flags = event.timestamp ? kTime : 0;
    auto *p = record.data() + kHeader;
    if (event.kind == FaceEventKind::kDeviceTest) {
        p[0] = static_cast<uint8_t>(event.source);
    } else {
        const bool result = event.kind == FaceEventKind::kCommandResult;
        put_le(p, event.epoch);
        put_le(p + 8, event.generation);
        put_le(p + 16, event.template_id.value_or(0));
        if (event.template_id)
            flags |= kTemplate;
        if (!event.user_id.empty())
            flags |= kUser;
        if (result) {
            if (event.removed)
                flags |= kRemoved;
            if (event.error != FaceError::kNone)
                flags |= kError;
            // Bản ghi enrolled_count <= 1 giữ nguyên từng bit KFEO v1 cũ.
            if (event.enrolled_count > 1)
                flags |= kBatchCount;
            put_le(p + 20, event.enrolled_count > 1 ? uint32_t{event.enrolled_count}
                                                    : event.removed.value_or(0));
            put_le(p + 24, event.count);
            p[26] = static_cast<uint8_t>(event.command_type);
            p[27] = static_cast<uint8_t>(event.outcome);
            p[28] = static_cast<uint8_t>(event.error);
            p[29] = static_cast<uint8_t>(event.health);
            store_id(p + 30, event.command_id);
            store_id(p + 95, event.user_id);
        } else {
            if (event.score)
                flags |= kScore;
            if (event.margin)
                flags |= kMargin;
            store_metric(p + 20, event.score.value_or(0));
            store_metric(p + 28, event.margin.value_or(0));
            store_id(p + 36, event.user_id);
        }
    }
    put_le(record.data() + 6, flags);
    put_le(record.data() + 8, event.id.seq);
    put_le(record.data() + 12, seq);
    put_le(record.data() + 20, static_cast<uint64_t>(event.timestamp.value_or(0)));
    store_id(record.data() + 28, event.id.boot_id);
    FaceTag tag;
    if (!event_tag(mac, record, tag))
        return false;
    std::copy(tag.begin(), tag.end(), record.data() + kTagOffset);
    std::fill(record.begin() + kBody, record.end(), 0xff);
    return true;
}

bool decode(const OutboxRecord &record, FaceEvent &event) {
    const auto flags = get_le<uint16_t>(record.data() + 6);
    event.kind = static_cast<FaceEventKind>(record[5]);
    event.id.seq = get_le<uint32_t>(record.data() + 8);
    if (!read_id(record.data() + 28, 19, event.id.boot_id))
        return false;
    if (flags & kTime)
        event.timestamp = get_le<int64_t>(record.data() + 20);
    const auto *p = record.data() + kHeader;
    if (event.kind == FaceEventKind::kDeviceTest) {
        if (flags & ~kTime)
            return false;
        event.source = static_cast<DeviceTestSource>(p[0]);
    } else {
        event.epoch = get_le<uint64_t>(p);
        event.generation = get_le<uint64_t>(p + 8);
        if (flags & kTemplate)
            event.template_id = get_le<uint32_t>(p + 16);
        if (event.kind == FaceEventKind::kCommandResult) {
            if ((flags & ~(kTime | kTemplate | kRemoved | kUser | kError | kBatchCount)) ||
                ((flags & kRemoved) && (flags & kBatchCount)) ||
                !read_id(p + 30, 64, event.command_id) || !read_id(p + 95, 64, event.user_id))
                return false;
            if (flags & kRemoved)
                event.removed = get_le<uint32_t>(p + 20);
            if (flags & kBatchCount) {
                const auto enrolled = get_le<uint32_t>(p + 20);
                if (enrolled <= 1 || enrolled > UINT8_MAX)
                    return false;
                event.enrolled_count = static_cast<uint8_t>(enrolled);
            }
            event.count = get_le<uint16_t>(p + 24);
            event.command_type = static_cast<FaceCommandKind>(p[26]);
            event.outcome = static_cast<FaceOutcome>(p[27]);
            event.error = static_cast<FaceError>(p[28]);
            event.health = static_cast<StoreHealth>(p[29]);
            if (bool(flags & kError) != (event.error != FaceError::kNone))
                return false;
        } else {
            if ((flags & ~(kTime | kTemplate | kUser | kScore | kMargin)) ||
                !read_id(p + 36, 64, event.user_id))
                return false;
            if (flags & kScore)
                event.score = read_metric(p + 20);
            if (flags & kMargin)
                event.margin = read_metric(p + 28);
        }
        if (bool(flags & kUser) != !event.user_id.empty())
            return false;
    }
    return valid_face_event(event);
}

bool same_id(const FaceEventId &a, const FaceEventId &b) {
    return a.seq == b.seq && a.boot_id == b.boot_id;
}

uint64_t retry_at(uint64_t now, uint8_t &attempts) {
    const auto delay = kRetryMs[attempts];
    if (attempts + 1u < std::size(kRetryMs))
        ++attempts;
    return now > UINT64_MAX - delay ? UINT64_MAX : now + delay;
}
} // namespace

FaceOutboxStatus FaceEventOutbox::io_error() {
    ready_ = false;
    return FaceOutboxStatus::kIoError;
}

bool FaceEventOutbox::read(std::size_t index, Record &record) {
    const auto place = location(index);
    return storage_.read(place.region, place.offset, record.data(), record.size()) ==
           StorageIoStatus::kOk;
}

FaceOutboxStatus FaceEventOutbox::load(FaceOutboxClock clock) {
    ready_ = false;
    if (mac_.status() != FaceMacStatus::kOk)
        return FaceOutboxStatus::kKeyMissing;
    auto previous = std::move(positions_);
    positions_ = {};
    std::array<FaceTag, capacity> tags{};
    for (std::size_t i = 0; i < capacity; ++i) {
        Record bytes;
        if (!read(i, bytes))
            return io_error();
        if (all_bytes(bytes.data(), bytes.size(), 0xff))
            continue;
        auto &position = positions_[i];
        position.state = Slot::kDirty;
        if (!std::equal(bytes.begin(), bytes.begin() + 4, "KFEO") || bytes[4] != 1)
            continue;
        auto &tag = tags[i];
        if (!event_tag(mac_, bytes, tag))
            return io_error();
        if (!face_tags_equal(tag.data(), bytes.data() + kTagOffset, tag.size()))
            continue;
        FaceEvent event;
        const auto seq = get_le<uint64_t>(bytes.data() + 12);
        if (!seq || !decode(bytes, event))
            return FaceOutboxStatus::kInvalid;
        for (std::size_t j = 0; j < i; ++j) {
            if (positions_[j].record_seq == seq) {
                if (!face_tags_equal(tag.data(), tags[j].data(), tag.size()))
                    return FaceOutboxStatus::kConflict;
            } else if (positions_[j].record_seq && same_id(positions_[j].id, event.id)) {
                return FaceOutboxStatus::kConflict;
            }
        }
        position.id = std::move(event.id);
        position.record_seq = seq;
        position.timestamp = event.timestamp;
        position.result = event.kind == FaceEventKind::kCommandResult;
        position.first_seen_ms = clock.monotonic_ms;
        for (const auto &old : previous) {
            if (old.record_seq == seq && same_id(old.id, position.id)) {
                position.first_seen_ms = old.first_seen_ms;
                position.expired_seen = old.expired_seen;
                position.next_ms = old.next_ms;
                position.attempts = old.attempts;
                break;
            }
        }
        if (all_bytes(bytes.data() + kBody, kMarker, 0xff)) {
            position.state = Slot::kPending;
        } else {
            FaceTag marker;
            if (!ack_tag(mac_, bytes, marker))
                return io_error();
            position.state = face_tags_equal(marker.data(), bytes.data() + kBody, kMarker)
                                 ? Slot::kAcked
                                 : Slot::kTornAck;
        }
        last_seq_ = std::max(last_seq_, seq);
    }
    const auto saved = static_cast<uint32_t>(last_seq_);
    const auto day = saved >> kQuotaBits;
    if (day > usage_.offline_day) {
        usage_.offline_day = day;
        usage_.offline_writes = saved & kQuotaMask;
    } else if (day == usage_.offline_day) {
        usage_.offline_writes = std::max(usage_.offline_writes, saved & kQuotaMask);
    }
    ready_ = true;
    reset_budget(clock);
    record_expiry(clock);
    return FaceOutboxStatus::kOk;
}

bool FaceEventOutbox::expired(const Position &entry, FaceOutboxClock clock) const {
    if (entry.expired_seen)
        return true;
    if (clock.unix_s && entry.timestamp && *clock.unix_s >= *entry.timestamp &&
        static_cast<uint64_t>(*clock.unix_s) - static_cast<uint64_t>(*entry.timestamp) >=
            lifetime_ms / 1000)
        return true;
    return clock.monotonic_ms >= entry.first_seen_ms &&
           clock.monotonic_ms - entry.first_seen_ms >= lifetime_ms;
}

std::size_t FaceEventOutbox::representative(std::size_t index) const {
    const auto seq = positions_[index].record_seq;
    if (!seq)
        return capacity;
    const auto rank = [](Slot slot) {
        if (slot == Slot::kAcked)
            return 0;
        if (slot == Slot::kPending)
            return 1;
        return 2;
    };
    std::size_t best = index;
    for (std::size_t i = 0; i < capacity; ++i) {
        if (positions_[i].record_seq != seq)
            continue;
        if (rank(positions_[i].state) < rank(positions_[best].state) ||
            (positions_[i].state == positions_[best].state && i < best))
            best = i;
    }
    return best;
}

std::size_t FaceEventOutbox::pending(FaceOutboxClock clock) const {
    if (!ready_)
        return 0;
    std::size_t count = 0;
    for (std::size_t i = 0; i < capacity; ++i) {
        if (representative(i) == i && positions_[i].state != Slot::kAcked &&
            !expired(positions_[i], clock))
            ++count;
    }
    return count;
}

void FaceEventOutbox::record_expiry(FaceOutboxClock clock) {
    for (std::size_t i = 0; i < capacity; ++i) {
        const auto &p = positions_[i];
        if (representative(i) != i || p.state == Slot::kAcked || p.expired_seen ||
            !expired(p, clock))
            continue;
        if (usage_.dropped != UINT64_MAX)
            ++usage_.dropped;
        for (auto &replica : positions_)
            if (replica.record_seq == p.record_seq)
                replica.expired_seen = true;
    }
}

void FaceEventOutbox::reset_budget(FaceOutboxClock clock) {
    const auto day = clock.unix_s && *clock.unix_s >= 0
                         ? static_cast<uint64_t>(*clock.unix_s) / kUtcDaySeconds + 1
                         : 0;
    if (day > usage_.offline_day && day <= (UINT32_MAX >> kQuotaBits)) {
        if (usage_.offline_day != 0)
            usage_.offline_writes = 0;
        usage_.offline_day = static_cast<uint32_t>(day);
        usage_.offline_started_ms = clock.monotonic_ms;
    }
    if (clock.monotonic_ms < usage_.offline_started_ms) {
        usage_.offline_started_ms = clock.monotonic_ms;
    } else if (!day && clock.monotonic_ms - usage_.offline_started_ms >= lifetime_ms) {
        usage_.offline_writes = 0;
        usage_.offline_started_ms = clock.monotonic_ms;
    }
}

bool FaceEventOutbox::needs_reclaim() const {
    return ready_ && std::none_of(positions_.begin(), positions_.end(),
                                  [](const Position &p) { return p.state == Slot::kEmpty; });
}

bool FaceEventOutbox::fully_acked() const {
    if (!ready_)
        return false;
    for (std::size_t i = 0; i < capacity; ++i)
        if (representative(i) == i && positions_[i].state != Slot::kAcked)
            return false;
    return true;
}

FaceOutboxStatus FaceEventOutbox::reserve_result(FaceOutboxClock clock) const {
    if (!ready_)
        return mac_.status() == FaceMacStatus::kOk ? FaceOutboxStatus::kIoError
                                                   : FaceOutboxStatus::kKeyMissing;
    std::size_t results = 0;
    for (std::size_t i = 0; i < capacity; ++i) {
        const auto &p = positions_[i];
        if (p.result && representative(i) == i && p.state != Slot::kAcked && !expired(p, clock))
            ++results;
    }
    return results >= result_capacity || last_seq_ / kSequenceStep == UINT32_MAX || needs_reclaim()
               ? FaceOutboxStatus::kFull
               : FaceOutboxStatus::kOk;
}

FaceOutboxStatus FaceEventOutbox::enqueue(const FaceEvent &event, FaceOutboxClock clock,
                                          bool online) {
    if (!ready_)
        return mac_.status() == FaceMacStatus::kOk ? FaceOutboxStatus::kIoError
                                                   : FaceOutboxStatus::kKeyMissing;
    if (!valid_face_event(event) || last_seq_ / kSequenceStep == UINT32_MAX)
        return FaceOutboxStatus::kInvalid;
    record_expiry(clock);
    const bool result = event.kind == FaceEventKind::kCommandResult;
    std::size_t results = 0;
    for (std::size_t i = 0; i < capacity; ++i) {
        const auto &p = positions_[i];
        if (p.record_seq && same_id(p.id, event.id))
            return FaceOutboxStatus::kConflict;
        if (representative(i) == i && p.result && p.state != Slot::kAcked && !expired(p, clock))
            ++results;
    }
    const auto drop = [&](FaceOutboxStatus reason) {
        if (!result && usage_.dropped != UINT64_MAX)
            ++usage_.dropped;
        return reason;
    };
    if ((result && results >= result_capacity) ||
        (!result && pending(clock) - results >= capacity - result_capacity))
        return drop(FaceOutboxStatus::kFull);
    reset_budget(clock);
    if (!result && !online && usage_.offline_writes >= std::min(offline_limit_, kQuotaMask))
        return drop(FaceOutboxStatus::kRateLimited);
    const auto is_empty = [](const Position &p) { return p.state == Slot::kEmpty; };
    const auto reserve = results >= result_capacity ? 0 : result_capacity - results;
    const auto available = [&]() {
        const auto free =
            static_cast<std::size_t>(std::count_if(positions_.begin(), positions_.end(), is_empty));
        return free > (result ? 0 : reserve);
    };
    if (!available()) {
        const auto status = reclaim(clock);
        if (status != FaceOutboxStatus::kOk)
            return status;
        if (!available())
            return drop(FaceOutboxStatus::kFull);
    }

    const auto index = static_cast<std::size_t>(
        std::find_if(positions_.begin(), positions_.end(), is_empty) - positions_.begin());
    const auto place = location(index);
    Record bytes{}, check;
    const auto writes = usage_.offline_writes + (!result && !online ? 1u : 0u);
    const auto quota = (usage_.offline_day << kQuotaBits) | std::min(writes, kQuotaMask);
    const auto seq = (last_seq_ / kSequenceStep + 1) * kSequenceStep + quota;
    if (!encode(mac_, event, seq, bytes))
        return io_error();
    usage_.offline_writes = writes;
    if (storage_.write(place.region, place.offset, bytes.data(), kBody) != StorageIoStatus::kOk ||
        !read(index, check) || !face_tags_equal(bytes.data(), check.data(), bytes.size()))
        return io_error();
    last_seq_ = seq;
    positions_[index] = {Slot::kPending,     result,   false,          0, seq, clock.monotonic_ms,
                         clock.monotonic_ms, event.id, event.timestamp};
    return FaceOutboxStatus::kOk;
}

std::optional<FaceEvent> FaceEventOutbox::due(FaceOutboxClock clock) {
    if (!ready_)
        return std::nullopt;
    record_expiry(clock);
    std::size_t best = capacity;
    for (std::size_t i = 0; i < capacity; ++i) {
        const auto &p = positions_[i];
        if (representative(i) != i || p.state == Slot::kAcked || expired(p, clock) ||
            p.next_ms > clock.monotonic_ms)
            continue;
        if (best == capacity || (p.result && !positions_[best].result) ||
            (p.result == positions_[best].result && p.record_seq < positions_[best].record_seq))
            best = i;
    }
    if (best == capacity)
        return std::nullopt;
    Record bytes;
    FaceTag tag;
    FaceEvent event;
    if (!read(best, bytes) || !event_tag(mac_, bytes, tag) ||
        !face_tags_equal(tag.data(), bytes.data() + kTagOffset, tag.size()) ||
        !decode(bytes, event)) {
        io_error();
        return std::nullopt;
    }
    const auto seq = positions_[best].record_seq;
    auto attempts = positions_[best].attempts;
    const auto next_ms = retry_at(clock.monotonic_ms, attempts);
    for (auto &p : positions_) {
        if (p.record_seq == seq) {
            p.attempts = attempts;
            p.next_ms = next_ms;
        }
    }
    return event;
}

bool FaceEventOutbox::write_marker(std::size_t index) {
    const auto place = location(index);
    Record bytes;
    FaceTag tag;
    std::array<uint8_t, kMarker> check{};
    if (!read(index, bytes) || !event_tag(mac_, bytes, tag) ||
        !face_tags_equal(bytes.data() + kTagOffset, tag.data(), tag.size()) ||
        !all_bytes(bytes.data() + kBody, kMarker, 0xff) || !ack_tag(mac_, bytes, tag) ||
        all_bytes(tag.data(), kMarker, 0xff) ||
        storage_.write(place.region, place.offset + kBody, tag.data(), kMarker) !=
            StorageIoStatus::kOk ||
        storage_.read(place.region, place.offset + kBody, check.data(), check.size()) !=
            StorageIoStatus::kOk ||
        !face_tags_equal(check.data(), tag.data(), check.size()))
        return false;
    positions_[index].state = Slot::kAcked;
    return true;
}

bool FaceEventOutbox::copy(std::size_t from, std::size_t to) {
    const auto place = location(to);
    Record bytes, check;
    FaceTag tag;
    if (!read(from, bytes) || !event_tag(mac_, bytes, tag) ||
        !face_tags_equal(bytes.data() + kTagOffset, tag.data(), tag.size()) ||
        storage_.write(place.region, place.offset, bytes.data(), kBody) != StorageIoStatus::kOk ||
        !read(to, check) || !face_tags_equal(check.data(), bytes.data(), kBody) ||
        !all_bytes(check.data() + kBody, kMarker, 0xff))
        return false;
    positions_[to] = positions_[from];
    positions_[to].state = Slot::kPending;
    return positions_[from].state != Slot::kAcked || write_marker(to);
}

FaceOutboxStatus FaceEventOutbox::ack(std::string_view event_id, FaceOutboxClock clock) {
    if (!ready_)
        return FaceOutboxStatus::kIoError;
    record_expiry(clock);
    for (std::size_t i = 0; i < capacity; ++i) {
        auto &p = positions_[i];
        if (representative(i) != i || p.id.wire() != event_id || expired(p, clock))
            continue;
        if (p.state == Slot::kAcked)
            return FaceOutboxStatus::kOk;
        auto target = i;
        if (p.state == Slot::kTornAck) {
            const auto seq = p.record_seq;
            auto empty =
                std::find_if(positions_.begin(), positions_.end(),
                             [](const Position &slot) { return slot.state == Slot::kEmpty; });
            if (empty == positions_.end()) {
                const auto status = reclaim(clock);
                if (status != FaceOutboxStatus::kOk)
                    return status;
                for (std::size_t j = 0; j < capacity; ++j) {
                    if (positions_[j].record_seq == seq && positions_[j].state == Slot::kPending)
                        return write_marker(j) ? FaceOutboxStatus::kOk : io_error();
                }
                empty =
                    std::find_if(positions_.begin(), positions_.end(),
                                 [](const Position &slot) { return slot.state == Slot::kEmpty; });
                if (empty == positions_.end())
                    return FaceOutboxStatus::kFull;
            }
            target = static_cast<std::size_t>(empty - positions_.begin());
            if (!copy(i, target))
                return io_error();
        }
        return write_marker(target) ? FaceOutboxStatus::kOk : io_error();
    }
    return FaceOutboxStatus::kInvalid;
}

bool FaceEventOutbox::erase(std::size_t sector) {
    bool empty = false;
    if (storage_.erase(kLogs[sector]) != StorageIoStatus::kOk ||
        storage_.is_region_erased(kLogs[sector], empty) != StorageIoStatus::kOk || !empty)
        return false;
    std::fill_n(positions_.begin() + sector * sector_slots, sector_slots, Position{});
    return true;
}

FaceOutboxStatus FaceEventOutbox::reclaim(FaceOutboxClock clock) {
    if (!ready_)
        return FaceOutboxStatus::kIoError;
    record_expiry(clock);
    for (std::size_t sector = 0; sector < std::size(kLogs); ++sector) {
        const auto from = sector * sector_slots;
        const auto to = (1 - sector) * sector_slots;
        std::array<std::size_t, sector_slots> free{}, needed{}, markers{};
        std::size_t free_count = 0, need_count = 0, marker_count = 0, occupied = 0;
        bool can_erase = true;
        for (std::size_t i = 0; i < sector_slots; ++i)
            if (positions_[to + i].state == Slot::kEmpty)
                free[free_count++] = to + i;
        for (std::size_t i = from; i < from + sector_slots; ++i) {
            const auto &p = positions_[i];
            if (p.state == Slot::kEmpty)
                continue;
            ++occupied;
            if (!p.record_seq)
                continue;
            auto replica = capacity;
            for (std::size_t j = to; j < to + sector_slots; ++j) {
                if (positions_[j].record_seq == p.record_seq &&
                    (replica == capacity || positions_[j].state == Slot::kAcked ||
                     (positions_[j].state == Slot::kPending &&
                      positions_[replica].state == Slot::kTornAck)))
                    replica = j;
            }
            if (replica < capacity) {
                // Giữ ACK khi bản sao sống nằm ngoài sector sắp xóa.
                if (p.state == Slot::kAcked && positions_[replica].state != Slot::kAcked) {
                    if (positions_[replica].state == Slot::kTornAck)
                        can_erase = false;
                    else if (std::find(markers.begin(), markers.begin() + marker_count, replica) ==
                             markers.begin() + marker_count)
                        markers[marker_count++] = replica;
                }
                continue;
            }
            const bool preserve =
                p.record_seq == last_seq_ || (p.state != Slot::kAcked && !expired(p, clock));
            if (preserve && representative(i) == i)
                needed[need_count++] = i;
        }
        if (!can_erase || need_count > free_count || occupied <= need_count)
            continue;
        for (std::size_t j = 0; j < marker_count; ++j)
            if (!write_marker(markers[j]))
                return io_error();
        for (std::size_t j = 0; j < need_count; ++j)
            if (!copy(needed[j], free[j]))
                return io_error();
        return erase(sector) ? FaceOutboxStatus::kOk : io_error();
    }
    // Hai sector có mục sống và không còn chỗ sao chép: đợi thêm ACK/hết hạn.
    return FaceOutboxStatus::kOk;
}

bool FaceCatalogDelivery::replace(std::string_view device, const FaceEventId &event_id,
                                  std::optional<int64_t> timestamp, const FaceCatalog &page,
                                  uint64_t now, uint64_t lifetime) {
    *this = {};
    if (!lifetime)
        return false;
    body_ = face_catalog(device, event_id, timestamp, page);
    if (body_.empty())
        return false;
    id_ = event_id.wire();
    epoch_ = page.epoch;
    generation_ = page.generation;
    created_ms_ = last_ms_ = now;
    lifetime_ms_ = lifetime;
    return true;
}

std::string_view FaceCatalogDelivery::due(uint64_t now, uint64_t epoch, uint64_t generation) {
    invalidate_if_changed(epoch, generation);
    if (now < created_ms_ || now - created_ms_ >= lifetime_ms_)
        *this = {};
    if (body_.empty() || now < last_ms_)
        return {};
    last_ms_ = retry_at(now, attempts_);
    return body_;
}

void FaceCatalogDelivery::invalidate_if_changed(uint64_t epoch, uint64_t generation) {
    if (epoch != epoch_ || generation != generation_)
        *this = {};
}

bool FaceCatalogDelivery::ack(std::string_view event_id, uint64_t now) {
    if (now < created_ms_ || now - created_ms_ >= lifetime_ms_)
        *this = {};
    if (body_.empty() || id_ != event_id)
        return false;
    *this = {};
    return true;
}
} // namespace kit
