#include "face_store.hpp"
#include "face_binary.hpp"
#include "face_cipher.hpp"
#include <memory>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <utility>

#ifdef ESP_PLATFORM
#include <esp_rom_crc.h>
#else
#include <zlib.h>
#endif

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

using namespace face_binary;
constexpr uint8_t kLegacy = 0, kHmac = 1;

void write_prefix(uint8_t *bytes, const char (&magic)[5], uint8_t alg) {
    std::copy_n(magic, 4, bytes);
    put_le(bytes + 4, kFormatVersion);
    bytes[6] = alg;
}

bool valid_prefix(const uint8_t *bytes, const char (&magic)[5], uint16_t version = 1) {
    return std::equal(bytes, bytes + 4, magic) && get_le<uint16_t>(bytes + 4) == version &&
           bytes[6] <= kHmac;
}

class StoreTagStream {
  public:
    bool start(const FaceMacProvider &provider, uint8_t alg, FaceMacDomain domain) {
        legacy_ = alg == kLegacy;
        return legacy_ || provider.start(mac_, domain) == FaceMacStatus::kOk;
    }
    bool update(const uint8_t *bytes, std::size_t size) {
        if (!legacy_)
            return mac_.update(bytes, size);
        crc_ = face_store_crc32(bytes, size, crc_);
        return true;
    }
    bool finish(FaceTag &tag) {
        if (!legacy_)
            return mac_.finish(tag);
        tag.fill(0);
        put_le(tag.data(), crc_);
        return true;
    }

  private:
    FaceMacStream mac_;
    uint32_t crc_ = 0;
    bool legacy_ = false;
};

bool single_tag(const FaceMacProvider &mac, uint8_t alg, FaceMacDomain domain, const uint8_t *bytes,
                std::size_t size, FaceTag &tag) {
    StoreTagStream stream;
    return stream.start(mac, alg, domain) && stream.update(bytes, size) && stream.finish(tag);
}

bool start_payload(StoreTagStream &stream, const FaceMacProvider &mac, const uint8_t *header) {
    if (!stream.start(mac, header[6], FaceMacDomain::kPayload))
        return false;
    if (header[6] == kLegacy)
        return true;
    // Stamp little-endian. Count đi trước next_id trong luồng MAC.
    return stream.update(header + 8, 16) && stream.update(header + 28, 4) &&
           stream.update(header + 24, 4);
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

bool make_footer(const FaceMacProvider &mac, const uint8_t *header, std::size_t payload_bytes,
                 Footer &footer) {
    write_prefix(footer.data(), "KFCM", header[6]);
    footer[7] = 1;
    std::copy_n(header + 8, 16, footer.data() + 8);
    put_le(footer.data() + 24, static_cast<uint32_t>(payload_bytes));
    FaceTag tag;
    StoreTagStream stream;
    if (!stream.start(mac, header[6], FaceMacDomain::kFooter) ||
        !stream.update(footer.data(), 32) || !stream.update(header + kHeaderTagOffset, kTagBytes) ||
        !stream.finish(tag))
        return false;
    std::copy(tag.begin(), tag.end(), footer.data() + 32);
    return true;
}

bool torn(const uint8_t *bytes, std::size_t size) {
    return all_bytes(bytes, kFaceStoreAlignment, 0xff) ||
           all_bytes(bytes + size - kFaceStoreAlignment, kFaceStoreAlignment, 0xff);
}

bool torn_write(const uint8_t *bytes, const uint8_t *expected, std::size_t size) {
    // Ghi hụt có tiền tố đúng và phần còn lại chưa lập trình.
    std::size_t prefix = size;
    while (prefix && bytes[prefix - 1] == 0xff)
        --prefix;
    return prefix != size && face_tags_equal(bytes, expected, prefix);
}
} // namespace

uint32_t face_store_crc32(const uint8_t *data, std::size_t size, uint32_t previous) {
#ifdef ESP_PLATFORM
    return esp_rom_crc32_le(previous, data, size);
#else
    return static_cast<uint32_t>(crc32_z(previous, data, size));
#endif
}

FaceStore::FaceStore(FaceStorageBackend &backend, FaceMacProvider mac, FaceConfig config,
                     EmbeddingSchema schema, const FaceKey *cipher)
    : backend_(backend), mac_(mac), cipher_(cipher), config_(std::move(config)), schema_(schema),
      service_(config_) {}

#ifdef KIT_FACE_LEGACY_HARNESS
FaceStore::FaceStore(FaceStorageBackend &backend, LegacyCrc, FaceConfig config,
                     EmbeddingSchema schema)
    : backend_(backend), legacy_(true), config_(std::move(config)), schema_(schema),
      service_(config_) {}
#endif

StoreHealth FaceStore::read_meta() {
    struct Entry {
        std::array<uint8_t, kFaceStoreMetaBytes> bytes{};
        Meta meta{};
        bool empty = false;
        bool valid = false;
        bool hmac = false;
        bool interrupted = false;
    };
    constexpr std::array<StoreRegion, 2> regions{StoreRegion::kMetaA, StoreRegion::kMetaB};
    std::array<Entry, 2> entries{};
    v1_meta_ = false;
    meta_known_ = legacy_meta_ = mixed_meta_ = false;
    meta_ = {};
    meta_region_ = StoreRegion::kMetaB;
    if (!legacy_ && mac_.status() != FaceMacStatus::kOk)
        return StoreHealth::kKeyMissing;
    for (std::size_t i = 0; i < entries.size(); ++i) {
        auto &entry = entries[i];
        const auto *bytes = entry.bytes.data();
        if (backend_.read(regions[i], 0, entry.bytes.data(), entry.bytes.size()) !=
            StorageIoStatus::kOk)
            return StoreHealth::kIoError;
        entry.interrupted = torn(bytes, entry.bytes.size());
        if (!valid_prefix(bytes, "KFDM") && !(cipher_ && valid_prefix(bytes, "KFDM", 2))) {
            if (backend_.is_region_erased(regions[i], entry.empty) != StorageIoStatus::kOk)
                return StoreHealth::kIoError;
            continue;
        }
        entry.hmac = bytes[6] == kHmac;
        if (entry.hmac && legacy_)
            return StoreHealth::kCorrupt;
        entry.meta = {get_le<uint64_t>(bytes + 8), get_le<uint64_t>(bytes + 16),
                      get_le<uint64_t>(bytes + 24), bytes[7] == 1};
        FaceTag tag;
        if (!single_tag(mac_, bytes[6], FaceMacDomain::kMeta, bytes, 32, tag))
            return StoreHealth::kIoError;
        entry.valid = bytes[7] <= 1 && entry.meta.seq != 0 && entry.meta.epoch != 0 &&
                      face_tags_equal(bytes + 32, tag.data(), tag.size());
        if (entry.hmac) {
            seen_hmac_ |= entry.valid;
            entry.interrupted |= torn_write(bytes + 32, tag.data(), tag.size());
        }
    }
    const auto &a = entries[0];
    const auto &b = entries[1];
    const bool trusted = (a.hmac && a.valid) || (b.hmac && b.valid);
    if (!trusted && (seen_hmac_ || (!legacy_ && mac_.legacy_migration_blocked())))
        return StoreHealth::kCorrupt;
    if (a.empty && b.empty) {
        meta_known_ = true;
        return StoreHealth::kHealthy;
    }
    const auto eligible = [trusted](const Entry &entry) {
        return entry.valid && entry.hmac == trusted;
    };
    const bool use_a = eligible(a), use_b = eligible(b);
    if ((!use_a && !use_b) || (use_a && use_b && a.meta.seq == b.meta.seq &&
                               !face_tags_equal(a.bytes.data(), b.bytes.data(), a.bytes.size())))
        return StoreHealth::kCorrupt;

    const auto newest = use_b && (!use_a || b.meta.seq > a.meta.seq) ? 1 : 0;
    const auto &selected = entries[newest];
    const auto &older = entries[1 - newest];
    if (eligible(older) && (older.meta.epoch > selected.meta.epoch ||
                            (older.meta.epoch == selected.meta.epoch &&
                             older.meta.generation > selected.meta.generation)))
        return StoreHealth::kCorrupt;
    v1_meta_ = trusted && selected.bytes[4] == 1;
    meta_ = selected.meta;
    meta_region_ = regions[newest];
    meta_known_ = true;

    if (!legacy_ && !trusted) {
        legacy_meta_ = true;
        // Nếu bản HMAC đã ghi đủ mà sai tag, không dùng CRC để nhận lại một mốc cũ.
        if (older.hmac && !older.interrupted) {
            meta_known_ = false;
            return StoreHealth::kCorrupt;
        }
        const bool completed_wipe_prev =
            older.meta.wipe_pending && older.meta.epoch + 1 == meta_.epoch;
        mixed_meta_ = eligible(older) && !completed_wipe_prev &&
                      (older.meta.generation != 0 || older.meta.wipe_pending);
        return StoreHealth::kLegacyMigrationRequired;
    }
    if (meta_.wipe_pending)
        return StoreHealth::kWipePending;
    if (trusted && !eligible(older)) {
        if (older.valid && !older.hmac) {
            if (meta_.generation != 0 || older.meta.generation != 0 || older.meta.wipe_pending ||
                older.meta.epoch != meta_.epoch || older.meta.seq >= meta_.seq) {
                meta_known_ = false;
                return StoreHealth::kCorrupt;
            }
            mixed_meta_ = true;
        } else if (!older.empty && !older.interrupted) {
            meta_known_ = false;
            return StoreHealth::kCorrupt;
        }
    }
    if ((!eligible(older) && (!older.empty || meta_.seq > 1)) && !mixed_meta_)
        return StoreHealth::kRecoveredUntrusted;
    return StoreHealth::kHealthy;
}

bool FaceStore::finish_empty_migration() {
    const unsigned copies = legacy_meta_ ? 2 : 1;
    if (copies > UINT64_MAX - meta_.seq)
        return false;
    for (unsigned i = 0; i < copies; ++i) {
        if (!write_meta({meta_.seq + 1, meta_.epoch, 0, false}))
            return false;
    }
    legacy_meta_ = mixed_meta_ = false;
    return true;
}

StoreHealth FaceStore::check_legacy() {
    bool slot_a = false, slot_b = false;
    if (backend_.is_region_erased(StoreRegion::kSlotA, slot_a) != StorageIoStatus::kOk ||
        backend_.is_region_erased(StoreRegion::kSlotB, slot_b) != StorageIoStatus::kOk)
        return StoreHealth::kIoError;
    if (!slot_a || !slot_b || meta_.generation || meta_.wipe_pending || mixed_meta_)
        return StoreHealth::kLegacyMigrationRequired;
    return finish_empty_migration() ? StoreHealth::kHealthy : StoreHealth::kCommitUnknown;
}

bool FaceStore::write_meta(const Meta &meta) {
    std::array<uint8_t, kFaceStoreMetaBytes> bytes{};
    write_prefix(bytes.data(), "KFDM", legacy_ ? kLegacy : kHmac);
    if (cipher_)
        bytes[4] = 2;
    bytes[7] = meta.wipe_pending ? 1 : 0;
    put_le(bytes.data() + 8, meta.seq);
    put_le(bytes.data() + 16, meta.epoch);
    put_le(bytes.data() + 24, meta.generation);
    FaceTag tag;
    if (!single_tag(mac_, bytes[6], FaceMacDomain::kMeta, bytes.data(), 32, tag))
        return false;
    std::copy(tag.begin(), tag.end(), bytes.begin() + 32);
    const auto target =
        meta_region_ == StoreRegion::kMetaA ? StoreRegion::kMetaB : StoreRegion::kMetaA;
    std::array<uint8_t, kFaceStoreMetaBytes> check{};
    if (backend_.erase(target) != StorageIoStatus::kOk ||
        backend_.write(target, 0, bytes.data(), bytes.size()) != StorageIoStatus::kOk ||
        backend_.read(target, 0, check.data(), check.size()) != StorageIoStatus::kOk ||
        !face_tags_equal(check.data(), bytes.data(), bytes.size())) {
        return false;
    }
    seen_hmac_ |= !legacy_;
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
    if (!valid_prefix(header.data(), "KFDB", cipher_ ? 2 : 1)) {
        bool erased = false;
        if (backend_.is_region_erased(region, erased) != StorageIoStatus::kOk) {
            return {SlotState::kIoError};
        }
        return {erased ? SlotState::kEmpty : SlotState::kCorrupt};
    }

    const auto *bytes = header.data();
    const auto epoch = get_le<uint64_t>(bytes + 8);
    const auto gen = get_le<uint64_t>(bytes + 16);
    const auto following_id = get_le<uint32_t>(bytes + 24);
    const auto count = get_le<uint32_t>(bytes + 28);
    const auto stride = cipher_ ? sizeof(SealedFace) : kFaceStoreRecordBytes;
    const std::size_t payload_size = get_le<uint32_t>(bytes + 44);
    SlotDiagnostic result{SlotState::kCorrupt, epoch, gen, count};
    std::copy_n(bytes + kHeaderTagOffset, kTagBytes, result.header_tag.data());
    if (bytes[6] != (legacy_ ? kLegacy : kHmac) || bytes[7] != 0)
        return result;
    FaceTag tag;
    if (!single_tag(mac_, bytes[6], FaceMacDomain::kHeader, bytes, kHeaderTagOffset, tag)) {
        result.state = SlotState::kIoError;
        return result;
    }
    const bool header_ok = face_tags_equal(result.header_tag.data(), tag.data(), tag.size());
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
    Footer expected{};
    if (!make_footer(mac_, bytes, payload_size, expected)) {
        result.state = SlotState::kIoError;
        return result;
    }
    const bool footer_ok = face_tags_equal(footer.data(), expected.data(), footer.size());
    result.committed = footer_ok || (!legacy_ && !torn(footer.data(), footer.size()) &&
                                     !torn_write(footer.data(), expected.data(), footer.size()));
    if (!header_ok || following_id == 0 || count > config_.max_templates ||
        count > kMaxSlotRecords || payload_size != count * stride ||
        get_le<uint16_t>(bytes + 42) != 0 ||
        !valid_padded_text(bytes + 80, get_le<uint16_t>(bytes + 40), 0x20))
        return result;
    if (all_bytes(footer.data(), footer.size(), 0xff)) {
        result.state = SlotState::kUncommitted;
        return result;
    }
    if (!footer_ok)
        return result;

    std::vector<std::pair<uint32_t, std::string>> identities;
    identities.reserve(count);
    if (records) {
        records->reserve(count);
    }
    SealedFace encoded{};
    auto *wire = reinterpret_cast<uint8_t *>(&encoded);
    std::array<uint8_t, kFaceStoreRecordBytes> plain{};
    FaceTemplate record{};
    std::size_t filled = 0;
    StoreTagStream payload;
    if (!start_payload(payload, mac_, bytes)) {
        result.state = SlotState::kIoError;
        return result;
    }
    for (std::size_t offset = 0; offset < payload_size;) {
        const auto chunk_size = std::min(scratch_.size(), payload_size - offset);
        if (backend_.read(region, header.size() + offset, scratch_.data(), chunk_size) !=
            StorageIoStatus::kOk) {
            result.state = SlotState::kIoError;
            return result;
        }
        if (!payload.update(scratch_.data(), chunk_size)) {
            result.state = SlotState::kIoError;
            return result;
        }
        for (std::size_t pos = 0; pos < chunk_size;) {
            const auto size = std::min(stride - filled, chunk_size - pos);
            std::copy_n(scratch_.data() + pos, size, wire + filled);
            filled += size;
            pos += size;
            if (filled != stride) {
                continue;
            }
            filled = 0;
            if (cipher_ && (!all_bytes(encoded.reserved.data(), 4, 0) ||
                            !open_face(*cipher_, bytes, encoded, plain.data())))
                return result;
            if (!decode_record(cipher_ ? plain.data() : wire, following_id, record)) {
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
    if (!payload.finish(tag)) {
        result.state = SlotState::kIoError;
        return result;
    }
    if (!face_tags_equal(bytes + kPayloadTagOffset, tag.data(), tag.size())) {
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
    // Chỉ chuyển kho có metadata v1 hợp lệ, không xóa kho khi giải mã lỗi.
    if (cipher_ && v1_meta_ && health_ == StoreHealth::kHealthy) {
        if (wipe() != StoreSaveStatus::kOk)
            return health_ = StoreHealth::kCommitUnknown;
        return health_;
    }
    if (health_ == StoreHealth::kLegacyMigrationRequired && service_.config_valid() &&
        usable_schema(schema_))
        return health_ = check_legacy();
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
        if (mixed_meta_ || (!legacy_ && metadata_health == StoreHealth::kRecoveredUntrusted)) {
            if (!finish_empty_migration())
                return health_ = StoreHealth::kCommitUnknown;
            return health_ = StoreHealth::kHealthy;
        }
        return health_;
    }
    if (mixed_meta_ || meta_.seq == 0) {
        return health_ = StoreHealth::kCorrupt;
    }
    const auto &a = slots[0];
    const auto &b = slots[1];
    if (committed_candidate(a) && committed_candidate(b) && a.store_epoch == b.store_epoch &&
        a.generation == b.generation &&
        !face_tags_equal(a.header_tag.data(), b.header_tag.data(), a.header_tag.size())) {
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
        return health_ = !legacy_ && other.state == SlotState::kCorrupt
                             ? StoreHealth::kCorrupt
                             : StoreHealth::kRecoveredUntrusted;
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
    if (validated.state != SlotState::kValid ||
        !face_tags_equal(validated.header_tag.data(), selected.header_tag.data(),
                         selected.header_tag.size()) ||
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
    const auto stride = cipher_ ? sizeof(SealedFace) : kFaceStoreRecordBytes;
    const auto payload_size = count * stride;
    if (payload_size > kFaceStoreSlotBytes - kFaceStoreHeaderBytes - kFaceStoreFooterBytes)
        return StoreSaveStatus::kNoSpace;
    // Hai lượt tính HMAC và ghi flash phải dùng cùng bản mã, chỉ mã hóa một lần.
    std::unique_ptr<SealedFace[]> sealed;
    if (cipher_ && count) {
        sealed.reset(new (std::nothrow) SealedFace[count]);
        if (!sealed)
            return StoreSaveStatus::kIoError;
    }
    size_t index = 0;
    const auto each_record = [&](auto visit) {
        for (const auto &record : service_.templates()) {
            if (!delta.removes(record) && !visit(record)) {
                return false;
            }
        }
        for (std::size_t i = 0; i < delta.added_count; ++i) {
            if (!visit(delta.added[i]))
                return false;
        }
        return true;
    };

    std::array<uint8_t, kFaceStoreHeaderBytes> header{};
    auto *bytes = header.data();
    write_prefix(bytes, "KFDB", legacy_ ? kLegacy : kHmac);
    if (cipher_)
        bytes[4] = 2;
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
    FaceTag payload_tag, header_tag;
    {
        StoreTagStream payload;
        if (!start_payload(payload, mac_, bytes) || !each_record([&](const FaceTemplate &record) {
                encode_record(encoded.data(), record);
                if (!cipher_)
                    return payload.update(encoded.data(), encoded.size());
                auto &item = sealed[index++];
                return seal_face(*cipher_, bytes, encoded.data(), item) &&
                       payload.update(reinterpret_cast<const uint8_t *>(&item), stride);
            }) ||
            !payload.finish(payload_tag))
            return StoreSaveStatus::kIoError;
        std::copy(payload_tag.begin(), payload_tag.end(), bytes + kPayloadTagOffset);
        if (!single_tag(mac_, bytes[6], FaceMacDomain::kHeader, bytes, kHeaderTagOffset,
                        header_tag))
            return StoreSaveStatus::kIoError;
        std::copy(header_tag.begin(), header_tag.end(), bytes + kHeaderTagOffset);
    }
    Footer footer{};
    if (!make_footer(mac_, bytes, payload_size, footer))
        return StoreSaveStatus::kIoError;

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
    index = 0;
    if (!each_record([&](const FaceTemplate &record) {
            if (!cipher_)
                encode_record(encoded.data(), record);
            const auto *wire =
                cipher_ ? reinterpret_cast<const uint8_t *>(&sealed[index++]) : encoded.data();
            for (std::size_t offset = 0; offset < stride;) {
                const auto size = std::min(scratch_.size() - filled, stride - offset);
                std::copy_n(wire + offset, size, scratch_.data() + filled);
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
    if (!face_tags_equal(header.data(), scratch_.data(), header.size())) {
        return StoreSaveStatus::kVerifyFailed;
    }
    FaceTag actual_tag;
    StoreTagStream payload;
    if (!start_payload(payload, mac_, bytes))
        return StoreSaveStatus::kIoError;
    for (std::size_t offset = 0; offset < payload_size;) {
        const auto size = std::min(scratch_.size(), payload_size - offset);
        io = backend_.read(region, header.size() + offset, scratch_.data(), size);
        if (io != StorageIoStatus::kOk) {
            return save_io(io);
        }
        if (!payload.update(scratch_.data(), size))
            return StoreSaveStatus::kIoError;
        offset += size;
    }
    const auto footer_offset = header.size() + payload_size;
    io = backend_.read(region, footer_offset, scratch_.data(), kFaceStoreFooterBytes);
    if (io != StorageIoStatus::kOk) {
        return save_io(io);
    }
    if (!payload.finish(actual_tag))
        return StoreSaveStatus::kIoError;
    if (!face_tags_equal(actual_tag.data(), payload_tag.data(), actual_tag.size()) ||
        !all_bytes(scratch_.data(), kFaceStoreFooterBytes, 0xff)) {
        return StoreSaveStatus::kVerifyFailed;
    }

    if (backend_.write(region, footer_offset, footer.data(), footer.size()) !=
            StorageIoStatus::kOk ||
        backend_.read(region, footer_offset, scratch_.data(), footer.size()) !=
            StorageIoStatus::kOk ||
        !face_tags_equal(footer.data(), scratch_.data(), footer.size()) ||
        !write_meta({meta_.seq + 1, meta_.epoch, generation, false})) {
        health_ = StoreHealth::kCommitUnknown;
        return StoreSaveStatus::kCommitUnknown;
    }

    const auto previous = active_;
    active_ = target;
    if (delta.added_count == 0 && previous != DataSlot::kNone &&
        !erase_verified(backend_, data_region(previous))) {
        health_ = StoreHealth::kCommitUnknown;
        return StoreSaveStatus::kCleanupFailed;
    }
    return StoreSaveStatus::kOk;
}

StoreEnrollResult FaceStore::enroll(std::string_view user, const Embedding &embedding) {
    const auto result = enroll_batch(user, &embedding, 1);
    return {result.status, {result.enrollment, result.first_template_id}};
}

StoreBatchEnrollResult FaceStore::enroll_batch(std::string_view user, const Embedding *embeddings,
                                               std::size_t count) {
    if (health_ != StoreHealth::kHealthy) {
        return {StoreSaveStatus::kStoreUnhealthy, EnrollStatus::kInvalidConfig};
    }
    if (!embeddings || count == 0 || count > config_.max_templates_per_user) {
        return {StoreSaveStatus::kRejected, EnrollStatus::kInvalidConfig};
    }
    if (user.empty() || user.size() > kMaxUserIdLength ||
        !printable(reinterpret_cast<const uint8_t *>(user.data()), user.size(), 0x21)) {
        return {StoreSaveStatus::kRejected, EnrollStatus::kInvalidUserId};
    }
    const auto following_id = service_.next_template_id();
    std::vector<FaceTemplate> staged(count);
    for (std::size_t i = 0; i < count; ++i) {
        if (!normalize_embedding(embeddings[i], staged[i].vec)) {
            return {StoreSaveStatus::kRejected, EnrollStatus::kInvalidEmbedding};
        }
    }
    if (service_.size() + count > config_.max_templates) {
        return {StoreSaveStatus::kRejected, EnrollStatus::kDatabaseFull};
    }
    const auto per_user =
        std::count_if(service_.templates().begin(), service_.templates().end(),
                      [user](const FaceTemplate &record) { return record.user_id == user; });
    if (static_cast<std::size_t>(per_user) + count > config_.max_templates_per_user) {
        return {StoreSaveStatus::kRejected, EnrollStatus::kUserLimit};
    }
    // next_id sau giao dịch phải còn hợp lệ và lớn hơn mọi ID trong snapshot.
    if (following_id > UINT32_MAX - count) {
        return {StoreSaveStatus::kRejected, EnrollStatus::kIdExhausted};
    }
    for (std::size_t i = 0; i < count; ++i) {
        staged[i].template_id = following_id + static_cast<uint32_t>(i);
        staged[i].user_id = user;
    }
    // Chỉ áp delta vào RAM khi giao dịch đã xác nhận, để lỗi Prepare tự giữ nguyên kho.
    Delta delta;
    delta.added = staged.data();
    delta.added_count = count;
    const auto saved =
        persist(delta, service_.size() + count, following_id + static_cast<uint32_t>(count));
    if (saved != StoreSaveStatus::kOk) {
        return {saved, EnrollStatus::kOk};
    }
    for (std::size_t i = 0; i < count; ++i) {
        const auto added = service_.enroll(user, embeddings[i]);
        if (added.status != EnrollStatus::kOk || added.template_id != staged[i].template_id) {
            health_ = StoreHealth::kCommitUnknown;
            return {StoreSaveStatus::kCommitUnknown, added.status};
        }
    }
    return {saved, EnrollStatus::kOk, following_id, count};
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
    return remove({nullptr, 0, template_id});
}

StoreRemoveResult FaceStore::remove_user(std::string_view user_id) {
    return remove({nullptr, 0, 0, user_id});
}

StoreSaveStatus FaceStore::wipe(bool allow_recovery) {
    const auto config_valid = service_.config_valid() && usable_schema(schema_);
    if (!config_valid) {
        return StoreSaveStatus::kStoreUnhealthy;
    }
    // Đọc lại Meta kể cả khi lần Commit trước báo kết quả chưa xác định.
    const auto prior_health = health_;
    const auto metadata_health = read_meta();
    health_ = metadata_health;
    if (!legacy_ && !allow_recovery && metadata_health == StoreHealth::kHealthy &&
        prior_health != StoreHealth::kHealthy)
        health_ = prior_health;
    if (!meta_known_ || (!legacy_ && !allow_recovery && health_ != StoreHealth::kHealthy)) {
        return metadata_health == StoreHealth::kIoError ? StoreSaveStatus::kIoError
                                                        : StoreSaveStatus::kStoreUnhealthy;
    }
    health_ = StoreHealth::kWipePending;
    const bool start_wipe = !meta_.wipe_pending || legacy_meta_;
    const auto needed_updates = start_wipe ? 2u : 1u;
    if (needed_updates > UINT64_MAX - meta_.seq || meta_.epoch == UINT64_MAX) {
        return StoreSaveStatus::kCounterExhausted;
    }
    if (start_wipe && !write_meta({meta_.seq + 1, meta_.epoch, meta_.generation, true})) {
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
    if (cipher_ && health_ == StoreHealth::kHealthy && service_.size() == 0)
        return {health_, meta_.epoch, meta_.generation, MatchResult{MatchStatus::kUnknown}};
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
