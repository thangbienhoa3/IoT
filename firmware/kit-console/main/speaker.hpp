#pragma once

#include "chime.hpp"

namespace speaker {
// Khởi tạo loa I2S; lỗi chỉ ghi log vì loa là phụ, không chặn khởi động.
void init();
// Không chặn: kNone thì bỏ qua, đang phát thì bỏ qua tiếng mới.
void play(kit::Chime chime);
} // namespace speaker
