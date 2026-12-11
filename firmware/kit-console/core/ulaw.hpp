#pragma once

#include <cstdint>

namespace kit {
// Giải mã G.711 μ-law 8 bit sang PCM 16 bit (dùng cho tiếng chuông nhúng trong firmware).
inline int16_t ulaw_decode(uint8_t code) {
    code = static_cast<uint8_t>(~code);
    const int exponent = (code >> 4) & 0x07;
    const int magnitude = ((((code & 0x0F) << 3) + 0x84) << exponent) - 0x84;
    return static_cast<int16_t>(code & 0x80 ? -magnitude : magnitude);
}

// Mẫu I2S 32 bit có âm lượng Q8 (256 = 100%). Dùng phép nhân thay dịch trái vì dịch số âm là UB
// trong C++17; |32124 * 256 * 256| < INT32_MAX nên volume_q8 phải trong [0, 256].
inline int32_t ulaw_to_i2s32(uint8_t code, int32_t volume_q8) {
    return static_cast<int32_t>(ulaw_decode(code)) * (volume_q8 * 256);
}
} // namespace kit
