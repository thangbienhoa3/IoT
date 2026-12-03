#include "face_store.hpp"

#include <algorithm>
#include <cassert>
#include <cstdio>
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
    FaceStore store(storage);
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
    FaceStore restored(storage);
    assert(restored.load() == StoreHealth::kHealthy);
    assert(restored.status().slot == DataSlot::kA && restored.status().store_epoch == 1);
    assert(restored.status().next_template_id == 2 && matched(restored, "u01"));
}

void deletion_and_stamps() {
    auto storage = one_sample();
    FaceStore store(storage);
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
    FaceStore store(storage);
    assert(store.load() == StoreHealth::kHealthy);
    storage.cut({Op::kErase, kA, 0, 0});
    assert(store.remove_user("u01").status == StoreSaveStatus::kCleanupFailed);
    blocked(store);
    // Thao tác xóa đã commit, nhưng lần dọn slot cũ bị cắt điện trước byte đầu tiên.
    auto recover_storage = storage;
    recover_storage.reboot();
    FaceStore recovery(recover_storage);
    assert(recovery.load() == StoreHealth::kHealthy);
    bool erased = false;
    assert(recover_storage.is_region_erased(kA, erased) == StorageIoStatus::kOk && erased);
    assert(!matched(recovery, "u01"));
    *recover_storage.at(kB, 0) ^= 1;
    assert(recovery.reload() == StoreHealth::kCorrupt);
    blocked(recovery);

    storage.reboot();
    *storage.at(kB, 0) ^= 1;
    FaceStore rebooted(storage);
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
    FaceStore store(storage);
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
    FaceStore without_meta(orphan);
    assert(without_meta.load() == StoreHealth::kCorrupt);
    blocked(without_meta);
    assert(orphan.image == bytes);
}

void corrupt_committed_successor() {
    auto storage = one_sample();
    FaceStore store(storage);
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
        FaceStore store(storage);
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
        FaceStore store(storage);
        assert(store.load() == StoreHealth::kHealthy);
        storage.cut(fault);
        assert(store.enroll("u02", axis(1)).status == StoreSaveStatus::kIoError);
        assert(store.status().next_template_id == 2 && matched(store, "u01"));
        storage.reboot();
        assert(store.reload() == StoreHealth::kHealthy && matched(store, "u01"));
    }
    FaceStore store(initial);
    assert(store.load() == StoreHealth::kHealthy);
    initial.cut({Op::kWrite, kB, 0, 0, StorageIoStatus::kNoSpace});
    assert(store.remove_template(1).status == StoreSaveStatus::kNoSpace && matched(store, "u01"));
}

void uncertain_commit() {
    const auto initial = one_sample();
    for (std::size_t bytes = 0; bytes <= kFooter; ++bytes) {
        auto storage = initial;
        FaceStore store(storage);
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
        FaceStore store(storage);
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
        FaceStore store(storage);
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
        FaceStore store(storage);
        assert(store.load() == StoreHealth::kCorrupt);
        blocked(store);
    }
    {
        auto storage = initial;
        FaceStore writer(storage);
        assert(writer.load() == StoreHealth::kHealthy);
        assert(writer.enroll("u02", axis(1)).status == StoreSaveStatus::kOk);
        storage.at(kB, 48)[0] ^= 1;
        retag(storage.at(kB), 2 * kRecord);
        const auto before = storage.image;
        FaceStore store(storage);
        assert(store.load() == StoreHealth::kModelMismatch);
        blocked(store);
        assert(storage.image == before);
    }
    {
        auto storage = initial;
        std::fill_n(storage.at(kB), 1, 0);
        FaceStore store(storage);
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
        FaceStore store(storage);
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
        FaceStore store(storage);
        assert(store.load() == StoreHealth::kHealthy);
        assert(store.enroll("u02", axis(1)).status == StoreSaveStatus::kCounterExhausted);
        assert(store.wipe() == StoreSaveStatus::kCounterExhausted);
        blocked(store);
    }

    NorFlashMockStorage storage;
    FaceStore store(storage);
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
        FaceStore store(storage);
        const auto health = store.load();
        if (health != StoreHealth::kHealthy) {
            blocked(store);
        } else {
            assert(store.status().count == 1);
        }
        assert(storage.erases == initial.erases && storage.writes == initial.writes);
    }
}
} // namespace

int main() {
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
    parser_fuzz();
    std::puts("FaceStore B4 PASS (NOR, T10–T20/T24, 2048 mẫu fuzz)");
}
