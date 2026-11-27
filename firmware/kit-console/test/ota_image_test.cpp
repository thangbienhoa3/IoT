#include "ota_image.hpp"
#include "mqtt_protocol.hpp"
#include <array>
#include <cassert>
#include <iostream>

int main() {
    using namespace kit::ota;
    std::array<std::uint8_t, 32> image{};
    image[0] = 0xe9;
    image[12] = 9;
    const Digest expected{1, 2, 3};
    auto mismatch = expected;
    mismatch.back() = 1;

    ImageCheck check(image.size());
    assert(check.feed(image.data(), 13) == ImageError::ok);
    assert(check.feed(image.data() + 13, 19) == ImageError::ok);
    assert(check.finish(expected, expected) == ImageError::ok);
    assert(check.finish(mismatch, expected) == ImageError::sha256_mismatch);
    std::cout << "OTA01 header phân mảnh; kiểm tra SHA-256 khớp và sai\n";

    ImageCheck truncated(image.size());
    assert(truncated.feed(image.data(), 24) == ImageError::ok);
    assert(truncated.finish(expected, expected) == ImageError::size_invalid);
    assert(check.feed(image.data(), 1) == ImageError::size_invalid);
    assert(check.finish(expected, expected) == ImageError::size_invalid);
    ImageCheck oversize(max_image_size + 1);
    assert(oversize.feed(image.data(), image.size()) == ImageError::size_invalid);
    std::cout << "OTA02 từ chối ảnh cắt ngắn, byte dư và ảnh vượt ô OTA\n";

    ImageCheck wrong_chip(image.size());
    image[13] = 1;
    assert(wrong_chip.feed(image.data(), 12) == ImageError::ok);
    assert(wrong_chip.feed(image.data() + 12, 20) == ImageError::chip_invalid);
    assert(wrong_chip.finish(expected, expected) == ImageError::chip_invalid);
    std::cout << "OTA03 từ chối chip không phải ESP32-S3\n";

    assert(boot_action(false, true, true, true, 60000, 60000) == BootAction::wait);
    assert(boot_action(true, false, true, true, 59999, 60000) == BootAction::wait);
    assert(boot_action(true, true, false, true, 59999, 60000) == BootAction::wait);
    assert(boot_action(true, true, true, false, 59999, 60000) == BootAction::wait);
    assert(boot_action(true, true, true, true, 59999, 60000) == BootAction::confirm);
    assert(boot_action(true, true, true, true, 60000, 60000) == BootAction::rollback);
    std::cout << "OTA04 chỉ xác nhận sau LCD/IP/MQTT; hết hạn thì rollback\n";

    const std::string digest(64, 'a');
    const std::string url = "https://kit.example.test/api/ota/downloads/" + digest;
    const std::string command =
        R"({"v":1,"device_id":"kit-01","command_id":"test-ota","type":"ota.update","target_boot_id":"boot-old","issued_at":"2026-11-20T07:00:00Z","expires_at":"2026-11-20T07:01:00Z","payload":{"version":"0.2.0","url":")" +
        url + R"(","sha256":")" + digest + R"(","size":4128768}})";
    constexpr int64_t utc = 1795158000;
    auto parse = [&](const std::string &str, bool synced = true, int64_t now = 1795158000) {
        return kit::mqtt::ota_command(str, "kit-01", "boot-old", synced, now);
    };
    const auto valid = parse(command);
    assert(valid.handled && !valid.error && valid.command.size == max_image_size);
    assert(valid.command.url == url && valid.command.sha256[0] == 0xaa);
    auto edited = command;
    edited.replace(edited.find("https:"), 6, "http:");
    assert(std::string_view(parse(edited).error) == "OTA_URL_INVALID");
    edited = command;
    edited.replace(edited.find("4128768"), 7, "4128769");
    assert(std::string_view(parse(edited).error) == "OTA_SIZE_INVALID");
    edited = command;
    edited.replace(edited.find("07:01:00Z"), 9, "07:01:01Z");
    assert(std::string_view(parse(edited).error) == "OTA_EXPIRED");
    edited = command;
    edited.insert(edited.find("\"version\""), "\"size\":80,");
    assert(std::string_view(parse(edited).error) == "OTA_EXPIRED");
    assert(std::string_view(parse(command, false).error) == "OTA_CLOCK_UNSYNCED");
    assert(std::string_view(parse(command, true, utc + 60).error) == "OTA_EXPIRED");
    assert(kit::mqtt::ota_command(command, "other", "boot-old", true, utc).command.id.empty());
    std::cout << "OTA05 parser kiểm tra thiết bị, HTTPS, giới hạn size, khóa trùng và TTL\n";
}
