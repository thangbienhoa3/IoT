#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
#include "dl_image_jpeg.hpp"
#include "human_face_detect.hpp"
#include "human_face_recognition.hpp"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_psram.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

extern const uint8_t image_start[] asm("_binary_bill1_jpg_start");
extern const uint8_t image_end[] asm("_binary_bill1_jpg_end");
static const char *TAG = "face_smoke";
static void require(bool ok, const char *message) {
    if (!ok) {
        ESP_LOGE(TAG, "SMOKE_FAIL: %s", message);
        ESP_ERROR_CHECK(ESP_FAIL);
    }
}
extern "C" void app_main(void) {
    ESP_LOGI(TAG, "MFN_S8_V1 + MSR/MNP; fixed vendor image; no camera/LCD/audio/storage initialization");
    require(esp_psram_is_initialized(), "PSRAM unavailable");
    ESP_LOGI(TAG, "PSRAM bytes=%u", unsigned(esp_psram_get_size()));
    dl::image::jpeg_img_t jpeg = {.data = (void *)image_start, .data_len = size_t(image_end-image_start)};
    auto img = dl::image::sw_decode_jpeg(jpeg, dl::image::DL_IMAGE_PIX_TYPE_RGB888);
    require(img.data && img.width > 0 && img.height > 0, "JPEG decode failed");
    HumanFaceDetect detector;
    HumanFaceFeat feature(HumanFaceFeat::MFN_S8_V1);
    constexpr int warmup = 5, samples = 20;
    std::vector<int64_t> detection, extraction, total;
    detection.reserve(samples); extraction.reserve(samples); total.reserve(samples);
    for (int i=0; i<warmup+samples; ++i) {
        const auto t0=esp_timer_get_time();
        auto &faces=detector.run(img);
        const auto t1=esp_timer_get_time();
        require(!faces.empty(), "no face in vendor sample");
        auto face=std::max_element(faces.begin(), faces.end(), [](const auto &a, const auto &b) {return a.box_area()<b.box_area();});
        auto *embedding=feature.run(img, face->keypoint);
        const auto t2=esp_timer_get_time();
        require(embedding && embedding->get_size()==512 && embedding->get_dtype()==dl::DATA_TYPE_FLOAT, "unexpected embedding");
        const auto *values=embedding->get_element_ptr<float>();
        require(values != nullptr, "null embedding");
        float norm2=0;
        for (int k=0;k<embedding->get_size();++k) {
            require(std::isfinite(values[k]), "nonfinite embedding");
            norm2+=values[k]*values[k];
        }
        require(std::isfinite(norm2) && norm2>0.9f && norm2<1.1f, "embedding normalization failed");
        if(i>=warmup) {
            detection.push_back(t1-t0); extraction.push_back(t2-t1); total.push_back(t2-t0);
            ESP_LOGI(TAG, "sample=%d detect_us=%lld feature_us=%lld pipeline_us=%lld", i-warmup, (long long)(t1-t0), (long long)(t2-t1), (long long)(t2-t0));
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    auto report=[](const char *name,std::vector<int64_t> values) {
        std::sort(values.begin(),values.end());
        const double median=(values[9]+values[10])/2000.0;
        const double p95=values[18]/1000.0;
        ESP_LOGI(TAG, "%s samples=20 p50_ms=%.3f p95_ms=%.3f",name,median,p95);
    };
    report("detection",detection); report("feature",extraction); report("fixed_image_pipeline",total);
    ESP_LOGI(TAG, "free_internal=%u free_psram=%u min_internal=%u", unsigned(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)), unsigned(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)), unsigned(heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL)));
    heap_caps_free(img.data);
    ESP_LOGI(TAG, "SMOKE_PASS: image decode, detection, finite normalized 512D embedding, 20 timed iterations; accuracy and camera not tested");
}
