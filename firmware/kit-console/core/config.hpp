#pragma once
#include <cstdio>
#include <string>
namespace kit {
inline bool valid_server_url(const std::string &url) {
    unsigned a, b, c, d, port;
    int used = 0;
    return std::sscanf(url.c_str(), "http://%u.%u.%u.%u:%u%n", &a, &b, &c, &d, &port, &used) == 5 &&
           used == static_cast<int>(url.size()) && a > 0 && a < 224 && a != 127 && b < 256 &&
           c < 256 && d < 256 && port > 0 && port <= 65535;
}
inline bool valid_config(const std::string &ssid, const std::string &password,
                         const std::string &server, bool require_server = true) {
    return !ssid.empty() && ssid.size() <= 32 && ssid.find('\0') == std::string::npos &&
           password.find('\0') == std::string::npos &&
           (password.empty() || (password.size() >= 8 && password.size() <= 63)) &&
           (!require_server || valid_server_url(server));
}
} // namespace kit
