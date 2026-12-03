#include "sdkconfig.h"

#if CONFIG_FACE_SMOKE_B4
#include "face_b4_harness.hpp"
#elif CONFIG_FACE_SMOKE_B3
#include "face_b3_harness.hpp"
#else
#include "dl_image_jpeg.hpp"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_psram.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "human_face_detect.hpp"
#include "human_face_recognition.hpp"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
#if CONFIG_FACE_SMOKE_CAMERA_B2
#include "camera_ov3660.hpp"
#include "driver/gpio.h"
#endif

extern const uint8_t image_start[] asm("_binary_bill1_jpg_start");
extern const uint8_t image_end[] asm("_binary_bill1_jpg_end");
static const char *TAG = "face_smoke";

static void require(bool ok, const char *message) {
    if (!ok) {
        ESP_LOGE(TAG, "SMOKE_FAIL: %s", message);
        ESP_ERROR_CHECK(ESP_FAIL);
    }
}

#if CONFIG_FACE_SMOKE_CAMERA_B2
static void run_camera_b2() {
    ESP_LOGI(TAG, "B2 Camera OV3660 + MSR/MNP + MFN_S8_V1 (no LCD/Wi-Fi/MQTT/storage)");
    require(esp_psram_is_initialized(), "PSRAM unavailable");

    // Nut BOOT (GPIO0) cho phep dao chieu vflip truc tiep neu lap cam bien khac huong.
    gpio_config_t btn = {};
    btn.pin_bit_mask = 1ULL << GPIO_NUM_0;
    btn.mode = GPIO_MODE_INPUT;
    btn.pull_up_en = GPIO_PULLUP_ENABLE;
    gpio_config(&btn);

    bool vflip = false;
#if CONFIG_FACE_SMOKE_CAMERA_VFLIP
    vflip = true;
#endif
    cam::SensorInfo sensor{};
    require(cam::init(vflip, &sensor) == ESP_OK, "camera init failed");

    HumanFaceDetect detector;
    HumanFaceFeat feature(HumanFaceFeat::MFN_S8_V1);

    constexpr int total_frames = CONFIG_FACE_SMOKE_CAMERA_FRAMES;
    int frames_ok = 0, frames_fail = 0;
    int frames_0 = 0, frames_1 = 0, frames_multi = 0;
    int embeddings_ok = 0, embeddings_fail = 0;
    size_t ref_internal = 0, ref_psram = 0;
    size_t last_internal = 0, last_psram = 0;
    bool feat_loaded_ref_set = false;
    int prev_btn = 1;
    std::vector<int64_t> detect_us_list;
    detect_us_list.reserve(total_frames);

    // Bo 3 frame dau de cam bien tu can bang sang (AE/AWB).
    for (int w = 0; w < 3; ++w) {
        auto warm = cam::capture();
        vTaskDelay(pdMS_TO_TICKS(50));
    }

    ESP_LOGI(TAG, "B2_START frames=%d vflip=%d fmt=RGB565BE", total_frames, vflip ? 1 : 0);
    for (int i = 0; i < total_frames; ++i) {
        const int cur_btn = gpio_get_level(GPIO_NUM_0);
        if (prev_btn == 1 && cur_btn == 0) {
            vflip = !vflip;
            cam::set_vflip(vflip);
            for (int k = 0; k < 2; ++k) {
                auto drop = cam::capture();
                vTaskDelay(pdMS_TO_TICKS(40));
            }
        }
        prev_btn = cur_btn;

        const int64_t t_cap0 = esp_timer_get_time();
        auto frame = cam::capture();
        const int64_t t_cap1 = esp_timer_get_time();
        if (!frame) {
            ++frames_fail;
            ESP_LOGW(TAG, "frame=%d capture=FAIL", i);
            vTaskDelay(pdMS_TO_TICKS(50));
            continue;
        }
        if (frame->format != PIXFORMAT_RGB565 || frame->width != 320 || frame->height != 240 ||
            frame->len != 320 * 240 * 2) {
            ++frames_fail;
            ESP_LOGE(TAG, "frame=%d unexpected fmt=%d %ux%u len=%u", i, int(frame->format),
                     unsigned(frame->width), unsigned(frame->height), unsigned(frame->len));
            continue;
        }
        ++frames_ok;

        dl::image::img_t img(frame->buf, int(frame->width), int(frame->height),
                             dl::image::DL_IMAGE_PIX_TYPE_RGB565BE);
        const int64_t t0 = esp_timer_get_time();
        auto &faces = detector.run(img);
        const int64_t t1 = esp_timer_get_time();
        detect_us_list.push_back(t1 - t0);

        const int nfaces = int(faces.size());
        if (nfaces == 0)
            ++frames_0;
        else if (nfaces == 1)
            ++frames_1;
        else
            ++frames_multi;

        int64_t feat_us = -1;
        float norm2 = 0.0f;
        bool ran_feat = false;
        if (nfaces == 1 && (frames_1 % 3 == 1)) {
            ran_feat = true;
            const auto &f = faces.front();
            const int64_t tf0 = esp_timer_get_time();
            auto *emb = feature.run(img, f.keypoint);
            const int64_t tf1 = esp_timer_get_time();
            feat_us = tf1 - tf0;
            bool ok = emb && emb->get_size() == 512 && emb->get_dtype() == dl::DATA_TYPE_FLOAT;
            if (ok) {
                const float *v = emb->get_element_ptr<float>();
                ok = (v != nullptr);
                for (int k = 0; ok && k < 512; ++k) {
                    if (!std::isfinite(v[k]))
                        ok = false;
                    else
                        norm2 += v[k] * v[k];
                }
                ok = ok && std::isfinite(norm2) && norm2 > 0.9f && norm2 < 1.1f;
            }
            if (ok)
                ++embeddings_ok;
            else
                ++embeddings_fail;
        }

        int bx0 = 0, by0 = 0, bx1 = 0, by1 = 0;
        float bscore = 0.0f;
        if (!faces.empty()) {
            auto best =
                std::max_element(faces.begin(), faces.end(), [](const auto &a, const auto &b) {
                    return a.box_area() < b.box_area();
                });
            bx0 = best->box[0];
            by0 = best->box[1];
            bx1 = best->box[2];
            by1 = best->box[3];
            bscore = best->score;
        }
        frame.release();

        const size_t free_int = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
        const size_t free_ps = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
        if (ran_feat && !feat_loaded_ref_set) {
            ref_internal = free_int;
            ref_psram = free_ps;
            feat_loaded_ref_set = true;
        } else if (!feat_loaded_ref_set && frames_ok == 5) {
            ref_internal = free_int;
            ref_psram = free_ps;
        }
        last_internal = free_int;
        last_psram = free_ps;

        if (nfaces > 0 || (i % 5 == 0)) {
            ESP_LOGI(TAG,
                     "frame=%d cap_us=%lld det_us=%lld faces=%d score=%.2f box=[%d,%d,%d,%d] "
                     "feat_us=%lld norm2=%.3f vflip=%d free_int=%u",
                     i, (long long)(t_cap1 - t_cap0), (long long)(t1 - t0), nfaces, bscore, bx0,
                     by0, bx1, by1, (long long)feat_us, norm2, vflip ? 1 : 0, unsigned(free_int));
        }
        vTaskDelay(pdMS_TO_TICKS(220));
    }

    double det_p50 = 0.0, det_p95 = 0.0;
    if (!detect_us_list.empty()) {
        std::sort(detect_us_list.begin(), detect_us_list.end());
        const size_t n = detect_us_list.size();
        det_p50 = detect_us_list[n / 2] / 1000.0;
        det_p95 = detect_us_list[(n * 95) / 100 >= n ? n - 1 : (n * 95) / 100] / 1000.0;
    }

    const size_t min_int = heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL);
    const size_t largest_dma =
        heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
    const long int_delta = (ref_internal > 0) ? long(last_internal) - long(ref_internal) : 0;
    const long ps_delta = (ref_psram > 0) ? long(last_psram) - long(ref_psram) : 0;

    ESP_LOGI(TAG,
             "CAM_B2_SUMMARY pid=0x%04x ov3660=%d ok=%d fail=%d f0=%d f1=%d fmulti=%d emb_ok=%d "
             "emb_fail=%d det_p50_ms=%.2f det_p95_ms=%.2f",
             unsigned(sensor.pid), sensor.is_ov3660 ? 1 : 0, frames_ok, frames_fail, frames_0,
             frames_1, frames_multi, embeddings_ok, embeddings_fail, det_p50, det_p95);
    ESP_LOGI(TAG,
             "CAM_B2_MEM free_int=%u min_int=%u largest_dma=%u free_psram=%u delta_int=%ld "
             "delta_psram=%ld",
             unsigned(last_internal), unsigned(min_int), unsigned(largest_dma),
             unsigned(last_psram), int_delta, ps_delta);

    cam::deinit();

    const bool leak_ok = (int_delta >= -4096) && (ps_delta >= -8192);
    const bool stable_ok = (frames_ok >= total_frames - 2) && (embeddings_fail == 0);
    if (stable_ok && leak_ok) {
        ESP_LOGI(
            TAG,
            "CAM_B2_PASS: stable QVGA RGB565BE frames, no memory leak, detector/feature verified");
    } else {
        ESP_LOGE(TAG, "CAM_B2_FAIL: stable_ok=%d leak_ok=%d", stable_ok ? 1 : 0, leak_ok ? 1 : 0);
    }
}
#else
static void run_static_smoke_b1() {
    ESP_LOGI(TAG,
             "MFN_S8_V1 + MSR/MNP; fixed vendor image; no camera/LCD/audio/storage initialization");
    require(esp_psram_is_initialized(), "PSRAM unavailable");
    ESP_LOGI(TAG, "PSRAM bytes=%u", unsigned(esp_psram_get_size()));
    const auto image_size = static_cast<size_t>(reinterpret_cast<uintptr_t>(image_end) -
                                                reinterpret_cast<uintptr_t>(image_start));
    dl::image::jpeg_img_t jpeg = {.data = (void *)image_start, .data_len = image_size};
    auto img = dl::image::sw_decode_jpeg(jpeg, dl::image::DL_IMAGE_PIX_TYPE_RGB888);
    require(img.data && img.width > 0 && img.height > 0, "JPEG decode failed");
    HumanFaceDetect detector;
    HumanFaceFeat feature(HumanFaceFeat::MFN_S8_V1);
    constexpr int warmup = 5, samples = 20;
    std::vector<int64_t> detection, extraction, total;
    detection.reserve(samples);
    extraction.reserve(samples);
    total.reserve(samples);
    for (int i = 0; i < warmup + samples; ++i) {
        const auto t0 = esp_timer_get_time();
        auto &faces = detector.run(img);
        const auto t1 = esp_timer_get_time();
        require(!faces.empty(), "no face in vendor sample");
        auto face = std::max_element(faces.begin(), faces.end(), [](const auto &a, const auto &b) {
            return a.box_area() < b.box_area();
        });
        auto *embedding = feature.run(img, face->keypoint);
        const auto t2 = esp_timer_get_time();
        require(embedding && embedding->get_size() == 512 &&
                    embedding->get_dtype() == dl::DATA_TYPE_FLOAT,
                "unexpected embedding");
        const auto *values = embedding->get_element_ptr<float>();
        require(values != nullptr, "null embedding");
        float norm2 = 0;
        for (int k = 0; k < embedding->get_size(); ++k) {
            require(std::isfinite(values[k]), "nonfinite embedding");
            norm2 += values[k] * values[k];
        }
        require(std::isfinite(norm2) && norm2 > 0.9f && norm2 < 1.1f,
                "embedding normalization failed");
        if (i >= warmup) {
            detection.push_back(t1 - t0);
            extraction.push_back(t2 - t1);
            total.push_back(t2 - t0);
            ESP_LOGI(TAG, "sample=%d detect_us=%lld feature_us=%lld pipeline_us=%lld", i - warmup,
                     (long long)(t1 - t0), (long long)(t2 - t1), (long long)(t2 - t0));
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    auto report = [](const char *name, std::vector<int64_t> values) {
        std::sort(values.begin(), values.end());
        const double median = (values[9] + values[10]) / 2000.0;
        const double p95 = values[18] / 1000.0;
        ESP_LOGI(TAG, "%s samples=20 p50_ms=%.3f p95_ms=%.3f", name, median, p95);
    };
    report("detection", detection);
    report("feature", extraction);
    report("fixed_image_pipeline", total);
    ESP_LOGI(TAG, "free_internal=%u free_psram=%u min_internal=%u",
             unsigned(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)),
             unsigned(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)),
             unsigned(heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL)));
    heap_caps_free(img.data);
    ESP_LOGI(TAG, "SMOKE_PASS: image decode, detection, finite normalized 512D embedding, 20 timed "
                  "iterations; accuracy and camera not tested");
}
#endif

#endif

extern "C" void app_main(void) {
#if CONFIG_FACE_SMOKE_B4
    start_face_b4_harness();
#elif CONFIG_FACE_SMOKE_B3
    start_face_b3_harness();
#elif CONFIG_FACE_SMOKE_CAMERA_B2
    run_camera_b2();
#else
    run_static_smoke_b1();
#endif
}
