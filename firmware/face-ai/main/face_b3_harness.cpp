#include "sdkconfig.h"

#if CONFIG_FACE_SMOKE_B3
#include "face_b3_harness.hpp"

#include "camera_ov3660.hpp"
#include "dl_image_jpeg.hpp"
#include "driver/uart.h"
#include "esp_heap_caps.h"
#include "esp_psram.h"
#include "esp_timer.h"
#include "face_service.hpp"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "human_face_detect.hpp"
#include "human_face_recognition.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string_view>
#include <utility>

extern const uint8_t image_start[] asm("_binary_bill1_jpg_start");
extern const uint8_t image_end[] asm("_binary_bill1_jpg_end");

namespace {
constexpr uint32_t kTaskStackBytes = 16384;
constexpr unsigned kMaxMatchFrames = 100;
constexpr size_t kMaxLineBytes = 128;
constexpr uart_port_t kUart = UART_NUM_0;

struct Line {
    char text[kMaxLineBytes + 1]{};
    size_t length = 0;
    const char *error = nullptr;

    constexpr void append(unsigned char byte) {
        if (error)
            return;
        if (length == kMaxLineBytes)
            error = "LINE_TOO_LONG";
        else if (byte != '\t' && (byte < 0x20 || byte > 0x7e))
            error = "INVALID_BYTE";
        else
            text[length++] = static_cast<char>(byte);
    }
};

constexpr bool line_limits_hold() {
    Line line;
    for (size_t i = 0; i < kMaxLineBytes; ++i)
        line.append('h');
    if (line.error || line.text[kMaxLineBytes] != '\0')
        return false;
    line.append('x');
    return line.error && line.length == kMaxLineBytes;
}
static_assert(line_limits_hold());

constexpr uint32_t positive_number(std::string_view text, uint32_t max) {
    uint32_t value = 0;
    for (char ch : text) {
        if (ch < '0' || ch > '9')
            return 0;
        const unsigned digit = ch - '0';
        if (value > max / 10 || (value == max / 10 && digit > max % 10))
            return 0;
        value = value * 10 + digit;
    }
    return value;
}
static_assert(positive_number("100", 100) == 100 && positive_number("101", 100) == 0);
static_assert(positive_number("+1", 100) == 0 && positive_number("1x", 100) == 0);
static_assert(positive_number("4294967295", UINT32_MAX) == UINT32_MAX &&
              positive_number("4294967296", UINT32_MAX) == 0);

bool valid_frame(const cam::Frame &frame) {
    return frame && frame->buf && frame->format == PIXFORMAT_RGB565 && frame->width == 320 &&
           frame->height == 240 && frame->len == 320 * 240 * 2;
}

kit::FaceConfig make_config() {
    kit::FaceConfig config;
    config.match_threshold = CONFIG_FACE_B3_MATCH_THRESHOLD_X100 / 100.0f;
    config.match_margin = CONFIG_FACE_B3_MATCH_MARGIN_X100 / 100.0f;
    return config;
}

const char *enroll_status(kit::EnrollStatus status) {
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

const char *match_status(kit::MatchStatus status) {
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
    kit::FaceSelection selection;
    kit::FaceBox box{};
    const char *error = nullptr;
    int64_t det_us = -1;
    int64_t feat_us = -1;

    const char *status() const {
        if (error)
            return error;
        switch (selection.status) {
        case kit::SelectStatus::kOk:
            return "OK";
        case kit::SelectStatus::kNoFace:
            return "NO_FACE";
        case kit::SelectStatus::kMultipleFaces:
            return "MULTI_FACE";
        }
        return "INTERNAL_ERROR";
    }

    bool ready() const { return !error && selection.status == kit::SelectStatus::kOk; }
};

struct HeapFree {
    long internal = static_cast<long>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
    long psram = static_cast<long>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
};

unsigned min_internal() { return heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL); }
unsigned largest_dma() {
    return heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
}
unsigned stack_hwm() { return uxTaskGetStackHighWaterMark(nullptr); }

double ms(int64_t us) { return us < 0 ? -1.0 : us / 1000.0; }

struct Latency {
    std::array<int64_t, kMaxMatchFrames> values{};
    size_t count = 0;

    void add(int64_t us) {
        if (us >= 0)
            values[count++] = us;
    }

    void sort() { std::sort(values.begin(), values.begin() + count); }

    double percentile(unsigned p) const {
        return count ? ms(values[(count * p + 99) / 100 - 1]) : -1.0;
    }
};

class Harness {
  public:
    void run() {
        Line line;
        uint8_t bytes[64];
        while (true) {
            const int count = uart_read_bytes(kUart, bytes, sizeof(bytes), pdMS_TO_TICKS(100));
            if (count < 0) {
                line.error = "UART_READ";
                vTaskDelay(pdMS_TO_TICKS(100));
                continue;
            }
            for (int i = 0; i < count; ++i) {
                const auto byte = bytes[i];
                if (byte != '\r' && byte != '\n') {
                    line.append(byte);
                    continue;
                }
                if (line.error) {
                    printf("B3_ERROR reason=%s\n", line.error);
                    done("invalid", false);
                } else if (line.length) {
                    dispatch(line.text);
                }
                line = {};
            }
        }
    }

  private:
    kit::FaceConfig config_ = make_config();
    kit::FaceService service_{config_};
    HumanFaceDetect detector_{HumanFaceDetect::MSRMNP_S8_V1};
    HumanFaceFeat feature_{HumanFaceFeat::MFN_S8_V1};
    kit::Embedding embedding_;
    kit::Embedding orthogonal_;
    std::vector<kit::FaceBox> boxes_;
    std::vector<const dl::detect::result_t *> faces_;
    bool feature_loaded_ = false;
    bool reference_after_feature_ = false;
    HeapFree reference_;

    static void done(const char *command, bool ok) {
        printf("B3_DONE cmd=%s ok=%d\n", command, ok);
        fflush(stdout);
    }

    const char *policy() const {
        return config_.match_multi_policy == kit::MultiFacePolicy::kReject ? "reject" : "largest";
    }

    void set_feature_reference() {
        if (feature_loaded_ && !reference_after_feature_) {
            reference_ = HeapFree{};
            reference_after_feature_ = true;
        }
    }

    Capture extract(const dl::image::img_t &img, const kit::FaceService &service, bool enroll) {
        Capture capture;
        const auto start = esp_timer_get_time();
        const auto &detected = detector_.run(img);
        capture.det_us = esp_timer_get_time() - start;

        boxes_.clear();
        faces_.clear();
        for (const auto &face : detected) {
            if (face.box.size() != 4) {
                capture.selection.raw_count = detected.size();
                capture.error = "INVALID_BOX";
                return capture;
            }
            boxes_.push_back({face.score, face.box[0], face.box[1], face.box[2], face.box[3]});
            faces_.push_back(&face);
        }
        capture.selection =
            enroll ? service.select_for_enroll(boxes_) : service.select_for_match(boxes_);
        if (capture.selection.status != kit::SelectStatus::kOk)
            return capture;

        const auto index = capture.selection.selected_index;
        capture.box = boxes_[index];
        const auto *face = faces_[index];
        if (face->keypoint.size() != 10) {
            capture.error = "INVALID_KEYPOINTS";
            return capture;
        }

        const auto feat_start = esp_timer_get_time();
        auto *tensor = feature_.run(img, face->keypoint);
        capture.feat_us = esp_timer_get_time() - feat_start;
        const float *values = tensor && tensor->get_size() == kit::kEmbeddingDim &&
                                      tensor->get_dtype() == dl::DATA_TYPE_FLOAT
                                  ? tensor->get_element_ptr<float>()
                                  : nullptr;
        if (values) {
            std::copy_n(values, embedding_.size(), embedding_.begin());
            feature_loaded_ = true;
        } else {
            capture.error = "INVALID_EMBEDDING";
        }
        return capture;
    }

    Capture live_capture(bool enroll) {
        auto frame = cam::capture();
        if (!valid_frame(frame)) {
            Capture failure;
            failure.error = "INVALID_FRAME";
            return failure;
        }
        dl::image::img_t img(frame->buf, int(frame->width), int(frame->height),
                             dl::image::DL_IMAGE_PIX_TYPE_RGB565BE);
        auto capture = extract(img, service_, enroll);
        frame.release();
        return capture;
    }

    const char *selftest_failure() {
        kit::FaceService temporary(config_);
        const auto image_size = static_cast<size_t>(reinterpret_cast<uintptr_t>(image_end) -
                                                    reinterpret_cast<uintptr_t>(image_start));
        dl::image::jpeg_img_t jpeg = {.data = const_cast<uint8_t *>(image_start),
                                      .data_len = image_size};
        auto img = dl::image::sw_decode_jpeg(jpeg, dl::image::DL_IMAGE_PIX_TYPE_RGB888);
        if (!img.data || img.width <= 0 || img.height <= 0) {
            heap_caps_free(img.data);
            return "JPEG_DECODE";
        }
        const auto capture = extract(img, temporary, true);
        heap_caps_free(img.data);
        if (!capture.ready())
            return capture.status();

        const auto first = temporary.enroll("u_bill", embedding_);
        if (first.status != kit::EnrollStatus::kOk)
            return "ENROLL";
        const auto matched = temporary.match(embedding_);
        if (matched.status != kit::MatchStatus::kMatched || matched.user_id != "u_bill" ||
            matched.template_id != first.template_id)
            return "MATCH";
        if (!temporary.remove_template(first.template_id) || temporary.size() != 0)
            return "DELETE";
        const auto second = temporary.enroll("u_bill", embedding_);
        if (second.status != kit::EnrollStatus::kOk || second.template_id != first.template_id + 1)
            return "REENROLL";

        const auto pivot =
            std::max_element(embedding_.begin(), embedding_.end(),
                             [](float a, float b) { return std::abs(a) < std::abs(b); });
        const size_t i = pivot - embedding_.begin();
        const size_t j = (i + 1) % embedding_.size();
        orthogonal_.fill(0);
        orthogonal_[i] = -embedding_[j];
        orthogonal_[j] = *pivot;
        const auto unknown = temporary.match(orthogonal_);
        if (unknown.status != kit::MatchStatus::kUnknown || !unknown.user_id.empty() ||
            unknown.template_id != 0)
            return "UNKNOWN";
        return nullptr;
    }

    bool enroll(const char *user) {
        Capture capture;
        unsigned attempt = 1;
        for (; attempt <= 5; ++attempt) {
            capture = live_capture(true);
            if (capture.error || capture.selection.status != kit::SelectStatus::kNoFace ||
                attempt == 5)
                break;
            vTaskDelay(pdMS_TO_TICKS(150));
        }
        const char *status = capture.status();
        uint32_t tid = 0;
        if (capture.ready()) {
            const auto result = service_.enroll(user, embedding_);
            status = enroll_status(result.status);
            tid = result.template_id;
        }
        printf("B3_ENROLL status=%s user=%s tid=%lu det_ms=%.3f feat_ms=%.3f "
               "faces_raw=%zu faces_valid=%zu attempts=%u\n",
               status, user, static_cast<unsigned long>(tid), ms(capture.det_us),
               ms(capture.feat_us), capture.selection.raw_count, capture.selection.valid_count,
               attempt);
        return tid != 0;
    }

    bool log_match(unsigned i, const Capture &capture) {
        const char *status = capture.status();
        kit::MatchResult result{kit::MatchStatus::kEmptyDatabase};
        if (capture.ready()) {
            result = service_.match(embedding_);
            status = match_status(result.status);
        }
        const bool authenticated = result.status == kit::MatchStatus::kMatched;
        printf("B3_MATCH idx=%u status=%s user=%s tid=%lu nearest_user=%s nearest_tid=%lu "
               "best=%.4f second=%.4f has_second=%d margin=%.4f faces_raw=%zu faces_valid=%zu "
               "policy=%s feat_ran=%d box=[%d,%d,%d,%d] det_ms=%.3f feat_ms=%.3f\n",
               i, status, authenticated ? result.user_id.c_str() : "-",
               static_cast<unsigned long>(authenticated ? result.template_id : 0),
               result.nearest_user_id.empty() ? "-" : result.nearest_user_id.c_str(),
               static_cast<unsigned long>(result.nearest_template_id), result.best_score,
               result.second_score, result.has_second_user, result.margin,
               capture.selection.raw_count, capture.selection.valid_count, policy(),
               capture.feat_us >= 0, capture.box.x0, capture.box.y0, capture.box.x1, capture.box.y1,
               ms(capture.det_us), ms(capture.feat_us));
        return !capture.error && result.status != kit::MatchStatus::kInvalidEmbedding &&
               result.status != kit::MatchStatus::kInvalidConfig;
    }

    bool match(unsigned count) {
        Latency det, feat;
        HeapFree start;
        unsigned f0 = 0, f1 = 0, fmulti = 0, errors = 0;
        for (unsigned i = 1; i <= count; ++i) {
            const bool was_loaded = feature_loaded_;
            const auto capture = live_capture(false);
            if (capture.det_us >= 0) {
                const auto valid = capture.selection.valid_count;
                if (valid == 0)
                    ++f0;
                else if (valid == 1)
                    ++f1;
                else
                    ++fmulti;
            }

            if (!log_match(i, capture))
                ++errors;

            if (was_loaded != feature_loaded_) {
                // Loại frame nạp model khỏi cửa sổ đo ổn định.
                start = HeapFree{};
                det.count = feat.count = 0;
            } else {
                det.add(capture.det_us);
                feat.add(capture.feat_us);
            }
            vTaskDelay(pdMS_TO_TICKS(10));
        }
        if (count >= 10) {
            const HeapFree end;
            det.sort();
            feat.sort();
            printf(
                "B3_BATCH frames=%u delta_int=%ld delta_psram=%ld min_int=%u largest_dma=%u "
                "stack_hwm=%u det_p50_ms=%.3f det_p95_ms=%.3f feat_p50_ms=%.3f "
                "f0=%u f1=%u fmulti=%u errors=%u feat_loaded=%d det_samples=%zu feat_samples=%zu\n",
                count, end.internal - start.internal, end.psram - start.psram, min_internal(),
                largest_dma(), stack_hwm(), det.percentile(50), det.percentile(95),
                feat.percentile(50), f0, f1, fmulti, errors, feature_loaded_, det.count,
                feat.count);
        }
        return errors == 0;
    }

    bool execute(std::string_view command, const char *arg, bool extra) {
        if (!extra) {
            if (command == "help" && !arg) {
                puts("B3_HELP help | selftest | enroll <user_id> | match [1..100] | del "
                     "<template_id> | "
                     "deluser <user_id> | list | policy reject|largest | mem");
                return true;
            }
            if (command == "selftest" && !arg) {
                const auto *failure = selftest_failure();
                printf("B3_SELFTEST %s reason=%s\n", failure ? "FAIL" : "PASS",
                       failure ? failure : "-");
                return !failure;
            }
            if (command == "enroll" && arg && strlen(arg) <= kit::kMaxUserIdLength)
                return enroll(arg);
            if (command == "match") {
                const auto count = arg ? positive_number(arg, kMaxMatchFrames) : 1;
                if (count)
                    return match(count);
            }
            if (command == "del" && arg) {
                const auto tid = positive_number(arg, UINT32_MAX);
                if (tid) {
                    const bool removed = service_.remove_template(tid);
                    printf("B3_DEL tid=%lu ok=%d size=%zu next_id=%lu\n",
                           static_cast<unsigned long>(tid), removed, service_.size(),
                           static_cast<unsigned long>(service_.next_template_id()));
                    return removed;
                }
            }
            if (command == "deluser" && arg && strlen(arg) <= kit::kMaxUserIdLength) {
                const auto removed = service_.remove_user(arg);
                printf("B3_DELUSER user=%s removed=%zu size=%zu next_id=%lu\n", arg, removed,
                       service_.size(), static_cast<unsigned long>(service_.next_template_id()));
                return removed != 0;
            }
            if (command == "list" && !arg) {
                printf("B3_LIST count=%zu max=%zu next_id=%lu\n", service_.size(),
                       config_.max_templates,
                       static_cast<unsigned long>(service_.next_template_id()));
                for (const auto &item : service_.templates()) {
                    printf("B3_ITEM tid=%lu user=%s\n",
                           static_cast<unsigned long>(item.template_id), item.user_id.c_str());
                }
                return true;
            }
            if (command == "policy" && arg) {
                const std::string_view value(arg);
                if (value == "reject" || value == "largest") {
                    auto config = config_;
                    config.match_multi_policy = value == "reject"
                                                    ? kit::MultiFacePolicy::kReject
                                                    : kit::MultiFacePolicy::kPickLargest;
                    if (config.match_multi_policy != config_.match_multi_policy) {
                        kit::FaceService replacement(config);
                        if (replacement.restore(service_.model_version(),
                                                service_.next_template_id(),
                                                service_.templates()) != kit::RestoreStatus::kOk) {
                            puts("B3_ERROR reason=POLICY_RESTORE");
                            return false;
                        }
                        service_ = std::move(replacement);
                        config_ = std::move(config);
                    }
                    printf("B3_POLICY value=%s\n", policy());
                    return true;
                }
            }
            if (command == "mem" && !arg) {
                const HeapFree now;
                printf("B3_MEM free_int=%ld min_int=%u largest_dma=%u free_psram=%ld delta_int=%ld "
                       "delta_psram=%ld stack_hwm=%u feat_loaded=%d templates=%zu\n",
                       now.internal, min_internal(), largest_dma(), now.psram,
                       now.internal - reference_.internal, now.psram - reference_.psram,
                       stack_hwm(), feature_loaded_, service_.size());
                return true;
            }
        }
        puts("B3_ERROR reason=INVALID_ARGS");
        return false;
    }

    void dispatch(char *line) {
        char *save = nullptr;
        const char *command = strtok_r(line, " \t", &save);
        if (!command)
            return;
        constexpr std::string_view commands[] = {"help",    "selftest", "enroll", "match", "del",
                                                 "deluser", "list",     "policy", "mem"};
        if (std::find(std::begin(commands), std::end(commands), command) == std::end(commands)) {
            puts("B3_ERROR reason=UNKNOWN_COMMAND");
            done("unknown", false);
            return;
        }
        const char *arg = strtok_r(nullptr, " \t", &save);
        const bool extra = strtok_r(nullptr, " \t", &save) != nullptr;
        const bool ok = execute(command, arg, extra);
        set_feature_reference();
        done(command, ok);
    }
};

bool initialize() {
    cam::SensorInfo sensor{};
    if (!esp_psram_is_initialized() || cam::init(false, &sensor) != ESP_OK || !sensor.is_ov3660) {
        puts("B3_START_FAIL reason=OV3660_INIT");
        return false;
    }
    for (int i = 0; i < 3; ++i) {
        auto frame = cam::capture();
        if (!valid_frame(frame)) {
            puts("B3_START_FAIL reason=WARMUP_FRAME");
            return false;
        }
        frame.release();
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    if (uart_set_baudrate(kUart, 115200) != ESP_OK ||
        uart_driver_install(kUart, 1024, 0, 0, nullptr, 0) != ESP_OK) {
        puts("B3_START_FAIL reason=UART_INIT");
        return false;
    }
    return true;
}

void task(void *) {
    if (initialize()) {
        // Giữ hai buffer embedding 2 KiB trong vùng tĩnh, ngoài stack của task.
        static Harness harness;
        printf("B3_READY baud=115200 size=320x240 fmt=RGB565BE vflip=0 hmirror=0 stack_bytes=%lu\n",
               static_cast<unsigned long>(kTaskStackBytes));
        fflush(stdout);
        harness.run();
    }
    cam::deinit();
    vTaskDelete(nullptr);
}
} // namespace

void start_face_b3_harness() {
    if (xTaskCreate(task, "face_b3", kTaskStackBytes, nullptr, 1, nullptr) != pdPASS) {
        puts("B3_START_FAIL reason=TASK_CREATE");
    }
}
#endif
