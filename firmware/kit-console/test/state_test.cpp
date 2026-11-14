#include "config.hpp"
#include "auth.hpp"
#include "frame.hpp"
#include "state.hpp"
#include <cassert>
#include <iostream>
int main() {
    kit::WifiMachine wifi;
    wifi.start(0, false);
    assert(wifi.portal && wifi.state == kit::WifiState::provisioning);
    std::cout << "FW01 no config -> PROVISIONING, portal=true\n";
    wifi.start(0, true);
    auto old = wifi.generation;
    wifi.associated(old);
    assert(wifi.state == kit::WifiState::wait_ip);
    assert(wifi.got_ip(old, 100));
    assert(wifi.state == kit::WifiState::lan_ready);
    std::cout << "FW02 association -> WAIT_IP; GOT_IP -> LAN_READY\n";
    wifi.disconnected(200);
    assert(wifi.state == kit::WifiState::retry_wait);
    assert(!wifi.tick(1199));
    assert(wifi.tick(1200));
    assert(!wifi.got_ip(old, 1300));
    assert(wifi.state == kit::WifiState::connecting);
    std::cout << "FW03 reconnect at 1000ms; stale attempt GOT_IP ignored\n";
    wifi.tick(61200);
    assert(wifi.portal);
    assert(wifi.state == kit::WifiState::retry_wait);
    std::cout << "FW04 60s outage -> portal remains available, retry continues\n";
    for (int i = 0; i < 20; i++) {
        wifi.state = kit::WifiState::connecting;
        wifi.disconnected(100000);
        assert(wifi.deadline <= 130000);
    }
    std::cout << "FW05 backoff capped at 30000ms\n";
    assert(kit::valid_text("Xin chào Việt Nam"));
    assert(kit::valid_text(std::string(128, 'a')));
    assert(!kit::valid_text(std::string(129, 'a')));
    assert(!kit::valid_text("   "));
    assert(!kit::valid_text(std::string("a\0b", 3)));
    assert(!kit::valid_text("\xed\xa0\x80"));
    std::cout << "FW06 UTF-8 Vietnamese accepted; 129 bytes/NUL/surrogate rejected\n";
    kit::WifiMachine portal;
    portal.start(0, true);
    assert(portal.got_ip(portal.generation, 100));
    portal.tick(3600000);
    assert(portal.portal);
    portal.start(3600001, true);
    assert(portal.portal);
    std::cout << "FW10 portal stays open after GOT_IP, 1h and configuration restart\n";
    assert(kit::registration_error(409, "ALREADY_REGISTERED") == "ALREADY_REGISTERED");
    assert(kit::registration_error(400, "DEVICE_DISABLED") == "DEVICE_DISABLED");
    assert(kit::registration_error(503, "STORAGE_UNAVAILABLE") == "REGISTER_SERVER_UNAVAILABLE");
    assert(kit::registration_error(0, "") == "REGISTER_NETWORK_ERROR");
    assert(kit::registration_error(200, "") == "REGISTER_INVALID_RESPONSE");
    assert(kit::registration_error(403, "") == "REGISTER_FORBIDDEN");
    assert(kit::registration_error(404, "") == "REGISTER_HTTP_404");
    std::cout << "FW11 distinct registration failures: conflict/disabled/server/network/invalid/forbidden/http\n";
    kit::CommandCache cache;
    cache.put("r1", "text", "received");
    cache.put("r1", "text", "display_flushed");
    assert(cache.find("r1")->result == "display_flushed");
    for (int i = 0; i < 65; i++)
        cache.put("id" + std::to_string(i), "text", "received");
    assert(!cache.find("r1"));
    cache.clear();
    assert(!cache.find("id64"));
    std::cout << "FW07 result updated, cache bounded at 64, new session clears cache\n";
    kit::FrameAssembler frame;
    assert(frame.feed("{", 1, 0, 2) == kit::FrameAssembler::Result::incomplete);
    assert(frame.feed("}", 1, 1, 2) == kit::FrameAssembler::Result::complete);
    assert(frame.value() == "{}");
    assert(frame.feed("x", 1, 0, 1025) == kit::FrameAssembler::Result::invalid);
    assert(frame.feed("{", 1, 0, 3) == kit::FrameAssembler::Result::incomplete);
    assert(frame.feed("}", 1, 2, 3) == kit::FrameAssembler::Result::invalid);
    assert(frame.feed("{}", 2, 0, 2) == kit::FrameAssembler::Result::complete);
    std::cout << "FW08 fragmented JSON reassembled; >1024 bytes/out-of-order "
                 "rejected; next frame recovers\n";
    assert(kit::valid_config("Mang thu", "password-test", "http://192.168.1.10:8080"));
    assert(kit::valid_config("Open", "", "http://10.0.0.1:8080"));
    assert(!kit::valid_config("wifi", "short", "http://10.0.0.1:8080"));
    assert(!kit::valid_config(std::string(33, 'x'), "password-test", "http://10.0.0.1:8080"));
    assert(!kit::valid_server_url("http://localhost:8080"));
    assert(!kit::valid_server_url("http://127.0.0.1:8080"));
    assert(!kit::valid_server_url("http://192.168.1.10:8080/path"));
    assert(!kit::valid_server_url("http://192.168.1.999:8080"));
    std::cout << "FW09 portal validation: WPA/open accepted; short "
                 "password/33-byte SSID/localhost/path/bad IPv4 rejected\n";
}
