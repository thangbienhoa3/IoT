#pragma once

#include "esp_partition.h"
#include "face_store.hpp"

class FaceStorageEsp32 : public kit::FaceStorageBackend {
  public:
    FaceStorageEsp32();

    kit::StorageIoStatus read(kit::StoreRegion region, std::size_t offset, uint8_t *out,
                              std::size_t size) override;
    kit::StorageIoStatus write(kit::StoreRegion region, std::size_t offset, const uint8_t *data,
                               std::size_t size) override;
    kit::StorageIoStatus erase(kit::StoreRegion region) override;
    kit::StorageIoStatus is_region_erased(kit::StoreRegion region, bool &erased) override;

  protected:
    bool contains(kit::StoreRegion region, std::size_t offset, std::size_t size,
                  std::size_t alignment) const;
    kit::StorageIoStatus erase_sectors(kit::StoreRegion region, std::size_t offset,
                                       std::size_t size);

    const esp_partition_t *partition_ = nullptr;
    alignas(kit::kFaceStoreAlignment) std::array<uint8_t, kit::kFaceStoreChunkBytes> buffer_{};
};
