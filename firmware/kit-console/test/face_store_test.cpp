#include "face_binary.hpp"
#include "face_cipher.hpp"
#include "face_event_outbox.hpp"
#include "face_store.hpp"
#include <set>

#include <algorithm>
#include <cassert>
#include <cstdio>
#include <fstream>
#include <limits>
#include <random>

namespace {
using namespace kit;

class NorFlashMockStorage final : public FaceStorageBackend {
  public:
    enum class Op { kRead, kWrite, kErase, kCheckErased };
    struct Fault {
        Op op;
        StoreRegion region;
        std::size_t offset;
        std::size_t bytes;
        StorageIoStatus status = StorageIoStatus::kIoError;
    };

    NorFlashMockStorage() : image(kFaceStorePartitionBytes, 0xff) {}

    StorageIoStatus read(StoreRegion region, std::size_t offset, uint8_t *out,
                         std::size_t size) override {
        if (!bounds(region, offset, size)) {
            return StorageIoStatus::kNoSpace;
        }
        const auto partial = operation(Op::kRead, region, offset, size);
        std::copy_n(at(region, offset), partial, out);
        return result;
    }

    StorageIoStatus write(StoreRegion region, std::size_t offset, const uint8_t *data,
                          std::size_t size) override {
        ++writes;
        if (!bounds(region, offset, size)) {
            return StorageIoStatus::kNoSpace;
        }
        const auto partial = operation(Op::kWrite, region, offset, size);
        auto *dest = at(region, offset);
        if (region == StoreRegion::kEventLogA || region == StoreRegion::kEventLogB) {
            const auto start = static_cast<std::size_t>(dest - image.data()) / kFaceStoreAlignment;
            for (std::size_t block = 0; block * kFaceStoreAlignment < partial; ++block) {
                assert(!programmed[start + block]);
                programmed[start + block] = true;
            }
        }
        for (std::size_t i = 0; i < partial; ++i) {
            if ((dest[i] & data[i]) != data[i]) {
                return StorageIoStatus::kIoError;
            }
            dest[i] &= data[i];
        }
        return result;
    }

    StorageIoStatus erase(StoreRegion region) override {
        ++erases;
        const auto partial = operation(Op::kErase, region, 0, face_store_region(region).size);
        std::fill_n(at(region), partial, 0xff);
        const auto start = face_store_region(region).offset / kFaceStoreAlignment;
        std::fill_n(programmed.begin() + start, partial / kFaceStoreAlignment, false);
        return result;
    }

    StorageIoStatus is_region_erased(StoreRegion region, bool &erased) override {
        const auto size = face_store_region(region).size;
        const auto partial = operation(Op::kCheckErased, region, 0, size);
        erased = partial == size && std::all_of(at(region), at(region) + size,
                                                [](uint8_t byte) { return byte == 0xff; });
        return result;
    }

    uint8_t *at(StoreRegion region, std::size_t offset = 0) {
        return image.data() + face_store_region(region).offset + offset;
    }

    void cut(Fault fault) {
        scheduled = fault;
        armed = true;
        powered_off = false;
    }

    void reboot() {
        armed = false;
        powered_off = false;
    }

    std::vector<uint8_t> image;
    std::size_t erases = 0;
    std::size_t writes = 0;
    bool powered_off = false;

  private:
    std::array<bool, kFaceStorePartitionBytes / kFaceStoreAlignment> programmed{};
    bool armed = false;
    Fault scheduled{};
    StorageIoStatus result = StorageIoStatus::kOk;

    static bool bounds(StoreRegion region, std::size_t offset, std::size_t size) {
        const auto region_size = face_store_region(region).size;
        return offset <= region_size && size <= region_size - offset &&
               offset % kFaceStoreAlignment == 0 && size % kFaceStoreAlignment == 0;
    }

    std::size_t operation(Op op, StoreRegion region, std::size_t offset, std::size_t size) {
        result = StorageIoStatus::kOk;
        if (powered_off) {
            result = StorageIoStatus::kIoError;
            return 0;
        }
        if (armed && scheduled.op == op && scheduled.region == region &&
            scheduled.offset == offset) {
            powered_off = true;
            result = scheduled.status;
            return std::min(scheduled.bytes, size);
        }
        return size;
    }
};

using Op = NorFlashMockStorage::Op;
constexpr auto kA = StoreRegion::kSlotA;
constexpr auto kB = StoreRegion::kSlotB;
constexpr auto kMetaA = StoreRegion::kMetaA;
constexpr auto kMetaB = StoreRegion::kMetaB;
constexpr auto kHeader = kFaceStoreHeaderBytes;
constexpr auto kRecord = kFaceStoreRecordBytes;
constexpr auto kFooter = kFaceStoreFooterBytes;

template <typename Integer> void put(uint8_t *bytes, Integer value) {
    for (std::size_t i = 0; i < sizeof(value); ++i) {
        bytes[i] = static_cast<uint8_t>(value >> (i * 8));
    }
}

Embedding axis(std::size_t index = 0) {
    Embedding embedding{};
    embedding[index] = 1;
    return embedding;
}

bool matched(FaceStore &store, std::string_view user, std::size_t index = 0) {
    const auto hit = store.match(axis(index));
    return hit.health == StoreHealth::kHealthy && hit.match.status == MatchStatus::kMatched &&
           hit.match.user_id == user;
}

void blocked(const FaceStore &store) {
    const auto result = store.match(axis());
    assert(!store.status().match_allowed());
    assert(result.health != StoreHealth::kHealthy);
    assert(result.match.status != MatchStatus::kMatched && result.match.user_id.empty());
}

void retag(uint8_t *slot, std::size_t payload) {
    put(slot + 144, face_store_crc32(slot + kHeader, payload));
    put(slot + 176, face_store_crc32(slot, 176));
    auto *footer = slot + kHeader + payload;
    put(footer + 32, face_store_crc32(slot + 176, 32, face_store_crc32(footer, 32)));
}

NorFlashMockStorage one_sample() {
    NorFlashMockStorage storage;
    FaceStore store(storage, FaceStore::LegacyCrc{});
    assert(store.load() == StoreHealth::kHealthy);
    assert(store.enroll("u01", axis()).status == StoreSaveStatus::kOk);
    return storage;
}

void crc_and_round_trip() {
    const uint8_t sample[] = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
    assert(face_store_crc32(sample, sizeof(sample)) == 0xcbf43926);
    assert(face_store_crc32(sample + 4, 5, face_store_crc32(sample, 4)) == 0xcbf43926);

    auto storage = one_sample();
    assert(std::equal(storage.at(kA), storage.at(kA) + 4, "KFDB"));
    assert(std::equal(storage.at(kA, kHeader + kRecord), storage.at(kA, kHeader + kRecord + 4),
                      "KFCM"));
    assert(std::equal(storage.at(kMetaB), storage.at(kMetaB) + 4, "KFDM"));
    assert(
        std::equal(kDefaultMfnS8V1Sha256.begin(), kDefaultMfnS8V1Sha256.end(), storage.at(kA, 48)));
    assert(std::all_of(storage.at(kA, kHeader + 8 + 3), storage.at(kA, kHeader + 80),
                       [](uint8_t byte) { return byte == 0; }));
    FaceStore restored(storage, FaceStore::LegacyCrc{});
    assert(restored.load() == StoreHealth::kHealthy);
    assert(restored.status().slot == DataSlot::kA && restored.status().store_epoch == 1);
    assert(restored.status().next_template_id == 2 && matched(restored, "u01"));
}

void deletion_and_stamps() {
    auto storage = one_sample();
    FaceStore store(storage, FaceStore::LegacyCrc{});
    assert(store.load() == StoreHealth::kHealthy);
    assert(store.enroll("u02", axis(1)).enrollment.template_id == 2);
    const auto before = store.match(axis());
    assert(before.store_epoch == 1 && before.generation == 2);
    std::vector<uint8_t> removed_vector(storage.at(kB, kHeader + 80),
                                        storage.at(kB, kHeader + kRecord));
    const auto removed = store.remove_user("u01");
    assert(removed.status == StoreSaveStatus::kOk && removed.removed == 1);
    assert(store.status().slot == DataSlot::kA && store.status().generation == 3);
    assert(store.match(axis()).generation == 3 && !matched(store, "u01"));
    bool erased = false;
    assert(storage.is_region_erased(kB, erased) == StorageIoStatus::kOk && erased);
    assert(std::search(storage.image.begin(), storage.image.end(), removed_vector.begin(),
                       removed_vector.end()) == storage.image.end());
    assert(store.reload() == StoreHealth::kHealthy && matched(store, "u02", 1));
    assert(store.remove_template(2).removed == 1 && !matched(store, "u02", 1));
    assert(store.enroll("u03", axis()).enrollment.template_id == 3);
    assert(store.wipe() == StoreSaveStatus::kOk);
    const auto wiped = store.match(axis());
    assert(wiped.store_epoch == 2 && wiped.generation == 0 &&
           wiped.match.status == MatchStatus::kEmptyDatabase);
    assert(store.reload() == StoreHealth::kHealthy && store.status().next_template_id == 1);
}

void rollback_guard() {
    auto storage = one_sample();
    FaceStore store(storage, FaceStore::LegacyCrc{});
    assert(store.load() == StoreHealth::kHealthy);
    storage.cut({Op::kErase, kA, 0, 0});
    assert(store.remove_user("u01").status == StoreSaveStatus::kCleanupFailed);
    blocked(store);
    // Thao tác xóa đã commit, nhưng lần dọn slot cũ bị cắt điện trước byte đầu tiên.
    auto recover_storage = storage;
    recover_storage.reboot();
    FaceStore recovery(recover_storage, FaceStore::LegacyCrc{});
    assert(recovery.load() == StoreHealth::kHealthy);
    bool erased = false;
    assert(recover_storage.is_region_erased(kA, erased) == StorageIoStatus::kOk && erased);
    assert(!matched(recovery, "u01"));
    *recover_storage.at(kB, 0) ^= 1;
    assert(recovery.reload() == StoreHealth::kCorrupt);
    blocked(recovery);

    storage.reboot();
    *storage.at(kB, 0) ^= 1;
    FaceStore rebooted(storage, FaceStore::LegacyCrc{});
    const auto before = storage.image;
    assert(rebooted.load() == StoreHealth::kRecoveredUntrusted);
    blocked(rebooted);
    assert(storage.image == before);

    *storage.at(kMetaA, 32) ^= 1;
    assert(rebooted.reload() == StoreHealth::kRecoveredUntrusted);
    blocked(rebooted);
    assert(rebooted.enroll("u02", axis(1)).status == StoreSaveStatus::kStoreUnhealthy);
}

void interrupted_delete_and_lost_metadata() {
    auto storage = one_sample();
    FaceStore store(storage, FaceStore::LegacyCrc{});
    assert(store.load() == StoreHealth::kHealthy);
    assert(store.enroll("u02", axis(1)).status == StoreSaveStatus::kOk);
    assert(store.enroll("u03", axis(2)).status == StoreSaveStatus::kOk);
    storage.cut({Op::kErase, kA, 0, kFaceStoreSectorBytes});
    assert(store.remove_user("u03").status == StoreSaveStatus::kCleanupFailed);
    blocked(store);
    storage.reboot();
    const auto vector_offset = kHeader + 2 * kRecord + 80;
    assert(*storage.at(kA, vector_offset) != 0xff);
    assert(store.reload() == StoreHealth::kHealthy && !matched(store, "u03", 2));
    bool erased = false;
    assert(storage.is_region_erased(kA, erased) == StorageIoStatus::kOk && erased);

    auto orphan = one_sample();
    assert(orphan.erase(kMetaA) == StorageIoStatus::kOk);
    assert(orphan.erase(kMetaB) == StorageIoStatus::kOk);
    const auto bytes = orphan.image;
    FaceStore without_meta(orphan, FaceStore::LegacyCrc{});
    assert(without_meta.load() == StoreHealth::kCorrupt);
    blocked(without_meta);
    assert(orphan.image == bytes);
}

void corrupt_committed_successor() {
    auto storage = one_sample();
    FaceStore store(storage, FaceStore::LegacyCrc{});
    assert(store.load() == StoreHealth::kHealthy);
    assert(store.enroll("u02", axis(1)).status == StoreSaveStatus::kOk);
    storage.cut({Op::kErase, kMetaB, 0, 0});
    assert(store.remove_user("u01").status == StoreSaveStatus::kCommitUnknown);
    storage.reboot();
    *storage.at(kA, kHeader + 8) ^= 1;
    const auto bytes = storage.image;
    assert(store.reload() == StoreHealth::kCorrupt);
    blocked(store);
    assert(storage.image == bytes);
}

void prepare_failure() {
    {
        NorFlashMockStorage storage;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        storage.cut({Op::kWrite, kA, 0, 21});
        assert(store.enroll("u01", axis()).status == StoreSaveStatus::kIoError);
        assert(store.status().count == 0 && store.status().next_template_id == 1);
        const auto bytes = storage.image;
        storage.reboot();
        assert(store.reload() == StoreHealth::kCorrupt);
        blocked(store);
        assert(storage.image == bytes);
    }

    auto initial = one_sample();
    for (const auto fault : {NorFlashMockStorage::Fault{Op::kErase, kB, 0, 4096},
                             NorFlashMockStorage::Fault{Op::kWrite, kB, 0, 45},
                             NorFlashMockStorage::Fault{Op::kWrite, kB, kHeader, 3049},
                             NorFlashMockStorage::Fault{Op::kRead, kB, 0, 35},
                             NorFlashMockStorage::Fault{Op::kRead, kB, kHeader, 50}}) {
        auto storage = initial;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        storage.cut(fault);
        assert(store.enroll("u02", axis(1)).status == StoreSaveStatus::kIoError);
        assert(store.status().next_template_id == 2 && matched(store, "u01"));
        storage.reboot();
        assert(store.reload() == StoreHealth::kHealthy && matched(store, "u01"));
    }
    FaceStore store(initial, FaceStore::LegacyCrc{});
    assert(store.load() == StoreHealth::kHealthy);
    initial.cut({Op::kWrite, kB, 0, 0, StorageIoStatus::kNoSpace});
    assert(store.remove_template(1).status == StoreSaveStatus::kNoSpace && matched(store, "u01"));
}

void uncertain_commit() {
    const auto initial = one_sample();
    for (std::size_t bytes = 0; bytes <= kFooter; ++bytes) {
        auto storage = initial;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        storage.cut({Op::kWrite, kB, kHeader + 2 * kRecord, bytes});
        assert(store.enroll("u02", axis(1)).status == StoreSaveStatus::kCommitUnknown);
        blocked(store);
        assert(store.enroll("u03", axis(2)).status == StoreSaveStatus::kStoreUnhealthy);
        storage.reboot();
        assert(store.reload() == StoreHealth::kHealthy);
        assert(store.status().generation == (bytes == kFooter ? 2 : 1));
        assert(matched(store, "u01"));
        assert(matched(store, "u02", 1) == (bytes == kFooter));
    }

    for (std::size_t bytes = 0; bytes <= kFaceStoreMetaBytes; ++bytes) {
        auto storage = initial;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        storage.cut({Op::kWrite, kMetaA, 0, bytes});
        assert(store.enroll("u02", axis(1)).status == StoreSaveStatus::kCommitUnknown);
        blocked(store);
        storage.reboot();
        assert(store.reload() == StoreHealth::kHealthy);
        assert(store.status().generation == 2 && matched(store, "u02", 1));
    }
}

void partial_wipe() {
    const auto initial = one_sample();
    for (const auto region : {kA, kB}) {
        auto storage = initial;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy && matched(store, "u01"));
        storage.cut({Op::kErase, region, 0, kFaceStoreSectorBytes});
        assert(store.wipe() == StoreSaveStatus::kCleanupFailed);
        blocked(store);
        storage.reboot();
        assert(store.reload() == StoreHealth::kWipePending);
        blocked(store);
        assert(store.wipe() == StoreSaveStatus::kOk);
        assert(store.status().store_epoch == 2 && store.status().count == 0);
        assert(store.reload() == StoreHealth::kHealthy && !matched(store, "u01"));
    }
}

void conflicts_and_model() {
    const auto initial = one_sample();
    {
        auto storage = initial;
        std::copy_n(storage.at(kA), kHeader + kRecord + kFooter, storage.at(kB));
        storage.at(kB, kHeader + 8)[0] = 'v';
        retag(storage.at(kB), kRecord);
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kCorrupt);
        blocked(store);
    }
    {
        auto storage = initial;
        FaceStore writer(storage, FaceStore::LegacyCrc{});
        assert(writer.load() == StoreHealth::kHealthy);
        assert(writer.enroll("u02", axis(1)).status == StoreSaveStatus::kOk);
        storage.at(kB, 48)[0] ^= 1;
        retag(storage.at(kB), 2 * kRecord);
        const auto before = storage.image;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kModelMismatch);
        blocked(store);
        assert(storage.image == before);
    }
    {
        auto storage = initial;
        std::fill_n(storage.at(kB), 1, 0);
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.inspect_slots()[1].state == SlotState::kCorrupt);
        assert(store.load() == StoreHealth::kHealthy);
        assert(store.inspect_slots()[1].state == SlotState::kEmpty);
        storage.cut({Op::kRead, kB, 0, 0});
        assert(store.reload() == StoreHealth::kIoError);
        blocked(store);
    }
}

void bounds_and_invariants() {
    const auto initial = one_sample();
    const auto check = [&](std::size_t offset, uint32_t value) {
        auto storage = initial;
        put(storage.at(kA, offset), value);
        retag(storage.at(kA), kRecord);
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kCorrupt);
        blocked(store);
    };
    check(44, UINT32_MAX);
    check(28, 33);
    check(kHeader, 2);
    check(kHeader + 4, 0x10003);
    check(kHeader + 72, 1);
    check(kHeader + 80, 0);
    check(kHeader + 80, 0x7fc00000);
    check(kHeader + 80, 0x3f000000);
    {
        auto storage = initial;
        put(storage.at(kMetaB, 8), UINT64_MAX);
        put(storage.at(kMetaB, 32), face_store_crc32(storage.at(kMetaB), 32));
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        assert(store.enroll("u02", axis(1)).status == StoreSaveStatus::kCounterExhausted);
        assert(store.wipe() == StoreSaveStatus::kCounterExhausted);
        blocked(store);
    }

    NorFlashMockStorage storage;
    FaceStore store(storage, FaceStore::LegacyCrc{});
    assert(store.load() == StoreHealth::kHealthy);
    for (std::size_t i = 0; i < kDefaultMaxTemplates; ++i) {
        assert(store.enroll("user" + std::to_string(i), axis(i)).status == StoreSaveStatus::kOk);
    }
    assert(store.reload() == StoreHealth::kHealthy && store.status().count == kDefaultMaxTemplates);
    assert(store.enroll("overflow", axis()).enrollment.status == EnrollStatus::kDatabaseFull);
    const std::array<uint8_t, 16> zero{};
    std::array<uint8_t, 16> blank{};
    blank.fill(0xff);
    assert(storage.write(kA, SIZE_MAX - 15, zero.data(), zero.size()) == StorageIoStatus::kNoSpace);
    assert(storage.erase(kA) == StorageIoStatus::kOk);
    assert(storage.write(kA, 0, zero.data(), zero.size()) == StorageIoStatus::kOk);
    assert(storage.write(kA, 0, blank.data(), blank.size()) == StorageIoStatus::kIoError);
}

void enroll_batch_atomic() {
    const std::array<Embedding, 5> batch{axis(10), axis(11), axis(12), axis(13), axis(14)};
    {
        NorFlashMockStorage storage;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        const auto before = store.status().generation;
        const auto result = store.enroll_batch("u01", batch.data(), batch.size());
        assert(result.status == StoreSaveStatus::kOk && result.enrollment == EnrollStatus::kOk);
        assert(result.first_template_id == 1 && result.count == 5);
        assert(store.status().generation == before + 1 && store.status().count == 5);
        assert(store.status().next_template_id == 6);
        FaceStore reloaded(storage, FaceStore::LegacyCrc{});
        assert(reloaded.load() == StoreHealth::kHealthy && reloaded.status().count == 5);
        for (std::size_t i = 0; i < batch.size(); ++i) {
            assert(reloaded.templates()[i].template_id == i + 1);
            assert(matched(reloaded, "u01", 10 + i));
        }
        assert(store.enroll_batch("u02", batch.data(), 0).status == StoreSaveStatus::kRejected);
        assert(store.enroll_batch("bad id", batch.data(), 5).enrollment ==
               EnrollStatus::kInvalidUserId);
    }
    const auto rejected = [&](FaceStore &store, NorFlashMockStorage &storage, std::string_view user,
                              const Embedding *embeddings, EnrollStatus expected) {
        const auto status = store.status();
        const auto bytes = storage.image;
        const auto result = store.enroll_batch(user, embeddings, 5);
        assert(result.status == StoreSaveStatus::kRejected && result.enrollment == expected);
        assert(result.count == 0 && result.first_template_id == 0);
        assert(store.status().count == status.count &&
               store.status().generation == status.generation);
        assert(storage.image == bytes);
    };
    {
        NorFlashMockStorage storage;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        for (std::size_t i = 0; i < 28; ++i)
            assert(store.enroll("user" + std::to_string(i), axis(i)).status ==
                   StoreSaveStatus::kOk);
        rejected(store, storage, "u_new", batch.data(), EnrollStatus::kDatabaseFull);
        // Đúng 28 + 4 = 32 vẫn được phép.
        assert(store.enroll_batch("u_new", batch.data(), 4).status == StoreSaveStatus::kOk);
        assert(store.status().count == kDefaultMaxTemplates);
    }
    {
        auto storage = one_sample();
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        rejected(store, storage, "u01", batch.data(), EnrollStatus::kUserLimit);
        auto broken = batch;
        broken[3] = Embedding{};
        rejected(store, storage, "u02", broken.data(), EnrollStatus::kInvalidEmbedding);
        broken[3][0] = std::numeric_limits<float>::quiet_NaN();
        rejected(store, storage, "u02", broken.data(), EnrollStatus::kInvalidEmbedding);
    }
    {
        auto storage = one_sample();
        put(storage.at(kA, 24), UINT32_MAX - 3);
        retag(storage.at(kA), kRecord);
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        rejected(store, storage, "u02", batch.data(), EnrollStatus::kIdExhausted);
        assert(store.enroll_batch("u02", batch.data(), 3).status == StoreSaveStatus::kOk);
        assert(store.status().next_template_id == UINT32_MAX);
    }
    // Mất điện giữa lúc ghi payload hoặc footer: kho cũ giữ nguyên, 0 mẫu mới lọt vào.
    const auto initial = one_sample();
    for (const auto fault :
         {NorFlashMockStorage::Fault{Op::kWrite, kB, kHeader, 3 * kRecord},
          NorFlashMockStorage::Fault{Op::kWrite, kB, kHeader + 6 * kRecord, 7}}) {
        auto storage = initial;
        FaceStore store(storage, FaceStore::LegacyCrc{});
        assert(store.load() == StoreHealth::kHealthy);
        storage.cut(fault);
        const auto result = store.enroll_batch("u02", batch.data(), batch.size());
        assert(result.status != StoreSaveStatus::kOk && result.count == 0);
        storage.reboot();
        assert(store.reload() == StoreHealth::kHealthy);
        assert(store.status().count == 1 && store.status().generation == 1);
        assert(matched(store, "u01"));
        for (std::size_t i = 0; i < batch.size(); ++i)
            assert(!matched(store, "u02", 10 + i));
    }
}

void parser_fuzz() {
    constexpr unsigned iterations = 2048;
    const auto initial = one_sample();
    std::mt19937 random(0x4b464442);
    for (unsigned i = 0; i < iterations; ++i) {
        auto storage = initial;
        auto *slot = storage.at(kA);
        for (unsigned change = 0; change < 1 + i % 4; ++change) {
            const auto offset = random() % (kHeader + kRecord + kFooter);
            slot[offset] ^= static_cast<uint8_t>(1u << (random() % 8));
        }
        if (i % 2 == 0) {
            retag(slot, kRecord);
        }
        FaceStore store(storage, FaceStore::LegacyCrc{});
        const auto health = store.load();
        if (health != StoreHealth::kHealthy) {
            blocked(store);
        } else {
            assert(store.status().count == 1);
        }
        assert(storage.erases == initial.erases && storage.writes == initial.writes);
    }
}
FaceKey golden_key() {
    FaceKey key{};
    for (std::size_t i = 0; i < key.size(); ++i)
        key[i] = static_cast<uint8_t>(i + 1);
    return key;
}

std::vector<uint8_t> hex(std::string_view encoded) {
    assert(encoded.size() % 2 == 0);
    std::vector<uint8_t> bytes;
    for (std::size_t i = 0; i < encoded.size(); i += 2)
        bytes.push_back(
            static_cast<uint8_t>(std::stoul(std::string(encoded.substr(i, 2)), nullptr, 16)));
    return bytes;
}

void rfc4231() {
    const auto check = [](std::vector<uint8_t> key, std::vector<uint8_t> msg,
                          std::string_view expected) {
        FaceMacStream stream;
        FaceTag tag;
        assert(stream.start(key.data(), key.size()));
        assert(stream.update(msg.data(), 1));
        assert(stream.update(msg.data() + 1, msg.size() - 1));
        assert(stream.finish(tag));
        const auto known = hex(expected);
        assert(face_tags_equal(known.data(), tag.data(), tag.size()));
        tag[0] ^= 1;
        assert(!face_tags_equal(known.data(), tag.data(), tag.size()));
    };
    check(std::vector<uint8_t>(20, 0x0b), hex("4869205468657265"),
          "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
    check(hex("4a656665"), hex("7768617420646f2079612077616e7420666f72206e6f7468696e673f"),
          "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    check(std::vector<uint8_t>(20, 0xaa), std::vector<uint8_t>(50, 0xdd),
          "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe");
    check(hex("0102030405060708090a0b0c0d0e0f10111213141516171819"), std::vector<uint8_t>(50, 0xcd),
          "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b");
}

constexpr auto kLogA = StoreRegion::kEventLogA;
constexpr auto kLogB = StoreRegion::kEventLogB;
using Evt = mqtt::FaceEventKind;
using Box = FaceEventOutbox;
using Out = FaceOutboxStatus;

mqtt::FaceEvent sample_event(uint32_t seq, Evt kind = Evt::kUnknown) {
    mqtt::FaceEvent event;
    event.kind = kind;
    event.id = {"boot-abc", seq};
    event.epoch = event.generation = 1;
    if (kind == Evt::kUnknown)
        event.score = 0.42;
    if (kind == Evt::kAmbiguous) {
        event.score = 0.75;
        event.margin = 0.03;
    }
    if (kind == Evt::kRecognized) {
        event.template_id = 1;
        event.user_id = "u01";
    }
    if (kind == Evt::kCommandResult) {
        event.command_id = "cmd-" + std::to_string(seq);
        event.command_type = mqtt::FaceCommandKind::kEnroll;
        event.outcome = mqtt::FaceOutcome::kCompleted;
        event.health = StoreHealth::kHealthy;
        event.template_id = 1;
        event.user_id = "u01";
        event.count = 1;
    }
    return event;
}

void golden(const char *path) {
    std::ifstream input(path);
    assert(input);
    const auto verify = [&](std::string_view name, const uint8_t *actual, std::size_t size) {
        std::string label, encoded;
        assert(input >> label >> encoded);
        const auto expected = hex(encoded);
        assert(label == name && expected.size() == size);
        assert(std::equal(expected.begin(), expected.end(), actual));
    };
    const auto key = golden_key();
    NorFlashMockStorage storage;
    FaceStore store(storage, FaceMacProvider(key));
    assert(store.load() == StoreHealth::kHealthy);
    assert(store.enroll("u01", axis(0)).status == StoreSaveStatus::kOk);
    verify("KFDM_A", storage.at(kMetaA), kFaceStoreMetaBytes);
    verify("KFDM_B", storage.at(kMetaB), kFaceStoreMetaBytes);
    verify("KFDB", storage.at(kA), kHeader);
    verify("RECORD", storage.at(kA, kHeader), kRecord);
    verify("KFCM", storage.at(kA, kHeader + kRecord), kFooter);

    FaceOutboxUsage usage;
    Box outbox(storage, FaceMacProvider(key), usage);
    assert(outbox.load({}) == Out::kOk);
    assert(outbox.enqueue(sample_event(1), {}, false) == Out::kOk);
    verify("KFEO", storage.at(kLogA), Box::record_bytes);
    assert(outbox.ack("boot-abc-1", {}) == Out::kOk);
    verify("ACK", storage.at(kLogA, Box::body_bytes), Box::marker_bytes);
    const auto writes = storage.writes;
    assert(outbox.ack("boot-abc-1", {}) == Out::kOk && storage.writes == writes);
    std::string extra;
    assert(!(input >> extra));
}

NorFlashMockStorage empty_b4() {
    NorFlashMockStorage storage;
    uint64_t seq = 0;
    for (const auto region : {kMetaA, kMetaB}) {
        auto *bytes = storage.at(region);
        std::fill_n(bytes, kFaceStoreMetaBytes, 0);
        std::copy_n("KFDM", 4, bytes);
        bytes[4] = 1;
        face_binary::put_le(bytes + 8, ++seq);
        face_binary::put_le(bytes + 16, uint64_t{7});
        put(bytes + 32, face_store_crc32(bytes, 32));
    }
    return storage;
}

void migrate_b4() {
    const auto key = golden_key();
    const FaceMacProvider mac(key);
    for (const auto &fault : {NorFlashMockStorage::Fault{Op::kWrite, kMetaA, 0, 32},
                              {Op::kErase, kMetaB, 0, 0},
                              {Op::kWrite, kMetaB, 0, 48},
                              {Op::kRead, kMetaB, 0, kFaceStoreMetaBytes}}) {
        auto storage = empty_b4();
        FaceStore first(storage, mac);
        // Lỗi đọc ban đầu chỉ xác nhận đường I/O, các lỗi còn lại cắt giao dịch migrate.
        storage.cut(fault);
        const auto status = first.load();
        assert(status ==
               (fault.op == Op::kRead ? StoreHealth::kIoError : StoreHealth::kCommitUnknown));
        storage.reboot();
        FaceStore resumed(storage, mac);
        assert(resumed.load() == StoreHealth::kHealthy && resumed.status().store_epoch == 7);
        assert(storage.at(kMetaA)[6] == 1 && storage.at(kMetaB)[6] == 1);
        assert(resumed.status().generation == 0 && resumed.status().count == 0);
    }

    // Kho B4 thật sau wipe(): bản metadata cũ hơn giữ (epoch-1, old_gen, wipe_pending=true).
    for (const bool cut_mid_migration : {false, true}) {
        auto storage = empty_b4();
        {
            FaceStore legacy(storage, FaceStore::LegacyCrc{});
            assert(legacy.load() == StoreHealth::kHealthy);
            assert(legacy.enroll("u01", axis(0)).status == StoreSaveStatus::kOk);
            assert(legacy.wipe() == StoreSaveStatus::kOk);
            assert(legacy.status().store_epoch == 8 && legacy.status().generation == 0);
        }
        assert(storage.at(kMetaA)[7] != storage.at(kMetaB)[7]);
        if (cut_mid_migration) {
            FaceStore first(storage, mac);
            storage.cut({Op::kErase, kMetaA, 0, 0});
            const auto first_health = first.load();
            assert(first_health == StoreHealth::kCommitUnknown ||
                   first_health == StoreHealth::kHealthy);
            storage.reboot();
        }
        FaceStore migrated(storage, mac);
        assert(migrated.load() == StoreHealth::kHealthy);
        assert(migrated.status().store_epoch == 8 && migrated.status().generation == 0);
        assert(migrated.status().count == 0);
        assert(storage.at(kMetaA)[6] == 1 && storage.at(kMetaB)[6] == 1);
    }

    for (bool enrolled : {false, true}) {
        auto storage = empty_b4();
        if (enrolled) {
            FaceStore legacy(storage, FaceStore::LegacyCrc{});
            assert(legacy.load() == StoreHealth::kHealthy);
            assert(legacy.enroll("u01", axis(0)).status == StoreSaveStatus::kOk);
        } else {
            storage.at(kB, kFaceStoreSectorBytes)[0] = 0;
        }
        FaceStore store(storage, mac);
        assert(store.load() == StoreHealth::kLegacyMigrationRequired);
        blocked(store);
        const auto before = storage.image;
        assert(store.wipe() == StoreSaveStatus::kStoreUnhealthy && storage.image == before);
        storage.cut({Op::kErase, kB, 0, 128});
        assert(store.wipe(true) == StoreSaveStatus::kCleanupFailed);
        storage.reboot();
        FaceStore pending(storage, mac);
        assert(pending.load() == StoreHealth::kWipePending);
        assert(pending.wipe(true) == StoreSaveStatus::kOk);
        assert(pending.load() == StoreHealth::kHealthy && pending.status().store_epoch == 8);
        assert(storage.at(kMetaA)[6] == 1 && storage.at(kMetaB)[6] == 1);
    }

    auto storage = empty_b4();
    FaceStore missing(storage, FaceMacProvider{});
    assert(missing.load() == StoreHealth::kKeyMissing);
    const auto legacy = storage.image;
    assert(missing.wipe(true) == StoreSaveStatus::kStoreUnhealthy && storage.image == legacy);
    FaceStore store(storage, mac);
    assert(store.load() == StoreHealth::kHealthy);
    FaceStore downgrade(storage, FaceStore::LegacyCrc{});
    assert(downgrade.load() == StoreHealth::kCorrupt);
    const auto authenticated = storage.image;
    assert(missing.load() == StoreHealth::kKeyMissing);
    blocked(missing);
    assert(missing.wipe(true) == StoreSaveStatus::kStoreUnhealthy &&
           storage.image == authenticated);
    storage.image = legacy;
    assert(store.load() == StoreHealth::kCorrupt);
    FaceStore durable_floor(storage, FaceMacProvider(key, true));
    assert(durable_floor.load() == StoreHealth::kCorrupt);
    assert(durable_floor.wipe(true) == StoreSaveStatus::kStoreUnhealthy && storage.image == legacy);
}

void encrypted_store() {
    assert(face_cipher_self_test());
    const auto key = golden_key();
    const FaceMacProvider mac(key);
    FaceKey aes = key;
    aes[0] ^= 1;
    NorFlashMockStorage flash;
    FaceStore old(flash, mac);
    assert(old.load() == StoreHealth::kHealthy);
    assert(old.enroll("OLD", axis()).status == StoreSaveStatus::kOk);
    FaceStore store(flash, mac, {}, {}, &aes);
    assert(store.load() == StoreHealth::kHealthy);
    assert(store.status().count == 0 && store.status().store_epoch == 2);
    assert(store.match(axis()).match.status == MatchStatus::kUnknown);
    assert(store.enroll("CANARY-TEST", axis()).status == StoreSaveStatus::kOk);
    assert(store.reload() == StoreHealth::kHealthy && matched(store, "CANARY-TEST"));
    const std::string needle = "CANARY-TEST";
    assert(std::search(flash.image.begin(), flash.image.end(), needle.begin(), needle.end()) ==
           flash.image.end());
    FaceStore wrong(flash, mac, {}, {}, &key);
    assert(wrong.load() == StoreHealth::kCorrupt);
    blocked(wrong);
    std::set<std::array<uint8_t, 12>> seen;
    std::array<uint8_t, kRecord> plain{}, out{};
    std::array<uint8_t, 144> aad{};
    plain.fill(42);
    SealedFace sealed{};
    for (int i = 0; i < 10000; i++) {
        assert(seal_face(aes, aad.data(), plain.data(), sealed));
        assert(seen.insert(sealed.nonce).second);
    }
    assert(open_face(aes, aad.data(), sealed, out.data()) && out == plain);
    auto corrupt = [&](uint8_t &b) {
        b ^= 1;
        out.fill(77);
        assert(!open_face(aes, aad.data(), sealed, out.data()));
        assert(std::all_of(out.begin(), out.end(), [](uint8_t x) { return x == 0; }));
        b ^= 1;
    };
    for (auto &b : sealed.data)
        corrupt(b);
    for (auto &b : sealed.tag)
        corrupt(b);
    for (auto &b : sealed.nonce)
        corrupt(b);
    for (auto &b : aad)
        corrupt(b);
    const auto footer = kHeader + 2 * sizeof(SealedFace);
    for (size_t pos = 0; pos <= footer + kFooter; pos++) {
        auto copy = flash;
        FaceStore attempt(copy, mac, {}, {}, &aes);
        assert(attempt.load() == StoreHealth::kHealthy);
        const auto offset = pos < kHeader          ? 0
                            : pos < kHeader + 4096 ? kHeader
                            : pos < footer         ? kHeader + 4096
                                                   : footer;
        copy.cut({Op::kWrite, kB, offset, pos - offset});
        assert(attempt.enroll("second", axis(1)).status != StoreSaveStatus::kOk &&
               copy.powered_off);
        copy.reboot();
        FaceStore reboot(copy, mac, {}, {}, &aes);
        assert(reboot.load() == StoreHealth::kHealthy);
        assert(matched(reboot, "CANARY-TEST"));
        assert(reboot.status().count == (pos == footer + kFooter ? 2 : 1));
        assert(matched(reboot, "second", 1) == (pos == footer + kFooter));
    }
    for (size_t i = 1; i < kDefaultMaxTemplates; i++)
        assert(store.enroll("user" + std::to_string(i), axis(i)).status == StoreSaveStatus::kOk);
    assert(store.reload() == StoreHealth::kHealthy && store.status().count == 32);
    assert(store.enroll("extra", axis(33)).status == StoreSaveStatus::kRejected);
}

void hmac_tamper_and_power_loss() {
    const auto key = golden_key();
    const FaceMacProvider mac(key);
    NorFlashMockStorage initial;
    FaceStore original(initial, mac);
    assert(original.load() == StoreHealth::kHealthy);
    assert(original.enroll("u01", axis(0)).status == StoreSaveStatus::kOk);
    assert(original.enroll("u02", axis(1)).status == StoreSaveStatus::kOk);
    for (const auto &change : {std::pair{kB, kHeader + 81},
                               {kB, 8},
                               {kB, 48},
                               {kMetaA, 32},
                               {kB, kHeader + 2 * kRecord + 33}}) {
        auto storage = initial;
        storage.at(change.first, change.second)[0] ^= 1;
        FaceStore store(storage, mac);
        assert(store.load() == StoreHealth::kCorrupt);
        blocked(store);
    }

    NorFlashMockStorage twin;
    FaceStore alternative(twin, mac);
    assert(alternative.load() == StoreHealth::kHealthy);
    assert(alternative.enroll("u01", axis(0)).status == StoreSaveStatus::kOk);
    assert(alternative.enroll("u03", axis(2)).status == StoreSaveStatus::kOk);
    auto mixed = initial;
    const auto footer = kHeader + 2 * kRecord;
    std::copy_n(twin.at(kB, footer), kFooter, mixed.at(kB, footer));
    FaceStore spliced(mixed, mac);
    assert(spliced.load() == StoreHealth::kCorrupt);
    blocked(spliced);

    const auto new_footer = kHeader + 3 * kRecord;
    for (const auto &fault : {NorFlashMockStorage::Fault{Op::kErase, kA, 0, 256},
                              {Op::kWrite, kA, 0, 80},
                              {Op::kWrite, kA, kHeader, 2048},
                              {Op::kRead, kA, kHeader, 0},
                              {Op::kWrite, kA, new_footer, 32},
                              {Op::kRead, kA, new_footer, 0},
                              {Op::kWrite, kA, new_footer, kFooter},
                              {Op::kErase, kMetaB, 0, 32},
                              {Op::kWrite, kMetaB, 0, 45}}) {
        auto storage = initial;
        FaceStore store(storage, mac);
        assert(store.load() == StoreHealth::kHealthy);
        storage.cut(fault);
        assert(store.enroll("u03", axis(2)).status != StoreSaveStatus::kOk);
        storage.reboot();
        FaceStore reboot(storage, mac);
        assert(reboot.load() == StoreHealth::kHealthy);
        const bool committed =
            fault.region == kMetaB ||
            (fault.op == Op::kWrite && fault.offset == new_footer && fault.bytes == kFooter);
        assert(reboot.status().count == (committed ? 3 : 2));
        assert(matched(reboot, "u01"));
    }
    auto storage = initial;
    FaceStore store(storage, mac);
    assert(store.load() == StoreHealth::kHealthy);
    storage.cut({Op::kErase, kB, 0, 1024});
    assert(store.remove_user("u02").status == StoreSaveStatus::kCleanupFailed);
    storage.reboot();
    FaceStore reboot(storage, mac);
    assert(reboot.load() == StoreHealth::kHealthy && reboot.status().count == 1);
    assert(reboot.inspect_slots()[1].state == SlotState::kEmpty);
}

void outbox_replay_and_limits() {
    const auto key = golden_key();
    const FaceMacProvider mac(key);
    NorFlashMockStorage storage;
    FaceOutboxUsage usage;
    Box outbox(storage, mac, usage);
    const FaceOutboxClock unsynced{};
    assert(outbox.load(unsynced) == Out::kOk && outbox.fully_acked());
    std::array<std::string, 10> expected;
    constexpr std::array<Evt, 5> kinds{Evt::kDeviceTest, Evt::kUnknown, Evt::kAmbiguous,
                                       Evt::kRecognized, Evt::kCommandResult};
    for (uint32_t i = 1; i <= expected.size(); ++i) {
        auto event = sample_event(i, kinds[(i - 1) % kinds.size()]);
        if (i % 2 == 0)
            event.timestamp = 100000;
        expected[i - 1] = mqtt::face_event("kit-01", event);
        assert(!expected[i - 1].empty());
        assert(outbox.enqueue(event, unsynced, false) == Out::kOk);
    }
    Box reboot(storage, mac, usage);
    const FaceOutboxClock synced{20, 100100};
    assert(reboot.load(synced) == Out::kOk && reboot.pending(synced) == 10 &&
           !reboot.fully_acked());
    for (std::size_t i = 0; i < expected.size(); ++i) {
        const auto event = reboot.due(synced);
        assert(event && mqtt::face_event("kit-01", *event) == expected[event->id.seq - 1]);
        assert(reboot.ack(event->id.wire(), synced) == Out::kOk);
    }
    assert(reboot.pending(synced) == 0 && reboot.fully_acked() && !reboot.due(synced));
    assert(reboot.reclaim(synced) == Out::kOk);
    assert(reboot.enqueue(sample_event(11), synced, false) == Out::kOk);
    assert((face_binary::get_le<uint64_t>(storage.at(kLogA, 12)) >> 32) == 11);

    NorFlashMockStorage full_storage;
    Box full(full_storage, mac, usage);
    assert(full.load({}) == Out::kOk);
    for (uint32_t i = 1; i <= 28; ++i)
        assert(full.enqueue(sample_event(i), {}, true) == Out::kOk);
    assert(full.enqueue(sample_event(29), {}, true) == Out::kFull && full.dropped() == 1);
    for (uint32_t i = 29; i <= 32; ++i) {
        const auto writes = full_storage.writes;
        assert(full.reserve_result({}) == Out::kOk && full_storage.writes == writes);
        assert(full.enqueue(sample_event(i, Evt::kCommandResult), {}, false) == Out::kOk);
    }
    assert(full.reserve_result({}) == Out::kFull && full.needs_reclaim());
    assert(full.enqueue(sample_event(33, Evt::kCommandResult), {}, false) == Out::kFull);
    assert(full.enqueue(sample_event(33), {}, false) == Out::kFull && full.pending({}) == 32);
    assert(full.dropped() == 2 && full.due({})->kind == Evt::kCommandResult);
}

void outbox_batch_round_trip() {
    const auto key = golden_key();
    const FaceMacProvider mac(key);
    NorFlashMockStorage storage;
    FaceOutboxUsage usage;
    Box outbox(storage, mac, usage);
    const FaceOutboxClock synced{20, 100100};
    assert(outbox.load(synced) == Out::kOk);
    auto batch = sample_event(1, Evt::kCommandResult);
    batch.template_id = 11;
    batch.count = 5;
    batch.enrolled_count = 5;
    const auto single = sample_event(2, Evt::kCommandResult);
    const auto batch_wire = mqtt::face_event("kit-01", batch);
    assert(batch_wire.find(R"("template_ids":[11,12,13,14,15])") != batch_wire.npos);
    assert(outbox.enqueue(batch, synced, false) == Out::kOk);
    assert(outbox.enqueue(single, synced, false) == Out::kOk);
    auto invalid = sample_event(3, Evt::kCommandResult);
    invalid.enrolled_count = 5;
    invalid.removed = 1;
    assert(outbox.enqueue(invalid, synced, false) != Out::kOk);

    Box reboot(storage, mac, usage);
    assert(reboot.load(synced) == Out::kOk && reboot.pending(synced) == 2);
    const auto first = reboot.due(synced);
    assert(first && first->enrolled_count == 5 && first->template_id == 11u);
    assert(mqtt::face_event("kit-01", *first) == batch_wire);
    assert(reboot.ack(first->id.wire(), synced) == Out::kOk);
    const auto second = reboot.due(synced);
    assert(second && second->enrolled_count == 0 && !second->removed);
    assert(mqtt::face_event("kit-01", *second).find("template_ids") == std::string::npos);
}

void outbox_power_loss() {
    const auto key = golden_key();
    const FaceMacProvider mac(key);
    NorFlashMockStorage initial;
    FaceOutboxUsage usage;
    Box outbox(initial, mac, usage);
    assert(outbox.load({}) == Out::kOk);
    for (uint32_t i = 1; i <= 17; ++i)
        assert(outbox.enqueue(sample_event(i), {}, true) == Out::kOk);
    for (uint32_t i = 2; i <= 16; ++i)
        assert(outbox.ack("boot-abc-" + std::to_string(i), {}) == Out::kOk);
    for (const auto &fault : {NorFlashMockStorage::Fault{Op::kWrite, kLogB, 256, 112},
                              {Op::kRead, kLogB, 256, 32},
                              {Op::kErase, kLogA, 0, 4096 / 2}}) {
        auto storage = initial;
        Box run(storage, mac, usage);
        assert(run.load({}) == Out::kOk);
        storage.cut(fault);
        assert(run.reclaim({}) == Out::kIoError);
        storage.reboot();
        Box reboot(storage, mac, usage);
        assert(reboot.load({}) == Out::kOk && reboot.pending({}) == 2);
        const auto event = reboot.due({});
        assert(event && event->id.seq == 1 && !event->timestamp && event->score == 0.42);
        assert(reboot.ack(event->id.wire(), {}) == Out::kOk);
        assert(reboot.reclaim({}) == Out::kOk);
        Box final(storage, mac, usage);
        assert(final.load({}) == Out::kOk && final.pending({}) == 1);
        assert(final.due({})->id.seq == 17);
    }

    auto storage = initial;
    Box marker(storage, mac, usage);
    assert(marker.load({}) == Out::kOk);
    storage.cut({Op::kWrite, kLogA, Box::body_bytes, 8});
    assert(marker.ack("boot-abc-1", {}) == Out::kIoError);
    storage.reboot();
    Box resumed(storage, mac, usage);
    assert(resumed.load({}) == Out::kOk && resumed.pending({}) == 2);
    assert(resumed.ack("boot-abc-1", {}) == Out::kOk);
    assert(resumed.ack("boot-abc-1", {}) == Out::kOk && resumed.pending({}) == 1);
    assert(resumed.reclaim({}) == Out::kOk);
    Box final(storage, mac, usage);
    assert(final.load({}) == Out::kOk && final.pending({}) == 1);
}

void outbox_retry_ttl_and_catalog() {
    const auto key = golden_key();
    const FaceMacProvider mac(key);
    NorFlashMockStorage storage;
    FaceOutboxUsage usage;
    Box outbox(storage, mac, usage, 2);
    assert(outbox.load({}) == Out::kOk);
    auto event = sample_event(1);
    event.timestamp = 100;
    assert(outbox.enqueue(event, {0, 100}, false) == Out::kOk);
    uint64_t now = 0;
    for (auto step : {5000U, 10000U, 20000U, 30000U, 60000U, 60000U, 60000U}) {
        assert(outbox.due({now, 100}));
        now += step;
        assert(!outbox.due({now - 1, 100}));
    }
    assert(outbox.ack(event.id.wire(), {now, 100}) == Out::kOk);
    assert(outbox.enqueue(sample_event(2), {now, 100}, false) == Out::kOk);
    assert(outbox.enqueue(sample_event(3), {now, 100}, false) == Out::kRateLimited);
    assert(outbox.enqueue(sample_event(3, Evt::kCommandResult), {now, 100}, false) == Out::kOk);
    assert(outbox.pending({now + Box::lifetime_ms, 100}) == 0);
    FaceOutboxUsage cold_usage;
    Box cold(storage, mac, cold_usage, 2);
    assert(cold.load({0, 100}) == Out::kOk);
    assert(cold.enqueue(sample_event(4), {0, 100}, false) == Out::kRateLimited);
    assert(cold.enqueue(sample_event(4), {now + Box::lifetime_ms, 86500}, false) == Out::kOk);

    auto dated = sample_event(5, Evt::kCommandResult);
    dated.timestamp = 100000;
    assert(cold.enqueue(dated, {now + Box::lifetime_ms, 100000}, true) == Out::kOk);
    Box reboot(storage, mac, usage);
    assert(reboot.load({0, 100000 + 86400}) == Out::kOk);
    assert(reboot.pending({0, 100000 + 86400}) == 3);
    assert(reboot.ack(dated.id.wire(), {0, 100000 + 86400}) == Out::kInvalid);

    FaceCatalogDelivery catalog;
    mqtt::FaceCatalog page;
    page.command_id = "sync";
    page.epoch = page.generation = 1;
    mqtt::FaceEventIds ids("boot-catalog");
    const auto id1 = *ids.next();
    const auto id2 = *ids.next();
    assert(catalog.replace("kit-01", id1, {}, page, 0, 120000));
    const auto payload = std::string(catalog.due(0, 1, 1));
    assert(!payload.empty() && payload.find(id1.wire()) != payload.npos);
    assert(catalog.due(4999, 1, 1).empty() && catalog.due(5000, 1, 1) == payload);
    assert(catalog.replace("kit-01", id2, {}, page, 6000, 120000));
    assert(!catalog.ack(id1.wire(), 6000) &&
           catalog.due(6000, 1, 1).find(id2.wire()) != payload.npos);
    assert(catalog.due(11000, 1, 2).empty() && !catalog.ack(id2.wire(), 11000));
    assert(catalog.replace("kit-01", *ids.next(), {}, page, 12000, 1000));
    assert(catalog.due(13000, 1, 1).empty());
    const auto id4 = *ids.next();
    assert(catalog.replace("kit-01", id4, {}, page, 15000, 1000));
    assert(catalog.ack(id4.wire(), 15000) && catalog.due(15000, 1, 1).empty());
}

} // namespace

int main(int argc, char **argv) {
    assert(argc == 2);
    crc_and_round_trip();
    deletion_and_stamps();
    rollback_guard();
    interrupted_delete_and_lost_metadata();
    corrupt_committed_successor();
    prepare_failure();
    uncertain_commit();
    partial_wipe();
    conflicts_and_model();
    bounds_and_invariants();
    enroll_batch_atomic();
    parser_fuzz();
    rfc4231();
    golden(argv[1]);
    migrate_b4();
    hmac_tamper_and_power_loss();
    encrypted_store();
    std::puts("MH-H01..09 AES-256-GCM, 10000 nonce, 32 mẫu và mất điện từng byte PASS");
    outbox_replay_and_limits();
    outbox_batch_round_trip();
    outbox_power_loss();
    outbox_retry_ttl_and_catalog();
    std::puts("FaceStore/KFEO B5.1 PASS (4 vector RFC, 7 vector nhị phân, 5 nhóm hành vi)");
    std::puts("FaceStore B4 PASS (NOR, T10–T20/T24, 2048 mẫu fuzz)");
}
