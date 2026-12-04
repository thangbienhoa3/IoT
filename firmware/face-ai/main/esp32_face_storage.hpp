#pragma once

#include "face_storage_esp32.hpp"
#include "sdkconfig.h"

#if CONFIG_FACE_B4_FAULT_INJECTION
class Esp32FlashFaceStorage final : public FaceStorageEsp32 {
  public:
    kit::StorageIoStatus erase(kit::StoreRegion region) override;
    bool inject_corrupt_slot(kit::DataSlot slot);
    bool inject_model_mismatch_valid_crc(kit::DataSlot slot);
    bool inject_uncommitted_slot(kit::DataSlot slot, const kit::StoreStatus &status);
    bool inject_partial_wipe(kit::FaceStore &store);

  private:
    bool rewrite_for_fault(kit::StoreRegion region, std::size_t offset, const uint8_t *data,
                           std::size_t size);
    bool fail_wipe_second_erase_ = false;
};
#else
using Esp32FlashFaceStorage = FaceStorageEsp32;
#endif
