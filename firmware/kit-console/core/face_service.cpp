#include "face_service.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

namespace kit {
namespace {
bool printable_ascii(std::string_view value, std::size_t max_length, unsigned char min_byte) {
    return !value.empty() && value.size() <= max_length &&
           std::all_of(value.begin(), value.end(),
                       [min_byte](unsigned char byte) { return byte >= min_byte && byte <= 0x7e; });
}

bool valid_user_id(std::string_view user_id) {
    return printable_ascii(user_id, kMaxUserIdLength, 0x21);
}

int box_extent(int start, int end) {
    // Giữ kiểu int cho kích thước và chặn tràn với tọa độ cực trị.
    const int64_t extent = static_cast<int64_t>(end) - start;
    return static_cast<int>(std::clamp<int64_t>(extent, 0, std::numeric_limits<int>::max()));
}

std::size_t user_count(const std::vector<FaceTemplate> &records, std::string_view user_id) {
    return std::count_if(records.begin(), records.end(), [user_id](const FaceTemplate &record) {
        return record.user_id == user_id;
    });
}

float cosine(const Embedding &query, const Embedding &vec) {
    // float dùng FPU 32-bit của ESP32-S3; embedding đã chuẩn hóa nên sai số cộng dồn nhỏ.
    float dot = 0.0f;
    for (std::size_t i = 0; i < query.size(); ++i) {
        dot += query[i] * vec[i];
    }
    return std::clamp(dot, -1.0f, 1.0f);
}
} // namespace

bool validate_config(const FaceConfig &config) {
    return std::isfinite(config.match_threshold) && config.match_threshold >= -1.0f &&
           config.match_threshold <= 1.0f && std::isfinite(config.match_margin) &&
           config.match_margin >= 0.0f && std::isfinite(config.min_detect_score) &&
           config.min_detect_score >= 0.0f && config.min_detect_score <= 1.0f &&
           config.min_box_width > 0 && config.min_box_height > 0 && config.max_templates > 0 &&
           config.max_templates_per_user > 0 &&
           (config.match_multi_policy == MultiFacePolicy::kReject ||
            config.match_multi_policy == MultiFacePolicy::kPickLargest) &&
           printable_ascii(config.model_version, 64, 0x20);
}

bool normalize_embedding(const Embedding &raw, Embedding &out) {
    double norm2 = 0.0;
    for (double value : raw) {
        if (!std::isfinite(value))
            return false;
        norm2 += value * value;
    }
    if (!std::isfinite(norm2) || norm2 <= 1e-6)
        return false;

    const double norm = std::sqrt(norm2);
    for (std::size_t i = 0; i < raw.size(); ++i) {
        out[i] = static_cast<float>(raw[i] / norm);
    }
    return true;
}

int FaceBox::width() const { return box_extent(x0, x1); }

int FaceBox::height() const { return box_extent(y0, y1); }

FaceService::FaceService(FaceConfig config)
    : config_(std::move(config)), config_valid_(validate_config(config_)) {}

EnrollFrameAssessment FaceService::evaluate_enroll_frame(const std::vector<FaceBox> &boxes,
                                                         int frame_width, int frame_height) const {
    if (!config_valid_ || frame_width <= 0 || frame_height <= 0)
        return {};
    std::size_t low_count = 0, selected = boxes.size();
    for (std::size_t i = 0; i < boxes.size(); ++i) {
        const auto score = boxes[i].score;
        if (!std::isfinite(score))
            continue;
        if (score >= 0.45f && ++low_count == 2)
            return {EnrollGuidance::kMultipleFaces};
        if (score >= config_.min_detect_score &&
            (selected == boxes.size() || score > boxes[selected].score))
            selected = i;
    }
    if (selected == boxes.size())
        return {};
    const auto &box = boxes[selected];
    if (std::min(box.width(), box.height()) < 70)
        return {EnrollGuidance::kMoveCloser, selected};
    if (std::max(box.width(), box.height()) > 180 || box.x0 < 8 || box.y0 < 8 ||
        box.x1 > frame_width - 8 || box.y1 > frame_height - 8)
        return {EnrollGuidance::kMoveFarther, selected};
    const double x_offset = std::abs((static_cast<double>(box.x0) + box.x1 - frame_width) / 2);
    const double y_offset = std::abs((static_cast<double>(box.y0) + box.y1 - frame_height) / 2);
    if (x_offset > frame_width * 0.30 || y_offset > frame_height * 0.30)
        return {EnrollGuidance::kCenterFace, selected};
    return {EnrollGuidance::kHoldStill, selected};
}

void EnrollHoldTracker::start(uint64_t now_ms) {
    started_ms_ = last_ms_ = now_ms;
    samples_ = {};
    count_ = 0;
    active_ = true;
}

bool EnrollHoldTracker::observe(EnrollGuidance guidance, const Embedding *raw, uint64_t now_ms,
                                Embedding &result) {
    if (!active_)
        return false;
    Embedding sample;
    if (guidance != EnrollGuidance::kHoldStill || !raw || now_ms < last_ms_ ||
        !normalize_embedding(*raw, sample)) {
        start(now_ms);
        return false;
    }
    if (now_ms - last_ms_ < 800 || now_ms - started_ms_ < (count_ + 1) * 1000)
        return false;
    for (std::size_t i = 0; i < count_; ++i) {
        if (cosine(samples_[i], sample) < 0.65f) {
            start(now_ms);
            return false;
        }
    }
    last_ms_ = now_ms;
    if (count_ < samples_.size()) {
        samples_[count_++] = sample;
        return false;
    }
    for (std::size_t i = 0; i < sample.size(); ++i) {
        sample[i] += samples_[0][i] + samples_[1][i];
    }
    const bool ready = normalize_embedding(sample, result);
    start(now_ms);
    active_ = false;
    return ready;
}

FaceSelection FaceService::select_for_enroll(const std::vector<FaceBox> &boxes) const {
    return select(boxes, MultiFacePolicy::kReject);
}

FaceSelection FaceService::select_for_match(const std::vector<FaceBox> &boxes) const {
    return select(boxes, config_.match_multi_policy);
}

FaceSelection FaceService::select(const std::vector<FaceBox> &boxes, MultiFacePolicy policy) const {
    FaceSelection result;
    result.raw_count = boxes.size();
    if (!config_valid_)
        return result;

    int64_t largest_area = 0;
    for (std::size_t i = 0; i < boxes.size(); ++i) {
        const auto &box = boxes[i];
        if (!std::isfinite(box.score) || box.score < config_.min_detect_score ||
            box.width() < config_.min_box_width || box.height() < config_.min_box_height) {
            continue;
        }

        const int64_t area = box.area();
        if (area > largest_area ||
            (area == largest_area && box.score > boxes[result.selected_index].score)) {
            largest_area = area;
            result.selected_index = i;
        }
        ++result.valid_count;
    }

    if (result.valid_count > 1 && policy == MultiFacePolicy::kReject) {
        result.status = SelectStatus::kMultipleFaces;
        result.selected_index = 0;
    } else if (result.valid_count > 0) {
        result.status = SelectStatus::kOk;
    }
    return result;
}

EnrollResult FaceService::enroll(std::string_view user_id, const Embedding &raw) {
    if (!config_valid_)
        return {EnrollStatus::kInvalidConfig};
    if (!valid_user_id(user_id))
        return {EnrollStatus::kInvalidUserId};

    FaceTemplate record{next_template_id_, {}, {}};
    if (!normalize_embedding(raw, record.vec))
        return {EnrollStatus::kInvalidEmbedding};
    if (templates_.size() >= config_.max_templates)
        return {EnrollStatus::kDatabaseFull};
    if (user_count(templates_, user_id) >= config_.max_templates_per_user) {
        return {EnrollStatus::kUserLimit};
    }
    // Giữ một next_id hợp lệ và lớn hơn mọi ID trong snapshot.
    if (next_template_id_ == std::numeric_limits<uint32_t>::max()) {
        return {EnrollStatus::kIdExhausted};
    }

    record.user_id = user_id;
    if (templates_.size() == templates_.capacity()) {
        const auto size = templates_.size();
        const auto growth =
            std::min(config_.max_templates - size, std::max(size, kDefaultMaxTemplates));
        templates_.reserve(size + growth);
    }
    templates_.push_back(std::move(record));
    return {EnrollStatus::kOk, next_template_id_++};
}

bool FaceService::remove_template(uint32_t template_id) {
    if (template_id == 0)
        return false;
    const auto record =
        std::find_if(templates_.begin(), templates_.end(), [template_id](const FaceTemplate &item) {
            return item.template_id == template_id;
        });
    if (record == templates_.end())
        return false;
    templates_.erase(record);
    return true;
}

std::size_t FaceService::remove_user(std::string_view user_id) {
    if (!valid_user_id(user_id))
        return 0;
    // ID truyền vào có thể trỏ vào một record bị di chuyển khi xóa.
    const std::string key(user_id);
    const auto end =
        std::remove_if(templates_.begin(), templates_.end(),
                       [&key](const FaceTemplate &record) { return record.user_id == key; });
    const std::size_t removed = templates_.end() - end;
    templates_.erase(end, templates_.end());
    return removed;
}

MatchResult FaceService::match(const Embedding &raw) const {
    if (!config_valid_)
        return {MatchStatus::kInvalidConfig};
    if (templates_.empty())
        return {MatchStatus::kEmptyDatabase};

    Embedding query;
    if (!normalize_embedding(raw, query))
        return {MatchStatus::kInvalidEmbedding};

    const FaceTemplate *best = nullptr;
    MatchResult result{MatchStatus::kUnknown};
    for (const auto &record : templates_) {
        const float score = cosine(query, record.vec);
        if (!best || score > result.best_score) {
            best = &record;
            result.best_score = score;
        }
    }
    result.nearest_user_id = best->user_id;
    result.nearest_template_id = best->template_id;

    for (const auto &record : templates_) {
        if (record.user_id == best->user_id)
            continue;
        const float score = cosine(query, record.vec);
        if (!result.has_second_user || score > result.second_score) {
            result.has_second_user = true;
            result.second_score = score;
        }
    }
    if (result.has_second_user)
        result.margin = result.best_score - result.second_score;
    if (result.best_score >= config_.match_threshold) {
        result.status = result.has_second_user && result.margin < config_.match_margin
                            ? MatchStatus::kAmbiguous
                            : MatchStatus::kMatched;
    }
    if (result.status == MatchStatus::kMatched) {
        result.user_id = best->user_id;
        result.template_id = best->template_id;
    }
    return result;
}

RestoreStatus FaceService::restore(std::string_view model_version, uint32_t next_id,
                                   const std::vector<FaceTemplate> &records) {
    if (!config_valid_)
        return RestoreStatus::kInvalidConfig;
    if (model_version != config_.model_version)
        return RestoreStatus::kModelMismatch;
    if (next_id == 0)
        return RestoreStatus::kInvalidNextId;
    if (records.size() > config_.max_templates)
        return RestoreStatus::kDatabaseFull;

    std::vector<FaceTemplate> pending;
    pending.reserve(records.size());
    for (const auto &record : records) {
        if (record.template_id == 0 || record.template_id >= next_id) {
            return RestoreStatus::kInvalidTemplateId;
        }
        if (std::any_of(pending.begin(), pending.end(), [&record](const FaceTemplate &item) {
                return item.template_id == record.template_id;
            })) {
            return RestoreStatus::kDuplicateTemplateId;
        }
        if (!valid_user_id(record.user_id))
            return RestoreStatus::kInvalidUserId;
        if (user_count(pending, record.user_id) >= config_.max_templates_per_user) {
            return RestoreStatus::kUserLimit;
        }

        FaceTemplate normalized{record.template_id, {}, {}};
        if (!normalize_embedding(record.vec, normalized.vec))
            return RestoreStatus::kInvalidEmbedding;
        normalized.user_id = record.user_id;
        pending.push_back(std::move(normalized));
    }

    templates_.swap(pending);
    next_template_id_ = next_id;
    return RestoreStatus::kOk;
}
} // namespace kit
