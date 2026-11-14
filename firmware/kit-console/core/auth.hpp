#pragma once
#include <string>
namespace kit {
inline std::string registration_error(int status, const std::string &error) {
    if (status == 409 && error == "ALREADY_REGISTERED") return "ALREADY_REGISTERED";
    if (status == 400 && error == "DEVICE_DISABLED") return "DEVICE_DISABLED";
    if (status == 400 && error == "REGISTRY_FULL") return "REGISTRY_FULL";
    if (status == 503) return "REGISTER_SERVER_UNAVAILABLE";
    if (status == 401 || status == 403) return "REGISTER_FORBIDDEN";
    if (status == 200) return "REGISTER_INVALID_RESPONSE";
    if (status <= 0) return "REGISTER_NETWORK_ERROR";
    return "REGISTER_HTTP_" + std::to_string(status);
}
} // namespace kit
