#include "speaker.hpp"

#include "board.hpp"
#include "driver/i2s_std.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "ulaw.hpp"
#include <cstdint>

extern const uint8_t success_ulaw_start[] asm("_binary_success_ulaw_start");
extern const uint8_t success_ulaw_end[] asm("_binary_success_ulaw_end");
extern const uint8_t fail_ulaw_start[] asm("_binary_fail_ulaw_start");
extern const uint8_t fail_ulaw_end[] asm("_binary_fail_ulaw_end");

namespace speaker {
namespace {
constexpr const char *tag = "kit_speaker";
constexpr uint32_t kSampleRate = 16000;
constexpr int kBlock = 128;
// Hệ số âm lượng Q8 (128 = 50%); chỉnh khi thử trên bo thật.
constexpr int32_t kVolumeQ8 = 128;
static_assert(kVolumeQ8 >= 0 && kVolumeQ8 <= 256, "ulaw_to_i2s32 tràn int32 khi vượt 256");

i2s_chan_handle_t tx = nullptr;
QueueHandle_t queue = nullptr;
int32_t block[kBlock];

void write(const int32_t *samples, int count) {
    size_t written = 0;
    i2s_channel_write(tx, samples, count * sizeof(int32_t), &written, portMAX_DELAY);
}

void play_clip(const uint8_t *begin, const uint8_t *end) {
    if (i2s_channel_enable(tx) != ESP_OK)
        return;
    while (begin < end) {
        int count = 0;
        for (; count < kBlock && begin < end; ++count, ++begin)
            block[count] = kit::ulaw_to_i2s32(*begin, kVolumeQ8);
        write(block, count);
    }
    // Đệm im lặng đủ một vòng DMA để không cắt đuôi tiếng hoặc gây "bụp".
    for (auto &sample : block)
        sample = 0;
    for (int n = 0; n < 4; ++n)
        write(block, kBlock);
    i2s_channel_disable(tx);
}

void task(void *) {
    kit::Chime chime;
    while (xQueueReceive(queue, &chime, portMAX_DELAY) == pdTRUE) {
        switch (chime) {
        case kit::Chime::kNone:
            break;
        case kit::Chime::kSuccess:
            play_clip(success_ulaw_start, success_ulaw_end);
            break;
        case kit::Chime::kFail:
            play_clip(fail_ulaw_start, fail_ulaw_end);
            break;
        }
        xQueueReset(queue); // Bỏ tiếng đến trong lúc đang phát.
    }
}
} // namespace

void init() {
    // Giống cấu hình loa simplex của board vendor: 32 bit, mono, kênh trái.
    i2s_chan_config_t chan = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    chan.dma_desc_num = 3;
    chan.dma_frame_num = kBlock;
    chan.auto_clear_after_cb = true;
    i2s_std_config_t std = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(kSampleRate),
        .slot_cfg =
            I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO),
        .gpio_cfg = {.mclk = I2S_GPIO_UNUSED,
                     .bclk = static_cast<gpio_num_t>(board::speaker_bclk),
                     .ws = static_cast<gpio_num_t>(board::speaker_lrck),
                     .dout = static_cast<gpio_num_t>(board::speaker_dout),
                     .din = I2S_GPIO_UNUSED,
                     .invert_flags = {}},
    };
    std.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;
    if (i2s_new_channel(&chan, &tx, nullptr) != ESP_OK ||
        i2s_channel_init_std_mode(tx, &std) != ESP_OK) {
        ESP_LOGE(tag, "Không khởi tạo được loa I2S");
        if (tx)
            i2s_del_channel(tx);
        tx = nullptr;
        return;
    }
    queue = xQueueCreate(1, sizeof(kit::Chime));
    if (!queue || xTaskCreate(task, "kit_speaker", 2560, nullptr, 2, nullptr) != pdPASS) {
        ESP_LOGE(tag, "Không tạo được tác vụ loa");
        if (queue)
            vQueueDelete(queue);
        queue = nullptr;
        i2s_del_channel(tx);
        tx = nullptr;
    }
}

void play(kit::Chime chime) {
    if (queue && chime != kit::Chime::kNone)
        xQueueSend(queue, &chime, 0);
}
} // namespace speaker
