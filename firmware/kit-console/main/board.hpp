#pragma once
namespace board {
constexpr int lcd_bl = 38, lcd_mosi = 20, lcd_clk = 19, lcd_dc = 47, lcd_rst = 21, lcd_cs = 45;
constexpr int speaker_dout = 39, speaker_bclk = 40, speaker_lrck = 41;
constexpr int boot = 0;
} // namespace board
// Only display.cpp owns the LCD/LVGL thread; speaker.cpp owns the I2S speaker (MQTT builds).
bool display_init();
bool display_text(const char *text);
void dns_start();
void dns_stop();
