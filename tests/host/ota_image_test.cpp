#include "ota_image.hpp"

#include <cassert>
#include <iostream>
#include <limits>
#include <vector>

int main() {
    using namespace kit::ota;
    const Digest digest{};
    const Digest wrong_digest{1};
    std::vector<std::uint8_t> image(max_image_size);
    image[0] = 0xe9;
    image[12] = 9;

    ImageCheck exact(image.size());
    assert(exact.feed(nullptr, 0) == ImageError::ok);
    assert(exact.feed(image.data(), image_header_size - 1) == ImageError::ok);
    assert(exact.finish(digest, digest) == ImageError::size_invalid);
    assert(exact.feed(image.data() + image_header_size - 1, 1) == ImageError::ok);
    assert(exact.feed(image.data() + image_header_size, image.size() - image_header_size) ==
           ImageError::ok);
    assert(exact.finish(digest, digest) == ImageError::ok);
    assert(exact.finish(wrong_digest, digest) == ImageError::sha256_mismatch);
    assert(exact.feed(image.data(), 1) == ImageError::size_invalid);

    assert(ImageCheck(0).feed(nullptr, 0) == ImageError::size_invalid);
    assert(ImageCheck(max_image_size + 1).feed(nullptr, 0) == ImageError::size_invalid);
    ImageCheck overflow(image_header_size);
    assert(overflow.feed(image.data(), 1) == ImageError::ok);
    assert(overflow.feed(nullptr, std::numeric_limits<std::size_t>::max()) ==
           ImageError::size_invalid);

    ImageCheck wrong_chip(image_header_size);
    image[12] = 8;
    assert(wrong_chip.feed(image.data(), image_header_size) == ImageError::chip_invalid);

    std::cout << "OTA ImageCheck: đạt các ca header phân mảnh, hash, chip và biên kích thước\n";
}
