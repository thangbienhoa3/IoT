#include "ulaw.hpp"

#include <cassert>
#include <cstdio>

using kit::ulaw_decode;
using kit::ulaw_to_i2s32;

int main() {
    assert(ulaw_decode(0xFF) == 0);
    assert(ulaw_decode(0x7F) == 0);
    assert(ulaw_decode(0x80) == 32124);
    assert(ulaw_decode(0x00) == -32124);
    // Mỗi nửa đơn điệu và đối xứng dấu.
    for (int code = 0x80; code < 0xFF; ++code) {
        assert(ulaw_decode(static_cast<uint8_t>(code)) >
               ulaw_decode(static_cast<uint8_t>(code + 1)));
        assert(ulaw_decode(static_cast<uint8_t>(code)) ==
               -ulaw_decode(static_cast<uint8_t>(code - 0x80)));
    }
    // Âm lượng tối đa 256 (Q8) ở hai mã cực trị vẫn nằm trong int32; UBSan bắt tràn/dịch âm.
    assert(ulaw_to_i2s32(0x80, 256) == 32124 * 65536);
    assert(ulaw_to_i2s32(0x00, 256) == -32124 * 65536);
    assert(ulaw_to_i2s32(0x00, 128) == -32124 * 32768);
    assert(ulaw_to_i2s32(0xFF, 256) == 0);
    std::puts("ulaw_test PASS");
}
