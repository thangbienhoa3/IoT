"""Chặn nạp ảnh chưa ký khi firmware bật kiểm chữ ký: ESP-IDF abort() ngay lúc khởi động."""

from pathlib import Path
import subprocess
import sys

# Nhận biết từ chính ảnh: sdkconfig nằm cạnh có thể thuộc bản build khác (ví dụ khi khôi phục bản cũ).
OTA_DESCRIPTOR = b"KITOTA2\0"
OTA_DESCRIPTOR_OFFSET = 288
IDF_SIGNED_APP_LOG = b"This app is not signed, but check signature on update is enabled"


def needs_signature(image: bytes) -> bool:
    return (
        image[OTA_DESCRIPTOR_OFFSET:].startswith(OTA_DESCRIPTOR) or IDF_SIGNED_APP_LOG in image
    )


def signature_valid(returncode: int, output: str) -> bool:
    # espsecure thoát 0 cả khi không có chữ ký; chỉ báo lỗi khi mã băm ảnh không khớp.
    return returncode == 0 and "Signature block 0 is valid (RSA)." in output


def main(path: str) -> int:
    if not needs_signature(Path(path).read_bytes()):
        print("Chữ ký: ảnh không bật kiểm chữ ký, bỏ qua.")
        return 0
    result = subprocess.run(
        [sys.executable, "-m", "espsecure", "signature_info_v2", path],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    if signature_valid(result.returncode, result.stdout):
        print("Chữ ký: hợp lệ.")
        return 0
    print(
        "Lỗi: firmware bật kiểm chữ ký nhưng ảnh chưa ký hoặc chữ ký hỏng. "
        "Kit sẽ khởi động lại liên tục. Ký bằng scripts/sign-kit-ota.sh rồi nạp lại.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
