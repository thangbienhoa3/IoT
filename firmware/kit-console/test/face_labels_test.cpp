#include "face_labels.hpp"
#include "state.hpp"

#include <cassert>
#include <cstdio>

namespace {
using namespace kit;

void test_template_lifecycle() {
    FaceLabels labels;
    FaceLabels::Blob blob{};
    StoreStatus state{};
    state.store_epoch = 3;
    state.generation = 5;
    std::vector<FaceTemplate> templates{{1, "u01", {}}, {2, "u01", {}}, {3, "u02", {}}};

    assert(labels.set("u01", "Nguyễn Văn An"));
    assert(labels.set("u02", "Đỗ Ánh"));
    assert(labels.set("u01", "Nguyễn Thị Hạnh"));
    assert(labels.find("u01") == "Nguyễn Thị Hạnh");

    // Xóa mẫu đang làm tham chiếu, mẫu còn lại vẫn giữ tên qua reboot.
    templates.erase(templates.begin());
    ++state.generation;
    labels.retain(templates);
    const auto size = labels.encode(blob, state, templates);
    FaceLabels reloaded;
    assert(reloaded.decode(blob, size, state, templates));
    assert(reloaded.find("u01") == "Nguyễn Thị Hạnh");
    assert(reloaded.find("u02") == "Đỗ Ánh");

    // Xóa mẫu cuối và xóa toàn bộ người dùng dùng chung phép đối chiếu với kho.
    templates.erase(templates.begin());
    reloaded.retain(templates);
    assert(reloaded.find("u01").empty());
    assert(reloaded.find("u02") == "Đỗ Ánh");
    templates.push_back({4, "u02", {}});
    templates.push_back({5, "u03", {}});
    assert(reloaded.set("u03", "Lê Ngọc"));
    templates.erase(templates.begin(), templates.begin() + 2);
    reloaded.retain(templates);
    assert(reloaded.find("u02").empty());
    assert(reloaded.find("u03") == "Lê Ngọc");

    const auto before_wipe = reloaded.encode(blob, state, templates);
    assert(before_wipe > 0);
    reloaded.clear();
    assert(reloaded.find("u03").empty());
    assert(reloaded.encode(blob, state, templates) == 0);
}

void test_capacity() {
    FaceLabels labels;
    FaceLabels::Blob blob{};
    StoreStatus state{};
    std::vector<FaceTemplate> templates;
    const std::string name(FaceLabels::kMaxNameBytes, 'A');
    for (unsigned i = 1; i <= kDefaultMaxTemplates; ++i) {
        const auto user = std::to_string(i) + std::string(62, 'u');
        assert(labels.set(user, name));
        templates.push_back({i, user, {}});
    }
    assert(!labels.set("overflow", name));
    const auto size = labels.encode(blob, state, templates);
    assert(size == FaceLabels::kMaxBlobBytes);
    labels.clear();
    assert(labels.decode(blob, size, state, templates));
    for (const auto &record : templates)
        assert(labels.find(record.user_id) == name);
    const auto &first = templates.front().user_id;
    assert(labels.set(first, "Tên khác"));
    assert(labels.find(first) == "Tên khác");
    assert(!labels.set(first, ""));
    assert(labels.find(first).empty());
    assert(labels.set("new", name));
}

void test_bad_blobs() {
    FaceLabels labels;
    FaceLabels::Blob blob{};
    StoreStatus state{};
    state.store_epoch = 3;
    state.generation = 5;
    const std::vector<FaceTemplate> templates{{1, "u01", {}}, {2, "u02", {}}, {3, "u01", {}}};
    assert(labels.set("u01", "Đỗ Ánh"));
    assert(labels.set("u02", "Tên thứ hai"));
    const auto good_size = labels.encode(blob, state, templates);
    const auto good = blob;

    auto rejected = [&](std::size_t size, const StoreStatus &stamp) {
        assert(!labels.decode(blob, size, stamp, templates));
        assert(labels.find("u01").empty());
        assert(labels.find("u02").empty());
        char notice[128]{};
        format_face_match(notice, sizeof(notice), "u01", labels.find("u01"));
        assert(std::string_view(notice) == "Đã nhận diện\nID: u01");
    };
    for (std::size_t size = 0; size < good_size; ++size)
        rejected(size, state);
    rejected(good_size + 1, state);
    rejected(blob.size() + 1, state);
    rejected(good_size, StoreStatus{StoreHealth::kHealthy, 4, 5});
    rejected(good_size, StoreStatus{StoreHealth::kHealthy, 3, 6});

    blob[0] = 2;
    rejected(good_size, state);
    blob = good;
    blob[1] = 33;
    rejected(good_size, state);
    blob = good;
    blob[18] = 9; // Mẫu không còn trong kho.
    rejected(good_size, state);
    blob = good;
    blob[18] = 2; // Hai bản ghi trỏ tới cùng một người.
    rejected(good_size, state);
    blob = good;
    blob[22] = 0;
    rejected(good_size, state);
    blob = good;
    blob[23] = 0xff;
    rejected(good_size, state);
    blob = good;
    assert(labels.decode(blob, good_size, state, templates));
    assert(labels.find("u01") == "Đỗ Ánh");
}

void test_notices() {
    char text[128]{};
    format_face_match(text, sizeof(text), "u01", "Nguyễn Thị Ánh");
    assert(std::string_view(text) == "Đã nhận diện\nTên: Nguyễn Thị Ánh");
    for (const std::string_view invalid : {"", "\xff", "\nTên", " \xc2\xa0 "}) {
        format_face_match(text, sizeof(text), "u01", invalid);
        assert(std::string_view(text) == "Đã nhận diện\nID: u01");
    }

    std::string name = "A";
    for (unsigned i = 0; i < 21; ++i)
        name += "ệ";
    assert(name.size() == 64);
    const std::string full = "Đã nhận diện\nTên: " + name;
    format_face_match(text, sizeof(text), "u01", name);
    assert(text == full);

    const auto prefix_size = full.size() - name.size();
    char cut[64]{};
    format_face_match(cut, prefix_size + 8, "u01", name);
    assert(std::string_view(cut) == "Đã nhận diện\nTên: Aệ...");
    for (std::size_t capacity = 1; capacity <= sizeof(text); ++capacity) {
        format_face_match(text, capacity, "u01", name);
        const std::string_view result(text);
        assert(result.size() < capacity);
        for (std::size_t i = 0; i < result.size();) {
            uint32_t cp;
            assert(next_utf8(result, i, cp));
        }
    }
    format_face_match(text, sizeof(text), "u01", name + "B");
    assert(std::string_view(text) == "Đã nhận diện\nID: u01");
    copy_face_text(text, 8, "Xuân 🌱");
    assert(std::string_view(text) == "Xuâ...");
}
} // namespace

int main() {
    test_template_lifecycle();
    test_capacity();
    test_bad_blobs();
    test_notices();
    std::puts("face_labels_test PASS");
}
