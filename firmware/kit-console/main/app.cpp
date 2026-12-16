#include "board.hpp"
#include "esp_log.h"
#include "sdkconfig.h"
#ifdef CONFIG_KIT_FACE_AI
#include "display.hpp"
#include "face_worker.hpp"
#include "memory_monitor.hpp"
#if CONFIG_KIT_FACE_STATUS_LED_GPIO >= 0
#include "camera_ov3660.hpp"
#endif
#endif
#ifndef CONFIG_KIT_TRANSPORT_MQTT
#include "auth.hpp"
#include "esp_http_client.h"
#include "esp_websocket_client.h"
#include "frame.hpp"
#endif
#include "cJSON.h"
#include "config.hpp"
#include "driver/gpio.h"
#include "esp_app_desc.h"
#include "esp_attr.h"
#include "esp_efuse.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_http_server.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"
#if defined(CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC) && defined(CONFIG_KIT_FACE_STORE_V2)
void init_secure_nvs();
#endif
#include "state.hpp"
#ifdef CONFIG_KIT_TRANSPORT_MQTT
#include "door_output.hpp"
#include "lwip/sockets.h"
#include "mqtt_transport.hpp"
#include "ota_updater.hpp"
#include "speaker.hpp"
#endif
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
namespace {
#ifdef CONFIG_KIT_FACE_AI
kit::MemoryPressure memory_pressure = kit::MemoryPressure::kNormal;
#endif

#if defined(CONFIG_KIT_FACE_AI) && CONFIG_KIT_FACE_STATUS_LED_GPIO >= 0
constexpr auto face_led_gpio = static_cast<gpio_num_t>(CONFIG_KIT_FACE_STATUS_LED_GPIO);
#ifdef CONFIG_KIT_FACE_STATUS_LED_ACTIVE_HIGH
constexpr bool face_led_active_high = true;
#else
constexpr bool face_led_active_high = false;
#endif

constexpr bool face_led_pin_available(int gpio) {
    constexpr int reserved[] = {board::lcd_bl,       board::lcd_mosi,     board::lcd_clk,
                                board::lcd_dc,       board::lcd_rst,      board::lcd_cs,
                                board::speaker_dout, board::speaker_bclk, board::speaker_lrck,
                                board::boot};
    for (int pin : reserved) {
        if (gpio == pin)
            return false;
    }
    for (int pin : cam::guard::camera_pins) {
        if (gpio == pin)
            return false;
    }
    return GPIO_IS_VALID_OUTPUT_GPIO(gpio) && (gpio < 26 || gpio > 37) && gpio != 43 && gpio != 44;
}
static_assert(face_led_pin_available(face_led_gpio),
              "GPIO đèn Face AI không dùng được hoặc bị trùng");
#endif

constexpr const char *NS = "kit_console";
#ifdef CONFIG_KIT_TRANSPORT_MQTT
constexpr bool mqtt_mode = true;
kit::mqtt::Config mqtt_config, pending_mqtt_config;
esp_netif_t *portal_ap;
std::mutex mqtt_config_mutex;
bool mqtt_config_changed = false;
std::mutex test_request_mutex;
kit::mqtt::EventCooldown test_request_cooldown;
#else
constexpr bool mqtt_mode = false;
#endif
struct Config {
    char ssid[33] = {};
    char password[64] = {};
    char server[128] = {};
};
struct Event {
    int kind;
    uint32_t generation;
    int reason;
    char data[1025];
    uint64_t received;
};
enum {
    associated = 1,
    got_ip,
    lost_ip,
    configure,
    scan,
    retry_auth,
    recover_auth,
    ws_data,
    ws_down,
    ws_connected,
    test_device_event
};
ESP_EVENT_DEFINE_BASE(KIT_BARRIER);
SemaphoreHandle_t barrier_done;
std::atomic<unsigned> dropped_events{0};
QueueHandle_t events;
std::atomic<uint32_t> wifi_generation{0};
std::atomic<bool> portal_open{false};
httpd_handle_t http_server = nullptr;
void http_start();
void http_stop();
uint64_t next_snapshot = 0; // Snapshot cJSON chỉ dựng khi Portal mở.
kit::WifiMachine wifi;
Config saved, candidate;
bool trial = false, ap_on = false, scan_pending = false;
std::mutex snapshot_mutex;
std::string snapshot = "{}", networks = "[]", last_error, ip, device_id, portal_token, ap_password,
            boot_id;
#ifdef CONFIG_KIT_FACE_AI
kit::BootButton boot_button;
#else
uint64_t button_at = 0;
#endif
#ifndef CONFIG_KIT_TRANSPORT_MQTT
std::atomic<uint32_t> server_generation{0};
kit::CommandCache cache;
bool paired = false, rejected = false;
std::string token, session;
esp_websocket_client_handle_t client = nullptr;
uint64_t server_retry = 0, heartbeat_at = 0, server_seen = 0;
unsigned server_failures = 0;
#endif
std::string server_state = "WAIT_NETWORK";
uint64_t now_ms() { return esp_timer_get_time() / 1000; }
std::string random_hex(size_t bytes) {
    std::string result;
    char b[3];
    for (size_t i = 0; i < bytes; i++) {
        snprintf(b, sizeof(b), "%02x", static_cast<unsigned>(esp_random() & 255));
        result += b;
    }
    return result;
}
std::string field(cJSON *root, const char *key) {
    auto p = cJSON_GetObjectItemCaseSensitive(root, key);
    return cJSON_IsString(p) ? p->valuestring : "";
}
std::string json_string(cJSON *root) {
    char *p = cJSON_PrintUnformatted(root);
    std::string s = p ? p : "{}";
    free(p);
    cJSON_Delete(root);
    return s;
}
struct HeapFree {
    void operator()(void *p) const { heap_caps_free(p); }
};
// Ưu tiên PSRAM, fallback RAM nội mà không kích hoạt OOM callback giả khi PSRAM thiếu.
void *psram_first(size_t bytes) {
    return heap_caps_malloc_prefer(bytes, 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT,
                                   MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
}
// Event (1.048 B) không nằm trên stack sys_evt/httpd: mượn một slot cấp sẵn lúc boot.
constexpr unsigned event_slots = 4;
Event *event_pool;
std::atomic<unsigned> event_slots_used{0};
bool queue_event(int kind, uint32_t generation, const char *data = "", int reason = 0) {
    unsigned used = event_slots_used.load();
    unsigned slot;
    do {
        if (used == (1U << event_slots) - 1)
            return false;
        slot = __builtin_ctz(~used);
    } while (!event_slots_used.compare_exchange_weak(used, used | 1U << slot));
    auto &e = event_pool[slot];
    std::memset(&e, 0, sizeof(e));
    e.kind = kind;
    e.generation = generation;
    e.reason = reason;
    e.received = now_ms();
    snprintf(e.data, sizeof(e.data), "%s", data);
    const bool sent = xQueueSend(events, &e, 0) == pdTRUE;
    event_slots_used.fetch_and(~(1U << slot));
    return sent;
}
void post(int kind, const char *data = "", int reason = 0) {
    if (!queue_event(kind, wifi_generation.load(), data, reason))
        ++dropped_events;
}
#ifndef CONFIG_KIT_TRANSPORT_MQTT
void set_token(const std::string &value) {
    nvs_handle_t h;
    ESP_ERROR_CHECK(nvs_open(NS, NVS_READWRITE, &h));
    ESP_ERROR_CHECK(nvs_set_str(h, "token", value.c_str()));
    ESP_ERROR_CHECK(nvs_commit(h));
    nvs_close(h);
    token = value;
}
#endif
void set_config(const Config &cfg) {
    nvs_handle_t h;
    ESP_ERROR_CHECK(nvs_open(NS, NVS_READWRITE, &h));
    ESP_ERROR_CHECK(nvs_set_blob(h, "config", &cfg, sizeof(cfg)));
    ESP_ERROR_CHECK(nvs_commit(h));
    nvs_close(h);
    saved = cfg;
}
void load() {
    nvs_handle_t h;
    if (nvs_open(NS, NVS_READONLY, &h) != ESP_OK)
        return;
    size_t n = sizeof(saved);
    if (nvs_get_blob(h, "config", &saved, &n) != ESP_OK || n != sizeof(saved))
        saved = {};
    saved.ssid[32] = 0;
    saved.password[63] = 0;
    saved.server[127] = 0;
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    kit::mqtt::Config stored;
    n = sizeof(stored);
    if (nvs_get_blob(h, kit::mqtt::config_key, &stored, &n) == ESP_OK)
        kit::mqtt::decode_config(&stored, n, mqtt_config);
#else
    char t[65] = {};
    n = sizeof(t);
    if (nvs_get_str(h, "token", t, &n) == ESP_OK)
        token = t;
#endif
    nvs_close(h);
}
void stop_server(bool network_available = false, bool reset_backoff = false) {
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    ota_updater::cancel();
    mqtt_transport::stop(network_available, reset_backoff);
#else
    (void)network_available;
    (void)reset_backoff;
    ++server_generation;
    if (client) {
        esp_websocket_client_stop(client);
        esp_websocket_client_destroy(client);
        client = nullptr;
    }
    session.clear();
    paired = false;
    cache.clear();
#endif
    server_state = "WAIT_NETWORK";
}
#ifndef CONFIG_KIT_TRANSPORT_MQTT
void send(const char *type, cJSON *payload = nullptr) {
    if (!payload)
        payload = cJSON_CreateObject();
    cJSON_AddNumberToObject(payload, "v", 1);
    cJSON_AddStringToObject(payload, "type", type);
    cJSON_AddStringToObject(payload, "session_id", session.c_str());
    auto s = json_string(payload);
    if (client)
        esp_websocket_client_send_text(client, s.c_str(), s.size(), pdMS_TO_TICKS(1000));
}
void result(const std::string &id, const char *status) {
    auto p = cJSON_CreateObject();
    cJSON_AddStringToObject(p, "request_id", id.c_str());
    cJSON_AddStringToObject(p, "status", status);
    send("command.result", p);
}
#endif
void wifi_event(void *, esp_event_base_t base, int32_t id, void *data) {
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_CONNECTED)
        post(associated);
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED)
        post(lost_ip, "", static_cast<wifi_event_sta_disconnected_t *>(data)->reason);
    if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        auto e = static_cast<ip_event_got_ip_t *>(data);
        char s[20];
        snprintf(s, sizeof(s), IPSTR, IP2STR(&e->ip_info.ip));
        post(got_ip, s);
    }
}
void station_barrier() {
    // Disconnect only STA: stopping Wi-Fi would also disconnect portal clients.
    auto err = esp_wifi_disconnect();
    if (err != ESP_OK && err != ESP_ERR_WIFI_NOT_CONNECT)
        ESP_ERROR_CHECK(err);
    ESP_ERROR_CHECK(esp_event_post(KIT_BARRIER, 0, nullptr, 0, portMAX_DELAY));
    if (xSemaphoreTake(barrier_done, pdMS_TO_TICKS(5000)) != pdTRUE)
        abort();
    Event discarded;
    while (xQueueReceive(events, &discarded, 0) == pdTRUE) {
    }
}
void connect_station(const Config &config) {
    wifi_config_t cfg = {};
    memcpy(cfg.sta.ssid, config.ssid, strlen(config.ssid));
    memcpy(cfg.sta.password, config.password, strlen(config.password));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &cfg));
    auto error = esp_wifi_connect();
    if (error != ESP_OK)
        last_error = "WIFI_CONNECT_ERROR";
}
const char *idle_screen_text() {
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    if (wifi.state == kit::WifiState::lan_ready)
        return mqtt_transport::online() ? "Kit Console\nSẵn sàng"
                                        : "Kit Console\nĐang kết nối MQTT...";
    return "Kit Console\nĐang kết nối Wi-Fi...";
#else
    return wifi.state == kit::WifiState::lan_ready ? "Kit Console\nSẵn sàng"
                                                   : "Kit Console\nĐang kết nối Wi-Fi...";
#endif
}
void portal(bool enabled) {
    if (enabled == ap_on)
        return;
    if (enabled) {
        wifi_config_t cfg = {};
        snprintf(reinterpret_cast<char *>(cfg.ap.ssid), sizeof(cfg.ap.ssid), "Kit-%.4s",
                 device_id.c_str() + device_id.size() - 4);
        memcpy(cfg.ap.password, ap_password.c_str(), ap_password.size());
        cfg.ap.authmode = WIFI_AUTH_WPA2_PSK;
        cfg.ap.max_connection = 2;
        ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));
        ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &cfg));
        portal_open.store(true);
        http_start();
        dns_start();
        std::string hint = std::string(reinterpret_cast<char *>(cfg.ap.ssid)) + "\n" + ap_password +
                           "\n192.168.4.1";
        display_text(hint.c_str());
    } else {
        portal_open.store(false);
        dns_stop();
        http_stop();
        ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
        display_text(idle_screen_text());
    }
    ap_on = enabled;
    next_snapshot = 0;
}
// Áp trạng thái Portal của WifiMachine. CRIT: không tự mở AP (thêm tải Wi-Fi/httpd); nút BOOT
// gọi portal(true) trực tiếp nên vẫn mở cứu hộ được.
void sync_portal(uint64_t now) {
#ifdef CONFIG_KIT_FACE_AI
    if (wifi.portal && !ap_on) {
        memory_pressure = kit::evaluate_memory_pressure(memory_monitor::sample());
        if (memory_pressure == kit::MemoryPressure::kCritical) {
            static uint64_t next_warning = 0;
            if (now >= next_warning) {
                ESP_LOGW("kit_memory", "Áp lực bộ nhớ CRIT: hoãn tự mở Portal, giữ BOOT để mở");
                next_warning = now + 30000;
            }
            return;
        }
    }
#else
    (void)now;
#endif
    portal(wifi.portal);
}
bool portal_access(httpd_req_t *req) {
    if (!portal_open.load())
        return false;
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    // Issue the portal token only on the address of the setup hotspot.
    esp_netif_ip_info_t ap_ip{};
    sockaddr_storage local{};
    socklen_t length = sizeof(local);
    if (esp_netif_get_ip_info(portal_ap, &ap_ip) != ESP_OK ||
        getsockname(httpd_req_to_sockfd(req), reinterpret_cast<sockaddr *>(&local), &length) != 0)
        return false;
    if (local.ss_family == AF_INET)
        return reinterpret_cast<const sockaddr_in *>(&local)->sin_addr.s_addr == ap_ip.ip.addr;
#if CONFIG_LWIP_IPV6
    if (local.ss_family == AF_INET6) {
        const auto &address = reinterpret_cast<const sockaddr_in6 *>(&local)->sin6_addr;
        const uint8_t mapped_prefix[] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};
        return memcmp(address.s6_addr, mapped_prefix, sizeof(mapped_prefix)) == 0 &&
               memcmp(address.s6_addr + sizeof(mapped_prefix), &ap_ip.ip.addr,
                      sizeof(ap_ip.ip.addr)) == 0;
    }
#endif
    return false;
#else
    (void)req;
    return true;
#endif
}
bool portal_auth(httpd_req_t *req) {
    char supplied[80] = {};
    return portal_access(req) &&
           httpd_req_get_hdr_value_str(req, "X-Portal-Token", supplied, sizeof(supplied)) ==
               ESP_OK &&
           portal_token == supplied;
}
esp_err_t respond(httpd_req_t *req, const std::string &body, const char *status = "200 OK") {
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, body.data(), body.size());
}
esp_err_t status_handler(httpd_req_t *req) {
    if (!portal_auth(req))
        return respond(req, "{\"error\":\"PORTAL_REQUIRED\"}", "403 Forbidden");
    std::lock_guard<std::mutex> lock(snapshot_mutex);
    return respond(req, snapshot);
}
esp_err_t scan_handler(httpd_req_t *req) {
    if (!portal_auth(req))
        return respond(req, "{\"error\":\"PORTAL_REQUIRED\"}", "403 Forbidden");
    post(scan);
    return respond(req, "{\"status\":\"scan_requested\"}", "202 Accepted");
}
esp_err_t provision_handler(httpd_req_t *req) {
    if (!portal_auth(req))
        return respond(req, "{\"error\":\"PORTAL_REQUIRED\"}", "403 Forbidden");
    if (req->content_len <= 0 || req->content_len > 1024)
        return respond(req, "{\"error\":\"INVALID_LENGTH\"}", "400 Bad Request");
    std::unique_ptr<char, HeapFree> buffer(static_cast<char *>(psram_first(1025)));
    if (!buffer)
        return respond(req, "{\"error\":\"BUSY\"}", "503 Service Unavailable");
    char *body = buffer.get();
    int used = 0;
    while (used < req->content_len) {
        int n = httpd_req_recv(req, body + used, req->content_len - used);
        if (n <= 0)
            return ESP_FAIL;
        used += n;
    }
    body[used] = 0;
    auto root = cJSON_ParseWithLength(body, used);
    auto ssid = field(root, "ssid"), password = field(root, "password"),
         server = field(root, "server");
    bool valid = root && kit::valid_config(ssid, password, server, !mqtt_mode) &&
                 strstr(body, "\\u0000") == nullptr;
    cJSON_Delete(root);
    if (!valid)
        return respond(req, "{\"error\":\"INVALID_CONFIG\"}", "400 Bad Request");
    if (!queue_event(configure, 0, body))
        return respond(req, "{\"error\":\"BUSY\"}", "503 Service Unavailable");
    return respond(req, "{\"attempt_id\":\"queued\"}", "202 Accepted");
}
#ifdef CONFIG_KIT_TRANSPORT_MQTT
esp_err_t test_event_handler(httpd_req_t *req) {
    if (!portal_auth(req))
        return respond(req, "{\"error\":\"PORTAL_REQUIRED\"}", "403 Forbidden");
    if (!mqtt_transport::online())
        return respond(req, "{\"error\":\"MQTT_NOT_ONLINE\"}", "409 Conflict");
    if (req->content_len > 16)
        return respond(req, "{\"error\":\"INVALID_LENGTH\"}", "400 Bad Request");
    char body[17] = {};
    size_t used = 0;
    while (used < req->content_len) {
        const int count = httpd_req_recv(req, body + used, req->content_len - used);
        if (count <= 0)
            return ESP_FAIL;
        used += count;
    }
    if (used && (used != 2 || std::memcmp(body, "{}", 2) != 0))
        return respond(req, "{\"error\":\"INVALID_REQUEST\"}", "400 Bad Request");
    std::lock_guard<std::mutex> lock(test_request_mutex);
    const auto now = now_ms();
    if (!test_request_cooldown.ready(now))
        return respond(req, "{\"error\":\"TEST_EVENT_COOLDOWN\"}", "429 Too Many Requests");
    if (!queue_event(test_device_event, 0))
        return respond(req, "{\"error\":\"BUSY\"}", "503 Service Unavailable");
    test_request_cooldown.accepted(now);
    return respond(req,
                   "{\"status\":\"queued\",\"message\":\"Đã xếp yêu cầu; xem bộ đếm sự kiện và ACK "
                   "Backend.\"}",
                   "202 Accepted");
}
esp_err_t mqtt_config_handler(httpd_req_t *req) {
    if (!portal_auth(req))
        return respond(req, "{\"error\":\"PORTAL_REQUIRED\"}", "403 Forbidden");
    if (req->content_len == 0 || req->content_len > 6144)
        return respond(req, "{\"error\":\"INVALID_LENGTH\"}", "400 Bad Request");
    std::string body(req->content_len, '\0');
    size_t used = 0;
    while (used < body.size()) {
        const int count = httpd_req_recv(req, body.data() + used, body.size() - used);
        if (count <= 0)
            return ESP_FAIL;
        used += count;
    }
    kit::mqtt::Config candidate;
    if (!kit::mqtt::parse_config(body, candidate))
        return respond(req, "{\"error\":\"INVALID_MQTT_CONFIG\"}", "400 Bad Request");
    nvs_handle_t h;
    auto err = nvs_open(NS, NVS_READWRITE, &h);
    if (err == ESP_OK) {
        err = nvs_set_blob(h, kit::mqtt::config_key, &candidate, sizeof(candidate));
        if (err == ESP_OK)
            err = nvs_commit(h);
        nvs_close(h);
    }
    if (err != ESP_OK)
        return respond(req, "{\"error\":\"STORAGE_FAILED\"}", "500 Internal Server Error");
    {
        std::lock_guard<std::mutex> lock(mqtt_config_mutex);
        pending_mqtt_config = candidate;
        mqtt_config_changed = true;
    }
    return respond(req, "{\"status\":\"saved\"}");
}
#endif
// Save for the next boot: changing AP credentials now would evict the browser.
esp_err_t hotspot_password_handler(httpd_req_t *req) {
    if (!portal_auth(req))
        return respond(req, "{\"error\":\"PORTAL_REQUIRED\"}", "403 Forbidden");
    if (req->content_len <= 0 || req->content_len > 256)
        return respond(req, "{\"error\":\"INVALID_LENGTH\"}", "400 Bad Request");
    char body[257] = {};
    int used = 0;
    while (used < req->content_len) {
        int n = httpd_req_recv(req, body + used, req->content_len - used);
        if (n <= 0)
            return ESP_FAIL;
        used += n;
    }
    auto root = cJSON_ParseWithLength(body, used);
    auto password = field(root, "password");
    cJSON_Delete(root);
    bool valid = password.size() >= 8 && password.size() <= 63;
    for (unsigned char c : password)
        valid = valid && c >= 32 && c <= 126;
    if (!valid || strstr(body, "\\u0000"))
        return respond(req, "{\"error\":\"INVALID_PASSWORD\"}", "400 Bad Request");
    nvs_handle_t h;
    auto err = nvs_open(NS, NVS_READWRITE, &h);
    if (err == ESP_OK) {
        err = nvs_set_str(h, "ap_password", password.c_str());
        if (err == ESP_OK)
            err = nvs_commit(h);
        nvs_close(h);
    }
    if (err != ESP_OK)
        return respond(req, "{\"error\":\"STORAGE_FAILED\"}", "500 Internal Server Error");
    return respond(req, "{\"status\":\"saved_for_next_boot\"}");
}
esp_err_t auth_action(httpd_req_t *req, int kind) {
    if (!portal_auth(req))
        return respond(req, "{\"error\":\"PORTAL_REQUIRED\"}", "403 Forbidden");
    if (mqtt_mode)
        return respond(req, "{\"error\":\"WEBSOCKET_DISABLED\"}", "409 Conflict");
    if (!queue_event(kind, 0))
        return respond(req, "{\"error\":\"BUSY\"}", "503 Service Unavailable");
    return respond(req, "{\"status\":\"queued\"}", "202 Accepted");
}
esp_err_t retry_auth_handler(httpd_req_t *req) { return auth_action(req, retry_auth); }
esp_err_t recover_auth_handler(httpd_req_t *req) { return auth_action(req, recover_auth); }
extern const char portal_html[] asm("_binary_portal_html_start");
esp_err_t page_handler(httpd_req_t *req) {
    if (!portal_access(req)) {
        httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, "Portal closed");
        return ESP_OK;
    }
    std::string page = portal_html;
    auto p = page.find("__TOKEN__");
    page.replace(p, 9, portal_token);
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, page.data(), page.size());
}
void http_start() {
    if (http_server)
        return;
    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
#ifdef CONFIG_KIT_FACE_AI
    cfg.core_id = 0;
#endif
    cfg.stack_size = 6144;
    cfg.max_uri_handlers = 10;
    cfg.uri_match_fn = httpd_uri_match_wildcard;
    const esp_err_t err = httpd_start(&http_server, &cfg);
    if (err != ESP_OK) {
        ESP_LOGE("kit_portal", "httpd_start thất bại: %s", esp_err_to_name(err));
        http_server = nullptr;
        return;
    }
    httpd_uri_t handlers[] = {
        {"/api/v1/status", HTTP_GET, status_handler, nullptr},
        {"/api/v1/wifi/scan", HTTP_GET, scan_handler, nullptr},
        {"/api/v1/provision", HTTP_POST, provision_handler, nullptr},
        {"/api/v1/hotspot/password", HTTP_POST, hotspot_password_handler, nullptr},
        {"/api/v1/auth/retry", HTTP_POST, retry_auth_handler, nullptr},
        {"/api/v1/auth/recover", HTTP_POST, recover_auth_handler, nullptr},
#ifdef CONFIG_KIT_TRANSPORT_MQTT
        {"/api/v1/mqtt", HTTP_POST, mqtt_config_handler, nullptr},
        {"/api/v1/test-event", HTTP_POST, test_event_handler, nullptr},
#endif
        {"/*", HTTP_GET, page_handler, nullptr}};
    for (auto &h : handlers) {
        const esp_err_t reg = httpd_register_uri_handler(http_server, &h);
        if (reg != ESP_OK) {
            ESP_LOGE("kit_portal", "Đăng ký URI %s thất bại: %s", h.uri, esp_err_to_name(reg));
            http_stop();
            return;
        }
    }
}
void http_stop() {
    if (!http_server)
        return;
    httpd_stop(http_server);
    http_server = nullptr;
}
#ifndef CONFIG_KIT_TRANSPORT_MQTT
// WebSocket library invokes callbacks on its own task. Only the queue crosses
// into the owner task.
void ws_event(void *context, esp_event_base_t, int32_t id, void *value) {
    const auto epoch = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(context));
    auto enqueue = [&](int kind, const char *data = "", int reason = 0) {
        if (!queue_event(kind, epoch, data, reason))
            ++dropped_events;
    };
    static kit::FrameAssembler frame;
    if (id == WEBSOCKET_EVENT_CONNECTED) {
        enqueue(ws_connected);
    } else if (id == WEBSOCKET_EVENT_DATA) {
        auto e = static_cast<esp_websocket_event_data_t *>(value);
        if (e->op_code != 1 && e->op_code != 0)
            return;
        const auto assembled =
            frame.feed(e->data_ptr, e->data_len, e->payload_offset, e->payload_len);
        if (assembled == kit::FrameAssembler::Result::invalid)
            enqueue(ws_down);
        else if (assembled == kit::FrameAssembler::Result::complete)
            enqueue(ws_data, frame.value().c_str());
    } else if (id == WEBSOCKET_EVENT_DISCONNECTED || id == WEBSOCKET_EVENT_ERROR) {
        auto e = static_cast<esp_websocket_event_data_t *>(value);
        enqueue(ws_down, "", e ? e->error_handle.esp_ws_handshake_status_code : 0);
    }
}
bool register_device() {
    last_error = "REGISTER_NETWORK_ERROR";
    auto payload = cJSON_CreateObject();
    cJSON_AddStringToObject(payload, "device_id", device_id.c_str());
    auto body = json_string(payload);
    std::string url = std::string(saved.server) + "/api/v1/register";
    esp_http_client_config_t cfg = {};
    cfg.url = url.c_str();
    cfg.timeout_ms = 5000;
    auto h = esp_http_client_init(&cfg);
    if (!h) {
        last_error = "REGISTER_INIT_FAILED";
        return false;
    }
    esp_http_client_set_method(h, HTTP_METHOD_POST);
    esp_http_client_set_header(h, "Content-Type", "application/json");
    esp_http_client_set_post_field(h, body.c_str(), body.size());
    bool ok = false;
    if (esp_http_client_open(h, body.size()) == ESP_OK &&
        esp_http_client_write(h, body.c_str(), body.size()) == static_cast<int>(body.size())) {
        if (esp_http_client_fetch_headers(h) >= 0) {
            char response[1024] = {};
            int length = esp_http_client_read_response(h, response, sizeof(response) - 1);
            int status = esp_http_client_get_status_code(h);
            auto root = length > 0 ? cJSON_ParseWithLength(response, length) : nullptr;
            last_error = kit::registration_error(status, field(root, "error"));
            auto issued = field(root, "token");
            bool valid = issued.size() == 64;
            for (unsigned char c : issued)
                valid = valid && ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'));
            if (status == 200 && valid) {
                // Preserve the old token on every failed recovery attempt.
                set_token(issued);
                last_error.clear();
                ok = true;
            }
            cJSON_Delete(root);
        }
    }
    esp_http_client_cleanup(h);
    return ok;
}
void start_server() {
    if (token.empty() && !register_device()) {
        const bool permanent = last_error == "ALREADY_REGISTERED" ||
                               last_error == "DEVICE_DISABLED" || last_error == "REGISTRY_FULL" ||
                               last_error == "REGISTER_FORBIDDEN";
        rejected = permanent;
        server_state = permanent ? "REGISTRATION_BLOCKED" : "RETRY_WAIT";
        return;
    }
    std::string url = std::string(saved.server);
    url.replace(0, 4, "ws");
    url += "/api/v1/device-channel?device_id=" + device_id;
    std::string headers = "Authorization: Bearer " + token + "\r\n";
    esp_websocket_client_config_t cfg = {};
    cfg.uri = url.c_str();
    cfg.headers = headers.c_str();
    cfg.disable_auto_reconnect = true;
    cfg.network_timeout_ms = 3000;
    cfg.task_stack = 6144;
    cfg.buffer_size = 1024;
    client = esp_websocket_client_init(&cfg);
    if (!client) {
        last_error = "WS_INIT_FAILED";
        return;
    }
    ++server_generation;
    esp_websocket_register_events(
        client, WEBSOCKET_EVENT_ANY, ws_event,
        reinterpret_cast<void *>(static_cast<uintptr_t>(server_generation.load())));
    esp_websocket_client_start(client);
    server_state = "CONNECTING";
    server_seen = now_ms();
}
void handle_message(const Event &e) {
    auto root = cJSON_Parse(e.data);
    if (!root) {
        last_error = "INVALID_SERVER_JSON";
        return;
    }
    auto v = cJSON_GetObjectItem(root, "v");
    auto type = field(root, "type"), incoming = field(root, "session_id");
    if (!cJSON_IsNumber(v) || v->valueint != 1 || incoming.empty() || incoming.size() > 64) {
        cJSON_Delete(root);
        return;
    }
    if (type == "welcome") {
        if (!session.empty() && session != incoming) {
            cJSON_Delete(root);
            return;
        }
        session = incoming;
        paired = cJSON_IsTrue(cJSON_GetObjectItem(root, "paired"));
        server_state = paired ? "ONLINE" : "WAIT_PAIRING";
        server_failures = 0;
        server_seen = now_ms();
        heartbeat_at = 0;
        std::string message = paired ? "Kit trực tuyến" : ("Mã ghép nối:\n" + field(root, "code"));
        display_text(message.c_str());
    } else if (incoming == session) {
        server_seen = now_ms();
        if (type == "display.set" && paired) {
            auto id = field(root, "request_id"), text = field(root, "text");
            auto ttl = cJSON_GetObjectItem(root, "ttl_ms");
            bool id_ok = !id.empty() && id.size() <= 64 &&
                         id.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTU"
                                              "VWXYZ0123456789_-") == std::string::npos;
            if (!id_ok) {
                cJSON_Delete(root);
                return;
            }
            if (auto prior = cache.find(id)) {
                result(id, prior->text == text ? prior->result.c_str() : "failed");
            } else if (!kit::valid_text(text) || !cJSON_IsNumber(ttl) || ttl->valuedouble <= 0 ||
                       ttl->valuedouble > 5000 ||
                       now_ms() - e.received >= static_cast<uint64_t>(ttl->valuedouble)) {
                result(id, "failed");
            } else {
                result(id, "received");
                const char *status = display_text(text.c_str()) ? "display_flushed" : "failed";
                cache.put(id, text, status);
                result(id, status);
            }
        }
    }
    cJSON_Delete(root);
}
#endif
void update_snapshot() {
    auto root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "transport", mqtt_mode ? "mqtt" : "websocket");
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    const auto config = kit::mqtt::public_config(mqtt_config, mqtt_transport::clock_synced());
    cJSON_AddRawToObject(root, "mqtt", config.c_str());
    cJSON_AddNumberToObject(root, "mqtt_dropped", mqtt_transport::dropped());
    const auto door = door_output::snapshot();
    cJSON_AddStringToObject(root, "door_state", door.presence.unlocked ? "unlocked" : "locked");
    cJSON_AddNumberToObject(root, "door_triggers", door.triggers);
    const auto delivery = mqtt_transport::diagnostics();
    cJSON_AddNumberToObject(root, "mqtt_stack_free", delivery.mqtt_stack_free);
    cJSON_AddNumberToObject(root, "mqtt_results_pending", delivery.pending);
    cJSON_AddNumberToObject(root, "mqtt_results_enqueue_failed", delivery.counters.enqueue_failed);
    cJSON_AddNumberToObject(root, "mqtt_results_expired", delivery.counters.expired);
    cJSON_AddNumberToObject(root, "mqtt_results_exhausted", delivery.counters.exhausted);
    cJSON_AddNumberToObject(root, "mqtt_results_overflow", delivery.counters.overflow);
    cJSON_AddNumberToObject(root, "mqtt_results_discarded", delivery.counters.discarded);
    cJSON_AddNumberToObject(root, "mqtt_results_delivered", delivery.counters.delivered);
    cJSON_AddNumberToObject(root, "mqtt_results_replays", delivery.counters.replays);
    cJSON_AddNumberToObject(root, "mqtt_events_pending", delivery.events_pending);
    cJSON_AddNumberToObject(root, "mqtt_events_created", delivery.events.created);
    cJSON_AddNumberToObject(root, "mqtt_events_accepted", delivery.events.accepted);
    cJSON_AddNumberToObject(root, "mqtt_events_enqueue_failed", delivery.events.enqueue_failed);
    cJSON_AddNumberToObject(root, "mqtt_events_expired", delivery.events.expired);
    cJSON_AddNumberToObject(root, "mqtt_events_exhausted", delivery.events.exhausted);
    cJSON_AddNumberToObject(root, "mqtt_events_overflow", delivery.events.overflow);
    cJSON_AddNumberToObject(root, "mqtt_events_discarded", delivery.events.discarded);
#endif
    cJSON_AddStringToObject(root, "wifi", wifi.name());
    cJSON_AddStringToObject(root, "server", server_state.c_str());
    cJSON_AddStringToObject(root, "ip", ip.c_str());
    cJSON_AddStringToObject(root, "error", last_error.c_str());
    cJSON_AddNumberToObject(root, "attempt_id", wifi.generation);
    cJSON_AddNumberToObject(root, "dropped_events", dropped_events.load());
    const auto largest = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL);
    const auto psram = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    const auto stack = uxTaskGetStackHighWaterMark(nullptr) * sizeof(StackType_t);
    const auto minimum = heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL);
    cJSON_AddNumberToObject(root, "largest_internal", largest);
    cJSON_AddNumberToObject(root, "free_psram", psram);
    cJSON_AddNumberToObject(root, "stack_free", stack);
    cJSON_AddNumberToObject(root, "free_internal", heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
    cJSON_AddNumberToObject(root, "min_internal", minimum);
    cJSON_AddItemToObject(root, "networks", cJSON_Parse(networks.c_str()));
    auto value = json_string(root);
    std::lock_guard<std::mutex> lock(snapshot_mutex);
    snapshot = value;
}
#ifdef CONFIG_KIT_TRANSPORT_MQTT
// Gọi mỗi vòng lặp chính; không cấp phát heap. Lấy mẫu 1 s, log kit_memory 30 s, OOM log ngay.
void log_memory_health(uint64_t now) {
    static uint64_t next_sample = 0, next_memory_log = 0;
    static unsigned reported_losses = 0, reported_event_losses = 0;
#ifdef CONFIG_KIT_FACE_AI
    static unsigned reported_oom = 0;
    const unsigned oom = memory_monitor::oom_count();
    if (oom != reported_oom) {
        ESP_LOGE("kit_memory", "CẢNH BÁO OOM: oom_cnt=%u last_size=%u last_caps=0x%x", oom,
                 static_cast<unsigned>(memory_monitor::oom_last_size()),
                 static_cast<unsigned>(memory_monitor::oom_last_caps()));
        reported_oom = oom;
        next_sample = 0;
    }
#endif
    if (now < next_sample)
        return;
    next_sample = now + 1000;
    const auto delivery = mqtt_transport::diagnostics();
    const unsigned losses = delivery.counters.expired + delivery.counters.exhausted +
                            delivery.counters.overflow + delivery.counters.discarded;
    if (losses != reported_losses) {
        ESP_LOGW("kit_mqtt",
                 "Results không giao được: hết tuổi=%u, hết lượt=%u, tràn=%u, đổi đích=%u",
                 delivery.counters.expired, delivery.counters.exhausted, delivery.counters.overflow,
                 delivery.counters.discarded);
        reported_losses = losses;
    }
    const unsigned event_losses = delivery.events.expired + delivery.events.exhausted +
                                  delivery.events.overflow + delivery.events.discarded;
    if (event_losses != reported_event_losses) {
        ESP_LOGW("kit_event",
                 "Sự kiện thử chưa được xác nhận: hết tuổi=%u, hết lượt=%u, tràn=%u, đổi đích=%u",
                 delivery.events.expired, delivery.events.exhausted, delivery.events.overflow,
                 delivery.events.discarded);
        reported_event_losses = event_losses;
    }
#ifdef CONFIG_KIT_FACE_AI
    const auto sample = memory_monitor::sample();
    memory_pressure = kit::evaluate_memory_pressure(sample);
    const auto minimum = sample.min_internal, largest = sample.largest_internal;
    const auto psram = sample.free_psram;
#else
    const auto minimum = heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL);
    const auto largest = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL);
    const auto psram = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
#endif
    if (now < next_memory_log)
        return;
    next_memory_log = now + 30000;
    const auto stack = uxTaskGetStackHighWaterMark(nullptr) * sizeof(StackType_t);
    // Giữ nguyên tên/định dạng trường cũ: scripts/verify-kit-memory-uart.py đọc trực tiếp dòng này.
    ESP_LOGI("kit_memory",
             "Bộ nhớ (byte): min_internal=%u largest_internal=%u free_psram=%u "
#ifdef CONFIG_KIT_FACE_AI
             "largest_dma=%u largest_main=%u oom_cnt=%u free_internal=%u min_psram=%u "
             "stack_face=%u pressure=%s "
#endif
             "stack_free=%u mqtt_stack_free=%u; results_chờ=%u enqueue_lỗi=%u",
             static_cast<unsigned>(minimum), static_cast<unsigned>(largest),
             static_cast<unsigned>(psram),
#ifdef CONFIG_KIT_FACE_AI
             static_cast<unsigned>(sample.largest_dma),
             static_cast<unsigned>(sample.largest_default_internal), sample.oom_count,
             static_cast<unsigned>(sample.free_internal), static_cast<unsigned>(sample.min_psram),
             face_worker::snapshot().stack_free, kit::pressure_name(memory_pressure),
#endif
             static_cast<unsigned>(stack), delivery.mqtt_stack_free,
             static_cast<unsigned>(delivery.pending), delivery.counters.enqueue_failed);
    const auto door = door_output::snapshot();
    ESP_LOGI("kit_door", "door_state=%s door_triggers=%u",
             door.presence.unlocked ? "unlocked" : "locked", door.triggers);
}
#endif
void process(const Event &e) {
    if ((e.kind == associated || e.kind == lost_ip) && e.generation != wifi_generation.load())
        return;
#ifndef CONFIG_KIT_TRANSPORT_MQTT
    if (e.kind >= ws_data && e.generation != server_generation.load())
        return;
#endif
    switch (e.kind) {
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    case test_device_event:
        if (!mqtt_transport::test_event(now_ms()))
            last_error = "TEST_EVENT_NOT_QUEUED";
        else
            last_error.clear();
        break;
#endif
    case associated:
        wifi.associated(e.generation);
        break;
    case got_ip:
        if (wifi.got_ip(e.generation, now_ms())) {
            if (!ap_on)
                wifi.portal = false;
            ip = e.data;
            if (trial) {
                // Network/address changes must preserve the device credential.
                set_config(candidate);
                trial = false;
#ifndef CONFIG_KIT_TRANSPORT_MQTT
                rejected = false;
#endif
            }
            last_error.clear();
#ifndef CONFIG_KIT_TRANSPORT_MQTT
            server_retry = 0;
#endif
            server_state = "CONNECTING";
        }
        break;
    case lost_ip:
        ip.clear();
        stop_server();
        last_error = e.reason == WIFI_REASON_AUTH_FAIL || e.reason == WIFI_REASON_HANDSHAKE_TIMEOUT
                         ? "WIFI_AUTH_FAILED"
                     : e.reason == WIFI_REASON_NO_AP_FOUND ? "AP_NOT_FOUND"
                                                           : "WIFI_DISCONNECTED";
        wifi.disconnected(now_ms(), esp_random());
        break;
    case configure: {
        auto root = cJSON_Parse(e.data);
        auto ssid = field(root, "ssid"), password = field(root, "password"),
             server = field(root, "server");
        cJSON_Delete(root);
        // Disconnect STA and establish an event-loop barrier before advancing the
        // attempt generation.
        stop_server(wifi.state == kit::WifiState::lan_ready);
        station_barrier();
        candidate = {};
        snprintf(candidate.ssid, sizeof(candidate.ssid), "%s", ssid.c_str());
        snprintf(candidate.password, sizeof(candidate.password), "%s", password.c_str());
        snprintf(candidate.server, sizeof(candidate.server), "%s",
                 mqtt_mode ? saved.server : server.c_str());
        trial = true;
        wifi.start(now_ms(), true);
        wifi_generation.store(wifi.generation);
        wifi.portal = true;
        connect_station(candidate);
        last_error.clear();
        break;
    }
    case scan:
        scan_pending = true;
        break;
#ifndef CONFIG_KIT_TRANSPORT_MQTT
    case retry_auth:
    case recover_auth:
        if (wifi.state != kit::WifiState::lan_ready) {
            last_error = "NETWORK_REQUIRED";
            break;
        }
        stop_server();
        if (e.kind == recover_auth && !register_device()) {
            rejected = true;
            server_state = "RECOVERY_BLOCKED";
            break;
        }
        rejected = false;
        server_retry = 0;
        server_state = "CONNECTING";
        last_error.clear();
        break;
    case ws_data:
        handle_message(e);
        break;
    case ws_connected: {
        auto p = cJSON_CreateObject();
        cJSON_AddStringToObject(p, "boot_id", boot_id.c_str());
        cJSON_AddStringToObject(p, "firmware", esp_app_get_description()->version);
        cJSON_AddStringToObject(p, "ip", ip.c_str());
        send("hello", p);
        break;
    }
    case ws_down:
        if (e.reason == 401 || e.reason == 403) {
            rejected = true;
            stop_server();
            server_state = "AUTH_REJECTED";
            last_error = "AUTH_REJECTED";
            wifi.portal = true;
            wifi.deadline = now_ms() + 30000;
            break;
        }
        stop_server();
        server_state = "RETRY_WAIT";
        last_error = "SERVER_DISCONNECTED";
        server_retry = now_ms() + std::min(30000U, 1000U << std::min(server_failures++, 5U)) +
                       (esp_random() % 251);
        break;
#endif
    }
}
} // namespace
extern "C" void app_main() {
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    door_output::init();
    speaker::init();
#endif
#ifdef CONFIG_KIT_FACE_AI
    memory_monitor::init();
    memory_monitor::log_heap_regions("boot_init");
#endif
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    ota_updater::init();
#endif
#if defined(CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC) && defined(CONFIG_KIT_FACE_STORE_V2)
    init_secure_nvs();
#else
    // Không mở NVS mã hóa bằng driver bản rõ sau khi hạ phiên bản.
    ESP_ERROR_CHECK(esp_efuse_get_key_purpose(EFUSE_BLK_KEY0) == ESP_EFUSE_KEY_PURPOSE_HMAC_UP
                        ? ESP_ERR_INVALID_STATE
                        : ESP_OK);
    ESP_ERROR_CHECK(nvs_flash_init()); // Never erase user NVS on initialization errors.
#endif
    static StaticQueue_t queue_control;
    auto storage = static_cast<uint8_t *>(
        heap_caps_malloc(12 * sizeof(Event), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!storage)
        abort();
    events = xQueueCreateStatic(12, sizeof(Event), storage, &queue_control);
    event_pool = static_cast<Event *>(psram_first(event_slots * sizeof(Event)));
    if (!events || !event_pool)
        abort();
    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    char id[20];
    snprintf(id, sizeof(id), "kit-%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4],
             mac[5]);
    device_id = id;
    portal_token = random_hex(24);
    {
        nvs_handle_t h;
        ESP_ERROR_CHECK(nvs_open(NS, NVS_READWRITE, &h));
        char password[64] = {};
        size_t size = sizeof(password);
        auto err = nvs_get_str(h, "ap_password", password, &size);
        if (err == ESP_ERR_NVS_NOT_FOUND) {
            ap_password = random_hex(8);
            ESP_ERROR_CHECK(nvs_set_str(h, "ap_password", ap_password.c_str()));
            ESP_ERROR_CHECK(nvs_commit(h));
        } else {
            ESP_ERROR_CHECK(err);
            ap_password = password;
            if (ap_password.size() < 8 || ap_password.size() > 63)
                abort();
        }
        nvs_close(h);
    }
    load();
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    mqtt_transport::init();
#endif
#ifdef CONFIG_KIT_FACE_AI
    memory_monitor::log_heap_regions("after_nvs_mqtt_init");
#endif
#if defined(CONFIG_KIT_FACE_AI) && CONFIG_KIT_FACE_STATUS_LED_GPIO >= 0
    bool led_state = false;
    ESP_ERROR_CHECK(gpio_set_level(face_led_gpio, !face_led_active_high));
    ESP_ERROR_CHECK(gpio_set_direction(face_led_gpio, GPIO_MODE_OUTPUT));
#endif
    ESP_ERROR_CHECK(display_init() ? ESP_OK : ESP_FAIL);
#ifdef CONFIG_KIT_FACE_AI
    memory_monitor::log_heap_regions("after_display");
#endif
    gpio_set_direction(static_cast<gpio_num_t>(board::boot), GPIO_MODE_INPUT);
    gpio_set_pull_mode(static_cast<gpio_num_t>(board::boot), GPIO_PULLUP_ONLY);
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    barrier_done = xSemaphoreCreateBinary();
    if (!barrier_done)
        abort();
    ESP_ERROR_CHECK(esp_event_handler_register(
        KIT_BARRIER, ESP_EVENT_ANY_ID,
        [](void *, esp_event_base_t, int32_t, void *) { xSemaphoreGive(barrier_done); }, nullptr));
    esp_netif_create_default_wifi_sta();
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    portal_ap = esp_netif_create_default_wifi_ap();
#else
    esp_netif_create_default_wifi_ap();
#endif
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event, nullptr));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, wifi_event, nullptr));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_start());
#ifdef CONFIG_KIT_FACE_AI
    boot_id = random_hex(8);
#else
    boot_id = random_hex(16);
#endif
    wifi.start(now_ms(), saved.ssid[0]);
    wifi_generation.store(wifi.generation);
    if (saved.ssid[0])
        connect_station(saved);
#ifdef CONFIG_KIT_FACE_AI
    memory_monitor::log_heap_regions("after_wifi_start");
    // Đánh giá áp lực trước lần tự mở Portal đầu tiên để nhánh CRIT bảo vệ cả lúc boot.
    memory_pressure = kit::evaluate_memory_pressure(memory_monitor::sample());
#endif
    sync_portal(now_ms());
    if (!ap_on)
        display_text(idle_screen_text());
#ifdef CONFIG_KIT_FACE_AI
    memory_monitor::log_heap_regions("after_portal_sync");
    face_worker::start_after_wifi(boot_id, ota_updater::pending_verification());
    mqtt_transport::face_route(mqtt_config);
    memory_monitor::log_heap_regions("after_face_start");
#endif
    bool was_lan_ready = wifi.state == kit::WifiState::lan_ready;
#ifdef CONFIG_KIT_TRANSPORT_MQTT
    bool was_mqtt_online = false;
#endif
    while (true) {
        Event e;
#ifdef CONFIG_KIT_FACE_AI
        constexpr auto app_wait_ms = 20;
#else
        constexpr auto app_wait_ms = 50;
#endif
        if (xQueueReceive(events, &e, pdMS_TO_TICKS(app_wait_ms)) == pdTRUE)
            process(e);
        auto now = now_ms();
        if (trial && wifi.state != kit::WifiState::lan_ready &&
            now - wifi.outage_started >= 60000) {
            trial = false;
            last_error = "CONFIG_TIMEOUT";
            station_barrier();
            wifi.start(now, saved.ssid[0]);
            wifi_generation.store(wifi.generation);
            wifi.portal = true;
            if (saved.ssid[0])
                connect_station(saved);
        }
        const auto before_tick = wifi.state;
        const bool reconnect = wifi.tick(now);
        if ((before_tick == kit::WifiState::connecting || before_tick == kit::WifiState::wait_ip) &&
            wifi.state == kit::WifiState::retry_wait) {
            esp_wifi_disconnect();
            last_error = "WIFI_CONNECT_TIMEOUT";
        }
        if (reconnect) {
            wifi_generation.store(wifi.generation);
            connect_station(trial ? candidate : saved);
        }
        sync_portal(now);
#ifdef CONFIG_KIT_FACE_AI
        const auto press =
            boot_button.update(!gpio_get_level(static_cast<gpio_num_t>(board::boot)), now);
        if (press == kit::BootPress::kPortal) {
            wifi.portal = true;
            portal(true);
            wifi.deadline = now + 30000;
        } else if (press == kit::BootPress::kShort) {
            face_worker::confirm_boot_press(boot_button.pressed_at());
        }
#else
        if (!gpio_get_level(static_cast<gpio_num_t>(board::boot))) {
            if (!button_at)
                button_at = now;
            if (now - button_at >= 3000) {
                wifi.portal = true;
                portal(true);
                button_at = now;
                wifi.deadline = now + 30000;
            }
        } else
            button_at = 0;
#endif
        if (scan_pending && wifi.state != kit::WifiState::connecting &&
            wifi.state != kit::WifiState::wait_ip) {
            scan_pending = false;
            wifi_scan_config_t sc = {};
            if (esp_wifi_scan_start(&sc, true) == ESP_OK) {
                uint16_t count = 20;
                std::unique_ptr<wifi_ap_record_t, HeapFree> aps(
                    static_cast<wifi_ap_record_t *>(psram_first(count * sizeof(wifi_ap_record_t))));
                if (aps) {
                    ESP_ERROR_CHECK(esp_wifi_scan_get_ap_records(&count, aps.get()));
                } else {
                    count = 0;
                    esp_wifi_clear_ap_list();
                }
                auto list = cJSON_CreateArray();
                for (unsigned i = 0; i < count; i++) {
                    auto r = cJSON_CreateObject();
                    char ssid[33] = {};
                    const auto &ap = aps.get()[i];
                    memcpy(ssid, ap.ssid, 32);
                    cJSON_AddStringToObject(r, "ssid", ssid);
                    cJSON_AddNumberToObject(r, "rssi", ap.rssi);
                    cJSON_AddNumberToObject(r, "auth", ap.authmode);
                    cJSON_AddItemToArray(list, r);
                }
                networks = json_string(list);
            }
        }
#ifdef CONFIG_KIT_TRANSPORT_MQTT
        bool config_changed;
        {
            std::lock_guard<std::mutex> lock(mqtt_config_mutex);
            config_changed = mqtt_config_changed;
            if (config_changed) {
                mqtt_config = pending_mqtt_config;
                pending_mqtt_config = {};
                mqtt_config_changed = false;
            }
        }
        if (config_changed) {
            stop_server(wifi.state == kit::WifiState::lan_ready, true);
#ifdef CONFIG_KIT_FACE_AI
            mqtt_transport::face_route(mqtt_config);
#endif
        }
        if (wifi.state == kit::WifiState::lan_ready)
            server_state = mqtt_transport::tick(mqtt_config, boot_id, now_ms());
        const bool lan_ready = wifi.state == kit::WifiState::lan_ready;
        const bool mqtt_online = lan_ready && mqtt_transport::online();
        if (!ap_on && (lan_ready != was_lan_ready || mqtt_online != was_mqtt_online))
            display_text(idle_screen_text());
        was_lan_ready = lan_ready;
        was_mqtt_online = mqtt_online;
#ifdef CONFIG_KIT_FACE_AI
        const auto face = face_worker::snapshot();
        const bool ota_busy = ota_updater::busy();
        const bool ota_verifying = ota_updater::pending_verification();
        if (!ota_busy)
            face_worker::resume_after_ota();
        if (!ota_verifying)
            face_worker::boot_verified();
        const auto display_now = now_ms();
        display_tick(display_now, ota_busy, ota_verifying, face);
#if CONFIG_KIT_FACE_STATUS_LED_GPIO >= 0
        const bool enrolling =
            face.enrolling && face.notice.enroll && face.notice.stamp == face.stamp;
        const bool want =
            kit::face_status_led_on(ota_busy, ota_verifying, enrolling, face.notice.icon,
                                    display_now, face.led_activity_until);
        if (want != led_state) {
            gpio_set_level(face_led_gpio, want == face_led_active_high);
            led_state = want;
        }
#endif
        const bool face_ready = face.firmware_ready, lcd_ready = display_ready();
#else
        constexpr bool face_ready = true, lcd_ready = true;
#endif
        ota_updater::boot_health(lcd_ready, wifi.state == kit::WifiState::lan_ready,
                                 mqtt_transport::online(), face_ready, now_ms());
        ota_updater::restart_if_due(now_ms());
#else
        const bool lan_ready = wifi.state == kit::WifiState::lan_ready;
        if (!ap_on && lan_ready != was_lan_ready)
            display_text(idle_screen_text());
        was_lan_ready = lan_ready;
        if (wifi.state == kit::WifiState::lan_ready && !rejected) {
            if (!client && now >= server_retry) {
                start_server();
                server_retry = now_ms() + 5000;
            }
            if (client && now >= server_seen && now - server_seen > 30000) {
                Event failure = {};
                failure.kind = ws_down;
                failure.generation = server_generation;
                process(failure);
            }
            if (!session.empty() && now >= heartbeat_at) {
                send("heartbeat");
                heartbeat_at = now + 10000;
            }
        }
#endif
#ifdef CONFIG_KIT_TRANSPORT_MQTT
        log_memory_health(now_ms());
#endif
        // Không dựng snapshot cJSON khi Portal đóng: tránh churn malloc/free trên heap nội.
        if (portal_open.load() && now >= next_snapshot) {
            next_snapshot = now + 300;
            update_snapshot();
        }
    }
}
