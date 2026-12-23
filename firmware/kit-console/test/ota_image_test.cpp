#include "mqtt_protocol.hpp"
#include "ota_image.hpp"
#include <array>
#include <cassert>
#include <cstring>
#include <iostream>
#include <limits>
#include <string_view>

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

    // T1.1: Bảng tình huống 6.2 cho Descriptor v2 và kit::ota::compatible().
    static_assert(sizeof(Descriptor) == 16);
    static_assert(ota_prefix_size == ota_descriptor_offset + 16);
    auto make_desc = [](Profile p, std::uint8_t floor) {
        Descriptor d{};
        std::memcpy(d.magic.data(), "KITOTA2", 8);
        d.profile = static_cast<std::uint8_t>(p);
        d.floor = floor;
        return d;
    };
    const auto secure_f2 = make_desc(Profile::secure, 2);
    const auto secure_f3 = make_desc(Profile::secure, 3);
    const auto secure_f1 = make_desc(Profile::secure, 1);
    const auto face_f5 = make_desc(Profile::face, 5);
    const auto mqtt_f5 = make_desc(Profile::mqtt, 5);
    const auto mqtt_f1 = make_desc(Profile::mqtt, 1);
    const auto face_f1 = make_desc(Profile::face, 1);

    // Ca 1: secure floor 2 -> secure floor 2 => ok
    assert(compatible(secure_f2, secure_f2) == Compatibility::ok);
    // Ca 2: secure floor 2 -> secure floor 3 => ok
    assert(compatible(secure_f2, secure_f3) == Compatibility::ok);
    // Ca 3: secure floor 2 -> secure floor 1 => downgrade
    assert(compatible(secure_f2, secure_f1) == Compatibility::downgrade);
    assert(std::string_view(compatibility_error(Compatibility::downgrade)) ==
           "OTA_DOWNGRADE_REJECTED");
    // Ca 4: secure -> face hoặc mqtt (kể cả floor cao hơn) => incompatible
    assert(compatible(secure_f2, face_f5) == Compatibility::incompatible);
    assert(compatible(secure_f2, mqtt_f5) == Compatibility::incompatible);
    assert(std::string_view(compatibility_error(Compatibility::incompatible)) ==
           "OTA_IMAGE_INCOMPATIBLE");
    // Ca 5: mqtt hoặc face -> secure => incompatible
    assert(compatible(mqtt_f1, secure_f2) == Compatibility::incompatible);
    assert(compatible(face_f1, secure_f2) == Compatibility::incompatible);
    // Ca 6: bất kỳ -> chuỗi v1 "KITOTA-MQTT-RB1" => incompatible
    std::array<std::uint8_t, 16> v1_bytes{};
    std::memcpy(v1_bytes.data(), "KITOTA-MQTT-RB1", 16);
    Descriptor parsed{};
    assert(!parse_descriptor(v1_bytes.data(), v1_bytes.size(), parsed));
    Descriptor v1_desc{};
    std::memcpy(&v1_desc, v1_bytes.data(), v1_bytes.size());
    assert(compatible(secure_f2, v1_desc) == Compatibility::incompatible);
    assert(compatible(mqtt_f1, v1_desc) == Compatibility::incompatible);
    // Ca 7: magic sai, profile 0 hoặc >3, floor 0 => incompatible
    auto bad_magic = secure_f2;
    bad_magic.magic[6] = '1';
    assert(compatible(secure_f2, bad_magic) == Compatibility::incompatible);
    auto bad_profile0 = secure_f2;
    bad_profile0.profile = 0;
    assert(compatible(secure_f2, bad_profile0) == Compatibility::incompatible);
    auto bad_profile4 = secure_f2;
    bad_profile4.profile = 4;
    assert(compatible(secure_f2, bad_profile4) == Compatibility::incompatible);
    auto bad_floor0 = secure_f2;
    bad_floor0.floor = 0;
    assert(compatible(secure_f2, bad_floor0) == Compatibility::incompatible);
    // Ca 8: reserved khác 0 => incompatible
    auto bad_reserved = secure_f2;
    bad_reserved.reserved[5] = 1;
    assert(compatible(secure_f2, bad_reserved) == Compatibility::incompatible);
    // Ca 9: descriptor của chính app đang chạy không hợp lệ => incompatible (fail-closed)
    assert(compatible(v1_desc, secure_f2) == Compatibility::incompatible);
    assert(compatible(bad_reserved, mqtt_f1) == Compatibility::incompatible);
    assert(compatible(bad_floor0, face_f1) == Compatibility::incompatible);
    assert(compatible(bad_profile4, secure_f3) == Compatibility::incompatible);
    // Parse từ mảng byte thô đủ và thiếu độ dài
    std::array<std::uint8_t, 16> raw_ok{};
    std::memcpy(raw_ok.data(), &secure_f2, raw_ok.size());
    assert(!parse_descriptor(raw_ok.data(), 15, parsed));
    assert(parse_descriptor(raw_ok.data(), 16, parsed));
    assert(compatible(parsed, secure_f3) == Compatibility::ok);
    std::cout << "OTA06 Descriptor v2 và compatible() đạt đủ 9/9 ca bảng 6.2\n";

    // T1.8: Logic cooldown 5 phút (300 s) thuần và cờ RTC_NOINIT_ATTR.
    assert(cooldown_ms == 300000);
    Cooldown cooldown{};
    assert(!cooldown.active(0));
    cooldown.trigger(1000);
    assert(cooldown.active(1000));
    assert(cooldown.active(300999));
    assert(!cooldown.active(301000));
    // Từ chối ở preflight() không kéo dài thời gian chờ.
    const auto original_until = cooldown.until_ms;
    assert(cooldown.active(50000));
    assert(cooldown.until_ms == original_until);
    // Overflow an toàn khi now_ms gần UINT64_MAX.
    cooldown.trigger(std::numeric_limits<std::uint64_t>::max() - 10);
    assert(cooldown.active(std::numeric_limits<std::uint64_t>::max() - 1));
    // Cờ RTC: rác lúc mất điện -> bỏ qua; cờ hợp lệ -> đặt cooldown và xóa cờ.
    RtcCooldownFlag rtc{};
    rtc.magic = 0xdeadbeefULL;
    rtc.failed = 1;
    rtc.inverted = 0;
    Cooldown boot_cd{};
    boot_cd.arm_from_rtc(rtc, 5000);
    assert(!boot_cd.active(5000));
    rtc.set_failed();
    assert(rtc.consume_failed());
    assert(!rtc.consume_failed());
    rtc.set_failed();
    boot_cd.arm_from_rtc(rtc, 5000);
    assert(boot_cd.active(304999));
    assert(!boot_cd.active(305000));
    assert(!rtc.consume_failed());
    std::cout << "OTA07 Cooldown 5 phút, không kéo dài khi preflight từ chối và cờ RTC an toàn\n";
}
