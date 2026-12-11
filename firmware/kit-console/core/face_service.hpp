#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace kit {
constexpr std::size_t kEmbeddingDim = 512;
constexpr const char *kDefaultModelVersion = "MFN_S8_V1";
constexpr std::size_t kMaxUserIdLength = 64;
constexpr std::size_t kDefaultMaxTemplates = 32;
using Embedding = std::array<float, kEmbeddingDim>;

struct FaceTemplate {
    uint32_t template_id;
    std::string user_id;
    Embedding vec;
};

enum class MultiFacePolicy { kReject, kPickLargest };

struct FaceConfig {
    float match_threshold = 0.55f;
    float match_margin = 0.08f;
    float min_detect_score = 0.70f;
    int min_box_width = 40;
    int min_box_height = 40;
    std::size_t max_templates = kDefaultMaxTemplates;
    std::size_t max_templates_per_user = 5;
    MultiFacePolicy match_multi_policy = MultiFacePolicy::kReject;
    std::string model_version = kDefaultModelVersion;
};

bool validate_config(const FaceConfig &config);
bool normalize_embedding(const Embedding &raw, Embedding &out);

struct FaceBox {
    float score;
    int x0, y0, x1, y1;
    int width() const;
    int height() const;
    int64_t area() const { return static_cast<int64_t>(width()) * height(); }
};

enum class SelectStatus { kOk, kNoFace, kMultipleFaces };

struct FaceSelection {
    SelectStatus status = SelectStatus::kNoFace;
    std::size_t selected_index = 0;
    std::size_t raw_count = 0;
    std::size_t valid_count = 0;
};

enum class EnrollGuidance {
    kNoFace,
    kMultipleFaces,
    kMoveCloser,
    kMoveFarther,
    kCenterFace,
    kHoldStill
};

struct EnrollFrameAssessment {
    EnrollGuidance guidance = EnrollGuidance::kNoFace;
    std::size_t selected_index = 0;
};

class EnrollHoldTracker {
  public:
    void start(uint64_t now_ms);
    uint64_t started_ms() const { return started_ms_; }
    bool observe(EnrollGuidance guidance, const Embedding *raw, uint64_t now_ms, Embedding &result);

  private:
    std::array<Embedding, 2> samples_{};
    uint64_t started_ms_ = 0, last_ms_ = 0;
    std::size_t count_ = 0;
    bool active_ = false;
};

enum class EnrollStatus {
    kOk,
    kInvalidConfig,
    kInvalidUserId,
    kInvalidEmbedding,
    kDatabaseFull,
    kUserLimit,
    kIdExhausted
};

struct EnrollResult {
    EnrollStatus status;
    uint32_t template_id = 0;
};

enum class RestoreStatus {
    kOk,
    kInvalidConfig,
    kModelMismatch,
    kInvalidNextId,
    kDatabaseFull,
    kInvalidTemplateId,
    kDuplicateTemplateId,
    kInvalidUserId,
    kUserLimit,
    kInvalidEmbedding
};

enum class MatchStatus {
    kMatched,
    kUnknown,
    kAmbiguous,
    kEmptyDatabase,
    kInvalidEmbedding,
    kInvalidConfig
};

struct MatchResult {
    MatchStatus status;
    // Danh tính đã xác thực, chỉ có giá trị khi status là kMatched.
    std::string user_id{};
    uint32_t template_id = 0;
    float best_score = -1.0f;
    bool has_second_user = false;
    float second_score = -1.0f;
    float margin = 0.0f;
    // Ứng viên gần nhất, chỉ dùng để ghi log và chẩn đoán.
    std::string nearest_user_id{};
    uint32_t nearest_template_id = 0;
};

// Chỉ phát "Người lạ"/"Không rõ danh tính" khi đủ `frames` khung liên tiếp đều không khớp;
// khung mất mặt hoặc chưa đạt chất lượng phải gọi reset() để đếm lại từ đầu.
class UnmatchedConfirm {
  public:
    static constexpr unsigned kFrames = 3;
    // Mỗi khung watch mở một Frame; khung kết thúc mà chưa gọi observe() thì cắt chuỗi liên tiếp,
    // nên mọi nhánh thoát sớm (thêm sau này cũng vậy) không cần nhớ tự reset().
    class Frame {
      public:
        explicit Frame(UnmatchedConfirm &owner) : owner_(owner) {}
        Frame(const Frame &) = delete;
        Frame &operator=(const Frame &) = delete;
        ~Frame() {
            if (!observed_)
                owner_.reset();
        }
        bool observe(MatchStatus status) {
            observed_ = true;
            return owner_.observe(status);
        }

      private:
        UnmatchedConfirm &owner_;
        bool observed_ = false;
    };
    Frame frame() { return Frame(*this); }
    void reset() { streak_ = 0; }
    // Trả true nếu được phép phát sự kiện cho kết quả này.
    bool observe(MatchStatus status) {
        if (status == MatchStatus::kMatched || ++streak_ >= kFrames) {
            streak_ = 0;
            return true;
        }
        return false;
    }

  private:
    unsigned streak_ = 0;
};

class FaceService {
  public:
    explicit FaceService(FaceConfig config = {});
    bool config_valid() const { return config_valid_; }

    EnrollFrameAssessment evaluate_enroll_frame(const std::vector<FaceBox> &boxes,
                                                int frame_width = 320,
                                                int frame_height = 240) const;
    FaceSelection select_for_enroll(const std::vector<FaceBox> &boxes) const;
    FaceSelection select_for_match(const std::vector<FaceBox> &boxes) const;
    EnrollResult enroll(std::string_view user_id, const Embedding &raw);
    bool remove_template(uint32_t template_id);
    std::size_t remove_user(std::string_view user_id);
    MatchResult match(const Embedding &raw) const;

    uint32_t next_template_id() const { return next_template_id_; }
    const std::string &model_version() const { return config_.model_version; }
    const std::vector<FaceTemplate> &templates() const { return templates_; }
    std::size_t size() const { return templates_.size(); }

    RestoreStatus restore(std::string_view model_version, uint32_t next_id,
                          const std::vector<FaceTemplate> &records);

  private:
    FaceSelection select(const std::vector<FaceBox> &boxes, MultiFacePolicy policy) const;

    FaceConfig config_;
    bool config_valid_;
    uint32_t next_template_id_ = 1;
    std::vector<FaceTemplate> templates_;
};
} // namespace kit
