#include "face_service.hpp"

#include <cassert>
#include <cmath>
#include <iostream>
#include <limits>

namespace {
using namespace kit;

constexpr float nan = std::numeric_limits<float>::quiet_NaN();
constexpr float inf = std::numeric_limits<float>::infinity();

Embedding embedding(float x, float y = 0.0f) {
    Embedding vec{};
    vec[0] = x;
    vec[1] = y;
    return vec;
}

bool near(float actual, float expected) { return std::abs(actual - expected) < 1e-6f; }

void config_and_normalization() {
    const FaceConfig defaults;
    assert(validate_config(defaults));
    assert(defaults.max_templates == 32);
    assert(defaults.model_version == kDefaultModelVersion);

    const auto invalid_config = [](auto change) {
        FaceConfig config;
        change(config);
        assert(!validate_config(config));
        FaceService service(config);
        assert(!service.config_valid());
        assert(service.enroll("A", embedding(1)).status == EnrollStatus::kInvalidConfig);
        const auto match = service.match(embedding(1));
        assert(match.status == MatchStatus::kInvalidConfig);
        assert(match.user_id.empty() && match.template_id == 0);
        assert(match.nearest_user_id.empty() && match.nearest_template_id == 0);
        assert(service.restore(config.model_version, 1, {}) == RestoreStatus::kInvalidConfig);
        const auto selection = service.select_for_match({{1.0f, 0, 0, 40, 40}});
        assert(selection.status == SelectStatus::kNoFace);
        assert(selection.raw_count == 1 && selection.valid_count == 0);
        assert(service.size() == 0 && service.next_template_id() == 1);
    };
    for (float invalid : {nan, inf, -1.01f, 1.01f}) {
        invalid_config([invalid](FaceConfig &c) { c.match_threshold = invalid; });
    }
    for (float invalid : {nan, inf, -0.01f}) {
        invalid_config([invalid](FaceConfig &c) { c.match_margin = invalid; });
    }
    for (float invalid : {nan, inf, -0.01f, 1.01f}) {
        invalid_config([invalid](FaceConfig &c) { c.min_detect_score = invalid; });
    }
    invalid_config([](FaceConfig &c) { c.min_box_width = 0; });
    invalid_config([](FaceConfig &c) { c.min_box_height = -1; });
    invalid_config([](FaceConfig &c) { c.max_templates = 0; });
    invalid_config([](FaceConfig &c) { c.max_templates_per_user = 0; });
    invalid_config([](FaceConfig &c) { c.match_multi_policy = static_cast<MultiFacePolicy>(2); });
    for (const std::string invalid : {"", "\n", "\x7f", "\xff"}) {
        invalid_config([&invalid](FaceConfig &c) { c.model_version = invalid; });
    }
    invalid_config([](FaceConfig &c) { c.model_version.assign(65, 'a'); });
    FaceConfig boundary;
    boundary.match_threshold = -1.0f;
    boundary.min_detect_score = 0.0f;
    boundary.match_margin = 0.0f;
    boundary.model_version.assign(64, ' ');
    assert(validate_config(boundary));
    boundary.match_threshold = 1.0f;
    boundary.min_detect_score = 1.0f;
    assert(validate_config(boundary));

    Embedding normalized{};
    assert(normalize_embedding(embedding(3, 4), normalized));
    assert(near(normalized[0], 0.6f) && near(normalized[1], 0.8f));
    assert(near(std::hypot(normalized[0], normalized[1]), 1.0f));
    const float huge = std::numeric_limits<float>::max();
    assert(normalize_embedding(embedding(huge, -huge), normalized));
    assert(near(std::hypot(normalized[0], normalized[1]), 1.0f));
    FaceService service;
    const auto previous = normalized;
    for (float invalid : {nan, inf, -inf, 0.0f, 0.0001f}) {
        Embedding raw{};
        raw.back() = invalid;
        assert(!normalize_embedding(raw, normalized));
        assert(normalized == previous);
        assert(service.enroll("A", raw).status == EnrollStatus::kInvalidEmbedding);
    }

    for (std::string_view invalid : {"", "A B", "A\n", "A\r", "\t", "\x7f", "\xff"}) {
        assert(service.enroll(invalid, normalized).status == EnrollStatus::kInvalidUserId);
    }
    assert(service.enroll(std::string_view("A\0B", 3), normalized).status ==
           EnrollStatus::kInvalidUserId);
    assert(service.enroll(std::string(65, 'a'), normalized).status == EnrollStatus::kInvalidUserId);
    assert(service.size() == 0 && service.next_template_id() == 1);
    assert(service.enroll(std::string(64, '~'), normalized).status == EnrollStatus::kOk);
}

void lifecycle_and_capacity() {
    FaceConfig config;
    config.max_templates = 4;
    config.max_templates_per_user = 2;
    FaceService service(config);
    const auto raw = embedding(1);
    assert(service.enroll("A", raw).template_id == 1);
    assert(service.enroll("B", raw).template_id == 2);
    assert(service.enroll("C", raw).template_id == 3);
    assert(!service.remove_template(0));
    assert(!service.remove_template(99));
    assert(service.remove_template(2));
    assert(!service.remove_template(2));
    assert(service.enroll("D", raw).template_id == 4);

    const auto &records = service.templates();
    assert(records.size() == 3);
    assert(records[0].user_id == "A" && records[0].template_id == 1);
    assert(records[1].user_id == "C" && records[1].template_id == 3);
    assert(records[2].user_id == "D" && records[2].template_id == 4);
    assert(service.enroll("A", raw).template_id == 5);
    assert(service.enroll("B", raw).status == EnrollStatus::kDatabaseFull);
    assert(records.size() == 4 && records[3].template_id == 5 && service.next_template_id() == 6);
    assert(service.remove_template(4));
    assert(service.enroll("A", raw).status == EnrollStatus::kUserLimit);
    assert(records.size() == 3 && records[2].template_id == 5 && service.next_template_id() == 6);
    assert(service.remove_user(records[0].user_id) == 2);
    assert(service.remove_user("A") == 0);
    assert(records.size() == 1 && records[0].user_id == "C" && records[0].template_id == 3);
    assert(service.next_template_id() == 6);

    config.max_templates = std::numeric_limits<std::size_t>::max();
    FaceService high_limit(config);
    assert(high_limit.enroll("A", raw).status == EnrollStatus::kOk);
}

void matching() {
    FaceService service;
    const auto query = embedding(1);
    auto result = service.match(embedding(nan));
    assert(result.status == MatchStatus::kEmptyDatabase);
    assert(result.template_id == 0 && result.user_id.empty() && result.best_score == -1.0f);
    assert(result.nearest_user_id.empty() && result.nearest_template_id == 0);
    assert(!result.has_second_user && result.second_score == -1.0f && result.margin == 0.0f);

    assert(service.enroll("A", embedding(1, 0.01f)).template_id == 1);
    assert(service.enroll("A", query).template_id == 2);
    assert(service.enroll("A", query).template_id == 3);
    result = service.match(embedding(nan));
    assert(result.status == MatchStatus::kInvalidEmbedding);
    assert(result.user_id.empty() && result.template_id == 0);
    assert(result.nearest_user_id.empty() && result.nearest_template_id == 0);
    result = service.match(query);
    assert(result.status == MatchStatus::kMatched && result.user_id == "A" &&
           result.template_id == 2);
    assert(result.nearest_user_id == result.user_id &&
           result.nearest_template_id == result.template_id);
    assert(result.best_score == 1.0f && !result.has_second_user);
    assert(result.second_score == -1.0f && result.margin == 0.0f);

    assert(service.enroll("B", embedding(3, 4)).template_id == 4);
    result = service.match(query);
    assert(result.status == MatchStatus::kMatched && result.has_second_user);
    assert(near(result.second_score, 0.6f) && near(result.margin, 0.4f));
    result = service.match(embedding(-1));
    assert(result.status == MatchStatus::kUnknown);
    assert(result.user_id.empty() && result.template_id == 0);
    assert(result.nearest_user_id == "B" && result.nearest_template_id == 4);
    assert(result.has_second_user && near(result.second_score, -0.99995f));

    assert(service.enroll("C", embedding(1, 0.2f)).template_id == 5);
    result = service.match(query);
    assert(result.status == MatchStatus::kAmbiguous);
    assert(result.user_id.empty() && result.template_id == 0);
    assert(result.nearest_user_id == "A" && result.nearest_template_id == 2);
    assert(result.has_second_user && result.second_score > 0.55f && result.margin < 0.08f);
    assert(near(result.margin, result.best_score - result.second_score));

    const auto orthogonal = [] {
        Embedding vec{};
        vec.back() = 1.0f;
        return vec;
    }();
    assert(service.match(orthogonal).status == MatchStatus::kUnknown);

    FaceConfig boundary;
    boundary.match_threshold = 1.0f;
    boundary.match_margin = 2.0f;
    FaceService inclusive(boundary);
    assert(inclusive.enroll("A", query).status == EnrollStatus::kOk);
    assert(inclusive.enroll("B", embedding(-1)).status == EnrollStatus::kOk);
    result = inclusive.match(query);
    assert(result.status == MatchStatus::kMatched && result.has_second_user);
    assert(result.second_score == -1.0f && result.margin == 2.0f);
}

void assert_selection(const FaceSelection &result, SelectStatus status, std::size_t raw,
                      std::size_t valid, std::size_t index = 0) {
    assert(result.status == status);
    assert(result.raw_count == raw && result.valid_count == valid &&
           result.selected_index == index);
}

void face_selection() {
    FaceService reject;
    const FaceBox valid{0.70f, 0, 0, 40, 40};
    const FaceBox small{1.0f, 0, 0, 39, 40};
    const std::vector<FaceBox> invalid = {{0.69f, 0, 0, 40, 40},
                                          {nan, 0, 0, 40, 40},
                                          {inf, 0, 0, 40, 40},
                                          {1.0f, 1, 0, 0, 40},
                                          {1.0f, 0, 0, 40, 0},
                                          {1.0f, 0, 0, 40, 39},
                                          small};
    assert_selection(reject.select_for_enroll({}), SelectStatus::kNoFace, 0, 0);
    assert_selection(reject.select_for_match(invalid), SelectStatus::kNoFace, invalid.size(), 0);
    assert_selection(reject.select_for_enroll(invalid), SelectStatus::kNoFace, invalid.size(), 0);
    assert_selection(reject.select_for_enroll({small, valid}), SelectStatus::kOk, 2, 1, 1);
    assert_selection(reject.select_for_match({small, valid}), SelectStatus::kOk, 2, 1, 1);
    assert_selection(reject.select_for_match({small, valid, valid}), SelectStatus::kMultipleFaces,
                     3, 2);
    assert_selection(reject.select_for_enroll({valid, valid}), SelectStatus::kMultipleFaces, 2, 2);

    FaceConfig config;
    config.match_multi_policy = MultiFacePolicy::kPickLargest;
    FaceService pick(config);
    const FaceBox larger{0.80f, 0, 0, 70, 60};
    const FaceBox higher{0.90f, 0, 0, 60, 70};
    const FaceBox smaller_higher_score{1.0f, 0, 0, 50, 50};
    assert_selection(pick.select_for_match({valid, larger, smaller_higher_score, small}),
                     SelectStatus::kOk, 4, 3, 1);
    assert_selection(pick.select_for_match({larger, higher, higher, small}), SelectStatus::kOk, 4,
                     3, 1);
    assert_selection(pick.select_for_enroll({larger, higher}), SelectStatus::kMultipleFaces, 2, 2);

    constexpr int low = std::numeric_limits<int>::min();
    constexpr int high = std::numeric_limits<int>::max();
    const FaceBox extreme{0.75f, low, low, high, high};
    assert(extreme.width() == high && extreme.height() == high);
    assert(extreme.area() == static_cast<int64_t>(high) * high);
    const FaceBox reversed{1.0f, high, high, low, low};
    assert(reversed.area() == 0);
    assert_selection(pick.select_for_match({larger, extreme, reversed}), SelectStatus::kOk, 3, 2,
                     1);
}

void snapshot_restore() {
    FaceConfig config;
    config.max_templates = 3;
    config.max_templates_per_user = 2;
    config.model_version = "test model";
    const auto query = embedding(1);

    FaceService source(config);
    assert(source.enroll("A", query).template_id == 1);
    assert(source.enroll("A", embedding(3, 4)).template_id == 2);
    assert(source.enroll("B", embedding(0, 1)).template_id == 3);
    assert(source.remove_template(2));

    FaceService target(config);
    assert(target.enroll("old", query).template_id == 1);
    const auto records = source.templates();
    assert(target.restore(source.model_version(), source.next_template_id(), records) ==
           RestoreStatus::kOk);
    assert(target.next_template_id() == 4 && target.size() == 2);
    const auto expected = source.match(query);
    const auto assert_preserved = [&] {
        assert(target.next_template_id() == 4 && target.templates().size() == records.size());
        for (std::size_t i = 0; i < records.size(); ++i) {
            const auto &actual = target.templates()[i];
            assert(actual.template_id == records[i].template_id);
            assert(actual.user_id == records[i].user_id && actual.vec == records[i].vec);
        }
        const auto result = target.match(query);
        assert(result.status == expected.status && result.user_id == expected.user_id);
        assert(result.template_id == expected.template_id &&
               result.best_score == expected.best_score);
        assert(result.nearest_user_id == expected.nearest_user_id);
        assert(result.nearest_template_id == expected.nearest_template_id);
        assert(result.has_second_user == expected.has_second_user &&
               result.second_score == expected.second_score);
        assert(result.margin == expected.margin);
    };
    assert_preserved();
    const auto reject = [&](std::string_view model, uint32_t next_id,
                            const std::vector<FaceTemplate> &snapshot, RestoreStatus status) {
        assert(target.restore(model, next_id, snapshot) == status);
        assert_preserved();
    };
    reject(kDefaultModelVersion, 4, records, RestoreStatus::kModelMismatch);
    reject(config.model_version, 0, {}, RestoreStatus::kInvalidNextId);
    reject(config.model_version, 3, records, RestoreStatus::kInvalidTemplateId);

    auto invalid = records;
    invalid[1].template_id = 0;
    reject(config.model_version, 4, invalid, RestoreStatus::kInvalidTemplateId);
    invalid[1].template_id = invalid[0].template_id;
    reject(config.model_version, 4, invalid, RestoreStatus::kDuplicateTemplateId);
    invalid = records;
    invalid[1].user_id = "bad id";
    reject(config.model_version, 4, invalid, RestoreStatus::kInvalidUserId);
    invalid = records;
    invalid[1].vec.back() = nan;
    reject(config.model_version, 4, invalid, RestoreStatus::kInvalidEmbedding);
    invalid = records;
    invalid[1].user_id = "A";
    invalid.push_back({4, "A", query});
    reject(config.model_version, 5, invalid, RestoreStatus::kUserLimit);
    invalid.push_back({5, "B", query});
    reject(config.model_version, 6, invalid, RestoreStatus::kDatabaseFull);

    auto unnormalized = records;
    unnormalized[1].vec = embedding(0, 10);
    assert(target.restore(config.model_version, 4, unnormalized) == RestoreStatus::kOk);
    assert_preserved();
    assert(target.restore(target.model_version(), 4, target.templates()) == RestoreStatus::kOk);
    assert_preserved();
    assert(target.enroll("B", query).template_id == 4);

    constexpr uint32_t max_id = std::numeric_limits<uint32_t>::max();
    assert(target.restore(config.model_version, max_id - 1, {}) == RestoreStatus::kOk);
    assert(target.enroll("A", query).template_id == max_id - 1);
    assert(target.next_template_id() == max_id);
    const auto exhausted = target.enroll("B", query);
    assert(exhausted.status == EnrollStatus::kIdExhausted && exhausted.template_id == 0);
    assert(target.size() == 1 && target.next_template_id() == max_id);
    assert(source.restore(target.model_version(), max_id, target.templates()) ==
           RestoreStatus::kOk);
    assert(source.next_template_id() == max_id);
}
void enroll_guidance_and_hold() {
    FaceService service;
    using G = EnrollGuidance;
    const FaceBox centered{0.80f, 110, 70, 210, 170};
    assert(service.evaluate_enroll_frame({}).guidance == G::kNoFace);
    assert(service.evaluate_enroll_frame({{0.69f, 110, 70, 210, 170}}).guidance == G::kNoFace);
    assert(service.evaluate_enroll_frame({{0.46f, 10, 10, 35, 35}, centered}).guidance ==
           G::kMultipleFaces);
    assert(service.evaluate_enroll_frame({{0.80f, 130, 70, 199, 170}}).guidance == G::kMoveCloser);
    assert(service.evaluate_enroll_frame({{0.80f, 70, 20, 251, 210}}).guidance == G::kMoveFarther);
    assert(service.evaluate_enroll_frame({{0.80f, 7, 70, 87, 170}}).guidance == G::kMoveFarther);
    assert(service.evaluate_enroll_frame({{0.80f, 8, 70, 88, 170}}).guidance == G::kCenterFace);
    const auto valid = service.evaluate_enroll_frame({{0.44f, 10, 10, 35, 35}, centered});
    assert(valid.guidance == G::kHoldStill && valid.selected_index == 1);

    EnrollHoldTracker hold;
    Embedding output{};
    const auto a = embedding(5), b = embedding(6, 2), c = embedding(1, 1);
    assert(!hold.observe(G::kHoldStill, &a, 0, output));
    hold.start(100);
    assert(!hold.observe(G::kHoldStill, &a, 1099, output));
    assert(!hold.observe(G::kHoldStill, &a, 1400, output));
    assert(!hold.observe(G::kHoldStill, &c, 2199, output));
    assert(!hold.observe(G::kHoldStill, &b, 2200, output));
    assert(!hold.observe(G::kHoldStill, &c, 3099, output));
    assert(hold.observe(G::kHoldStill, &c, 3100, output));
    assert(near(std::hypot(output[0], output[1]), 1.0f));
    Embedding expected{}, nb{}, nc{};
    assert(normalize_embedding(b, nb) && normalize_embedding(c, nc));
    assert(normalize_embedding(embedding(1 + nb[0] + nc[0], nb[1] + nc[1]), expected));
    assert(near(expected[0], output[0]) && near(expected[1], output[1]));

    // Hai cặp kề đủ 0.65 nhưng e1 và e3 trực giao.
    const auto perpendicular = embedding(0, 1);
    hold.start(5000);
    assert(!hold.observe(G::kHoldStill, &a, 6000, output));
    assert(!hold.observe(G::kHoldStill, &c, 7000, output));
    assert(!hold.observe(G::kHoldStill, &perpendicular, 8000, output));
    assert(!hold.observe(G::kHoldStill, &a, 9000, output));
    assert(!hold.observe(G::kHoldStill, &b, 9900, output));
    assert(!hold.observe(G::kMultipleFaces, nullptr, 10000, output));
    assert(!hold.observe(G::kHoldStill, &a, 11000, output));
    assert(!hold.observe(G::kHoldStill, &b, 12000, output));
    assert(!hold.observe(G::kHoldStill, &c, 12999, output));
    assert(hold.observe(G::kHoldStill, &c, 13000, output));
}

void unmatched_confirm() {
    UnmatchedConfirm confirm;
    assert(confirm.observe(MatchStatus::kMatched));
    assert(!confirm.observe(MatchStatus::kUnknown));
    assert(!confirm.observe(MatchStatus::kAmbiguous));
    assert(confirm.observe(MatchStatus::kUnknown));
    // Đã phát thì đếm lại; khung kém chất lượng chen giữa cũng cắt chuỗi.
    assert(!confirm.observe(MatchStatus::kUnknown));
    assert(!confirm.observe(MatchStatus::kUnknown));
    confirm.reset();
    assert(!confirm.observe(MatchStatus::kUnknown));
    // Khớp phát ngay và xóa chuỗi không khớp trước đó.
    assert(confirm.observe(MatchStatus::kMatched));
    assert(!confirm.observe(MatchStatus::kUnknown));

    // Khung watch không tới được observe() (extract lỗi, store chưa sẵn sàng, ...) cắt chuỗi.
    UnmatchedConfirm frames;
    {
        auto frame = frames.frame();
        assert(!frame.observe(MatchStatus::kUnknown));
    }
    {
        auto frame = frames.frame();
        assert(!frame.observe(MatchStatus::kUnknown));
    }
    {
        auto frame = frames.frame();
    }
    for (int i = 0; i < 2; ++i) {
        auto frame = frames.frame();
        assert(!frame.observe(MatchStatus::kUnknown));
    }
    auto third = frames.frame();
    assert(third.observe(MatchStatus::kUnknown));
}

} // namespace

int main() {
    unmatched_confirm();
    enroll_guidance_and_hold();
    config_and_normalization();
    lifecycle_and_capacity();
    matching();
    face_selection();
    snapshot_restore();
    std::cout << "FaceService: tất cả kiểm thử host đạt, gồm hướng dẫn và giữ yên B5.1\n";
}
