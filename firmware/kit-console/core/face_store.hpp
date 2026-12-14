#pragma once

#include "face_mac.hpp"
#include "face_service.hpp"

namespace kit {

inline constexpr std::array<uint8_t, 32> kDefaultMfnS8V1Sha256{
    0x6d, 0xba, 0xb0, 0x4e, 0xe9, 0x91, 0x24, 0xe2, 0x6e, 0xe9, 0x31, 0xc8, 0x98, 0x05, 0x95, 0x82,
    0x9d, 0x91, 0x33, 0xb0, 0x43, 0x69, 0x5f, 0xbf, 0x6c, 0xe6, 0xca, 0x59, 0x3c, 0x77, 0x2e, 0x95};

inline constexpr std::size_t kFaceStoreAlignment = 16;
inline constexpr std::size_t kFaceStoreSectorBytes = 0x1000;
inline constexpr std::size_t kFaceStoreChunkBytes = 0x1000;
inline constexpr std::size_t kFaceStorePartitionBytes = 0x40000;
inline constexpr std::size_t kFaceStoreSlotBytes = 0x1e000;
inline constexpr std::size_t kFaceStoreMetaBytes = 64;
inline constexpr std::size_t kFaceStoreHeaderBytes = 208;
inline constexpr std::size_t kFaceStoreRecordBytes = 2128;
inline constexpr std::size_t kFaceStoreFooterBytes = 64;

static_assert(kFaceStoreMetaBytes % kFaceStoreAlignment == 0 &&
              kFaceStoreHeaderBytes % kFaceStoreAlignment == 0 &&
              kFaceStoreRecordBytes % kFaceStoreAlignment == 0 &&
              kFaceStoreFooterBytes % kFaceStoreAlignment == 0 &&
              kFaceStoreHeaderBytes + kDefaultMaxTemplates * kFaceStoreRecordBytes +
                      kFaceStoreFooterBytes <=
                  kFaceStoreSlotBytes);

struct EmbeddingSchema {
    std::array<uint8_t, 32> model_sha256 = kDefaultMfnS8V1Sha256;
    uint16_t embedding_dim = kEmbeddingDim;
    uint16_t preprocess_v = 1;
    uint16_t norm_v = 1;
    uint16_t metric_v = 1;
};

enum class StoreRegion { kMetaA, kMetaB, kSlotA, kSlotB, kEventLogA, kEventLogB };
enum class DataSlot { kNone, kA, kB };

struct StoreRegionLayout {
    std::size_t offset;
    std::size_t size;
};

constexpr StoreRegionLayout face_store_region(StoreRegion region) {
    switch (region) {
    case StoreRegion::kMetaA:
        return {0, kFaceStoreSectorBytes};
    case StoreRegion::kMetaB:
        return {0x1000, kFaceStoreSectorBytes};
    case StoreRegion::kEventLogA:
        return {0x2000, kFaceStoreSectorBytes};
    case StoreRegion::kEventLogB:
        return {0x3000, kFaceStoreSectorBytes};
    case StoreRegion::kSlotA:
        return {0x4000, kFaceStoreSlotBytes};
    case StoreRegion::kSlotB:
        return {0x22000, kFaceStoreSlotBytes};
    }
    return {};
}

constexpr bool valid_face_store_layout() {
    std::size_t end = 0;
    for (const auto region : {StoreRegion::kMetaA, StoreRegion::kMetaB, StoreRegion::kEventLogA,
                              StoreRegion::kEventLogB, StoreRegion::kSlotA, StoreRegion::kSlotB}) {
        const auto layout = face_store_region(region);
        if (layout.offset != end || layout.size % kFaceStoreSectorBytes != 0)
            return false;
        end += layout.size;
    }
    return end == kFaceStorePartitionBytes;
}
static_assert(valid_face_store_layout());

enum class StorageIoStatus { kOk, kNoSpace, kIoError };

class FaceStorageBackend {
  public:
    virtual ~FaceStorageBackend() = default;
    virtual StorageIoStatus read(StoreRegion region, std::size_t offset, uint8_t *out,
                                 std::size_t size) = 0;
    virtual StorageIoStatus write(StoreRegion region, std::size_t offset, const uint8_t *data,
                                  std::size_t size) = 0;
    virtual StorageIoStatus erase(StoreRegion region) = 0;
    virtual StorageIoStatus is_region_erased(StoreRegion region, bool &erased) = 0;
};

enum class StoreHealth : uint8_t {
    kHealthy,
    kRecoveredUntrusted,
    kCommitUnknown,
    kWipePending,
    kModelMismatch,
    kCorrupt,
    kIoError,
    kLegacyMigrationRequired,
    kKeyMissing
};

enum class StoreSaveStatus {
    kOk,
    kStoreUnhealthy,
    kRejected,
    kNoChange,
    kNoSpace,
    kIoError,
    kVerifyFailed,
    kCommitUnknown,
    kCleanupFailed,
    kCounterExhausted
};

enum class SlotState { kEmpty, kUncommitted, kValid, kModelMismatch, kCorrupt, kIoError };

struct SlotDiagnostic {
    SlotState state = SlotState::kEmpty;
    uint64_t store_epoch = 0;
    uint64_t generation = 0;
    uint32_t template_count = 0;
    FaceTag header_tag{};
    bool committed = false;
};

struct StoreStatus {
    StoreHealth health = StoreHealth::kIoError;
    uint64_t store_epoch = 0;
    uint64_t generation = 0;
    DataSlot slot = DataSlot::kNone;
    std::size_t count = 0;
    uint32_t next_template_id = 1;
    bool match_allowed() const { return health == StoreHealth::kHealthy; }
};

struct StoreMatchResult {
    StoreHealth health;
    uint64_t store_epoch;
    uint64_t generation;
    MatchResult match;
};

struct StoreEnrollResult {
    StoreSaveStatus status;
    EnrollResult enrollment;
};

struct StoreBatchEnrollResult {
    StoreSaveStatus status = StoreSaveStatus::kStoreUnhealthy;
    EnrollStatus enrollment = EnrollStatus::kInvalidConfig;
    uint32_t first_template_id = 0;
    std::size_t count = 0;
};

struct StoreRemoveResult {
    StoreSaveStatus status;
    std::size_t removed = 0;
};

uint32_t face_store_crc32(const uint8_t *data, std::size_t size, uint32_t previous = 0);

// Một chủ sở hữu gọi tuần tự; match mang stamp để tầng điều phối loại kết quả cũ.
class FaceStore {
  public:
    FaceStore(FaceStorageBackend &backend, FaceMacProvider mac, FaceConfig config = {},
              EmbeddingSchema schema = {}, const FaceKey *cipher = nullptr);
#ifdef KIT_FACE_LEGACY_HARNESS
    struct LegacyCrc {};
    FaceStore(FaceStorageBackend &backend, LegacyCrc, FaceConfig config = {},
              EmbeddingSchema schema = {});
#endif
    FaceStore(const FaceStore &) = delete;
    FaceStore &operator=(const FaceStore &) = delete;

    StoreHealth load();
    StoreHealth reload() { return load(); }
    StoreSaveStatus wipe(bool allow_recovery = false);
    StoreEnrollResult enroll(std::string_view user_id, const Embedding &embedding);
    // Ghi nguyên tử count mẫu (ID liên tiếp) bằng đúng một lần persist; lỗi thì không đổi kho.
    StoreBatchEnrollResult enroll_batch(std::string_view user_id, const Embedding *embeddings,
                                        std::size_t count);
    StoreRemoveResult remove_template(uint32_t template_id);
    StoreRemoveResult remove_user(std::string_view user_id);
    StoreMatchResult match(const Embedding &embedding) const;
    FaceSelection select_for_enroll(const std::vector<FaceBox> &boxes) const;
    FaceSelection select_for_match(const std::vector<FaceBox> &boxes) const;
    void set_match_policy(MultiFacePolicy policy);
    StoreStatus status() const;
    bool has_authenticated_metadata() const { return seen_hmac_; }
    std::array<SlotDiagnostic, 2> inspect_slots();
    const std::vector<FaceTemplate> &templates() const { return service_.templates(); }

  private:
    struct Meta {
        uint64_t seq = 0;
        uint64_t epoch = 1;
        uint64_t generation = 0;
        bool wipe_pending = false;
    };

    struct Delta {
        const FaceTemplate *added = nullptr;
        std::size_t added_count = 0;
        uint32_t removed_id = 0;
        std::string_view removed_user{};
        bool removes(const FaceTemplate &record) const;
    };

    StoreHealth read_meta();
    StoreHealth check_legacy();
    bool finish_empty_migration();
    bool write_meta(const Meta &meta);
    SlotDiagnostic scan_slot(DataSlot slot, std::vector<FaceTemplate> *records = nullptr,
                             uint32_t *next_id = nullptr);
    StoreSaveStatus persist(const Delta &delta, std::size_t count, uint32_t next_id);
    StoreRemoveResult remove(const Delta &delta);

    FaceStorageBackend &backend_;
    FaceMacProvider mac_;
    const FaceKey *cipher_ = nullptr;
    bool v1_meta_ = false;
#ifdef KIT_FACE_LEGACY_HARNESS
    bool legacy_ = false;
#else
    static constexpr bool legacy_ = false;
#endif
    FaceConfig config_;
    EmbeddingSchema schema_;
    FaceService service_;
    Meta meta_;
    StoreRegion meta_region_ = StoreRegion::kMetaB;
    DataSlot active_ = DataSlot::kNone;
    StoreHealth health_ = StoreHealth::kIoError;
    bool meta_known_ = false;
    bool legacy_meta_ = false;
    bool mixed_meta_ = false;
    bool seen_hmac_ = false;
    std::array<uint8_t, kFaceStoreChunkBytes> scratch_{};
};

} // namespace kit
