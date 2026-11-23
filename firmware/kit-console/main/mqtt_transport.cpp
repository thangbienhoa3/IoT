#include "mqtt_transport.hpp"
#include "board.hpp"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_netif_sntp.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "mqtt_client.h"
#include <algorithm>
#include <atomic>
#include <ctime>
#include <limits>

namespace mqtt_transport {
namespace {
constexpr char tag[] = "kit_mqtt";
constexpr uint16_t tls_port = 8883;
constexpr unsigned queue_depth = 8;
esp_mqtt_client_handle_t client;
QueueHandle_t queue, pubacks;
kit::mqtt::PresenceDelivery presence_delivery;
kit::mqtt::PendingResults pending_results;
std::atomic<bool> ack_overflow{false};
std::atomic<unsigned> mqtt_stack_min{std::numeric_limits<unsigned>::max()};
kit::mqtt::Assembler assembler;
kit::mqtt::Commands commands;
kit::mqtt::Message incoming;
std::atomic<bool> synced{false}, link_down{false};
std::atomic<unsigned> drops{0};
// Odd generations denote a live MQTT connection. A queued command can only
// run in the generation that received it.
std::atomic<uint32_t> connection{0};
std::atomic<int> suback{0};
uint32_t observed_connection;
int subscription;
uint64_t subscribe_deadline, next_start, next_sntp_start, next_enqueue_warning;
unsigned retry_failures;
bool sntp_started, backpressured;
std::string result_route;
std::string commands_topic, results_topic, presence_topic, device_id, boot;

int64_t utc_now() { return time(nullptr); }

void receive(void *, esp_event_base_t, int32_t event, void *data) {
    const auto e = static_cast<esp_mqtt_event_handle_t>(data);
    // Callback chạy trong task MQTT; không giữ handle task sau khi destroy client.
    const unsigned stack = uxTaskGetStackHighWaterMark(nullptr) * sizeof(StackType_t);
    const unsigned previous = mqtt_stack_min.load();
    if (stack < previous) mqtt_stack_min.store(stack);
    switch (event) {
    case MQTT_EVENT_CONNECTED:
    case MQTT_EVENT_DISCONNECTED:
        assembler.reset();
        suback.store(0);
        if (event == MQTT_EVENT_DISCONNECTED) link_down.store(true);
        // Disconnected can also be emitted for a failed CONNECT attempt.
        if ((connection.load() & 1U) != static_cast<unsigned>(event == MQTT_EVENT_CONNECTED))
            ++connection;
        break;
    case MQTT_EVENT_SUBSCRIBED: {
        // ESP-MQTT exposes the MQTT 3.1.1 grant byte in data. Require QoS 1.
        const int grant = e->data && e->data_len > 0 ? static_cast<unsigned char>(e->data[0]) : -1;
        const bool accepted = e->data_len == 1 && grant == 1;
        suback.store(accepted ? e->msg_id : -e->msg_id);
        if (!accepted)
            ESP_LOGW(tag, "SUBACK không cấp QoS 1 (data_len=%d, grant=%d)", e->data_len, grant);
        break;
    }
    case MQTT_EVENT_PUBLISHED: {
        const kit::mqtt::Puback ack{connection.load(), e->msg_id,
                                   static_cast<uint64_t>(esp_timer_get_time() / 1000)};
        if (xQueueSend(pubacks, &ack, 0) != pdTRUE) {
            ++drops;
            ack_overflow.store(true);
        }
        break;
    }
    case MQTT_EVENT_DATA: {
        const auto current = connection.load();
        if (!(current & 1U) || suback.load() <= 0) break;
        const auto message =
            assembler.feed(commands_topic, e->topic, e->topic_len, e->retain, e->data, e->data_len,
                           e->current_data_offset, e->total_data_len, current);
        if (message) {
            // Queue copies the buffer, byte count and connection generation.
            if (xQueueSend(queue, message, 0) != pdTRUE) ++drops;
        } else if (assembler.rejected()) {
            ++drops;
        }
        break;
    }
    default:
        break;
    }
}

int publish(const std::string &topic, std::string_view body, bool retain) {
    const int id =
        esp_mqtt_client_enqueue(client, topic.c_str(), body.data(), body.size(), 1, retain, true);
    if (id <= 0) {
        ++drops;
        const uint64_t now = esp_timer_get_time() / 1000;
        if (now >= next_enqueue_warning) {
            ESP_LOGW(tag, "Không xếp được bản tin MQTT QoS 1; xem bộ đếm retry results");
            next_enqueue_warning = now + 5000;
        }
    }
    return id;
}

bool start(const kit::mqtt::Config &config, const std::string &boot_id) {
    const auto route = std::string(config.hostname) + "/" + config.device_id + "/" + config.username;
    if (!result_route.empty() && route != result_route) {
        ESP_LOGW(tag, "Đổi đích MQTT: bỏ %u results chờ của cấu hình cũ",
                 static_cast<unsigned>(pending_results.size()));
        pending_results.discard();
        retry_failures = 0;
    }
    result_route = route;
    device_id = config.device_id;
    boot = boot_id;
    const auto prefix = "door/v1/devices/" + device_id;
    commands_topic = prefix + "/commands";
    results_topic = prefix + "/results";
    presence_topic = prefix + "/presence";
    const auto will = kit::mqtt::presence(device_id, boot, false, false, 0);
    esp_mqtt_client_config_t cfg{};
    cfg.broker.address.hostname = config.hostname;
    cfg.broker.address.transport = MQTT_TRANSPORT_OVER_SSL;
    cfg.broker.address.port = tls_port;
    cfg.broker.verification.crt_bundle_attach = esp_crt_bundle_attach;
    cfg.credentials.client_id = device_id.c_str();
    cfg.credentials.username = config.username;
    cfg.credentials.authentication.password = config.password;
    cfg.session.protocol_ver = MQTT_PROTOCOL_V_3_1_1;
    cfg.session.last_will.topic = presence_topic.c_str();
    cfg.session.last_will.msg = will.c_str();
    cfg.session.last_will.msg_len = will.size();
    cfg.session.last_will.qos = 1;
    cfg.session.last_will.retain = true;
    cfg.network.timeout_ms = 4000;
    // A new client gets a clean outbox; stale retained online cannot replay before SUBACK.
    cfg.network.disable_auto_reconnect = true;
    cfg.buffer.size = 512;      // The callback assembles commands larger than one buffer.
    cfg.buffer.out_size = 1024; // CONNECT includes credentials and the LWT.
    cfg.outbox.limit = 16 * 1024;
    link_down.store(false);
    ack_overflow.store(false);
    xQueueReset(pubacks);
    client = esp_mqtt_client_init(&cfg);
    if (!client) return false;
    if (esp_mqtt_client_register_event(client, MQTT_EVENT_ANY, receive, nullptr) == ESP_OK &&
        esp_mqtt_client_start(client) == ESP_OK)
        return true;
    esp_mqtt_client_destroy(client);
    client = nullptr;
    return false;
}

void close_client(bool network_available) {
    if (!client) return;
    const auto current = connection.load();
    if (network_available && (current & 1U)) {
        const auto offline = kit::mqtt::presence(device_id, boot, false, clock_synced(), utc_now());
        const int id = publish(presence_topic, offline, true);
        const TickType_t deadline = xTaskGetTickCount();
        bool confirmed = false;
        while (id > 0 && !confirmed && connection.load() == current &&
               xTaskGetTickCount() - deadline < pdMS_TO_TICKS(1500)) {
            kit::mqtt::Puback ack;
            for (unsigned n = 0; n < 32 && xQueueReceive(pubacks, &ack, 0) == pdTRUE; ++n) {
                pending_results.ack(ack);
                confirmed |= ack.id == id && ack.generation == current;
            }
            if (!confirmed) vTaskDelay(1);
        }
        if (!confirmed)
            ESP_LOGW(tag, "Chưa xác nhận PUBACK cho presence offline");
    }
    // ESP-MQTT sends DISCONNECT for a live socket and joins its task here.
    esp_mqtt_client_stop(client);
    esp_mqtt_client_destroy(client);
    client = nullptr;
    if (connection.load() & 1U) ++connection;
    assembler.reset();
    xQueueReset(queue);
    presence_delivery = {};
    pending_results.disconnected();
    xQueueReset(pubacks);
}

const char *retry() {
    close_client(false);
    constexpr unsigned max_jitter_ms = 250;
    const unsigned jitter = esp_random() % (max_jitter_ms + 1);
    const unsigned delay = std::min(30000U - max_jitter_ms, 1000U << retry_failures) + jitter;
    retry_failures = std::min(retry_failures + 1, 5U);
    next_start = esp_timer_get_time() / 1000 + delay;
    return "MQTT_RETRY_WAIT";
}
} // namespace

void init() {
    static StaticQueue_t control, ack_control;
    static uint8_t ack_storage[32 * sizeof(kit::mqtt::Puback)];
    pubacks = xQueueCreateStatic(32, sizeof(kit::mqtt::Puback), ack_storage, &ack_control);
    if (!pubacks) abort();
    const auto storage = static_cast<uint8_t *>(heap_caps_malloc(
        queue_depth * sizeof(kit::mqtt::Message), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!storage) abort();
    queue = xQueueCreateStatic(queue_depth, sizeof(kit::mqtt::Message), storage, &control);
    if (!queue) abort();
}

bool clock_synced() { return synced.load(); }
unsigned dropped() { return drops.load(); }
DeliveryStats diagnostics() {
    const auto stack = mqtt_stack_min.load();
    return {pending_results.size(), pending_results.counters,
            stack == std::numeric_limits<unsigned>::max() ? 0 : stack};
}

void stop(bool network_available, bool reset_backoff) {
    close_client(network_available);
    next_start = 0;
    if (reset_backoff) retry_failures = 0;
}

const char *tick(const kit::mqtt::Config &config, const std::string &boot_id, uint64_t now_ms) {
    // Đọc ACK đã tới trước khi quét TTL để không đếm nhầm kết quả đã giao đúng hạn.
    const auto ack_generation = connection.load();
    kit::mqtt::Puback ack;
    for (unsigned n = 0; n < 32 && xQueueReceive(pubacks, &ack, 0) == pdTRUE; ++n) {
        if (ack.generation != ack_generation) continue;
        if (presence_delivery.ack(ack)) retry_failures = 0;
        pending_results.ack(ack);
    }
    // Cập nhật tuổi results cả khi đang chờ CONNECT, SUBACK hoặc presence PUBACK.
    pending_results.expire(now_ms);
    if (!sntp_started && now_ms >= next_sntp_start) {
        esp_sntp_config_t sntp = ESP_NETIF_SNTP_DEFAULT_CONFIG("pool.ntp.org");
#if CONFIG_LWIP_SNTP_MAX_SERVERS >= 2
        sntp.servers[sntp.num_of_servers++] = "time.google.com";
#endif
        sntp.wait_for_sync = false;
        sntp.sync_cb = [](struct timeval *) { synced.store(true); };
        sntp_started = esp_netif_sntp_init(&sntp) == ESP_OK;
        if (!sntp_started) next_sntp_start = now_ms + 5000;
    }
    if (!kit::mqtt::valid_config(config)) return "MQTT_CONFIG_REQUIRED";
    if (!client) {
        if (now_ms < next_start) return "MQTT_RETRY_WAIT";
        if (!start(config, boot_id)) {
            ESP_LOGW(tag, "Không khởi động được MQTT client");
            return retry();
        }
        return "MQTT_CONNECTING";
    }

    if (link_down.load()) return retry();
    if (ack_overflow.exchange(false)) {
        ESP_LOGW(tag, "Tràn queue PUBACK; kết nối lại và giữ results chờ");
        return retry();
    }
    const auto current = connection.load();
    if (observed_connection != current) {
        observed_connection = current;
        subscription = 0;
        presence_delivery.begin(current, now_ms);
    }
    if (!(current & 1U)) return "MQTT_CONNECTING";
    if (subscription == 0) {
        subscription = esp_mqtt_client_subscribe(client, commands_topic.c_str(), 1);
        subscribe_deadline = now_ms + 5000;
    }
    if (subscription <= 0 || suback.load() == -subscription ||
        (suback.load() != subscription && now_ms >= subscribe_deadline)) {
        ESP_LOGW(tag, "Không đăng ký được topic lệnh MQTT");
        return retry();
    }
    if (suback.load() != subscription || connection.load() != current) return "MQTT_SUBSCRIBING";

    if (presence_delivery.timed_out(now_ms)) {
        ESP_LOGW(tag, "Presence chưa nhận PUBACK trong 10 giây; kết nối lại");
        return retry();
    }
    if (presence_delivery.due(now_ms)) {
        const auto body = kit::mqtt::presence(device_id, boot, true, clock_synced(), utc_now());
        presence_delivery.sent(publish(presence_topic, body, true), now_ms);
    }
    if (!presence_delivery.online()) return "MQTT_PRESENCE_PENDING";

    const auto waiting = pending_results.due(now_ms);
    if (!waiting.empty()) pending_results.sent(publish(results_topic, waiting, false), current, now_ms);
    if (pending_results.full()) {
        if (!backpressured) ESP_LOGW(tag, "Đủ 8 results chờ; tạm ngừng lấy lệnh LCD mới");
        backpressured = true;
        return "MQTT_ONLINE";
    }
    backpressured = false;
    if (xQueueReceive(queue, &incoming, 0) == pdTRUE && incoming.connection == connection.load()) {
        auto result = commands.receive({incoming.bytes, incoming.length}, device_id, boot,
                                       clock_synced(), utc_now, display_text);
        if (result.empty()) {
            ++drops;
            ESP_LOGW(tag, "Bỏ lệnh MQTT không hợp lệ hoặc sai thiết bị");
        } else {
            const uint64_t push_now = esp_timer_get_time() / 1000;
            const bool was_empty = pending_results.size() == 0;
            if (!pending_results.push(result, push_now)) {
                ++drops;
                ESP_LOGE(tag, "Không lưu được results: vượt giới hạn bộ đệm");
            } else if (was_empty) {
                // Gửi ngay kết quả mới ở đầu FIFO, không đợi chu kỳ main tiếp theo.
                const auto ready = pending_results.due(push_now);
                if (!ready.empty())
                    pending_results.sent(publish(results_topic, ready, false), current, push_now);
            }
        }
    }
    return "MQTT_ONLINE";
}
} // namespace mqtt_transport
