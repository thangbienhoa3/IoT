#include "face_worker.hpp"
#include "door_output.hpp"
#include "speaker.hpp"

#include "camera_ov3660.hpp"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "face_binary.hpp"
#include "face_camera.hpp"
#include "face_event_outbox.hpp"
#include "face_labels.hpp"
#include "face_sec_nvs.hpp"
#include "face_storage_esp32.hpp"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "human_face_detect.hpp"
#include "human_face_recognition.hpp"
#include "mbedtls/sha256.h"
#include "memory_monitor.hpp"
#include "mqtt_transport.hpp"
#include "sdkconfig.h"

#include "access_notice.hpp"
#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <deque>
#include <iterator>
#include <mutex>
#include <new>
#include <utility>

namespace face_worker {
namespace {
using namespace kit;
using namespace kit::mqtt;

constexpr char tag[] = "kit_face";
constexpr uint64_t watch_gap_ms = std::max(5000, CONFIG_KIT_FACE_EVENT_COOLDOWN_MS);
constexpr uint64_t notice_ms = 3000;
constexpr uint64_t detect_notice_ms = 1200;
constexpr uint32_t stack_bytes = 16 * 1024;
constexpr unsigned ack_limit = 8;
constexpr char label_namespace[] = "face_labels";
constexpr char label_key[] = "table";
extern const uint8_t mfn_package[] asm("_binary_human_face_feat_espdl_start");
extern const uint8_t mfn_end[] asm("_binary_human_face_feat_espdl_end");

uint64_t now_ms() { return esp_timer_get_time() / 1000; }

FaceOutboxClock clock_at(uint64_t now) {
    return {now, mqtt_transport::clock_synced() ? std::optional<int64_t>(std::time(nullptr))
                                                : std::nullopt};
}

bool model_schema_valid() {
    const auto bytes =
        reinterpret_cast<uintptr_t>(mfn_end) - reinterpret_cast<uintptr_t>(mfn_package);
    if (bytes < 72 || std::memcmp(mfn_package, "PDL3", 4) != 0 ||
        kit::face_binary::get_le<uint32_t>(mfn_package + 56) != 1)
        return false;
    const auto offset = kit::face_binary::get_le<uint32_t>(mfn_package + 60);
    FaceTag digest{};
    return offset >= 72 && offset <= bytes && bytes - offset >= 4 &&
           std::memcmp(mfn_package + offset, "EDL2", 4) == 0 &&
           mbedtls_sha256(mfn_package + offset, bytes - offset, digest.data(), 0) == 0 &&
           face_tags_equal(digest.data(), kDefaultMfnS8V1Sha256.data(), digest.size());
}

FaceError save_error(StoreSaveStatus status, EnrollStatus enroll) {
    switch (status) {
    case StoreSaveStatus::kOk:
        return FaceError::kNone;
    case StoreSaveStatus::kStoreUnhealthy:
        return FaceError::kStoreUnhealthy;
    case StoreSaveStatus::kNoChange:
        return FaceError::kNotFound;
    case StoreSaveStatus::kNoSpace:
        return FaceError::kNoSpace;
    case StoreSaveStatus::kIoError:
        return FaceError::kIoError;
    case StoreSaveStatus::kVerifyFailed:
        return FaceError::kVerifyFailed;
    case StoreSaveStatus::kCommitUnknown:
        return FaceError::kCommitUnknown;
    case StoreSaveStatus::kCleanupFailed:
        return FaceError::kCleanupFailed;
    case StoreSaveStatus::kCounterExhausted:
        return FaceError::kCounterExhausted;
    case StoreSaveStatus::kRejected:
        switch (enroll) {
        case EnrollStatus::kInvalidEmbedding:
            return FaceError::kInvalidEmbedding;
        case EnrollStatus::kDatabaseFull:
            return FaceError::kDatabaseFull;
        case EnrollStatus::kUserLimit:
            return FaceError::kUserLimit;
        case EnrollStatus::kIdExhausted:
            return FaceError::kCounterExhausted;
        default:
            return FaceError::kInvalidCommand;
        }
    }
    return FaceError::kIoError;
}

const char *guide_text(EnrollGuidance guidance) {
    switch (guidance) {
    case EnrollGuidance::kNoFace:
        return "Đưa mặt vào giữa khung";
    case EnrollGuidance::kMultipleFaces:
        return "Chỉ để 1 người trước máy";
    case EnrollGuidance::kMoveCloser:
        return "Đưa máy lại gần hơn";
    case EnrollGuidance::kMoveFarther:
        return "Đưa máy ra xa hơn";
    case EnrollGuidance::kCenterFace:
        return "Giữ mặt vào giữa khung";
    case EnrollGuidance::kHoldStill:
        return "Khoảng cách tốt!\nNhấn ngắn BOOT để chụp";
    }
    return "";
}

struct Ack {
    std::string id;
    uint64_t received = 0;
    Access access;
    bool door = false;
};

struct Shared {
    std::mutex mutex;
    Snapshot view{};
    uint64_t heartbeat = 0, phase_since = 0, ready_since = 0;
    bool occupied = false, portal_test = false, confirmed = false, route_changed = false;
    bool event_ready = false;
    std::string route, device, outbound;
    std::optional<FaceCommand> command;
    std::deque<Reply> replies;
    std::vector<Ack> acks;
};

class Worker {
  public:
    Worker(std::string_view boot, bool pending) : verifying(pending), event_ids_(boot) {}
    void run();
    void step();
    Shared shared;
    std::atomic<bool> verifying, online{false};
    std::atomic<uint32_t> pause_epoch{0}, paused_epoch{0};
    bool pausing() const { return pause_epoch.load() & 1U; }

  private:
    void refresh(uint64_t now);
    void network(FaceOutboxClock clock);
    void command(FaceCommand cmd, FaceOutboxClock clock);
    void sync(const FaceCommand &cmd, FaceOutboxClock clock);
    FaceError mutation_guard(const FaceCommand &cmd, FaceOutboxClock clock, bool starting);
    void handle_capture(uint64_t now);
    void capture_multi(cam::Frame &frame, const EnrollFrameAssessment &assessment, uint64_t now);
    void watch(uint64_t now);
    void save(const FaceCommand &cmd, FaceOutboxClock clock, const Embedding *embedding = nullptr,
              std::size_t embedding_count = 1);
    void finish(const FaceCommand &cmd, FaceCommandState state, FaceError error);
    void end_enroll(FaceError error, FaceOutboxClock clock);
    void outcome(const FaceCommand &cmd, FaceOutboxClock clock, FaceError error,
                 std::optional<uint32_t> template_id = {}, std::optional<uint32_t> removed = {},
                 uint8_t enrolled_count = 0);
    bool append(mqtt::FaceEvent &event, FaceOutboxClock clock);
    bool capture_boxes(const cam::Frame &frame);
    bool extract(const cam::Frame &frame, std::size_t index);
    void close_camera();
    void notice(Icon icon, const char *text, uint64_t now, bool enroll, unsigned progress = 0,
                uint8_t step = 0, uint8_t total = 0, PoseCue cue = PoseCue::kNone,
                uint64_t duration_ms = notice_ms);
    bool stamp_hmac();
    FaceDisplayStamp stamp() const;
    void load_labels();
    void save_labels();

    FaceStorageEsp32 storage_;
    FaceSecurityNvs security_;
    FaceOutboxUsage usage_{};
    std::optional<FaceStore> store_;
    FaceLabels labels_;
    FaceLabels::Blob label_blob_{};
    std::optional<FaceEventOutbox> outbox_;
    FaceCatalogDelivery catalog_;
    FaceEventIds event_ids_;
    std::optional<HumanFaceDetect> detector_;
    std::optional<HumanFaceFeat> feature_;
    FaceService guidance_;
    EnrollHoldTracker hold_;
    // Bộ đệm phiên 5 góc nằm trong Worker cấp phát trên PSRAM; hủy sạch khi phiên kết thúc.
    MultiAngleEnrollTracker multi_;
    PoseSmoother pose_smoother_;
    UnmatchedConfirm unmatched_;
    Embedding raw_{}, averaged_{};
    std::vector<FaceBox> boxes_;
    std::vector<FaceLandmarks> landmarks_;
    const std::list<dl::detect::result_t> *detected_ = nullptr;
    std::optional<FaceCommand> enrolled_;
    std::optional<FaceEvent> unlogged_;
    Notice notice_{};
    AccessWait wait_;
    std::string greeting_, last_user_;
    void show_access(Access result, uint64_t now) {
        char text[128];
        const auto icon = access_text(result, greeting_, text);
        const auto chime = result == Access::kNone
                               ? face_watch_chime(FaceEventKind::kRecognized,
                                                  door_output::snapshot().presence.enabled)
                               : face_watch_chime(icon);
        speaker::play(chime);
        notice(icon, text, now, false, 0, 0, 0, PoseCue::kNone,
               result == Access::kChecking ? access_wait_ms : access_result_ms);
    }
    uint64_t led_activity_until_ = 0;
    std::string route_, device_;
    uint64_t next_frame_ = 0, next_watch_ = 0, next_camera_ = 0, next_flush_ = 0;
    uint64_t capture_until_ = 0, hold_since_ = 0, next_embedding_ = 0, session_ = 0, notice_at_ = 0;
    uint64_t next_stack_hwm_ = 0, step_banner_until_ = 0;
    uint64_t next_pose_log_ = 0;
    unsigned stack_free_ = 0;
    bool holding_ = false, model_ready_ = false, camera_ok_ = false, route_ok_ = false;
    bool outbox_ok_ = false, hmac_floor_ok_ = true, mfn_ready_ = false;
};

Worker *worker = nullptr;
TaskHandle_t task = nullptr;

FaceDisplayStamp Worker::stamp() const {
    const auto state = store_ ? store_->status() : StoreStatus{};
    return {state.store_epoch, state.generation, session_};
}

void Worker::refresh(uint64_t now) {
    const auto state = store_ ? store_->status() : StoreStatus{};
    const auto health = model_ready_ ? (hmac_floor_ok_ ? state.health : StoreHealth::kIoError)
                                     : StoreHealth::kModelMismatch;
    const auto pending = outbox_ ? outbox_->pending(clock_at(now)) : 0;
    // Đo HWM quét toàn bộ stack 16 KiB: chỉ cập nhật tối đa 1 lần/giây thay vì mỗi vòng 40 ms.
    if (stack_free_ == 0 || now >= next_stack_hwm_) {
        stack_free_ =
            static_cast<unsigned>(uxTaskGetStackHighWaterMark(nullptr) * sizeof(StackType_t));
        next_stack_hwm_ = now + 1000;
    }
    std::lock_guard lock(shared.mutex);
    shared.heartbeat = now;
    shared.event_ready = route_ok_ && outbox_ok_ && !shared.route_changed;
    if (model_ready_ && !shared.ready_since)
        shared.ready_since = now;
    shared.view = {{state.store_epoch, state.generation, usage_.dropped,
                    static_cast<uint16_t>(state.count), kDefaultMaxTemplates,
                    static_cast<uint16_t>(pending), health, camera_ok_, 2, true},
                   stamp(),
                   notice_,
                   model_ready_,
                   enrolled_.has_value(),
                   led_activity_until_,
                   stack_free_};
}

void Worker::notice(Icon icon, const char *text, uint64_t now, bool enroll, unsigned progress,
                    uint8_t step, uint8_t total, PoseCue cue, uint64_t duration_ms) {
    const auto current = stamp();
    if (enroll && notice_.stamp == current && icon == notice_.icon && notice_.enroll == enroll &&
        notice_.step == step && notice_.total_steps == total && notice_.cue == cue &&
        std::strcmp(notice_.text, text) == 0 && (icon != Icon::kHolding || now - notice_at_ < 100))
        return;
    if (icon != Icon::kChecking)
        wait_.cancel();
    notice_at_ = now;
    notice_.stamp = current;
    notice_.until = now + duration_ms;
    notice_.enroll = enroll;
    notice_.icon = icon;
    notice_.progress = progress;
    notice_.step = step;
    notice_.total_steps = total;
    notice_.cue = cue;
    if (icon == Icon::kSuccess)
        led_activity_until_ = now_ms() + 400;
    std::snprintf(notice_.text, sizeof(notice_.text), "%s", text);
    refresh(now);
}

bool Worker::stamp_hmac() {
    return !store_->has_authenticated_metadata() || security_.require_hmac();
}

void erase_labels(nvs_handle_t handle) {
    if (nvs_erase_key(handle, label_key) == ESP_OK)
        nvs_commit(handle);
}

void Worker::load_labels() {
    nvs_handle_t handle;
    if (nvs_open(label_namespace, NVS_READWRITE, &handle) != ESP_OK)
        return;
    auto size = label_blob_.size();
    const auto read = nvs_get_blob(handle, label_key, label_blob_.data(), &size);
    if (read != ESP_ERR_NVS_NOT_FOUND &&
        (read != ESP_OK ||
         !labels_.decode(label_blob_, size, store_->status(), store_->templates())))
        erase_labels(handle);
    nvs_close(handle);
}

void Worker::save_labels() {
    nvs_handle_t handle;
    if (nvs_open(label_namespace, NVS_READWRITE, &handle) != ESP_OK) {
        labels_.clear();
        return;
    }
    const auto size = labels_.encode(label_blob_, store_->status(), store_->templates());
    if (!size || nvs_set_blob(handle, label_key, label_blob_.data(), size) != ESP_OK ||
        nvs_commit(handle) != ESP_OK) {
        labels_.clear();
        erase_labels(handle);
    }
    nvs_close(handle);
}

void Worker::finish(const FaceCommand &cmd, FaceCommandState state, FaceError error) {
    // Mọi kết thúc sau khi lệnh đã vào worker đều đi qua đây; phát ngay cả khi MQTT đang rớt.
    speaker::play(kit::face_chime(cmd.kind, state, error, false));
    std::lock_guard lock(shared.mutex);
    shared.replies.push_back({cmd, state, error});
    if (state != FaceCommandState::kCapturing) {
        shared.occupied = false;
        shared.phase_since = 0;
        shared.confirmed = false;
    }
}

bool Worker::append(FaceEvent &event, FaceOutboxClock clock) {
    const auto status = route_ok_ && outbox_ok_ ? outbox_->enqueue(event, clock, online.load())
                                                : FaceOutboxStatus::kIoError;
    if (status == FaceOutboxStatus::kIoError) {
        outbox_ok_ = outbox_ && outbox_->ready();
        if (event.kind != FaceEventKind::kCommandResult && usage_.dropped != UINT64_MAX)
            ++usage_.dropped;
    }
    return status == FaceOutboxStatus::kOk || status == FaceOutboxStatus::kConflict;
}

void Worker::outcome(const FaceCommand &cmd, FaceOutboxClock clock, FaceError error,
                     std::optional<uint32_t> template_id, std::optional<uint32_t> removed,
                     uint8_t enrolled_count) {
    const auto id = event_ids_.next();
    if (!id)
        return;
    const auto status = store_->status();
    FaceEvent event{};
    event.kind = FaceEventKind::kCommandResult;
    event.id = *id;
    event.timestamp = clock.unix_s;
    event.command_id = cmd.id;
    event.command_type = cmd.kind;
    event.epoch = status.store_epoch;
    event.generation = status.generation;
    event.count = status.count;
    event.health = hmac_floor_ok_ ? status.health : StoreHealth::kIoError;
    event.error = error;
    event.outcome = error == FaceError::kNone ? FaceOutcome::kCompleted : FaceOutcome::kFailed;
    if (error == FaceError::kCommitUnknown || error == FaceError::kCleanupFailed)
        event.outcome = FaceOutcome::kUncertain;
    event.template_id = template_id;
    event.user_id = cmd.user_id;
    event.removed = removed;
    event.enrolled_count = enrolled_count;
    if (!append(event, clock)) {
        // Khôi phục log rồi thử lại cùng ID, khóa lệnh sửa kho trong lúc chờ.
        unlogged_ = std::move(event);
        ESP_LOGE(tag, "Chưa ghi được kết quả Face vào KFEO");
    }
}

FaceError Worker::mutation_guard(const FaceCommand &cmd, FaceOutboxClock clock, bool starting) {
    if (pausing())
        return FaceError::kOtaBusy;
    if (verifying.load())
        return FaceError::kOtaPendingVerify;
    if (!store_ || !hmac_floor_ok_)
        return FaceError::kStoreUnhealthy;
    if (starting && !clock.unix_s)
        return FaceError::kClockUnsynced;
    if (starting && *clock.unix_s >= cmd.expires)
        return FaceError::kExpired;
    const auto status = store_->status();
    if (status.store_epoch != cmd.expected_epoch || status.generation != cmd.expected_generation)
        return FaceError::kStateConflict;
    if (status.health == StoreHealth::kKeyMissing ||
        (!status.match_allowed() && !(cmd.kind == FaceCommandKind::kWipe && cmd.allow_recovery)))
        return FaceError::kStoreUnhealthy;
    {
        std::lock_guard lock(shared.mutex);
        if (shared.route_changed || shared.device != cmd.device)
            return FaceError::kCancelled;
    }
    if (cmd.kind == FaceCommandKind::kWipe ? status.store_epoch >= json_max_integer
                                           : status.generation >= json_max_integer)
        return FaceError::kCounterExhausted;
    if (!route_ok_ || !outbox_ok_ || unlogged_)
        return FaceError::kOutboxFull;
    if (cmd.kind == FaceCommandKind::kEnroll && !camera_ok_)
        return FaceError::kCameraError;
    return outbox_->reserve_result(clock) == FaceOutboxStatus::kOk ? FaceError::kNone
                                                                   : FaceError::kOutboxFull;
}

void Worker::sync(const FaceCommand &cmd, FaceOutboxClock clock) {
    const auto status = store_ ? store_->status() : StoreStatus{};
    FaceCatalog page{};
    page.command_id = cmd.id;
    page.health = hmac_floor_ok_ ? status.health : StoreHealth::kIoError;
    page.epoch = status.store_epoch;
    page.generation = status.generation;
    page.next_template_id = status.next_template_id;
    page.cursor = cmd.cursor;
    if (store_ && status.match_allowed() && hmac_floor_ok_) {
        const auto &templates = store_->templates();
        for (uint64_t i = cmd.cursor; i < templates.size() && page.items.size() < 8; ++i)
            page.items.push_back({templates[i].template_id, templates[i].user_id});
        if (cmd.cursor + page.items.size() < templates.size())
            page.next_cursor = cmd.cursor + page.items.size();
    }
    const auto id = event_ids_.next();
    if (id && route_ok_ && online.load() &&
        catalog_.replace(cmd.device, *id, clock.unix_s, page, clock.monotonic_ms, 60000)) {
        std::lock_guard lock(shared.mutex);
        shared.outbound.clear();
    } else {
        finish(cmd, FaceCommandState::kFailed, FaceError::kFaceBusy);
        return;
    }
    finish(cmd, FaceCommandState::kFinished, FaceError::kNone);
}

void Worker::command(FaceCommand cmd, FaceOutboxClock clock) {
    if (cmd.kind == FaceCommandKind::kSync) {
        if (!clock.unix_s || *clock.unix_s >= cmd.expires)
            finish(cmd, FaceCommandState::kFailed,
                   clock.unix_s ? FaceError::kExpired : FaceError::kClockUnsynced);
        else
            sync(cmd, clock);
        return;
    }
    const auto error = mutation_guard(cmd, clock, true);
    if (error != FaceError::kNone) {
        finish(cmd, FaceCommandState::kFailed, error);
        return;
    }
    if (cmd.kind != FaceCommandKind::kEnroll) {
        save(cmd, clock);
        return;
    }
    // Từ chối sớm trước khi mở camera nếu kho không đủ chỗ cho cả phiên (không đổi flash/RAM).
    const bool multi = cmd.enroll_mode == FaceEnrollMode::kMulti5;
    const std::size_t needed = multi ? kMultiAngleCount : 1;
    const auto &templates = store_->templates();
    const auto per_user = static_cast<std::size_t>(
        std::count_if(templates.begin(), templates.end(),
                      [&cmd](const FaceTemplate &item) { return item.user_id == cmd.user_id; }));
    const auto capacity =
        templates.size() + needed > kDefaultMaxTemplates          ? FaceError::kDatabaseFull
        : per_user + needed > FaceConfig{}.max_templates_per_user ? FaceError::kUserLimit
                                                                  : FaceError::kNone;
    if (capacity != FaceError::kNone) {
        finish(cmd, FaceCommandState::kFailed, capacity);
        return;
    }
    enrolled_ = std::move(cmd);
    ++session_;
    capture_until_ = clock.monotonic_ms + enrolled_->capture_timeout_s * 1000ULL;
    next_frame_ = clock.monotonic_ms;
    holding_ = false;
    step_banner_until_ = 0;
    multi_.reset();
    pose_smoother_.reset();
    unmatched_.reset(); // Khung watch sau phiên đăng ký không nối chuỗi với khung trước phiên.
    if (multi)
        multi_.start(clock.monotonic_ms);
    finish(*enrolled_, FaceCommandState::kCapturing, FaceError::kNone);
    notice(Icon::kAligning, guide_text(EnrollGuidance::kNoFace), clock.monotonic_ms, true, 0, 0,
           multi ? kMultiAngleCount : 0);
}

void Worker::save(const FaceCommand &cmd, FaceOutboxClock clock, const Embedding *embedding,
                  std::size_t embedding_count) {
    // Kho, log và camera chỉ có một chủ sở hữu. OTA chờ hoàn tất nếu đã vào giao dịch.
    const auto guard = mutation_guard(cmd, clock, false);
    if (guard != FaceError::kNone) {
        if (embedding)
            end_enroll(guard, clock);
        else
            finish(cmd, FaceCommandState::kFailed, guard);
        return;
    }
    StoreSaveStatus saved = StoreSaveStatus::kStoreUnhealthy;
    EnrollStatus enrollment = EnrollStatus::kOk;
    std::optional<uint32_t> id, removed;
    if (embedding) {
        notice(Icon::kAligning, "Đang lưu mẫu...", clock.monotonic_ms, true);
        const auto result = store_->enroll_batch(cmd.user_id, embedding, embedding_count);
        saved = result.status;
        enrollment = result.enrollment;
        if (saved == StoreSaveStatus::kOk && result.first_template_id)
            id = result.first_template_id;
    } else if (cmd.kind == FaceCommandKind::kWipe) {
        saved = store_->wipe(cmd.allow_recovery);
    } else {
        const auto result = cmd.kind == FaceCommandKind::kDeleteTemplate
                                ? store_->remove_template(cmd.template_id)
                                : store_->remove_user(cmd.user_id);
        saved = result.status;
        if (saved == StoreSaveStatus::kOk) {
            removed = result.removed;
            if (cmd.kind == FaceCommandKind::kDeleteTemplate)
                id = cmd.template_id;
        }
    }
    hmac_floor_ok_ = stamp_hmac();
    auto error = save_error(saved, enrollment);
    if (!hmac_floor_ok_ && error == FaceError::kNone)
        error = FaceError::kCommitUnknown;
    if (saved == StoreSaveStatus::kOk) {
        if (embedding && error == FaceError::kNone)
            labels_.set(cmd.user_id, cmd.display_name);
        else if (cmd.kind == FaceCommandKind::kWipe)
            labels_.clear();
        else if (!embedding)
            labels_.retain(store_->templates());
        save_labels();
    }
    const auto enrolled =
        embedding && error == FaceError::kNone && embedding_count > 1 ? embedding_count : 0;
    outcome(cmd, clock_at(now_ms()), error, id, removed, static_cast<uint8_t>(enrolled));
    const auto state = store_->status();
    catalog_.invalidate_if_changed(state.store_epoch, state.generation);
    {
        std::lock_guard lock(shared.mutex);
        shared.outbound.clear();
    }
    finish(cmd, FaceCommandState::kFinished, error);
    if (embedding) {
        enrolled_.reset();
        multi_.reset();
        pose_smoother_.reset();
        const char *saved_text =
            embedding_count > 1 ? "Đã lưu 5 mẫu khuôn mặt" : "Đã lưu mẫu khuôn mặt";
        notice(error == FaceError::kNone ? Icon::kSuccess : Icon::kError,
               error == FaceError::kNone ? saved_text : "Chưa xác nhận lưu mẫu", now_ms(), true);
    }
}

void Worker::end_enroll(FaceError error, FaceOutboxClock clock) {
    outcome(*enrolled_, clock, error);
    finish(*enrolled_, FaceCommandState::kFinished, error);
    enrolled_.reset();
    // All-or-nothing: hết giờ/lỗi camera/OTA/hủy đều xóa sạch mẫu tạm của phiên 5 góc.
    multi_.reset();
    pose_smoother_.reset();
    notice(Icon::kError,
           error == FaceError::kCaptureTimeout ? "Hết giờ chụp khuôn mặt" : "Đã dừng ghi mẫu",
           clock.monotonic_ms, true);
}

bool Worker::capture_boxes(const cam::Frame &frame) {
    if (!frame || frame->width != 320 || frame->height != 240 ||
        frame->format != PIXFORMAT_RGB565 || frame->len != 320u * 240u * 2u)
        return false;
    dl::image::img_t image(frame->buf, 320, 240, dl::image::DL_IMAGE_PIX_TYPE_RGB565BE);
    detected_ = &detector_->run(image);
    boxes_.clear();
    landmarks_.clear();
    for (const auto &face : *detected_) {
        if (face.box.size() != 4)
            return false;
        boxes_.push_back({face.score, face.box[0], face.box[1], face.box[2], face.box[3]});
        // Keypoint lỗi để toàn 0 nên estimate_pose trả không hợp lệ.
        const auto &k = face.keypoint;
        landmarks_.push_back(k.size() == 10 ? FaceLandmarks{k[0], k[1], k[2], k[3], k[4], k[5],
                                                            k[6], k[7], k[8], k[9]}
                                            : FaceLandmarks{});
    }
    return true;
}

bool Worker::extract(const cam::Frame &frame, std::size_t index) {
    dl::image::img_t image(frame->buf, 320, 240, dl::image::DL_IMAGE_PIX_TYPE_RGB565BE);
    const auto &face = *std::next(detected_->begin(), index);
    if (face.keypoint.size() != 10)
        return false;
    auto *tensor = feature_->run(image, face.keypoint);
    if (!tensor || tensor->get_size() != kEmbeddingDim ||
        tensor->get_dtype() != dl::DATA_TYPE_FLOAT)
        return false;
    std::copy_n(tensor->get_element_ptr<float>(), raw_.size(), raw_.begin());
    if (!mfn_ready_) {
        mfn_ready_ = true;
        ESP_LOGI(tag, "mfn_ready");
        memory_monitor::log_heap_regions("after_mfn_ready");
    }
    return true;
}

void Worker::handle_capture(uint64_t now) {
    if (now >= capture_until_) {
        end_enroll(FaceError::kCaptureTimeout, clock_at(now));
        return;
    }
    if (now < next_frame_)
        return;
    next_frame_ = now + 120;
    auto frame = cam::capture();
    const bool valid = capture_boxes(frame);
    now = now_ms();
    if (pausing())
        return;
    if (now >= capture_until_) {
        frame.release();
        end_enroll(FaceError::kCaptureTimeout, clock_at(now));
        return;
    }
    if (!valid) {
        frame.release();
        close_camera();
        end_enroll(FaceError::kCameraError, clock_at(now));
        return;
    }
    const auto assessment = guidance_.evaluate_enroll_frame(boxes_);
    if (enrolled_->enroll_mode == FaceEnrollMode::kMulti5) {
        capture_multi(frame, assessment, now);
        return;
    }
    const bool good = assessment.guidance == EnrollGuidance::kHoldStill;
    {
        std::lock_guard lock(shared.mutex);
        if (!good || holding_) {
            shared.phase_since = 0;
            shared.confirmed = false;
        } else if (!shared.phase_since) {
            shared.phase_since = now;
        } else if (shared.confirmed) {
            shared.confirmed = false;
            shared.phase_since = 0;
            holding_ = true;
            hold_since_ = now;
            hold_.start(now);
            next_embedding_ = now + 1000;
        }
    }
    if (holding_ && good) {
        const auto elapsed = now - hold_since_;
        const auto remaining = 3 - std::min<uint64_t>(2, elapsed / 1000);
        char text[48]{};
        std::snprintf(text, sizeof(text), "Giữ yên... %us", static_cast<unsigned>(remaining));
        notice(Icon::kHolding, text, now, true,
               static_cast<unsigned>(std::min<uint64_t>(100, elapsed / 30)));
        if (now >= next_embedding_) {
            const auto sampled_at = now;
            const bool extracted = extract(frame, assessment.selected_index);
            frame.release();
            now = now_ms();
            if (pausing())
                return;
            if (now >= capture_until_) {
                end_enroll(FaceError::kCaptureTimeout, clock_at(now));
                return;
            }
            if (hold_.observe(assessment.guidance, extracted ? &raw_ : nullptr, sampled_at,
                              averaged_)) {
                save(*enrolled_, clock_at(now), &averaged_);
                return;
            }
            next_embedding_ = sampled_at + 1000;
            if (hold_.started_ms() != hold_since_) {
                holding_ = false;
                notice(Icon::kAligning, "Mẫu chưa ổn định\nNhấn ngắn BOOT để thử lại", now, true);
                return;
            }
        }
        return;
    }
    holding_ = false;
    notice(Icon::kAligning, guide_text(assessment.guidance), now, true);
}

void Worker::capture_multi(cam::Frame &frame, const EnrollFrameAssessment &assessment,
                           uint64_t now) {
    if (now < step_banner_until_)
        return;
    constexpr auto total = static_cast<uint8_t>(kMultiAngleCount);
    const bool frame_ok = assessment.guidance == EnrollGuidance::kHoldStill;
    const auto raw_metrics = frame_ok && assessment.selected_index < landmarks_.size()
                                 ? estimate_pose(landmarks_[assessment.selected_index])
                                 : PoseMetrics{};
    const auto metrics = pose_smoother_.update(raw_metrics);
    const auto pose = evaluate_pose_guidance(multi_.target_pose(), metrics, multi_.holding(),
                                             multi_.baseline_pitch());
    const auto step = static_cast<uint8_t>(multi_.current_step());
    const auto cue = frame_ok ? pose.cue : PoseCue::kNone;
    if (metrics.valid && now >= next_pose_log_) {
        next_pose_log_ = now + 500;
        ESP_LOGI(tag, "pose step=%u/5 yaw=%.2f pitch=%.2f base_p=%.2f roll=%.1f g=%u hold=%u",
                 static_cast<unsigned>(step) + 1, metrics.yaw, metrics.pitch,
                 multi_.baseline_pitch(), metrics.roll_deg, static_cast<unsigned>(pose.guidance),
                 static_cast<unsigned>(multi_.holding()));
    }
    if (!multi_.boot_confirmed()) {
        // Chỉ giữ mốc chờ BOOT khi khung và góc thẳng đều đạt; cú bấm sớm không được tính.
        const bool ready = frame_ok && pose.guidance == PoseGuidance::kInTarget;
        bool confirmed = false;
        {
            std::lock_guard lock(shared.mutex);
            confirmed = ready && shared.phase_since && shared.confirmed;
            shared.phase_since = confirmed ? 0 : face_boot_phase(ready, shared.phase_since, now);
            if (!ready || confirmed)
                shared.confirmed = false;
        }
        if (!confirmed) {
            notice(Icon::kAligning,
                   frame_ok ? pose_guidance_text(FacePose::kFront, pose.guidance, true)
                            : guide_text(assessment.guidance),
                   now, true, 0, step, total, cue);
            return;
        }
        multi_.confirm_boot(now);
    }
    multi_.observe_frame(assessment.guidance, pose.guidance, now);
    if (!multi_.holding()) {
        notice(Icon::kAligning,
               frame_ok ? pose_guidance_text(multi_.target_pose(), pose.guidance, false)
                        : guide_text(assessment.guidance),
               now, true, 0, step, total, cue);
        return;
    }
    char text[48]{};
    std::snprintf(text, sizeof(text), "%u/5 Giữ yên...", static_cast<unsigned>(step) + 1);
    // Chỉ báo 100% khi mẫu thứ hai đã qua kiểm tra.
    notice(Icon::kHolding, text, now, true, std::min(99u, multi_.hold_progress(now)), step, total);
    if (!multi_.needs_embedding(now))
        return;
    // Mốc khung hình, không phải lúc extract xong (~250 ms), để khoảng cách mẫu không bị trôi.
    const auto sampled_at = now;
    if (!extract(frame, assessment.selected_index))
        raw_.fill(0.0f); // Embedding rỗng bị từ chối như mẫu chưa ổn định.
    frame.release();
    now = now_ms();
    if (pausing())
        return;
    if (now >= capture_until_) {
        end_enroll(FaceError::kCaptureTimeout, clock_at(now));
        return;
    }
    switch (const auto event = multi_.observe_embedding(raw_, sampled_at)) {
    case MultiStepEvent::kStepCaptured:
        if (step == 0)
            multi_.set_baseline_pitch(metrics.pitch);
        pose_smoother_.reset();
        step_banner_until_ = now + 600;
        notice(Icon::kSuccess, pose_step_done_text(static_cast<FacePose>(step)), now, true, 100,
               static_cast<uint8_t>(step + 1), total);
        break;
    case MultiStepEvent::kStepUnstable:
    case MultiStepEvent::kIdentityMismatch:
        pose_smoother_.reset();
        step_banner_until_ = now + 1500;
        notice(Icon::kError, multi_step_event_text(event), now, true, 0, step, total);
        break;
    case MultiStepEvent::kAllCompleted:
        save(*enrolled_, clock_at(now), multi_.embeddings().data(), kMultiAngleCount);
        break;
    case MultiStepEvent::kNone:
        break;
    }
}

void Worker::watch(uint64_t now) {
    if (!camera_ok_ || !hmac_floor_ok_ || !store_ || !store_->status().match_allowed() ||
        now < next_frame_ || (notice_.enroll && now < notice_.until && notice_.stamp == stamp()))
        return;
    next_frame_ = now + CONFIG_KIT_FACE_MATCH_INTERVAL_MS;
    auto streak = unmatched_.frame();
    const uint64_t t_start = now_ms();
    auto frame = cam::capture();
    if (!capture_boxes(frame)) {
        frame.release();
        close_camera();
        return;
    }
    const uint64_t detect_ms = now_ms() - t_start;
    const auto selection = store_->select_for_match(boxes_);
    if (selection.status != SelectStatus::kOk ||
        std::count_if(boxes_.begin(), boxes_.end(),
                      [](const FaceBox &b) { return b.score >= 0.45f; }) >= 2)
        return;
    now = now_ms();
    led_activity_until_ = std::max(led_activity_until_, now + 150);
    // Cùng cổng khung hình lúc đăng ký: mặt quá sát/cắt mép/lệch hoặc landmark hỏng cho embedding
    // lệch hẳn mẫu nên không extract(), chỉ nhắc căn chỉnh và không phát sự kiện.
    const auto quality = guidance_.evaluate_enroll_frame(boxes_).guidance;
    const auto pose = estimate_pose(landmarks_[selection.selected_index]);
    const bool framed = quality == EnrollGuidance::kHoldStill && pose.valid;
    const bool has_templates = store_->status().count > 0;
    const bool run_match =
        framed && has_templates && (!mfn_ready_ || now >= next_watch_ || !last_user_.empty());
    if (face_watch_can_show_detect(notice_.stamp, stamp(), notice_.enroll, notice_.icon, now,
                                   notice_.until)) {
        notice(Icon::kAligning,
               quality != EnrollGuidance::kHoldStill ? guide_text(quality)
               : !pose.valid                         ? guide_text(EnrollGuidance::kCenterFace)
               : run_match ? "Đã phát hiện khuôn mặt\nĐang nhận diện..."
                           : "Đã phát hiện khuôn mặt",
               now, false, 0, 0, 0, PoseCue::kNone, detect_notice_ms);
    }
    // Trong cooldown sự kiện hoặc khi kho chưa có mẫu: bỏ MFN_S8_V1 nhưng vẫn báo LCD và đèn.
    // Lần extract() đầu khi kho có mẫu luôn chạy để phát mốc mfn_ready cho cổng UART.
    if (!run_match)
        return;
    const uint64_t t_extract = now_ms();
    if (!extract(frame, selection.selected_index))
        return;
    const uint64_t extract_ms = now_ms() - t_extract;
    frame.release();
    if (pausing())
        return;
    const auto result = store_->match(raw_);
    const auto &match = result.match;
    if (match.status != MatchStatus::kMatched && match.status != MatchStatus::kUnknown &&
        match.status != MatchStatus::kAmbiguous)
        return;
    now = now_ms();
    const uint64_t total_ms = now - t_start;
    led_activity_until_ = std::max(led_activity_until_, now + 150);
    const auto &box = boxes_[selection.selected_index];
    // Log chẩn đoán để đo phân bố điểm (TAR/FAR theo góc, khoảng cách) trước khi chỉnh
    // match_threshold/match_margin; không in user_id.
    ESP_LOGI(tag,
             "match st=%u best=%.3f second=%.3f margin=%.3f tpl=%u w=%d h=%d yaw=%.2f "
             "pitch=%.2f roll=%.1f detect_ms=%u extract_ms=%u total_ms=%u",
             static_cast<unsigned>(match.status), match.best_score,
             match.has_second_user ? match.second_score : -1.0f, match.margin,
             static_cast<unsigned>(match.nearest_template_id), box.width(), box.height(), pose.yaw,
             pose.pitch, pose.roll_deg, static_cast<unsigned>(detect_ms),
             static_cast<unsigned>(extract_ms), static_cast<unsigned>(total_ms));
    const bool matched = match.status == MatchStatus::kMatched;
    if ((now < next_watch_ && (!matched || last_user_ == match.user_id)) ||
        !streak.observe(match.status))
        return;
    next_watch_ = now + watch_gap_ms;
    auto clock = clock_at(now);
    auto id = event_ids_.next();
    if (!id)
        return;
    FaceEvent event{};
    event.id = *id;
    event.timestamp = clock.unix_s;
    event.epoch = result.store_epoch;
    event.generation = result.generation;
    last_user_ = matched ? std::string(match.user_id) : "";
    const bool ambiguous = match.status == MatchStatus::kAmbiguous;
    event.kind = matched     ? FaceEventKind::kRecognized
                 : ambiguous ? FaceEventKind::kAmbiguous
                             : FaceEventKind::kUnknown;
    if (matched) {
        event.user_id = match.user_id;
        event.template_id = match.template_id;
    }
    if (!match.nearest_user_id.empty())
        event.score = std::clamp(match.best_score, -1.0f, 1.0f);
    if ((matched || ambiguous) && match.has_second_user)
        event.margin = std::clamp(match.margin, 0.0f, 2.0f);
    append(event, clock);
    if (!matched) {
        notice(Icon::kError, ambiguous ? "Không rõ danh tính" : "Người lạ", now, false);
        return;
    }
    const auto name = labels_.find(match.user_id);
    greeting_ = name;
    wait_.start(id->wire(), now);
    show_access(Access::kChecking, now);
}

void Worker::close_camera() {
    unmatched_.reset(); // Pause OTA đóng camera ngoài watch(); khung sau không còn liên tiếp.
    if (camera_ok_)
        cam::deinit();
    camera_ok_ = false;
    next_camera_ = now_ms() + 5000;
}

void Worker::network(FaceOutboxClock clock) {
    std::vector<Ack> acks;
    bool test_event = false, may_send = false;
    {
        std::lock_guard lock(shared.mutex);
        if (shared.route_changed) {
            wait_.cancel();
            route_ = shared.route;
            device_ = shared.device;
            shared.route_changed = false;
            route_ok_ = false;
            shared.outbound.clear();
            catalog_ = {};
            next_flush_ = 0;
        }
        acks.swap(shared.acks);
        test_event = std::exchange(shared.portal_test, false);
        may_send = online.load() && shared.outbound.empty();
    }
    const auto now = clock.monotonic_ms;
    if (now >= next_flush_) {
        next_flush_ = now + 1000;
        if (!outbox_ok_ && outbox_)
            outbox_ok_ = outbox_->load(clock) == FaceOutboxStatus::kOk;
        if (!route_ok_ && !route_.empty() && outbox_)
            route_ok_ = security_.bind_route(route_, !unlogged_ && outbox_->fully_acked());
        if (outbox_ok_ && outbox_->needs_reclaim())
            outbox_ok_ = outbox_->reclaim(clock) == FaceOutboxStatus::kOk;
        if (unlogged_ && append(*unlogged_, clock))
            unlogged_.reset();
        security_.save_dropped(usage_.dropped);
        if (!hmac_floor_ok_)
            hmac_floor_ok_ = stamp_hmac();
    }
    if (!route_ok_)
        return;
    for (const auto &ack : acks) {
        if (wait_.take(ack.id, ack.received) && !pausing() && !enrolled_ &&
            notice_.stamp == stamp()) {
            ESP_LOGI(tag, "access ev=%s result=%u ms=%llu", ack.id.c_str(),
                     static_cast<unsigned>(ack.access),
                     static_cast<unsigned long long>(ack.received - wait_.since));
            show_access(ack.access, now);
        }
        if (ack.door)
            continue;
        if (catalog_.ack(ack.id, ack.received))
            continue;
        auto arrival = clock;
        arrival.monotonic_ms = std::min(now, ack.received);
        if (arrival.unix_s)
            *arrival.unix_s -= static_cast<int64_t>((now - arrival.monotonic_ms) / 1000);
        if (outbox_ok_ && outbox_->ack(ack.id, arrival) == FaceOutboxStatus::kIoError)
            outbox_ok_ = false;
    }
    if (test_event && !pausing()) {
        if (const auto id = event_ids_.next()) {
            FaceEvent event{};
            event.id = *id;
            event.timestamp = clock.unix_s;
            append(event, clock);
        }
    }
    if (!may_send)
        return;
    auto due = outbox_ok_ ? outbox_->due(clock) : std::nullopt;
    outbox_ok_ = outbox_ && outbox_->ready();
    const auto current = stamp();
    std::string body = due ? face_event(device_, *due)
                           : std::string(catalog_.due(now, current.epoch, current.generation));
    if (!body.empty()) {
        std::lock_guard lock(shared.mutex);
        if (!shared.route_changed)
            shared.outbound = std::move(body);
    }
}

void Worker::step() {
    const auto now = now_ms();
    const auto clock = clock_at(now);
    const auto requested_pause = pause_epoch.load();
    if ((requested_pause & 1U) && paused_epoch.load() != requested_pause) {
        wait_.cancel();
        close_camera();
        next_camera_ = 0;
        if (enrolled_)
            end_enroll(FaceError::kCancelled, clock);
        paused_epoch.store(requested_pause);
    }
    if (!verifying.load() && !pausing() && !store_) {
        const auto mac = security_.open_after_wifi(storage_);
        usage_.dropped = security_.dropped();
        store_.emplace(storage_, mac, FaceConfig{}, EmbeddingSchema{}, security_.cipher());
        store_->load();
        hmac_floor_ok_ = stamp_hmac();
        if (store_->status().match_allowed())
            load_labels();
        outbox_.emplace(storage_, mac, usage_);
        outbox_ok_ = outbox_->load(clock) == FaceOutboxStatus::kOk;
    }
    // Khi OTA đang dùng flash, giữ ACK trong mailbox và dừng mọi ghi Face.
    if (!pausing() && !verifying.load())
        network(clock);
    if (wait_.expired(now) && !pausing() && !enrolled_) {
        ESP_LOGI(tag, "access ev=%s result=timeout ms=%llu", wait_.id.c_str(),
                 static_cast<unsigned long long>(now - wait_.since));
        show_access(Access::kTimeout, now);
    }

    std::optional<FaceCommand> cmd;
    {
        std::lock_guard lock(shared.mutex);
        cmd.swap(shared.command);
    }
    if (cmd) {
        if (pausing())
            finish(*cmd, FaceCommandState::kFailed, FaceError::kOtaBusy);
        else
            command(std::move(*cmd), clock);
    }
    if (model_ready_ && !pausing() && !verifying.load()) {
        if (!camera_ok_ && now >= next_camera_) {
            camera_ok_ = init_face_camera() == ESP_OK;
            next_camera_ = now_ms() + 5000;
        }
        if (enrolled_)
            handle_capture(now_ms());
        else
            watch(now_ms());
    }
    refresh(now_ms());
}

void Worker::run() {
    if (model_schema_valid()) {
        detector_.emplace(HumanFaceDetect::MSRMNP_S8_V1, false);
        feature_.emplace(HumanFaceFeat::MFN_S8_V1, false);
        const auto detector_ready = [&](int index) {
            auto *model = detector_->get_raw_model(index);
            return model && !model->get_outputs().empty();
        };
        auto *mfn = feature_->get_raw_model();
        model_ready_ = detector_ready(0) && detector_ready(1) && mfn &&
                       !mfn->get_outputs().empty() &&
                       feature_->get_feat_len() == static_cast<int>(kEmbeddingDim);
        if (model_ready_) {
            detector_->set_score_thr(0.45f, 0).set_score_thr(0.45f, 1);
            boxes_.reserve(10);
            landmarks_.reserve(10);
        }
    }
    if (!model_ready_)
        ESP_LOGE(tag, "Model Face hoặc lược đồ embedding không hợp lệ");
    for (;;) {
        step();
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(40));
    }
}

void notify() {
    if (task)
        xTaskNotifyGive(task);
}
} // namespace

void start_after_wifi(std::string_view boot, bool pending_verify) {
    auto *memory = heap_caps_malloc(sizeof(Worker), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (memory) {
        worker = new (memory) Worker(boot, pending_verify);
        if (xTaskCreatePinnedToCore([](void *arg) { static_cast<Worker *>(arg)->run(); },
                                    "kit_face", stack_bytes, worker, 3, &task, 1) == pdPASS)
            return;
        worker->~Worker();
        heap_caps_free(memory);
        worker = nullptr;
    }
    ESP_LOGE(tag, "Không tạo được task Face");
}

Snapshot snapshot() {
    if (!worker)
        return {};
    std::lock_guard lock(worker->shared.mutex);
    auto view = worker->shared.view;
    const auto now = now_ms();
    view.firmware_ready = face_firmware_healthy(
        view.firmware_ready, now, worker->shared.ready_since, worker->shared.heartbeat);
    return view;
}

void boot_verified() {
    if (worker && worker->verifying.exchange(false))
        notify();
}

void confirm_boot_press(uint64_t pressed_at) {
    if (!worker)
        return;
    std::lock_guard lock(worker->shared.mutex);
    if (face_boot_confirms(worker->shared.phase_since, pressed_at)) {
        worker->shared.confirmed = true;
        notify();
    }
}

bool pause_for_ota(uint32_t deadline_ms) {
    door_output::force_lock();
    if (!worker)
        return true;
    const auto requested = worker->pause_epoch.fetch_add(1) + 1;
    notify();
    const auto end = now_ms() + deadline_ms;
    while (worker->paused_epoch.load() != requested && now_ms() < end)
        vTaskDelay(1);
    return worker->paused_epoch.load() == requested && now_ms() <= end;
}

void resume_after_ota() {
    if (worker && worker->pausing()) {
        ++worker->pause_epoch;
        notify();
    }
}

void route(std::string_view route_name, std::string_view device) {
    if (!worker)
        return;
    std::lock_guard lock(worker->shared.mutex);
    auto &shared = worker->shared;
    if (shared.route == route_name)
        return;
    shared.route = route_name;
    shared.device = device;
    shared.route_changed = true;
    shared.acks.clear();
    shared.outbound.clear();
    notify();
}

bool submit(FaceCommand command) {
    if (!worker)
        return false;
    std::lock_guard lock(worker->shared.mutex);
    auto &shared = worker->shared;
    if (shared.occupied || shared.replies.size() >= 2 || shared.device != command.device)
        return false;
    shared.occupied = true;
    shared.command = std::move(command);
    notify();
    return true;
}

bool reply(Reply &out) {
    if (!worker)
        return false;
    std::lock_guard lock(worker->shared.mutex);
    auto &replies = worker->shared.replies;
    if (replies.empty())
        return false;
    out = std::move(replies.front());
    replies.pop_front();
    return true;
}

bool test_event() {
    if (!worker || worker->pausing())
        return false;
    std::lock_guard lock(worker->shared.mutex);
    auto &shared = worker->shared;
    if (shared.portal_test || !shared.event_ready || shared.route_changed)
        return false;
    shared.portal_test = true;
    notify();
    return true;
}

bool ack(std::string id, uint64_t received_ms, kit::Access access, bool door) {
    if (!worker)
        return false;
    std::lock_guard lock(worker->shared.mutex);
    auto &acks = worker->shared.acks;
    if (acks.size() >= ack_limit)
        return false;
    acks.push_back({std::move(id), received_ms, access, door});
    notify();
    return true;
}

std::string next_event(bool online) {
    if (!worker)
        return {};
    if (worker->online.exchange(online) != online)
        notify();
    if (!online)
        return {};
    std::lock_guard lock(worker->shared.mutex);
    return std::exchange(worker->shared.outbound, {});
}
} // namespace face_worker
