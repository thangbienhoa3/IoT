#include "face_store.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <utility>

namespace kit {
namespace {
constexpr uint16_t kFormatVersion = 1;
constexpr std::size_t kTagBytes = 32;
constexpr std::size_t kHeaderTagOffset = 176;
constexpr std::size_t kPayloadTagOffset = 144;
constexpr std::size_t kRecordVectorOffset = 80;
constexpr std::size_t kMaxSlotRecords =
    (kFaceStoreSlotBytes - kFaceStoreHeaderBytes - kFaceStoreFooterBytes) / kFaceStoreRecordBytes;
static_assert(sizeof(float) == sizeof(uint32_t) && std::numeric_limits<float>::is_iec559);

template <typename Integer> Integer get_le(const uint8_t *bytes) {
    Integer value = 0;
    for (std::size_t i = 0; i < sizeof(value); ++i) {
        value |= static_cast<Integer>(static_cast<uint64_t>(bytes[i]) << (8 * i));
    }
    return value;
}

template <typename Integer> void put_le(uint8_t *bytes, Integer value) {
    for (std::size_t i = 0; i < sizeof(value); ++i) {
        bytes[i] = static_cast<uint8_t>(value >> (8 * i));
    }
}

bool all_bytes(const uint8_t *bytes, std::size_t size, uint8_t value) {
    return std::all_of(bytes, bytes + size, [value](uint8_t byte) { return byte == value; });
}

void write_prefix(uint8_t *bytes, const char (&magic)[5]) {
    std::copy_n(magic, 4, bytes);
    put_le(bytes + 4, kFormatVersion);
}

bool valid_prefix(const uint8_t *bytes, const char (&magic)[5]) {
    return std::equal(bytes, bytes + 4, magic) && get_le<uint16_t>(bytes + 4) == kFormatVersion &&
           bytes[6] == 0;
}

bool valid_tag(const uint8_t *tag, uint32_t crc) {
    return get_le<uint32_t>(tag) == crc && all_bytes(tag + 4, kTagBytes - 4, 0);
}

bool printable(const uint8_t *bytes, std::size_t len, uint8_t minimum) {
    return std::all_of(bytes, bytes + len,
                       [minimum](uint8_t byte) { return byte >= minimum && byte <= 0x7e; });
}

bool valid_padded_text(const uint8_t *bytes, std::size_t len, uint8_t minimum) {
    return len >= 1 && len <= kMaxUserIdLength && printable(bytes, len, minimum) &&
           all_bytes(bytes + len, kMaxUserIdLength - len, 0);
}

bool schema_matches(const uint8_t *header, const EmbeddingSchema &schema,
                    const std::string &model_version) {
    const auto version_len = get_le<uint16_t>(header + 40);
    return get_le<uint16_t>(header + 32) == schema.embedding_dim &&
           get_le<uint16_t>(header + 34) == schema.preprocess_v &&
           get_le<uint16_t>(header + 36) == schema.norm_v &&
           get_le<uint16_t>(header + 38) == schema.metric_v &&
           version_len == model_version.size() &&
           std::equal(model_version.begin(), model_version.end(), header + 80) &&
           std::equal(schema.model_sha256.begin(), schema.model_sha256.end(), header + 48);
}

bool usable_schema(const EmbeddingSchema &schema) {
    return schema.embedding_dim == kEmbeddingDim && schema.preprocess_v != 0 &&
           schema.norm_v != 0 && schema.metric_v != 0 &&
           !all_bytes(schema.model_sha256.data(), schema.model_sha256.size(), 0);
}

StoreRegion data_region(DataSlot slot) {
    return slot == DataSlot::kA ? StoreRegion::kSlotA : StoreRegion::kSlotB;
}

bool erase_verified(FaceStorageBackend &storage, StoreRegion region) {
    bool erased = false;
    return storage.erase(region) == StorageIoStatus::kOk &&
           storage.is_region_erased(region, erased) == StorageIoStatus::kOk && erased;
}

StoreSaveStatus save_io(StorageIoStatus status) {
    return status == StorageIoStatus::kNoSpace ? StoreSaveStatus::kNoSpace
                                               : StoreSaveStatus::kIoError;
}

bool committed_candidate(const SlotDiagnostic &slot) {
    return slot.state == SlotState::kValid || slot.state == SlotState::kModelMismatch;
}

void encode_record(uint8_t *bytes, const FaceTemplate &record) {
    std::fill_n(bytes, kRecordVectorOffset, 0);
    put_le(bytes, record.template_id);
    put_le(bytes + 4, static_cast<uint16_t>(record.user_id.size()));
    std::copy(record.user_id.begin(), record.user_id.end(), bytes + 8);
    for (std::size_t i = 0; i < record.vec.size(); ++i) {
        uint32_t bits;
        std::memcpy(&bits, &record.vec[i], sizeof(bits));
        put_le(bytes + kRecordVectorOffset + sizeof(bits) * i, bits);
    }
}

bool decode_record(const uint8_t *bytes, uint32_t next_id, FaceTemplate &record) {
    record.template_id = get_le<uint32_t>(bytes);
    const auto user_len = get_le<uint16_t>(bytes + 4);
    if (record.template_id == 0 || record.template_id >= next_id ||
        get_le<uint16_t>(bytes + 6) != 0 || !valid_padded_text(bytes + 8, user_len, 0x21) ||
        !all_bytes(bytes + 72, 8, 0)) {
        return false;
    }
    record.user_id.assign(reinterpret_cast<const char *>(bytes + 8), user_len);
    double norm2 = 0;
    for (std::size_t i = 0; i < record.vec.size(); ++i) {
        const auto bits = get_le<uint32_t>(bytes + kRecordVectorOffset + sizeof(uint32_t) * i);
        std::memcpy(&record.vec[i], &bits, sizeof(bits));
        if (!std::isfinite(record.vec[i])) {
            return false;
        }
        norm2 += static_cast<double>(record.vec[i]) * record.vec[i];
    }
    return norm2 >= 0.99 * 0.99 && norm2 <= 1.01 * 1.01;
}

using Footer = std::array<uint8_t, kFaceStoreFooterBytes>;

Footer make_footer(const uint8_t *header, std::size_t payload_bytes) {
    Footer footer{};
    write_prefix(footer.data(), "KFCM");
    footer[7] = 1;
    // Epoch và generation dùng cùng thứ tự và kích thước ở header và footer.
    std::copy_n(header + 8, 16, footer.data() + 8);
    put_le(footer.data() + 24, static_cast<uint32_t>(payload_bytes));
    put_le(footer.data() + 32, face_store_crc32(header + kHeaderTagOffset, kTagBytes,
                                                face_store_crc32(footer.data(), 32)));
    return footer;
}

} // namespace

uint32_t face_store_crc32(const uint8_t *data, std::size_t size, uint32_t previous) {
    uint32_t crc = ~previous;
    for (std::size_t i = 0; i < size; ++i) {
        crc ^= data[i];
        for (unsigned bit = 0; bit < 8; ++bit) {
            crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1u)));
        }
    }
    return ~crc;
}

FaceStore::FaceStore(FaceStorageBackend &backend, FaceConfig config, EmbeddingSchema schema)
    : backend_(backend), config_(std::move(config)), schema_(schema), service_(config_) {}

StoreHealth FaceStore::read_meta() {
    using MetaBytes = std::array<uint8_t, kFaceStoreMetaBytes>;
    struct Entry {
        MetaBytes bytes{};
        Meta meta{};
        bool empty = false;
        bool valid = false;
    };
    constexpr std::array<StoreRegion, 2> regions{StoreRegion::kMetaA, StoreRegion::kMetaB};
    std::array<Entry, 2> entries{};
    meta_known_ = false;
    meta_ = {};
    meta_region_ = StoreRegion::kMetaB;
    for (std::size_t i = 0; i < entries.size(); ++i) {
        auto &entry = entries[i];
        const auto *bytes = entry.bytes.data();
        if (backend_.read(regions[i], 0, entry.bytes.data(), entry.bytes.size()) !=
            StorageIoStatus::kOk) {
            return StoreHealth::kIoError;
        }
        if (all_bytes(bytes, entry.bytes.size(), 0xff)) {
            if (backend_.is_region_erased(regions[i], entry.empty) != StorageIoStatus::kOk) {
                return StoreHealth::kIoError;
            }
            continue;
        }
        entry.meta = {get_le<uint64_t>(bytes + 8), get_le<uint64_t>(bytes + 16),
                      get_le<uint64_t>(bytes + 24), bytes[7] == 1};
        entry.valid = valid_prefix(bytes, "KFDM") && bytes[7] <= 1 && entry.meta.seq != 0 &&
                      entry.meta.epoch != 0 && valid_tag(bytes + 32, face_store_crc32(bytes, 32));
    }
    const auto &a = entries[0];
    const auto &b = entries[1];
    if (a.empty && b.empty) {
        meta_known_ = true;
        return StoreHealth::kHealthy;
    }
    if ((!a.valid && !b.valid) ||
        (a.valid && b.valid && a.meta.seq == b.meta.seq && a.bytes != b.bytes)) {
        return StoreHealth::kCorrupt;
    }
    const std::size_t newest = b.valid && (!a.valid || b.meta.seq > a.meta.seq) ? 1 : 0;
    const auto &selected = entries[newest];
    const auto &older = entries[1 - newest];
    if (older.valid && (older.meta.epoch > selected.meta.epoch ||
                        (older.meta.epoch == selected.meta.epoch &&
                         older.meta.generation > selected.meta.generation))) {
        return StoreHealth::kCorrupt;
    }
    meta_ = selected.meta;
    meta_region_ = regions[newest];
    meta_known_ = true;
    if (meta_.wipe_pending) {
        return StoreHealth::kWipePending;
    }
    // Bản Meta còn lại có thể từng giữ mốc mới hơn. Chỉ footer kế tiếp được phép phục hồi.
    if (!older.valid && (!older.empty || meta_.seq > 1)) {
        return StoreHealth::kRecoveredUntrusted;
    }
    return StoreHealth::kHealthy;
}

bool FaceStore::write_meta(const Meta &meta) {
    std::array<uint8_t, kFaceStoreMetaBytes> bytes{};
    write_prefix(bytes.data(), "KFDM");
    bytes[7] = meta.wipe_pending ? 1 : 0;
    put_le(bytes.data() + 8, meta.seq);
    put_le(bytes.data() + 16, meta.epoch);
    put_le(bytes.data() + 24, meta.generation);
    put_le(bytes.data() + 32, face_store_crc32(bytes.data(), 32));
    const auto target =
        meta_region_ == StoreRegion::kMetaA ? StoreRegion::kMetaB : StoreRegion::kMetaA;
    std::array<uint8_t, kFaceStoreMetaBytes> check{};
    if (backend_.erase(target) != StorageIoStatus::kOk ||
        backend_.write(target, 0, bytes.data(), bytes.size()) != StorageIoStatus::kOk ||
        backend_.read(target, 0, check.data(), check.size()) != StorageIoStatus::kOk ||
        check != bytes) {
        return false;
    }
    meta_ = meta;
    meta_region_ = target;
    return true;
}

SlotDiagnostic FaceStore::scan_slot(DataSlot slot, std::vector<FaceTemplate> *records,
                                    uint32_t *next_id) {
    const auto region = data_region(slot);
    std::array<uint8_t, kFaceStoreHeaderBytes> header{};
    if (backend_.read(region, 0, header.data(), header.size()) != StorageIoStatus::kOk) {
        return {SlotState::kIoError};
    }
    if (all_bytes(header.data(), header.size(), 0xff)) {
        bool erased = false;
        if (backend_.is_region_erased(region, erased) != StorageIoStatus::kOk) {
            return {SlotState::kIoError};
        }
        return {erased ? SlotState::kEmpty : SlotState::kCorrupt};
    }

    const auto *bytes = header.data();
    if (!valid_prefix(bytes, "KFDB") || bytes[7] != 0 ||
        !valid_tag(bytes + kHeaderTagOffset, face_store_crc32(bytes, kHeaderTagOffset))) {
        return {SlotState::kCorrupt};
    }
    const auto epoch = get_le<uint64_t>(bytes + 8);
    const auto gen = get_le<uint64_t>(bytes + 16);
    const auto following_id = get_le<uint32_t>(bytes + 24);
    const auto count = get_le<uint32_t>(bytes + 28);
    const std::size_t payload_size = get_le<uint32_t>(bytes + 44);
    const auto payload_crc = get_le<uint32_t>(bytes + kPayloadTagOffset);
    SlotDiagnostic result{
        SlotState::kCorrupt, epoch, gen, count, get_le<uint32_t>(bytes + kHeaderTagOffset),
        payload_crc};
    if (epoch == 0 || gen == 0 || payload_size % kFaceStoreAlignment != 0 ||
        payload_size > kFaceStoreSlotBytes - header.size() - kFaceStoreFooterBytes) {
        return result;
    }

    Footer footer{};
    if (backend_.read(region, header.size() + payload_size, footer.data(), footer.size()) !=
        StorageIoStatus::kOk) {
        result.state = SlotState::kIoError;
        return result;
    }
    result.committed = footer == make_footer(bytes, payload_size);
    if (following_id == 0 || count > config_.max_templates || count > kMaxSlotRecords ||
        payload_size != count * kFaceStoreRecordBytes || get_le<uint16_t>(bytes + 42) != 0 ||
        !valid_padded_text(bytes + 80, get_le<uint16_t>(bytes + 40), 0x20) ||
        !valid_tag(bytes + kPayloadTagOffset, payload_crc)) {
        return result;
    }

    if (all_bytes(footer.data(), footer.size(), 0xff)) {
        result.state = SlotState::kUncommitted;
        return result;
    }
    if (!result.committed) {
        return result;
    }

    std::vector<std::pair<uint32_t, std::string>> identities;
    identities.reserve(count);
    if (records) {
        records->reserve(count);
    }
    std::array<uint8_t, kFaceStoreRecordBytes> encoded{};
    FaceTemplate record{};
    std::size_t filled = 0;
    uint32_t crc = 0;
    for (std::size_t offset = 0; offset < payload_size;) {
        const auto chunk_size = std::min(scratch_.size(), payload_size - offset);
        if (backend_.read(region, header.size() + offset, scratch_.data(), chunk_size) !=
            StorageIoStatus::kOk) {
            result.state = SlotState::kIoError;
            return result;
        }
        crc = face_store_crc32(scratch_.data(), chunk_size, crc);
        for (std::size_t pos = 0; pos < chunk_size;) {
            const auto size = std::min(encoded.size() - filled, chunk_size - pos);
            std::copy_n(scratch_.data() + pos, size, encoded.data() + filled);
            filled += size;
            pos += size;
            if (filled != encoded.size()) {
                continue;
            }
            filled = 0;
            if (!decode_record(encoded.data(), following_id, record)) {
                return result;
            }
            std::size_t user_count = 0;
            for (const auto &identity : identities) {
                if (identity.first == record.template_id) {
                    return result;
                }
                user_count += identity.second == record.user_id ? 1 : 0;
            }
            if (user_count >= config_.max_templates_per_user) {
                return result;
            }
            identities.emplace_back(record.template_id, record.user_id);
            if (records) {
                records->push_back(record);
            }
        }
        offset += chunk_size;
    }
    if (crc != payload_crc) {
        return result;
    }
    if (next_id) {
        *next_id = following_id;
    }
    result.state = schema_matches(bytes, schema_, config_.model_version)
                       ? SlotState::kValid
                       : SlotState::kModelMismatch;
    return result;
}

StoreHealth FaceStore::load() {
    active_ = DataSlot::kNone;
    service_ = FaceService(config_);
    const auto metadata_health = read_meta();
    health_ = metadata_health;
    if (metadata_health != StoreHealth::kHealthy &&
        metadata_health != StoreHealth::kRecoveredUntrusted) {
        return health_;
    }
    if (!service_.config_valid() || !usable_schema(schema_)) {
        return health_ = StoreHealth::kCorrupt;
    }
    const auto slots = inspect_slots();
    if (slots[0].state == SlotState::kIoError || slots[1].state == SlotState::kIoError) {
        return health_ = StoreHealth::kIoError;
    }
    if (slots[0].state == SlotState::kEmpty && slots[1].state == SlotState::kEmpty) {
        if (meta_.generation != 0) {
            return health_ = StoreHealth::kCorrupt;
        }
        return health_;
    }
    if (meta_.seq == 0) {
        return health_ = StoreHealth::kCorrupt;
    }
    const auto &a = slots[0];
    const auto &b = slots[1];
    if (committed_candidate(a) && committed_candidate(b) && a.store_epoch == b.store_epoch &&
        a.generation == b.generation &&
        (a.header_crc != b.header_crc || a.payload_crc != b.payload_crc)) {
        return health_ = StoreHealth::kCorrupt;
    }
    if (!committed_candidate(a) && !committed_candidate(b)) {
        return health_ = StoreHealth::kCorrupt;
    }
    const bool use_b =
        committed_candidate(b) && (!committed_candidate(a) || b.store_epoch > a.store_epoch ||
                                   (b.store_epoch == a.store_epoch && b.generation > a.generation));
    const auto &selected = slots[use_b ? 1 : 0];
    const auto &other = slots[use_b ? 0 : 1];
    if (selected.store_epoch != meta_.epoch) {
        return health_ = StoreHealth::kCorrupt;
    }

    if (selected.generation < meta_.generation) {
        return health_ = StoreHealth::kRecoveredUntrusted;
    }
    if (other.state == SlotState::kCorrupt && other.committed &&
        (other.store_epoch > selected.store_epoch ||
         (other.store_epoch == selected.store_epoch && other.generation >= selected.generation))) {
        return health_ = StoreHealth::kCorrupt;
    }
    const bool advances = selected.generation > meta_.generation;
    if (advances && selected.generation - meta_.generation != 1) {
        return health_ = StoreHealth::kCorrupt;
    }
    if (selected.state == SlotState::kModelMismatch) {
        return health_ = StoreHealth::kModelMismatch;
    }
    if (metadata_health == StoreHealth::kRecoveredUntrusted && !advances) {
        return health_;
    }

    const auto candidate = use_b ? DataSlot::kB : DataSlot::kA;
    std::vector<FaceTemplate> records;
    uint32_t next_id = 1;
    const auto validated = scan_slot(candidate, &records, &next_id);
    if (validated.state == SlotState::kIoError) {
        return health_ = StoreHealth::kIoError;
    }
    if (validated.state != SlotState::kValid || validated.header_crc != selected.header_crc ||
        validated.payload_crc != selected.payload_crc ||
        service_.restore(config_.model_version, next_id, records) != RestoreStatus::kOk) {
        return health_ = StoreHealth::kCorrupt;
    }
    if (advances && (meta_.seq == UINT64_MAX ||
                     !write_meta({meta_.seq + 1, meta_.epoch, selected.generation, false}))) {
        return health_ = StoreHealth::kCommitUnknown;
    }
    const bool previous_delete = committed_candidate(other) && other.store_epoch == meta_.epoch &&
                                 other.generation == selected.generation - 1 &&
                                 other.template_count > selected.template_count;
    // Sau khi xác lập bản đang dùng, dọn slot có thể còn dữ liệu do lần xóa cũ bị ngắt.
    const bool dirty_inactive =
        other.state == SlotState::kCorrupt ||
        (other.state == SlotState::kUncommitted && other.store_epoch == meta_.epoch &&
         other.generation < selected.generation);
    if ((previous_delete || dirty_inactive) &&
        !erase_verified(backend_, use_b ? StoreRegion::kSlotA : StoreRegion::kSlotB)) {
        return health_ = StoreHealth::kCommitUnknown;
    }
    active_ = candidate;
    return health_ = StoreHealth::kHealthy;
}

std::array<SlotDiagnostic, 2> FaceStore::inspect_slots() {
    return {scan_slot(DataSlot::kA), scan_slot(DataSlot::kB)};
}

bool FaceStore::Delta::removes(const FaceTemplate &record) const {
    return (removed_id != 0 && record.template_id == removed_id) ||
           (!removed_user.empty() && record.user_id == removed_user);
}

StoreSaveStatus FaceStore::persist(const Delta &delta, std::size_t count, uint32_t next_id) {
    if (count > kMaxSlotRecords) {
        return StoreSaveStatus::kNoSpace;
    }
    if (meta_.seq == UINT64_MAX || meta_.generation == UINT64_MAX) {
        return StoreSaveStatus::kCounterExhausted;
    }
    if (meta_.seq == 0 && !write_meta({1, meta_.epoch, 0, false})) {
        health_ = StoreHealth::kCommitUnknown;
        return StoreSaveStatus::kCommitUnknown;
    }

    const auto generation = meta_.generation + 1;
    const auto target = active_ == DataSlot::kA ? DataSlot::kB : DataSlot::kA;
    const auto region = data_region(target);
    const auto payload_size = count * kFaceStoreRecordBytes;
    const auto each_record = [&](auto visit) {
        for (const auto &record : service_.templates()) {
            if (!delta.removes(record) && !visit(record)) {
                return false;
            }
        }
        return !delta.added || visit(*delta.added);
    };

    std::array<uint8_t, kFaceStoreHeaderBytes> header{};
    auto *bytes = header.data();
    write_prefix(bytes, "KFDB");
    put_le(bytes + 8, meta_.epoch);
    put_le(bytes + 16, generation);
    put_le(bytes + 24, next_id);
    put_le(bytes + 28, static_cast<uint32_t>(count));
    put_le(bytes + 32, schema_.embedding_dim);
    put_le(bytes + 34, schema_.preprocess_v);
    put_le(bytes + 36, schema_.norm_v);
    put_le(bytes + 38, schema_.metric_v);
    put_le(bytes + 40, static_cast<uint16_t>(config_.model_version.size()));
    put_le(bytes + 44, static_cast<uint32_t>(payload_size));
    std::copy(schema_.model_sha256.begin(), schema_.model_sha256.end(), bytes + 48);
    std::copy(config_.model_version.begin(), config_.model_version.end(), bytes + 80);

    std::array<uint8_t, kFaceStoreRecordBytes> encoded{};
    uint32_t payload_crc = 0;
    each_record([&](const FaceTemplate &record) {
        encode_record(encoded.data(), record);
        payload_crc = face_store_crc32(encoded.data(), encoded.size(), payload_crc);
        return true;
    });
    put_le(bytes + kPayloadTagOffset, payload_crc);
    put_le(bytes + kHeaderTagOffset, face_store_crc32(bytes, kHeaderTagOffset));

    auto io = backend_.erase(region);
    if (io != StorageIoStatus::kOk) {
        return save_io(io);
    }
    io = backend_.write(region, 0, header.data(), header.size());
    if (io != StorageIoStatus::kOk) {
        return save_io(io);
    }
    std::size_t write_offset = header.size();
    std::size_t filled = 0;
    const auto flush = [&]() {
        io = backend_.write(region, write_offset, scratch_.data(), filled);
        write_offset += filled;
        filled = 0;
        return io == StorageIoStatus::kOk;
    };
    if (!each_record([&](const FaceTemplate &record) {
            encode_record(encoded.data(), record);
            for (std::size_t offset = 0; offset < encoded.size();) {
                const auto size = std::min(scratch_.size() - filled, encoded.size() - offset);
                std::copy_n(encoded.data() + offset, size, scratch_.data() + filled);
                filled += size;
                offset += size;
                if (filled == scratch_.size() && !flush()) {
                    return false;
                }
            }
            return true;
        }) ||
        (filled != 0 && !flush())) {
        return save_io(io);
    }

    io = backend_.read(region, 0, scratch_.data(), header.size());
    if (io != StorageIoStatus::kOk) {
        return save_io(io);
    }
    if (!std::equal(header.begin(), header.end(), scratch_.begin())) {
        return StoreSaveStatus::kVerifyFailed;
    }
    uint32_t actual_crc = 0;
    for (std::size_t offset = 0; offset < payload_size;) {
        const auto size = std::min(scratch_.size(), payload_size - offset);
        io = backend_.read(region, header.size() + offset, scratch_.data(), size);
        if (io != StorageIoStatus::kOk) {
            return save_io(io);
        }
        actual_crc = face_store_crc32(scratch_.data(), size, actual_crc);
        offset += size;
    }
    const auto footer_offset = header.size() + payload_size;
    io = backend_.read(region, footer_offset, scratch_.data(), kFaceStoreFooterBytes);
    if (io != StorageIoStatus::kOk) {
        return save_io(io);
    }
    if (actual_crc != payload_crc || !all_bytes(scratch_.data(), kFaceStoreFooterBytes, 0xff)) {
        return StoreSaveStatus::kVerifyFailed;
    }

    const auto footer = make_footer(bytes, payload_size);
    if (backend_.write(region, footer_offset, footer.data(), footer.size()) !=
            StorageIoStatus::kOk ||
        backend_.read(region, footer_offset, scratch_.data(), footer.size()) !=
            StorageIoStatus::kOk ||
        !std::equal(footer.begin(), footer.end(), scratch_.begin()) ||
        !write_meta({meta_.seq + 1, meta_.epoch, generation, false})) {
        health_ = StoreHealth::kCommitUnknown;
        return StoreSaveStatus::kCommitUnknown;
    }

    const auto previous = active_;
    active_ = target;
    if (!delta.added && previous != DataSlot::kNone &&
        !erase_verified(backend_, data_region(previous))) {
        health_ = StoreHealth::kCommitUnknown;
        return StoreSaveStatus::kCleanupFailed;
    }
    return StoreSaveStatus::kOk;
}

StoreEnrollResult FaceStore::enroll(std::string_view user, const Embedding &embedding) {
    if (health_ != StoreHealth::kHealthy) {
        return {StoreSaveStatus::kStoreUnhealthy, {EnrollStatus::kInvalidConfig}};
    }
    if (user.empty() || user.size() > kMaxUserIdLength ||
        !printable(reinterpret_cast<const uint8_t *>(user.data()), user.size(), 0x21)) {
        return {StoreSaveStatus::kRejected, {EnrollStatus::kInvalidUserId}};
    }
    const auto following_id = service_.next_template_id();
    FaceTemplate staged{following_id, {}, {}};
    if (!normalize_embedding(embedding, staged.vec)) {
        return {StoreSaveStatus::kRejected, {EnrollStatus::kInvalidEmbedding}};
    }
    if (service_.size() >= config_.max_templates) {
        return {StoreSaveStatus::kRejected, {EnrollStatus::kDatabaseFull}};
    }
    const auto per_user =
        std::count_if(service_.templates().begin(), service_.templates().end(),
                      [user](const FaceTemplate &record) { return record.user_id == user; });
    if (static_cast<std::size_t>(per_user) >= config_.max_templates_per_user) {
        return {StoreSaveStatus::kRejected, {EnrollStatus::kUserLimit}};
    }
    if (following_id == UINT32_MAX) {
        return {StoreSaveStatus::kRejected, {EnrollStatus::kIdExhausted}};
    }
    staged.user_id = user;
    // Chỉ áp delta vào RAM khi giao dịch đã xác nhận, để lỗi Prepare tự giữ nguyên kho.
    const auto saved = persist({&staged}, service_.size() + 1, following_id + 1);
    if (saved != StoreSaveStatus::kOk) {
        return {saved, {EnrollStatus::kOk}};
    }
    return {saved, service_.enroll(staged.user_id, embedding)};
}

StoreRemoveResult FaceStore::remove(const Delta &delta) {
    if (health_ != StoreHealth::kHealthy) {
        return {StoreSaveStatus::kStoreUnhealthy};
    }
    const auto count = static_cast<std::size_t>(
        std::count_if(service_.templates().begin(), service_.templates().end(),
                      [&delta](const FaceTemplate &record) { return delta.removes(record); }));
    if (count == 0) {
        return {StoreSaveStatus::kNoChange};
    }
    const auto saved = persist(delta, service_.size() - count, service_.next_template_id());
    if (saved != StoreSaveStatus::kOk) {
        return {saved};
    }
    const auto removed = delta.removed_id != 0 ? service_.remove_template(delta.removed_id)
                                               : service_.remove_user(delta.removed_user);
    return {saved, removed};
}

StoreRemoveResult FaceStore::remove_template(uint32_t template_id) {
    return remove({nullptr, template_id});
}

StoreRemoveResult FaceStore::remove_user(std::string_view user_id) {
    return remove({nullptr, 0, user_id});
}

StoreSaveStatus FaceStore::wipe() {
    const auto config_valid = service_.config_valid() && usable_schema(schema_);
    if (!config_valid) {
        return StoreSaveStatus::kStoreUnhealthy;
    }
    // Đọc lại Meta kể cả khi lần Commit trước báo kết quả chưa xác định.
    const auto metadata_health = read_meta();
    health_ = metadata_health;
    if (!meta_known_) {
        return metadata_health == StoreHealth::kIoError ? StoreSaveStatus::kIoError
                                                        : StoreSaveStatus::kStoreUnhealthy;
    }
    health_ = StoreHealth::kWipePending;
    const auto needed_updates = meta_.wipe_pending ? 1u : 2u;
    if (needed_updates > UINT64_MAX - meta_.seq || meta_.epoch == UINT64_MAX) {
        return StoreSaveStatus::kCounterExhausted;
    }
    if (!meta_.wipe_pending && !write_meta({meta_.seq + 1, meta_.epoch, meta_.generation, true})) {
        health_ = StoreHealth::kCommitUnknown;
        return StoreSaveStatus::kCommitUnknown;
    }
    if (!erase_verified(backend_, StoreRegion::kSlotA) ||
        !erase_verified(backend_, StoreRegion::kSlotB)) {
        return StoreSaveStatus::kCleanupFailed;
    }
    if (!write_meta({meta_.seq + 1, meta_.epoch + 1, 0, false})) {
        health_ = StoreHealth::kCommitUnknown;
        return StoreSaveStatus::kCommitUnknown;
    }
    active_ = DataSlot::kNone;
    service_ = FaceService(config_);
    health_ = StoreHealth::kHealthy;
    return StoreSaveStatus::kOk;
}

StoreStatus FaceStore::status() const {
    return {health_, meta_.epoch,     meta_.generation,
            active_, service_.size(), service_.next_template_id()};
}

StoreMatchResult FaceStore::match(const Embedding &embedding) const {
    return {health_, meta_.epoch, meta_.generation,
            health_ == StoreHealth::kHealthy ? service_.match(embedding)
                                             : MatchResult{MatchStatus::kInvalidConfig}};
}

FaceSelection FaceStore::select_for_enroll(const std::vector<FaceBox> &boxes) const {
    return service_.select_for_enroll(boxes);
}

FaceSelection FaceStore::select_for_match(const std::vector<FaceBox> &boxes) const {
    return FaceService(config_).select_for_match(boxes);
}

void FaceStore::set_match_policy(MultiFacePolicy policy) {
    if (policy == MultiFacePolicy::kReject || policy == MultiFacePolicy::kPickLargest) {
        config_.match_multi_policy = policy;
    }
}
} // namespace kit
