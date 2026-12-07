#pragma once
#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <string_view>
namespace kit {
enum class WifiState { provisioning, connecting, wait_ip, lan_ready, retry_wait };
struct WifiMachine {
    WifiState state = WifiState::provisioning;
    uint32_t generation = 0;
    uint64_t deadline = 0;
    uint64_t outage_started = 0;
    unsigned failures = 0;
    // Cách B: chỉ mở AP khi chưa có Wi-Fi, mất mạng >= 60 s hoặc người dùng giữ BOOT.
    bool portal = false;
    void start(uint64_t now, bool has_config) {
        ++generation;
        failures = 0;
        outage_started = now;
        portal = portal || !has_config;
        state = has_config ? WifiState::connecting : WifiState::provisioning;
        deadline = now + 60000;
    }
    void associated(uint32_t attempt) {
        if (attempt == generation && state == WifiState::connecting)
            state = WifiState::wait_ip;
    }
    bool got_ip(uint32_t attempt, uint64_t now) {
        if (attempt != generation ||
            (state != WifiState::connecting && state != WifiState::wait_ip))
            return false;
        state = WifiState::lan_ready;
        failures = 0;
        deadline = now + 30000;
        return true;
    }
    void disconnected(uint64_t now, unsigned jitter = 0) {
        if (state == WifiState::provisioning || state == WifiState::retry_wait)
            return;
        if (state == WifiState::lan_ready)
            outage_started = now;
        const unsigned delay = std::min(30000U, 1000U << std::min(failures++, 5U));
        state = WifiState::retry_wait;
        deadline = now + delay + jitter % 251;
    }
    // Returns true exactly when the adapter must issue a new connect call.
    bool tick(uint64_t now) {
        if (state == WifiState::lan_ready) {
            // Portal đã mở (BOOT/outage) giữ đến reboot; router không được đẩy người dùng ra.
            return false;
        }
        if (now - outage_started >= 60000)
            portal = true;
        if (state == WifiState::retry_wait && now >= deadline) {
            ++generation;
            state = WifiState::connecting;
            deadline = now + 60000;
            return true;
        }
        if ((state == WifiState::connecting || state == WifiState::wait_ip) && now >= deadline)
            disconnected(now);
        return false;
    }
    const char *name() const {
        switch (state) {
        case WifiState::connecting:
            return "STA_CONNECTING";
        case WifiState::wait_ip:
            return "WAIT_IP";
        case WifiState::lan_ready:
            return "LAN_READY";
        case WifiState::retry_wait:
            return "RETRY_WAIT";
        default:
            return "PROVISIONING";
        }
    }
};
inline bool next_utf8(std::string_view s, size_t &i, uint32_t &cp) {
    if (i >= s.size())
        return false;
    const auto c = static_cast<unsigned char>(s[i]);
    unsigned n;
    if (c < 0x80) {
        n = 1;
        cp = c;
    } else if (c >= 0xc2 && c <= 0xdf) {
        n = 2;
        cp = c & 31;
    } else if (c >= 0xe0 && c <= 0xef) {
        n = 3;
        cp = c & 15;
    } else if (c >= 0xf0 && c <= 0xf4) {
        n = 4;
        cp = c & 7;
    } else
        return false;
    if (n > s.size() - i)
        return false;
    for (unsigned j = 1; j < n; ++j) {
        auto x = static_cast<unsigned char>(s[i + j]);
        if ((x & 0xc0) != 0x80)
            return false;
        cp = (cp << 6) | (x & 63);
    }
    if ((n == 3 && cp < 0x800) || (n == 4 && cp < 0x10000) || (cp >= 0xd800 && cp <= 0xdfff) ||
        cp > 0x10ffff)
        return false;
    i += n;
    return true;
}
inline bool valid_text(const std::string &s) {
    if (s.empty() || s.size() > 128 || s.find('\0') != std::string::npos)
        return false;
    bool visible = false;
    for (size_t i = 0; i < s.size();) {
        uint32_t cp;
        if (!next_utf8(s, i, cp))
            return false;
        visible |= cp > 32;
    }
    return visible;
}
struct CommandCache {
    struct Entry {
        std::string id, text, result;
    };
    std::array<Entry, 64> entries{};
    size_t next = 0;
    const Entry *find(const std::string &id) const {
        for (const auto &entry : entries)
            if (!entry.id.empty() && entry.id == id)
                return &entry;
        return nullptr;
    }
    void put(std::string id, std::string text, std::string result) {
        for (auto &entry : entries)
            if (entry.id == id) {
                entry.text = text;
                entry.result = result;
                return;
            }
        entries[next++ % entries.size()] = {id, text, result};
    }
    void clear() {
        entries = {};
        next = 0;
    }
};
} // namespace kit
