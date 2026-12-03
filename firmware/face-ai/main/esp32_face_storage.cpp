#include "esp32_face_storage.hpp"

#if CONFIG_FACE_SMOKE_B4
#include <algorithm>

namespace {
using kit::StorageIoStatus;

StorageIoStatus io_status(esp_err_t result) {
    return result == ESP_OK ? StorageIoStatus::kOk : StorageIoStatus::kIoError;
}
} // namespace

Esp32FlashFaceStorage::Esp32FlashFaceStorage() {
    constexpr auto subtype = static_cast<esp_partition_subtype_t>(0x40);
    const auto *partition =
        esp_partition_find_first(ESP_PARTITION_TYPE_DATA, subtype, "face_store");
    if (partition && partition->address == 0xfc0000 &&
        partition->size >= kit::kFaceStorePartitionBytes &&
        partition->erase_size == kit::kFaceStoreSectorBytes && !partition->readonly) {
        partition_ = partition;
    }
}

bool Esp32FlashFaceStorage::contains(kit::StoreRegion region, std::size_t offset, std::size_t size,
                                     std::size_t alignment) const {
    const auto layout = kit::face_store_region(region);
    return size != 0 && offset % alignment == 0 && size % alignment == 0 && offset <= layout.size &&
           size <= layout.size - offset && layout.offset <= kit::kFaceStorePartitionBytes &&
           layout.size <= kit::kFaceStorePartitionBytes - layout.offset;
}

StorageIoStatus Esp32FlashFaceStorage::read(kit::StoreRegion region, std::size_t offset,
                                            uint8_t *out, std::size_t size) {
    if (!partition_ || !out) {
        return StorageIoStatus::kIoError;
    }
    if (!contains(region, offset, size, kit::kFaceStoreAlignment)) {
        return StorageIoStatus::kNoSpace;
    }
    return io_status(
        esp_partition_read(partition_, kit::face_store_region(region).offset + offset, out, size));
}

StorageIoStatus Esp32FlashFaceStorage::write(kit::StoreRegion region, std::size_t offset,
                                             const uint8_t *data, std::size_t size) {
    if (!partition_ || !data) {
        return StorageIoStatus::kIoError;
    }
    if (!contains(region, offset, size, kit::kFaceStoreAlignment)) {
        return StorageIoStatus::kNoSpace;
    }
    return io_status(esp_partition_write(partition_, kit::face_store_region(region).offset + offset,
                                         data, size));
}

StorageIoStatus Esp32FlashFaceStorage::erase_sectors(kit::StoreRegion region, std::size_t offset,
                                                     std::size_t size) {
    if (!partition_) {
        return StorageIoStatus::kIoError;
    }
    if (!contains(region, offset, size, kit::kFaceStoreSectorBytes)) {
        return StorageIoStatus::kNoSpace;
    }
    return io_status(esp_partition_erase_range(
        partition_, kit::face_store_region(region).offset + offset, size));
}

StorageIoStatus Esp32FlashFaceStorage::erase(kit::StoreRegion region) {
#if CONFIG_FACE_SMOKE_B4 && CONFIG_FACE_B4_FAULT_INJECTION
    if (fail_wipe_second_erase_ && region == kit::StoreRegion::kSlotB) {
        return StorageIoStatus::kIoError;
    }
#endif
    return erase_sectors(region, 0, kit::face_store_region(region).size);
}

StorageIoStatus Esp32FlashFaceStorage::is_region_erased(kit::StoreRegion region, bool &erased) {
    erased = false;
    if (!partition_) {
        return StorageIoStatus::kIoError;
    }
    const auto layout = kit::face_store_region(region);
    if (!contains(region, 0, layout.size, kit::kFaceStoreAlignment)) {
        return StorageIoStatus::kNoSpace;
    }
    for (std::size_t offset = 0; offset < layout.size; offset += buffer_.size()) {
        const auto size = std::min(buffer_.size(), layout.size - offset);
        // Byte đã xóa có giá trị 0xFF trước giải mã flash.
        const auto result =
            esp_partition_read_raw(partition_, layout.offset + offset, buffer_.data(), size);
        if (result != ESP_OK) {
            return io_status(result);
        }
        if (!std::all_of(buffer_.begin(), buffer_.begin() + size,
                         [](uint8_t byte) { return byte == 0xff; })) {
            return StorageIoStatus::kOk;
        }
    }
    erased = true;
    return StorageIoStatus::kOk;
}

#if CONFIG_FACE_SMOKE_B4 && CONFIG_FACE_B4_FAULT_INJECTION
namespace {
using Header = std::array<uint8_t, kit::kFaceStoreHeaderBytes>;
using Footer = std::array<uint8_t, kit::kFaceStoreFooterBytes>;
constexpr std::size_t kHeaderTag = 176;
constexpr std::size_t kFooterTag = 32;

constexpr kit::StoreRegion to_region(kit::DataSlot slot) {
    return slot == kit::DataSlot::kA ? kit::StoreRegion::kSlotA : kit::StoreRegion::kSlotB;
}

uint32_t read_u32(const uint8_t *source) {
    uint32_t value = 0;
    for (unsigned i = 0; i < 4; ++i) {
        value |= uint32_t{source[i]} << (8 * i);
    }
    return value;
}

void write_little_endian(uint8_t *destination, uint64_t value, unsigned bytes) {
    for (unsigned i = 0; i < bytes; ++i) {
        destination[i] = static_cast<uint8_t>(value);
        value >>= 8;
    }
}

bool read_commit(Esp32FlashFaceStorage &storage, kit::StoreRegion region, Header &header,
                 Footer &footer, std::size_t &footer_offset) {
    if (storage.read(region, 0, header.data(), header.size()) != StorageIoStatus::kOk ||
        !std::equal(header.begin(), header.begin() + 4, "KFDB") || header[6] != 0 ||
        read_u32(header.data() + kHeaderTag) != kit::face_store_crc32(header.data(), kHeaderTag)) {
        return false;
    }
    const auto payload_bytes = read_u32(header.data() + 44);
    if (payload_bytes > kit::kFaceStoreSlotBytes - header.size() - footer.size()) {
        return false;
    }
    footer_offset = header.size() + payload_bytes;
    if (storage.read(region, footer_offset, footer.data(), footer.size()) != StorageIoStatus::kOk ||
        !std::equal(footer.begin(), footer.begin() + 4, "KFCM") || footer[6] != 0 ||
        footer[7] != 1) {
        return false;
    }
    const auto crc = kit::face_store_crc32(footer.data(), kFooterTag);
    return read_u32(footer.data() + kFooterTag) ==
           kit::face_store_crc32(header.data() + kHeaderTag, 32, crc);
}
} // namespace

bool Esp32FlashFaceStorage::rewrite_for_fault(kit::StoreRegion region, std::size_t offset,
                                              const uint8_t *data, std::size_t size) {
    if (!contains(region, offset, size, kit::kFaceStoreAlignment)) {
        return false;
    }
    static_assert(kit::kFaceStoreChunkBytes == kit::kFaceStoreSectorBytes);
    while (size != 0) {
        const auto within_sector = offset % buffer_.size();
        const auto sector_offset = offset - within_sector;
        const auto length = std::min(size, buffer_.size() - within_sector);
        if (read(region, sector_offset, buffer_.data(), buffer_.size()) != StorageIoStatus::kOk) {
            return false;
        }
        std::copy_n(data, length, buffer_.begin() + within_sector);
        if (erase_sectors(region, sector_offset, buffer_.size()) != StorageIoStatus::kOk ||
            write(region, sector_offset, buffer_.data(), buffer_.size()) != StorageIoStatus::kOk) {
            return false;
        }
        offset += length;
        data += length;
        size -= length;
    }
    return true;
}

bool Esp32FlashFaceStorage::inject_corrupt_slot(kit::DataSlot slot) {
    if (slot == kit::DataSlot::kNone) {
        return false;
    }
    const auto region = to_region(slot);
    Header header{};
    Footer footer{};
    std::size_t offset = 0;
    if (!read_commit(*this, region, header, footer, offset)) {
        return false;
    }
    footer[kFooterTag] ^= 1;
    return rewrite_for_fault(region, offset, footer.data(), footer.size());
}

bool Esp32FlashFaceStorage::inject_model_mismatch_valid_crc(kit::DataSlot slot) {
    if (slot == kit::DataSlot::kNone) {
        return false;
    }
    const auto region = to_region(slot);
    Header header{};
    Footer footer{};
    std::size_t offset = 0;
    if (!read_commit(*this, region, header, footer, offset) ||
        !std::equal(kit::kDefaultMfnS8V1Sha256.begin(), kit::kDefaultMfnS8V1Sha256.end(),
                    header.begin() + 48)) {
        return false;
    }
    header[48] ^= 1;
    write_little_endian(header.data() + kHeaderTag,
                        kit::face_store_crc32(header.data(), kHeaderTag), 4);
    const auto crc = kit::face_store_crc32(footer.data(), kFooterTag);
    write_little_endian(footer.data() + kFooterTag,
                        kit::face_store_crc32(header.data() + kHeaderTag, 32, crc), 4);
    return rewrite_for_fault(region, 0, header.data(), header.size()) &&
           rewrite_for_fault(region, offset, footer.data(), footer.size());
}

bool Esp32FlashFaceStorage::inject_uncommitted_slot(kit::DataSlot slot,
                                                    const kit::StoreStatus &status) {
    if (slot == kit::DataSlot::kNone || slot == status.slot || !status.match_allowed() ||
        status.generation == UINT64_MAX) {
        return false;
    }
    Header header{};
    std::copy_n("KFDB", 4, header.begin());
    header[4] = 1;
    write_little_endian(header.data() + 8, status.store_epoch, 8);
    write_little_endian(header.data() + 16, status.generation + 1, 8);
    write_little_endian(header.data() + 24, status.next_template_id, 4);
    const kit::EmbeddingSchema schema;
    write_little_endian(header.data() + 32, schema.embedding_dim, 2);
    write_little_endian(header.data() + 34, schema.preprocess_v, 2);
    write_little_endian(header.data() + 36, schema.norm_v, 2);
    write_little_endian(header.data() + 38, schema.metric_v, 2);
    const std::string_view model = kit::kDefaultModelVersion;
    write_little_endian(header.data() + 40, model.size(), 2);
    std::copy(schema.model_sha256.begin(), schema.model_sha256.end(), header.begin() + 48);
    std::copy(model.begin(), model.end(), header.begin() + 80);
    write_little_endian(header.data() + kHeaderTag,
                        kit::face_store_crc32(header.data(), kHeaderTag), 4);
    const auto region = to_region(slot);
    return erase(region) == StorageIoStatus::kOk &&
           write(region, 0, header.data(), header.size()) == StorageIoStatus::kOk;
}

bool Esp32FlashFaceStorage::inject_partial_wipe(kit::FaceStore &store) {
    if (!store.status().match_allowed()) {
        return false;
    }
    fail_wipe_second_erase_ = true;
    store.wipe();
    fail_wipe_second_erase_ = false;
    return store.reload() == kit::StoreHealth::kWipePending;
}
#endif
#endif
