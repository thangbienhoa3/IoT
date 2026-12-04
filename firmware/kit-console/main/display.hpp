#pragma once

#include "sdkconfig.h"

bool display_init();
bool display_text(const char *text);

#ifdef CONFIG_KIT_FACE_AI
#include "face_worker.hpp"

bool display_ready();
bool display_web(const char *text, uint64_t now_ms);
void display_ota(const char *text, uint64_t now_ms, bool failed);
void display_tick(uint64_t now_ms, bool ota_active, bool ota_verifying,
                  const face_worker::Snapshot &face);
#endif
