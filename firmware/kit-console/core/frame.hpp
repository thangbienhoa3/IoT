#pragma once
#include <cstddef>
#include <string>
namespace kit {
// ESP WebSocket callback can split a text frame into multiple data events.
// Reject interleaved, truncated and oversized input before JSON parsing.
class FrameAssembler {
  public:
    enum class Result { incomplete, complete, invalid };
    Result feed(const char *data, size_t length, size_t offset, size_t total) {
        if (offset == 0) {
            buffer_.clear();
            expected_ = total;
        }
        if (!data || total == 0 || total > 1024 || total != expected_ || offset != buffer_.size() ||
            length > total - offset) {
            buffer_.clear();
            expected_ = 0;
            return Result::invalid;
        }
        buffer_.append(data, length);
        return buffer_.size() == expected_ ? Result::complete : Result::incomplete;
    }
    const std::string &value() const { return buffer_; }

  private:
    std::string buffer_;
    size_t expected_ = 0;
};
} // namespace kit
