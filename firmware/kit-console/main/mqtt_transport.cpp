#include "mqtt_transport.hpp"
#include "board.hpp"
#include "door_output.hpp"
#include "ota_updater.hpp"
#include "speaker.hpp"
#ifdef CONFIG_KIT_FACE_AI
#include "display.hpp"
#include "face_worker.hpp"
#endif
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
#include <cstring>
#include <ctime>
#include <limits>
#include <new>

namespace mqtt_transport {
namespace {
constexpr char tag[] = "kit_mqtt";
constexpr uint16_t tls_port = 8883;
constexpr unsigned queue_depth = 8;
esp_mqtt_client_handle_t client;
QueueHandle_t queue, pubacks, event_acks;
kit::mqtt::PresenceDelivery presence_delivery;
#ifdef CONFIG_KIT_FACE_AI
kit::mqtt::FaceCommandDedupCache *face_commands;
#else
kit::mqtt::PendingEvents pending_events;
uint32_t event_sequence;
#endif
kit::mqtt::EventCooldown event_cooldown;
std::atomic<bool> confirmed_online{false};
std::atomic<bool> ack_overflow{false};
std::atomic<unsigned> mqtt_stack_min{std::numeric_limits<unsigned>::max()};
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
bool sntp_started, backpressured, last_door_unlocked;
std::string result_route;
struct RecentOta {
    std::string id;
    int64_t expires = 0;
};
// Bộ đệm chỉ dùng trong task (không ISR/DMA): cấp một lần ở init() trên PSRAM, trả DRAM tĩnh.
struct RuntimeBuffers {
    kit::mqtt::PendingResults pending_results;
    kit::mqtt::Assembler assembler, event_ack_assembler;
    kit::mqtt::Commands commands;
    kit::mqtt::Message incoming;
    std::array<RecentOta, 16> recent_ota;
};
RuntimeBuffers *rt;
int64_t utc_now();
bool ota_duplicate(const kit::mqtt::OtaCommand &command) {
    RecentOta *free = nullptr;
    for (auto &item : rt->recent_ota) {
        if (item.expires <= utc_now()) {
            if (!free)
                free = &item;
        } else if (item.id == command.id)
            return true;
    }
    if (!free)
        return true;
    *free = {command.id, command.expires};
    return false;
}

std::string commands_topic, results_topic, presence_topic, events_topic, event_acks_topic,
    device_id, boot;

const char *state(const char *value) {
    confirmed_online.store(std::strcmp(value, "MQTT_ONLINE") == 0);
    return value;
}

int64_t utc_now() { return time(nullptr); }

void receive(void *, esp_event_base_t, int32_t event, void *data) {
    const auto e = static_cast<esp_mqtt_event_handle_t>(data);
    // Callback chạy trong task MQTT; không giữ handle task sau khi destroy client.
    const unsigned stack = uxTaskGetStackHighWaterMark(nullptr) * sizeof(StackType_t);
    const unsigned previous = mqtt_stack_min.load();
    if (stack < previous)
        mqtt_stack_min.store(stack);
    switch (event) {
    case MQTT_EVENT_CONNECTED:
    case MQTT_EVENT_DISCONNECTED:
        rt->assembler.reset();
        rt->event_ack_assembler.reset();
        confirmed_online.store(false);
        suback.store(0);
        if (event == MQTT_EVENT_DISCONNECTED)
            link_down.store(true);
        // Disconnected can also be emitted for a failed CONNECT attempt.
        if ((connection.load() & 1U) != static_cast<unsigned>(event == MQTT_EVENT_CONNECTED))
            ++connection;
        break;
    case MQTT_EVENT_SUBSCRIBED: {
        // Một SUBSCRIBE chứa đúng hai topic; phải được cấp QoS 1 cho cả hai.
        const bool accepted = kit::mqtt::event_subscriptions_granted(e->data, e->data_len);
        suback.store(accepted ? e->msg_id : -e->msg_id);
        if (!accepted)
            ESP_LOGW(tag, "SUBACK phải cấp QoS 1 cho commands và event-acks (data_len=%d)",
                     e->data_len);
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
        if (!(current & 1U) || suback.load() <= 0)
            break;
        // Hai bộ ghép mảnh riêng: ACK đầy đủ xen giữa không phá lệnh đang ghép.
        kit::mqtt::Assembler *selected = nullptr;
        bool is_ack = false;
        if (e->topic && e->topic_len > 0) {
            const std::string_view topic(e->topic, e->topic_len);
            if (topic == commands_topic)
                selected = &rt->assembler;
            else if (topic == event_acks_topic) {
                selected = &rt->event_ack_assembler;
                is_ack = true;
            }
        } else if (rt->assembler.pending() != rt->event_ack_assembler.pending()) {
            is_ack = rt->event_ack_assembler.pending();
            selected = is_ack ? &rt->event_ack_assembler : &rt->assembler;
        }
        if (!selected || e->qos != 1 || (is_ack && e->total_data_len > 512)) {
            if (selected)
                selected->reset();
            else {
                rt->assembler.reset();
                rt->event_ack_assembler.reset();
            }
            ++drops;
            break;
        }
        const auto message = selected->feed(is_ack ? event_acks_topic : commands_topic, e->topic,
                                            e->topic_len, e->retain, e->data, e->data_len,
                                            e->current_data_offset, e->total_data_len, current,
                                            static_cast<uint64_t>(esp_timer_get_time() / 1000));
        if (message) {
            if (xQueueSend(is_ack ? event_acks : queue, message, 0) != pdTRUE)
                ++drops;
        } else if (selected->rejected())
            ++drops;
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
    const auto route =
        std::string(config.hostname) + "/" + config.device_id + "/" + config.username;
    if (!result_route.empty() && route != result_route) {
        ESP_LOGW(tag, "Đổi đích MQTT: bỏ %u results chờ của cấu hình cũ",
                 static_cast<unsigned>(rt->pending_results.size()));
        door_output::force_lock();
        door_output::Report completed;
        door_output::completed(completed);
        rt->pending_results.discard();
#ifndef CONFIG_KIT_FACE_AI
        pending_events.discard();
#endif
        retry_failures = 0;
    }
    result_route = route;
    device_id = config.device_id;
    boot = boot_id;
    const auto prefix = "door/v1/devices/" + device_id;
    commands_topic = prefix + "/commands";
    results_topic = prefix + "/results";
    presence_topic = prefix + "/presence";
    events_topic = prefix + "/events";
    event_acks_topic = prefix + "/event-acks";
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
    if (!client)
        return false;
    if (esp_mqtt_client_register_event(client, MQTT_EVENT_ANY, receive, nullptr) == ESP_OK &&
        esp_mqtt_client_start(client) == ESP_OK)
        return true;
    esp_mqtt_client_destroy(client);
    client = nullptr;
    return false;
}

void close_client(bool network_available) {
    confirmed_online.store(false);
#ifdef CONFIG_KIT_FACE_AI
    face_worker::next_event(false);
#endif
    if (!client)
        return;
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
                rt->pending_results.ack(ack);
                confirmed |= ack.id == id && ack.generation == current;
            }
            if (!confirmed)
                vTaskDelay(1);
        }
        if (!confirmed)
            ESP_LOGW(tag, "Chưa xác nhận PUBACK cho presence offline");
    }
    // ESP-MQTT sends DISCONNECT for a live socket and joins its task here.
    esp_mqtt_client_stop(client);
    esp_mqtt_client_destroy(client);
    client = nullptr;
    if (connection.load() & 1U)
        ++connection;
    rt->assembler.reset();
    rt->event_ack_assembler.reset();
    xQueueReset(event_acks);
    xQueueReset(queue);
    presence_delivery = {};
    rt->pending_results.disconnected();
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
    auto *buffers =
        heap_caps_malloc_prefer(sizeof(RuntimeBuffers), 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT,
                                MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!buffers)
        abort();
    rt = new (buffers) RuntimeBuffers{};
#ifdef CONFIG_KIT_FACE_AI
    if (auto *mem = heap_caps_malloc(sizeof(kit::mqtt::FaceCommandDedupCache),
                                     MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT))
        face_commands = new (mem) kit::mqtt::FaceCommandDedupCache{};
#endif
    static StaticQueue_t control, ack_control, event_ack_control;
    static uint8_t ack_storage[32 * sizeof(kit::mqtt::Puback)];
    pubacks = xQueueCreateStatic(32, sizeof(kit::mqtt::Puback), ack_storage, &ack_control);
    if (!pubacks)
        abort();
    const auto storage = static_cast<uint8_t *>(heap_caps_malloc(
        queue_depth * sizeof(kit::mqtt::Message), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!storage)
        abort();
    queue = xQueueCreateStatic(queue_depth, sizeof(kit::mqtt::Message), storage, &control);
    if (!queue)
        abort();
    const auto ack_storage_events = static_cast<uint8_t *>(heap_caps_malloc(
        queue_depth * sizeof(kit::mqtt::Message), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!ack_storage_events)
        abort();
    event_acks = xQueueCreateStatic(queue_depth, sizeof(kit::mqtt::Message), ack_storage_events,
                                    &event_ack_control);
    if (!event_acks)
        abort();
}

bool clock_synced() { return synced.load(); }
unsigned dropped() { return drops.load(); }
DeliveryStats diagnostics() {
    const auto stack = mqtt_stack_min.load();
    return {rt->pending_results.size(),
            rt->pending_results.counters,
            stack == std::numeric_limits<unsigned>::max() ? 0 : stack,
#ifdef CONFIG_KIT_FACE_AI
            face_worker::snapshot().presence.outbox_pending,
            {}};
#else
            pending_events.size(), pending_events.counters};
#endif
}

bool online() { return confirmed_online.load() && (connection.load() & 1U) && !link_down.load(); }

#ifdef CONFIG_KIT_FACE_AI
void face_route(const kit::mqtt::Config &config) {
    if (kit::mqtt::valid_config(config))
        face_worker::route(std::string(config.hostname) + "/" + config.device_id + "/" +
                               config.username,
                           config.device_id);
    else
        face_worker::route({}, {});
}
#endif

bool test_event(uint64_t now_ms) {
#ifdef CONFIG_KIT_FACE_AI
    if (!online() || !event_cooldown.ready(now_ms) || !face_worker::test_event())
        return false;
    event_cooldown.accepted(now_ms);
    return true;
#else
    if (!online() || !event_cooldown.ready(now_ms) || event_sequence >= 2147483647U)
        return false;
    const auto sequence = event_sequence + 1;
    const auto id = boot + "-" + std::to_string(sequence);
    const auto body =
        kit::mqtt::device_test(device_id, boot, id, "portal", sequence, clock_synced(), utc_now());
    if (!pending_events.push(id, body, now_ms)) {
        ESP_LOGW(tag, "Không thêm được sự kiện thử: bộ đệm RAM đã đầy");
        return false;
    }
    event_sequence = sequence;
    event_cooldown.accepted(now_ms);
    ESP_LOGI(tag, "Đã xếp sự kiện thử %s (không phải sự kiện kiểm soát cửa)", id.c_str());
    return true;
#endif
}

void stop(bool network_available, bool reset_backoff) {
    close_client(network_available);
    next_start = 0;
    if (reset_backoff)
        retry_failures = 0;
}

const char *tick(const kit::mqtt::Config &config, const std::string &boot_id, uint64_t now_ms) {
    // Đọc ACK đã tới trước khi quét TTL để không đếm nhầm kết quả đã giao đúng hạn.
    const auto ack_generation = connection.load();
    kit::mqtt::Puback ack;
    for (unsigned n = 0; n < 32 && xQueueReceive(pubacks, &ack, 0) == pdTRUE; ++n) {
        if (ack.generation != ack_generation)
            continue;
        if (presence_delivery.ack(ack))
            retry_failures = 0;
        rt->pending_results.ack(ack);
    }
    // Cập nhật tuổi results cả khi đang chờ CONNECT, SUBACK hoặc presence PUBACK.
    rt->pending_results.expire(now_ms);
    const auto report_door = [&](const door_output::Report &report) {
        rt->pending_results.push(kit::mqtt::door_result(device_id, boot, report.id, report.status,
                                                        report.error, clock_synced(), utc_now()),
                                 now_ms);
    };
    door_output::Report completed;
    if (!rt->pending_results.full() && door_output::completed(completed))
        report_door(completed);
    // Đối chiếu ACK ứng dụng trước TTL; PUBACK không xóa pending_events.
    for (unsigned n = 0; n < queue_depth && xQueueReceive(event_acks, &rt->incoming, 0) == pdTRUE;
         ++n) {
        if (rt->incoming.connection != connection.load())
            continue;
        kit::Access access{};
        auto id =
            kit::mqtt::event_ack({rt->incoming.bytes, rt->incoming.length}, device_id, &access);
#ifdef CONFIG_KIT_FACE_AI
        if (id.empty() || !face_worker::ack(std::move(id), rt->incoming.received_ms, access))
            ++drops;
#else
        if (id.empty() || !pending_events.ack(id, rt->incoming.received_ms))
            ++drops;
#endif
    }
#ifndef CONFIG_KIT_FACE_AI
    pending_events.expire(now_ms);
#endif
    if (!sntp_started && now_ms >= next_sntp_start) {
        esp_sntp_config_t sntp = ESP_NETIF_SNTP_DEFAULT_CONFIG("pool.ntp.org");
#if CONFIG_LWIP_SNTP_MAX_SERVERS >= 2
        sntp.servers[sntp.num_of_servers++] = "time.google.com";
#endif
        sntp.wait_for_sync = false;
        sntp.sync_cb = [](struct timeval *) { synced.store(true); };
        sntp_started = esp_netif_sntp_init(&sntp) == ESP_OK;
        if (!sntp_started)
            next_sntp_start = now_ms + 5000;
    }
    if (!kit::mqtt::valid_config(config))
        return state("MQTT_CONFIG_REQUIRED");
    if (!client) {
        if (now_ms < next_start)
            return state("MQTT_RETRY_WAIT");
        if (!start(config, boot_id)) {
            ESP_LOGW(tag, "Không khởi động được MQTT client");
            return retry();
        }
        return state("MQTT_CONNECTING");
    }

    if (link_down.load())
        return retry();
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
    if (!(current & 1U))
        return state("MQTT_CONNECTING");
    if (subscription == 0) {
        const esp_mqtt_topic_t topics[] = {{commands_topic.c_str(), 1},
                                           {event_acks_topic.c_str(), 1}};
        subscription = esp_mqtt_client_subscribe_multiple(client, topics, 2);
        subscribe_deadline = now_ms + 5000;
    }
    if (subscription <= 0 || suback.load() == -subscription ||
        (suback.load() != subscription && now_ms >= subscribe_deadline)) {
        ESP_LOGW(tag, "Không đăng ký được topic lệnh MQTT");
        return retry();
    }
    if (suback.load() != subscription || connection.load() != current)
        return state("MQTT_SUBSCRIBING");

    if (presence_delivery.timed_out(now_ms)) {
        ESP_LOGW(tag, "Presence chưa nhận PUBACK trong 10 giây; kết nối lại");
        return retry();
    }
    const auto door = door_output::snapshot().presence;
    if (presence_delivery.due(now_ms, door.unlocked != last_door_unlocked)) {
#ifdef CONFIG_KIT_FACE_AI
        const auto face = face_worker::snapshot().presence;
#endif
        auto body = kit::mqtt::ota_presence(device_id, boot, clock_synced(), utc_now(),
                                            ota_updater::partition(), ota_updater::version(),
                                            ota_updater::state()
#ifdef CONFIG_KIT_FACE_AI
                                                ,
                                            &face
#endif
        );
        body = kit::mqtt::door_presence(std::move(body), door);
        const auto id = publish(presence_topic, body, true);
        presence_delivery.sent(id, now_ms);
        if (id > 0)
            last_door_unlocked = door.unlocked;
    }
    if (!presence_delivery.online())
        return state("MQTT_PRESENCE_PENDING");

#ifdef CONFIG_KIT_FACE_AI
    if (auto event = face_worker::next_event(true); !event.empty())
        publish(events_topic, event, false);
#else
    const auto event = pending_events.due(now_ms);
    if (!event.empty())
        pending_events.sent(publish(events_topic, event, false), now_ms);
#endif

    const auto waiting = rt->pending_results.due(now_ms);
    if (!waiting.empty())
        rt->pending_results.sent(publish(results_topic, waiting, false), current, now_ms);
    if (rt->pending_results.full()) {
        if (!backpressured)
            ESP_LOGW(tag, "Đủ 8 results chờ; tạm ngừng lấy lệnh LCD mới");
        backpressured = true;
        return state("MQTT_ONLINE");
    }
    backpressured = false;
    ota_updater::Report ota_report;
    if (ota_updater::next(ota_report)) {
        char lcd[128]{};
        if (ota_report.error) {
            std::snprintf(lcd, sizeof(lcd), "Cập nhật thất bại: %s", ota_report.error);
        } else if (!std::strcmp(ota_report.status, "rebooting")) {
            std::snprintf(lcd, sizeof(lcd), "Đang khởi động lại...");
        } else if (!std::strcmp(ota_report.status, "verified")) {
            std::snprintf(lcd, sizeof(lcd), "Đã xác minh bản cập nhật");
        } else {
            std::snprintf(lcd, sizeof(lcd), "Đang tải bản cập nhật... %u%%", ota_report.progress);
        }
        rt->pending_results.push(kit::mqtt::ota_result(device_id, boot, ota_report.id,
                                                       ota_report.status, ota_report.progress,
                                                       ota_report.error, clock_synced(), utc_now()),
                                 now_ms);
#ifdef CONFIG_KIT_FACE_AI
        display_ota(lcd, now_ms, ota_report.error != nullptr);
#else
        display_text(lcd);
#endif
        return state("MQTT_ONLINE");
    }
#ifdef CONFIG_KIT_FACE_AI
    using kit::mqtt::FaceCommandState;
    using kit::mqtt::FaceError;
    const auto report_face = [&](const kit::mqtt::FaceCommand &command, FaceCommandState status,
                                 FaceError error) {
        if (status == FaceCommandState::kCapturing || status == FaceCommandState::kFailed)
            rt->pending_results.push(kit::mqtt::face_result(device_id, boot, command, status, error,
                                                            clock_synced(), utc_now()),
                                     now_ms);
    };
    face_worker::Reply face_reply;
    if (face_worker::reply(face_reply)) {
        if (face_commands)
            face_commands->update(face_reply.command, face_reply.state, face_reply.error,
                                  utc_now());
        if (face_reply.command.device == device_id)
            report_face(face_reply.command, face_reply.state, face_reply.error);
        return state("MQTT_ONLINE");
    }
#endif
    if (xQueueReceive(queue, &rt->incoming, 0) == pdTRUE &&
        rt->incoming.connection == connection.load()) {
        const std::string_view input{rt->incoming.bytes, rt->incoming.length};
        const auto request =
            kit::mqtt::door_command(input, device_id, boot, clock_synced(), utc_now());
        if (request.handled) {
            if (!request.command.id[0])
                ++drops;
            else {
                const auto report = door_output::command(request, ota_updater::busy(),
                                                         ota_updater::pending_verification());
                report_door(report);
#ifdef CONFIG_KIT_FACE_AI
                if (request.command.face_event_id[0] &&
                    !face_worker::ack(request.command.face_event_id, now_ms,
                                      report.status == kit::door::Status::kTriggered
                                          ? kit::Access::kGranted
                                          : kit::Access::kAlert,
                                      true))
                    ++drops;
#endif
            }
            return state("MQTT_ONLINE");
        }
        auto ota = kit::mqtt::ota_command(input, device_id, boot, clock_synced(), utc_now());
        if (ota.handled) {
            if (ota.command.id.empty()) {
                ++drops;
                return state("MQTT_ONLINE");
            }
            const auto id = ota.command.id;
            if (!ota.error && ota_duplicate(ota.command))
                return state("MQTT_ONLINE");
            const char *error = ota.error;
#ifdef CONFIG_KIT_FACE_AI
            bool paused_for_ota = false;
            if (!error)
                error = ota_updater::preflight(ota.command);
            if (!error) {
                display_ota("Đang chuẩn bị cập nhật...", now_ms, false);
                paused_for_ota = true;
                if (!face_worker::pause_for_ota(5000))
                    error = "OTA_BUSY";
                else if (utc_now() >= ota.command.expires)
                    error = "OTA_EXPIRED";
            }
#endif
            if (!error)
                error = ota_updater::start(std::move(ota.command));
#ifdef CONFIG_KIT_FACE_AI
            if (error && paused_for_ota) {
                face_worker::resume_after_ota();
                display_ota("Không bắt đầu được cập nhật", esp_timer_get_time() / 1000, true);
            }
#endif
            if (error)
                rt->pending_results.push(kit::mqtt::ota_result(device_id, boot, id, "failed", 0,
                                                               error, clock_synced(), utc_now()),
                                         now_ms);
            return state("MQTT_ONLINE");
        }
#ifdef CONFIG_KIT_FACE_AI
        const auto face =
            kit::mqtt::face_command(input, device_id, boot, clock_synced(), utc_now());
        if (face.handled) {
            const auto &cmd = face.command;
            // Điểm bàn giao trước worker: mọi kết quả không gửi được sang worker đi qua đây.
            // Sau khi vào worker, Worker::finish() lo chuông.
            const auto reject_face = [&](FaceCommandState state, FaceError error, bool duplicate) {
                report_face(cmd, state, error);
                speaker::play(kit::face_chime(cmd.kind, state, error, duplicate));
            };
            const auto reject = [&](FaceError error) {
                reject_face(FaceCommandState::kFailed, error, false);
            };
            if (cmd.id.empty()) { // Không có id để báo về: bỏ im lặng.
                ++drops;
                return state("MQTT_ONLINE");
            }
            if (face.error != FaceError::kNone && face.error != FaceError::kExpired) {
                reject(face.error);
                return state("MQTT_ONLINE");
            }
            if (!face_commands) {
                reject(FaceError::kFaceBusy);
                return state("MQTT_ONLINE");
            }
            const auto reservation = face_commands->reserve(cmd, utc_now());
            switch (reservation.outcome) {
            case kit::mqtt::ReserveOutcome::kInserted:
                break;
            case kit::mqtt::ReserveOutcome::kDuplicate:
            case kit::mqtt::ReserveOutcome::kRejected:
                reject_face(reservation.state, reservation.error,
                            reservation.outcome == kit::mqtt::ReserveOutcome::kDuplicate);
                return state("MQTT_ONLINE");
            }
            auto error = FaceError::kNone;
            if (cmd.kind != kit::mqtt::FaceCommandKind::kSync) {
                if (ota_updater::busy())
                    error = FaceError::kOtaBusy;
                else if (ota_updater::pending_verification())
                    error = FaceError::kOtaPendingVerify;
            }
            if (error == FaceError::kNone && !face_worker::submit(cmd))
                error = FaceError::kFaceBusy;
            if (error != FaceError::kNone) {
                face_commands->update(cmd, FaceCommandState::kFailed, error, utc_now());
                reject(error);
            }
            return state("MQTT_ONLINE");
        }
#endif
        auto result = rt->commands.receive(
            input, device_id, boot, clock_synced(), utc_now, [](const char *text) {
#ifdef CONFIG_KIT_FACE_AI
                return !ota_updater::busy() && !ota_updater::pending_verification() &&
                       display_web(text, esp_timer_get_time() / 1000);
#else
                return !ota_updater::busy() && display_text(text);
#endif
            });
        if (result.empty()) {
            ++drops;
            ESP_LOGW(tag, "Bỏ lệnh MQTT không hợp lệ hoặc sai thiết bị");
        } else {
            const uint64_t push_now = esp_timer_get_time() / 1000;
            const bool was_empty = rt->pending_results.size() == 0;
            if (!rt->pending_results.push(result, push_now)) {
                ++drops;
                ESP_LOGE(tag, "Không lưu được results: vượt giới hạn bộ đệm");
            } else if (was_empty) {
                // Gửi ngay kết quả mới ở đầu FIFO, không đợi chu kỳ main tiếp theo.
                const auto ready = rt->pending_results.due(push_now);
                if (!ready.empty())
                    rt->pending_results.sent(publish(results_topic, ready, false), current,
                                             push_now);
            }
        }
    }
    return state("MQTT_ONLINE");
}
} // namespace mqtt_transport
