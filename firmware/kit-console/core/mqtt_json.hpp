#pragma once

#include <array>
#include <string>
#include <string_view>

namespace kit::mqtt::detail {
inline bool digit(char c) { return c >= '0' && c <= '9'; }

template <class Output> void append_utf8(Output &out, unsigned cp) {
    if (cp < 0x80) {
        out += static_cast<char>(cp);
    } else {
        if (cp >= 0x10000) {
            out += static_cast<char>(0xf0 | (cp >> 18));
            out += static_cast<char>(0x80 | ((cp >> 12) & 63));
        } else if (cp >= 0x800) {
            out += static_cast<char>(0xe0 | (cp >> 12));
        }
        out += static_cast<char>((cp < 0x800 ? 0xc0 : 0x80) | ((cp >> 6) & 63));
        out += static_cast<char>(0x80 | (cp & 63));
    }
}

template <size_t Capacity> class FixedString {
  public:
    void operator+=(char c) {
        if (size_ < Capacity)
            bytes_[size_] = c;
        if (size_ <= Capacity)
            ++size_;
    }

    operator std::string_view() const { return size_ <= Capacity ? prefix() : std::string_view{}; }
    std::string_view prefix() const { return {bytes_.data(), size_ < Capacity ? size_ : Capacity}; }

  private:
    std::array<char, Capacity> bytes_{};
    size_t size_ = 0;
};

// Giữ khóa trùng, NUL và escape Unicode cho bước kiểm schema. Duyệt giá trị không đệ quy.
class Json {
  public:
    explicit Json(std::string_view input) : input_(input) {}

    template <class Output = std::string> bool string(Output *out = nullptr) {
        if (!take('"'))
            return false;
        while (pos_ < input_.size()) {
            unsigned char c = input_[pos_++];
            if (c == '"')
                return true;
            if (c < 32)
                return false;
            if (c != '\\') {
                if (out)
                    *out += static_cast<char>(c);
                continue;
            }
            if (pos_ == input_.size())
                return false;
            c = input_[pos_++];
            constexpr std::string_view escapes = "\"\\/bfnrt";
            auto index = escapes.find(c);
            if (index != escapes.npos) {
                if (out)
                    *out += "\"\\/\b\f\n\r\t"[index];
                continue;
            }
            unsigned cp;
            if (c != 'u' || !hex4(cp))
                return false;
            if (cp >= 0xd800 && cp <= 0xdbff && input_.substr(pos_, 2) == "\\u") {
                const size_t after_high = pos_;
                pos_ += 2;
                unsigned low;
                if (hex4(low) && low >= 0xdc00 && low <= 0xdfff)
                    cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
                else
                    pos_ = after_high;
            }
            if (out)
                append_utf8(*out, cp); // Kiểm UTF-8 sẽ loại surrogate đứng riêng.
        }
        return false;
    }

    template <class Key = std::string, class Field> bool object(Field field) {
        space();
        if (!take('{'))
            return false;
        space();
        if (!take('}')) {
            do {
                space();
                Key key;
                if (!string(&key))
                    return false;
                space();
                if (!take(':'))
                    return false;
                space();
                const size_t start = pos_;
                if (!value())
                    return false;
                field(key, input_.substr(start, pos_ - start));
                space();
            } while (take(','));
            if (!take('}'))
                return false;
        }
        space();
        return pos_ == input_.size();
    }

    template <class Value> bool array(Value visit) {
        space();
        if (!take('['))
            return false;
        space();
        if (!take(']')) {
            do {
                space();
                const auto start = pos_;
                if (!value())
                    return false;
                visit(input_.substr(start, pos_ - start));
                space();
            } while (take(','));
            if (!take(']'))
                return false;
        }
        space();
        return pos_ == input_.size();
    }

  private:
    std::string_view input_;
    size_t pos_ = 0;
    char peek() const { return pos_ < input_.size() ? input_[pos_] : '\0'; }
    bool take(char c) {
        if (peek() != c)
            return false;
        ++pos_;
        return true;
    }
    void space() {
        while (peek() == ' ' || peek() == '\r' || peek() == '\n' || peek() == '\t')
            ++pos_;
    }
    bool hex4(unsigned &cp) {
        cp = 0;
        if (input_.size() - pos_ < 4)
            return false;
        for (unsigned i = 0; i < 4; ++i) {
            const char c = input_[pos_++];
            if (digit(c))
                cp = cp * 16 + c - '0';
            else if (c >= 'a' && c <= 'f')
                cp = cp * 16 + c - 'a' + 10;
            else if (c >= 'A' && c <= 'F')
                cp = cp * 16 + c - 'A' + 10;
            else
                return false;
        }
        return true;
    }
    bool digits() {
        const auto start = pos_;
        while (digit(peek()))
            ++pos_;
        return start != pos_;
    }
    bool atom() {
        if (peek() == '"')
            return string();
        for (std::string_view literal : {"null", "true", "false"}) {
            if (input_.substr(pos_, literal.size()) == literal) {
                pos_ += literal.size();
                return true;
            }
        }
        take('-');
        if (!take('0') && !digits())
            return false;
        if (take('.') && !digits())
            return false;
        if (take('e') || take('E')) {
            if (!take('+'))
                take('-');
            return digits();
        }
        return true;
    }
    bool value() {
        std::array<char, 512> ends;
        size_t depth = 0;
        for (;;) {
            const char c = peek();
            if (c == '[' || c == '{') {
                ++pos_;
                const char end = c == '[' ? ']' : '}';
                space();
                if (!take(end)) {
                    if (depth == ends.size())
                        return false;
                    ends[depth++] = end;
                    if (end == '}' && !key())
                        return false;
                    continue;
                }
            } else if (!atom()) {
                return false;
            }
            while (depth != 0) {
                space();
                const char end = ends[depth - 1];
                if (take(end)) {
                    --depth;
                    continue;
                }
                if (!take(','))
                    return false;
                space();
                if (end == '}' && !key())
                    return false;
                break;
            }
            if (depth == 0)
                return true;
        }
    }
    bool key() {
        if (!string())
            return false;
        space();
        if (!take(':'))
            return false;
        space();
        return true;
    }
};

template <class Output = std::string> Output decode(std::string_view value) {
    Output result;
    Json(value).string(&result); // Cú pháp JSON đã được kiểm.
    return result;
}
} // namespace kit::mqtt::detail
