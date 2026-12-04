#include "face_storage_esp32.hpp"

#include <algorithm>

namespace {
using kit::StorageIoStatus;

StorageIoStatus io_status(esp_err_t result) {
    return result == ESP_OK ? StorageIoStatus::kOk : StorageIoStatus::kIoError;
}
} // namespace

FaceStorageEsp32::FaceStorageEsp32() {
    constexpr auto subtype = static_cast<esp_partition_subtype_t>(0x40);
    const auto *partition =
        esp_partition_find_first(ESP_PARTITION_TYPE_DATA, subtype, "face_store");
    if (partition && partition->address == 0xfc0000 &&
        partition->size >= kit::kFaceStorePartitionBytes &&
        partition->erase_size == kit::kFaceStoreSectorBytes && !partition->readonly) {
        partition_ = partition;
    }
}

bool FaceStorageEsp32::contains(kit::StoreRegion region, std::size_t offset, std::size_t size,
                                std::size_t alignment) const {
    const auto layout = kit::face_store_region(region);
    return size != 0 && offset % alignment == 0 && size % alignment == 0 && offset <= layout.size &&
           size <= layout.size - offset && layout.offset <= kit::kFaceStorePartitionBytes &&
           layout.size <= kit::kFaceStorePartitionBytes - layout.offset;
}

StorageIoStatus FaceStorageEsp32::read(kit::StoreRegion region, std::size_t offset, uint8_t *out,
                                       std::size_t size) {
    if (!partition_ || !out) {
        return StorageIoStatus::kIoError;
    }
    if (!contains(region, offset, size, kit::kFaceStoreAlignment)) {
        return StorageIoStatus::kNoSpace;
    }
    return io_status(
        esp_partition_read(partition_, kit::face_store_region(region).offset + offset, out, size));
}

StorageIoStatus FaceStorageEsp32::write(kit::StoreRegion region, std::size_t offset,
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

StorageIoStatus FaceStorageEsp32::erase_sectors(kit::StoreRegion region, std::size_t offset,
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

StorageIoStatus FaceStorageEsp32::erase(kit::StoreRegion region) {
    return erase_sectors(region, 0, kit::face_store_region(region).size);
}

StorageIoStatus FaceStorageEsp32::is_region_erased(kit::StoreRegion region, bool &erased) {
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
