#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>

namespace kit::face_binary {
template <typename Integer> Integer get_le(const uint8_t *bytes) {
    uint64_t value = 0;
    for (std::size_t i = 0; i < sizeof(Integer); ++i) {
        value |= static_cast<uint64_t>(bytes[i]) << (8 * i);
    }
    return static_cast<Integer>(value);
}

template <typename Integer> void put_le(uint8_t *bytes, Integer value) {
    for (std::size_t i = 0; i < sizeof(value); ++i) {
        bytes[i] = static_cast<uint8_t>(value >> (8 * i));
    }
}

inline bool all_bytes(const uint8_t *bytes, std::size_t size, uint8_t value) {
    return std::all_of(bytes, bytes + size, [value](uint8_t byte) { return byte == value; });
}
} // namespace kit::face_binary
