#pragma once

#include "sdkconfig.h"

#if CONFIG_FACE_SMOKE_B4
#include "esp_partition.h"
#include "face_store.hpp"

class Esp32FlashFaceStorage final : public kit::FaceStorageBackend {
  public:
    Esp32FlashFaceStorage();

    kit::StorageIoStatus read(kit::StoreRegion region, std::size_t offset, uint8_t *out,
                              std::size_t size) override;
    kit::StorageIoStatus write(kit::StoreRegion region, std::size_t offset, const uint8_t *data,
                               std::size_t size) override;
    kit::StorageIoStatus erase(kit::StoreRegion region) override;
    kit::StorageIoStatus is_region_erased(kit::StoreRegion region, bool &erased) override;

#if CONFIG_FACE_SMOKE_B4 && CONFIG_FACE_B4_FAULT_INJECTION
    bool inject_corrupt_slot(kit::DataSlot slot);
    bool inject_model_mismatch_valid_crc(kit::DataSlot slot);
    bool inject_uncommitted_slot(kit::DataSlot slot, const kit::StoreStatus &status);
    bool inject_partial_wipe(kit::FaceStore &store);
#endif

  private:
    bool contains(kit::StoreRegion region, std::size_t offset, std::size_t size,
                  std::size_t alignment) const;
    kit::StorageIoStatus erase_sectors(kit::StoreRegion region, std::size_t offset,
                                       std::size_t size);

    const esp_partition_t *partition_ = nullptr;
    alignas(kit::kFaceStoreAlignment) std::array<uint8_t, kit::kFaceStoreChunkBytes> buffer_{};

#if CONFIG_FACE_SMOKE_B4 && CONFIG_FACE_B4_FAULT_INJECTION
    bool rewrite_for_fault(kit::StoreRegion region, std::size_t offset, const uint8_t *data,
                           std::size_t size);
    bool fail_wipe_second_erase_ = false;
#endif
};
#endif
