#include "sdkconfig.h"

#if CONFIG_FACE_SMOKE_B4
#include "face_b4_harness.hpp"

#include "camera_ov3660.hpp"
#include "dl_image_jpeg.hpp"
#include "driver/uart.h"
#include "esp32_face_storage.hpp"
#include "esp_heap_caps.h"
#include "esp_psram.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "human_face_detect.hpp"
#include "human_face_recognition.hpp"

#include <algorithm>
#include <cinttypes>
#include <cstdio>
#include <cstring>
#include <iterator>

extern const uint8_t image_start[] asm("_binary_bill1_jpg_start");
extern const uint8_t image_end[] asm("_binary_bill1_jpg_end");

namespace {
constexpr uint32_t kTaskStackBytes = 16384;
constexpr uint32_t kMaxMatchFrames = 100;
constexpr uart_port_t kUart = UART_NUM_0;

struct Line {
    char text[129]{};
    std::size_t length = 0;
    const char *error = nullptr;

    void append(unsigned char byte) {
        if (error) {
            return;
        }
        if (length == sizeof(text) - 1) {
            error = "LINE_TOO_LONG";
        } else if (byte != '\t' && (byte < 0x20 || byte > 0x7e)) {
            error = "INVALID_BYTE";
        } else {
            text[length++] = static_cast<char>(byte);
        }
    }
};

constexpr uint32_t positive_number(std::string_view text, uint32_t limit) {
    uint32_t value = 0;
    for (const char ch : text) {
        if (ch < '0' || ch > '9') {
            return 0;
        }
        const auto digit = static_cast<uint32_t>(ch - '0');
        if (value > limit / 10 || (value == limit / 10 && digit > limit % 10)) {
            return 0;
        }
        value = value * 10 + digit;
    }
    return value;
}
static_assert(positive_number("100", kMaxMatchFrames) == 100 &&
              positive_number("101", kMaxMatchFrames) == 0);
static_assert(positive_number("4294967295", UINT32_MAX) == UINT32_MAX &&
              positive_number("4294967296", UINT32_MAX) == 0 &&
              positive_number("+1", UINT32_MAX) == 0);

bool valid_frame(const cam::Frame &frame) {
    return frame && frame->buf && frame->format == PIXFORMAT_RGB565 && frame->width == 320 &&
           frame->height == 240 && frame->len == 320 * 240 * 2;
}

kit::FaceConfig make_config() {
    kit::FaceConfig config;
    config.match_threshold = CONFIG_FACE_B4_MATCH_THRESHOLD_X100 / 100.0f;
    config.match_margin = CONFIG_FACE_B4_MATCH_MARGIN_X100 / 100.0f;
    return config;
}

const char *health_name(kit::StoreHealth health) {
    switch (health) {
    case kit::StoreHealth::kHealthy:
        return "HEALTHY";
    case kit::StoreHealth::kRecoveredUntrusted:
        return "RECOVERED_UNTRUSTED";
    case kit::StoreHealth::kCommitUnknown:
        return "COMMIT_UNKNOWN";
    case kit::StoreHealth::kWipePending:
        return "WIPE_PENDING";
    case kit::StoreHealth::kModelMismatch:
        return "MODEL_MISMATCH";
    case kit::StoreHealth::kCorrupt:
        return "CORRUPT";
    case kit::StoreHealth::kLegacyMigrationRequired:
        return "LEGACY_MIGRATION_REQUIRED";
    case kit::StoreHealth::kKeyMissing:
        return "KEY_MISSING";
    case kit::StoreHealth::kIoError:
        return "IO_ERROR";
    }
    return "INTERNAL_ERROR";
}

const char *save_name(kit::StoreSaveStatus status) {
    switch (status) {
    case kit::StoreSaveStatus::kOk:
        return "OK";
    case kit::StoreSaveStatus::kStoreUnhealthy:
        return "STORE_UNHEALTHY";
    case kit::StoreSaveStatus::kRejected:
        return "REJECTED";
    case kit::StoreSaveStatus::kNoChange:
        return "NO_CHANGE";
    case kit::StoreSaveStatus::kNoSpace:
        return "NO_SPACE";
    case kit::StoreSaveStatus::kIoError:
        return "IO_ERROR";
    case kit::StoreSaveStatus::kVerifyFailed:
        return "VERIFY_FAILED";
    case kit::StoreSaveStatus::kCommitUnknown:
        return "COMMIT_UNKNOWN";
    case kit::StoreSaveStatus::kCleanupFailed:
        return "CLEANUP_FAILED";
    case kit::StoreSaveStatus::kCounterExhausted:
        return "COUNTER_EXHAUSTED";
    }
    return "INTERNAL_ERROR";
}

const char *slot_name(kit::DataSlot slot) {
    switch (slot) {
    case kit::DataSlot::kA:
        return "A";
    case kit::DataSlot::kB:
        return "B";
    case kit::DataSlot::kNone:
        return "NONE";
    }
    return "NONE";
}

const char *slot_state_name(kit::SlotState state) {
    switch (state) {
    case kit::SlotState::kEmpty:
        return "EMPTY";
    case kit::SlotState::kUncommitted:
        return "UNCOMMITTED";
    case kit::SlotState::kValid:
        return "VALID";
    case kit::SlotState::kModelMismatch:
        return "MODEL_MISMATCH";
    case kit::SlotState::kCorrupt:
        return "CORRUPT";
    case kit::SlotState::kIoError:
        return "IO_ERROR";
    }
    return "INTERNAL_ERROR";
}

const char *enroll_name(kit::EnrollStatus status) {
    switch (status) {
    case kit::EnrollStatus::kOk:
        return "OK";
    case kit::EnrollStatus::kInvalidConfig:
        return "INVALID_CONFIG";
    case kit::EnrollStatus::kInvalidUserId:
        return "INVALID_USER";
    case kit::EnrollStatus::kInvalidEmbedding:
        return "INVALID_EMBEDDING";
    case kit::EnrollStatus::kDatabaseFull:
        return "DATABASE_FULL";
    case kit::EnrollStatus::kUserLimit:
        return "USER_LIMIT";
    case kit::EnrollStatus::kIdExhausted:
        return "ID_EXHAUSTED";
    }
    return "INTERNAL_ERROR";
}

const char *match_name(kit::MatchStatus status) {
    switch (status) {
    case kit::MatchStatus::kMatched:
        return "MATCHED";
    case kit::MatchStatus::kUnknown:
        return "UNKNOWN";
    case kit::MatchStatus::kAmbiguous:
        return "AMBIGUOUS";
    case kit::MatchStatus::kEmptyDatabase:
        return "EMPTY_DATABASE";
    case kit::MatchStatus::kInvalidEmbedding:
        return "INVALID_EMBEDDING";
    case kit::MatchStatus::kInvalidConfig:
        return "INVALID_CONFIG";
    }
    return "INTERNAL_ERROR";
}

struct Capture {
    kit::SelectStatus selection = kit::SelectStatus::kNoFace;
    const char *error = nullptr;

    bool ready() const { return !error && selection == kit::SelectStatus::kOk; }
    const char *name() const {
        if (error) {
            return error;
        }
        switch (selection) {
        case kit::SelectStatus::kOk:
            return "OK";
        case kit::SelectStatus::kNoFace:
            return "NO_FACE";
        case kit::SelectStatus::kMultipleFaces:
            return "MULTI_FACE";
        }
        return "INTERNAL_ERROR";
    }
};

struct HeapFree {
    long internal = static_cast<long>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
    long psram = static_cast<long>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
};

class Harness {
  public:
    void run() {
        store_.load();
        print_status("B4_READY");
        reference_ = HeapFree{};
        Line line;
        uint8_t bytes[64];
        for (;;) {
            const int count = uart_read_bytes(kUart, bytes, sizeof(bytes), pdMS_TO_TICKS(100));
            if (count < 0) {
                line.error = "UART_READ";
                vTaskDelay(pdMS_TO_TICKS(100));
                continue;
            }
            for (int i = 0; i < count; ++i) {
                if (bytes[i] != '\r' && bytes[i] != '\n') {
                    line.append(bytes[i]);
                    continue;
                }
                if (line.error) {
                    printf("B4_ERROR reason=%s\n", line.error);
                    done("invalid", false);
                } else if (line.length) {
                    dispatch(line.text);
                }
                line = {};
            }
        }
    }

  private:
    Esp32FlashFaceStorage backend_;
    kit::FaceStore store_{backend_, kit::FaceStore::LegacyCrc{}, make_config()};
    HumanFaceDetect detector_{HumanFaceDetect::MSRMNP_S8_V1};
    HumanFaceFeat feature_{HumanFaceFeat::MFN_S8_V1};
    kit::Embedding embedding_{};
    std::vector<kit::FaceBox> boxes_;
    HeapFree reference_;
    bool reference_after_feature_ = false;

    static void done(const char *command, bool ok) {
        printf("B4_DONE cmd=%s ok=%d\n", command, ok);
        fflush(stdout);
    }

    void print_status(const char *label) const {
        const auto status = store_.status();
        printf("%s health=%s match_allowed=%d epoch=%" PRIu64 " gen=%" PRIu64
               " count=%zu next_id=%" PRIu32 " slot=%s store=%s%s\n",
               label, health_name(status.health), status.match_allowed(), status.store_epoch,
               status.generation, status.count, status.next_template_id, slot_name(status.slot),
               status.match_allowed() && status.slot == kit::DataSlot::kNone ? "EMPTY" : "PRESENT",
               status.health == kit::StoreHealth::kRecoveredUntrusted ? " reason=ROLLBACK_DETECTED"
                                                                      : "");
        fflush(stdout);
    }

    void print_slots() {
        print_status("B4_STORE");
        const auto slots = store_.inspect_slots();
        for (std::size_t i = 0; i < slots.size(); ++i) {
            const auto &slot = slots[i];
            printf("B4_SLOT slot=%c state=%s epoch=%" PRIu64 " gen=%" PRIu64 " count=%" PRIu32 "\n",
                   i == 0 ? 'A' : 'B', slot_state_name(slot.state), slot.store_epoch,
                   slot.generation, slot.template_count);
        }
    }

    Capture extract(const dl::image::img_t &img, bool for_enroll,
                    const kit::FaceService *temporary = nullptr) {
        const auto &detected = detector_.run(img);
        boxes_.clear();
        for (const auto &face : detected) {
            if (face.box.size() != 4) {
                return {kit::SelectStatus::kNoFace, "INVALID_BOX"};
            }
            boxes_.push_back({face.score, face.box[0], face.box[1], face.box[2], face.box[3]});
        }
        const auto selection = temporary    ? temporary->select_for_enroll(boxes_)
                               : for_enroll ? store_.select_for_enroll(boxes_)
                                            : store_.select_for_match(boxes_);
        if (selection.status != kit::SelectStatus::kOk) {
            return {selection.status};
        }
        auto face = detected.begin();
        std::advance(face, selection.selected_index);
        if (face->keypoint.size() != 10) {
            return {selection.status, "INVALID_KEYPOINTS"};
        }
        auto *tensor = feature_.run(img, face->keypoint);
        const float *values = tensor && tensor->get_size() == kit::kEmbeddingDim &&
                                      tensor->get_dtype() == dl::DATA_TYPE_FLOAT
                                  ? tensor->get_element_ptr<float>()
                                  : nullptr;
        if (!values) {
            return {selection.status, "INVALID_EMBEDDING"};
        }
        std::copy_n(values, embedding_.size(), embedding_.begin());
        return {selection.status};
    }

    Capture live_capture(bool for_enroll) {
        auto frame = cam::capture();
        if (!valid_frame(frame)) {
            return {kit::SelectStatus::kNoFace, "INVALID_FRAME"};
        }
        dl::image::img_t image(frame->buf, int(frame->width), int(frame->height),
                               dl::image::DL_IMAGE_PIX_TYPE_RGB565BE);
        const auto capture = extract(image, for_enroll);
        frame.release();
        set_feature_reference(capture);
        return capture;
    }

    void set_feature_reference(const Capture &capture) {
        if (capture.ready() && !reference_after_feature_) {
            reference_ = HeapFree{};
            reference_after_feature_ = true;
        }
    }

    bool selftest() {
        kit::FaceService temporary(make_config());
        const auto image_size = static_cast<std::size_t>(reinterpret_cast<uintptr_t>(image_end) -
                                                         reinterpret_cast<uintptr_t>(image_start));
        dl::image::jpeg_img_t jpeg = {.data = const_cast<uint8_t *>(image_start),
                                      .data_len = image_size};
        auto image = dl::image::sw_decode_jpeg(jpeg, dl::image::DL_IMAGE_PIX_TYPE_RGB888);
        if (!image.data || image.width <= 0 || image.height <= 0) {
            heap_caps_free(image.data);
            puts("B4_SELFTEST FAIL reason=JPEG_DECODE");
            return false;
        }
        const auto capture = extract(image, true, &temporary);
        heap_caps_free(image.data);
        set_feature_reference(capture);
        if (!capture.ready()) {
            printf("B4_SELFTEST FAIL reason=%s\n", capture.name());
            return false;
        }
        const auto enrolled = temporary.enroll("selftest", embedding_);
        const auto matched = temporary.match(embedding_);
        const bool ok = enrolled.status == kit::EnrollStatus::kOk &&
                        matched.status == kit::MatchStatus::kMatched &&
                        matched.template_id == enrolled.template_id &&
                        matched.user_id == "selftest" &&
                        temporary.remove_template(matched.template_id) &&
                        temporary.match(embedding_).status == kit::MatchStatus::kEmptyDatabase;
        printf("B4_SELFTEST %s\n", ok ? "PASS" : "FAIL");
        return ok;
    }

    bool enroll(const char *user_id) {
        if (!store_.status().match_allowed()) {
            puts("B4_ENROLL status=STORE_UNHEALTHY");
            return false;
        }
        auto capture = live_capture(true);
        for (unsigned i = 1;
             i < 5 && !capture.error && capture.selection == kit::SelectStatus::kNoFace; ++i) {
            vTaskDelay(pdMS_TO_TICKS(150));
            capture = live_capture(true);
        }
        if (!capture.ready()) {
            printf("B4_ENROLL status=%s\n", capture.name());
            return false;
        }
        const auto result = store_.enroll(user_id, embedding_);
        const auto status = store_.status();
        const bool ok = result.status == kit::StoreSaveStatus::kOk;
        printf("B4_ENROLL status=%s tid=%" PRIu32 " gen=%" PRIu64 " slot=%s\n",
               result.status == kit::StoreSaveStatus::kRejected
                   ? enroll_name(result.enrollment.status)
                   : save_name(result.status),
               ok ? result.enrollment.template_id : 0, status.generation, slot_name(status.slot));
        return ok;
    }

    bool match(uint32_t count) {
        if (!store_.status().match_allowed()) {
            puts("B4_MATCH status=STORE_UNHEALTHY");
            return false;
        }
        bool ok = true;
        for (uint32_t i = 1; i <= count; ++i) {
            const auto capture = live_capture(false);
            if (!capture.ready()) {
                printf("B4_MATCH idx=%" PRIu32 " status=%s\n", i, capture.name());
                ok = ok && !capture.error;
            } else {
                const auto result = store_.match(embedding_);
                const bool trusted = result.health == kit::StoreHealth::kHealthy;
                const bool matched = trusted && result.match.status == kit::MatchStatus::kMatched;
                printf("B4_MATCH idx=%" PRIu32 " status=%s user=%s tid=%" PRIu32 " epoch=%" PRIu64
                       " gen=%" PRIu64 "\n",
                       i, trusted ? match_name(result.match.status) : "STORE_UNHEALTHY",
                       matched ? result.match.user_id.c_str() : "-",
                       matched ? result.match.template_id : 0, result.store_epoch,
                       result.generation);
                ok = ok && trusted && result.match.status != kit::MatchStatus::kInvalidEmbedding &&
                     result.match.status != kit::MatchStatus::kInvalidConfig;
            }
            vTaskDelay(pdMS_TO_TICKS(10));
        }
        return ok;
    }

    bool print_remove(const char *label, const kit::StoreRemoveResult &result) const {
        const auto status = store_.status();
        printf("%s status=%s removed=%zu gen=%" PRIu64 " slot=%s\n", label,
               save_name(result.status), result.removed, status.generation, slot_name(status.slot));
        return result.status == kit::StoreSaveStatus::kOk;
    }

    void print_memory() const {
        const HeapFree now;
        printf("B4_MEM free_int=%ld min_internal=%zu largest_dma=%zu free_psram=%ld delta_int=%ld"
               " delta_psram=%ld stack_hwm=%u feat_loaded=%d templates=%zu\n",
               now.internal, heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL),
               heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA), now.psram,
               now.internal - reference_.internal, now.psram - reference_.psram,
               static_cast<unsigned>(uxTaskGetStackHighWaterMark(nullptr)),
               reference_after_feature_, store_.status().count);
    }

#if CONFIG_FACE_SMOKE_B4 && CONFIG_FACE_B4_FAULT_INJECTION
    bool fault(std::string_view mode, std::string_view target) {
        const auto slot = target == "A"   ? kit::DataSlot::kA
                          : target == "B" ? kit::DataSlot::kB
                                          : kit::DataSlot::kNone;
        bool ok = false;
        if (mode == "wipe-pending" && target.empty()) {
            ok = backend_.inject_partial_wipe(store_);
        } else if (slot != kit::DataSlot::kNone) {
            if (mode == "corrupt") {
                ok = backend_.inject_corrupt_slot(slot);
            } else if (mode == "model") {
                ok = backend_.inject_model_mismatch_valid_crc(slot);
            } else if (mode == "uncommitted") {
                if (slot == store_.status().slot) {
                    return false;
                }
                ok = backend_.inject_uncommitted_slot(slot, store_.status());
            } else {
                return false;
            }
        } else {
            return false;
        }
        store_.reload();
        printf("B4_FAULT ok=%d\n", ok);
        print_status("B4_STORE");
        return ok;
    }
#endif

    bool execute(std::string_view command, std::string_view arg, std::string_view extra) {
#if CONFIG_FACE_SMOKE_B4 && CONFIG_FACE_B4_FAULT_INJECTION
        if (command == "fault" && !arg.empty()) {
            return fault(arg, extra);
        }
#endif
        if (!extra.empty()) {
            return false;
        }
        if (command == "help" && arg.empty()) {
            puts(
                "B4_HELP help | mem | list | store | reload | policy reject|largest | selftest | "
                "enroll <user_id> | match [1..100] | del <tid> | deluser <user_id> | wipe confirm");
#if CONFIG_FACE_SMOKE_B4 && CONFIG_FACE_B4_FAULT_INJECTION
            puts("B4_HELP_DEV fault corrupt|model|uncommitted <A|B> | fault wipe-pending");
#endif
            return true;
        }
        if (command == "list" && arg.empty()) {
            const auto status = store_.status();
            printf("B4_LIST count=%zu next_id=%" PRIu32 "\n", status.count,
                   status.next_template_id);
            if (!status.match_allowed()) {
                return false;
            }
            for (const auto &item : store_.templates()) {
                printf("B4_ITEM tid=%" PRIu32 " user=%s\n", item.template_id, item.user_id.c_str());
            }
            return true;
        }
        if (command == "store" && arg.empty()) {
            print_slots();
            return true;
        }
        if (command == "reload" && arg.empty()) {
            store_.reload();
            print_status("B4_RELOAD");
            return store_.status().match_allowed();
        }
        if (command == "mem" && arg.empty()) {
            print_memory();
            return true;
        }
        if (command == "selftest" && arg.empty()) {
            return selftest();
        }
        if (command == "wipe" && arg == "confirm") {
            const auto result = store_.wipe();
            printf("B4_WIPE status=%s\n", save_name(result));
            print_status("B4_STORE");
            return result == kit::StoreSaveStatus::kOk;
        }
        if (command == "policy" && (arg == "reject" || arg == "largest")) {
            store_.set_match_policy(arg == "reject" ? kit::MultiFacePolicy::kReject
                                                    : kit::MultiFacePolicy::kPickLargest);
            printf("B4_POLICY value=%s\n", arg.data());
            return true;
        }
        if (command == "enroll" && !arg.empty() && arg.size() <= kit::kMaxUserIdLength) {
            return enroll(arg.data());
        }
        if (command == "match") {
            const auto count = arg.empty() ? 1 : positive_number(arg, kMaxMatchFrames);
            return count != 0 && match(count);
        }
        if (command == "del") {
            const auto id = positive_number(arg, UINT32_MAX);
            return id != 0 && print_remove("B4_DEL", store_.remove_template(id));
        }
        if (command == "deluser" && !arg.empty() && arg.size() <= kit::kMaxUserIdLength) {
            return print_remove("B4_DELUSER", store_.remove_user(arg));
        }
        return false;
    }

    void dispatch(char *line) {
        char *save = nullptr;
        const char *command = strtok_r(line, " \t", &save);
        if (!command) {
            return;
        }
        constexpr std::string_view commands[] = {
            "help",     "mem",    "list",  "store", "reload",  "policy",
            "selftest", "enroll", "match", "del",   "deluser", "wipe",
#if CONFIG_FACE_SMOKE_B4 && CONFIG_FACE_B4_FAULT_INJECTION
            "fault",
#endif
        };
        if (std::find(std::begin(commands), std::end(commands), command) == std::end(commands)) {
            puts("B4_ERROR reason=UNKNOWN_COMMAND");
            done("unknown", false);
            return;
        }
        const char *argument = strtok_r(nullptr, " \t", &save);
        const char *extra = strtok_r(nullptr, " \t", &save);
        if (strtok_r(nullptr, " \t", &save)) {
            puts("B4_ERROR reason=INVALID_ARGS");
            done(command, false);
            return;
        }
        const bool ok = execute(command, argument ? argument : "", extra ? extra : "");
        done(command, ok);
    }
};

bool initialize() {
    cam::SensorInfo sensor{};
    if (!esp_psram_is_initialized() || cam::init(false, &sensor) != ESP_OK || !sensor.is_ov3660) {
        puts("B4_START_FAIL reason=OV3660_INIT");
        return false;
    }
    for (int i = 0; i < 3; ++i) {
        auto frame = cam::capture();
        if (!valid_frame(frame)) {
            puts("B4_START_FAIL reason=WARMUP_FRAME");
            return false;
        }
        frame.release();
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    if (uart_set_baudrate(kUart, 115200) != ESP_OK ||
        uart_driver_install(kUart, 1024, 0, 0, nullptr, 0) != ESP_OK) {
        puts("B4_START_FAIL reason=UART_INIT");
        return false;
    }
    return true;
}

void task(void *) {
    if (initialize()) {
        // Bộ đệm embedding và flash nằm ngoài stack của task.
        static Harness harness;
        harness.run();
    }
    cam::deinit();
    vTaskDelete(nullptr);
}
} // namespace

void start_face_b4_harness() {
    if (xTaskCreate(task, "face_b4", kTaskStackBytes, nullptr, 1, nullptr) != pdPASS) {
        puts("B4_START_FAIL reason=TASK_CREATE");
    }
}
#endif
