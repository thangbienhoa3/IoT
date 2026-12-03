"""Kiểm tra các hằng GPIO trong namespace board của Kit Console."""

import re

from firmware_registry import FirmwareRegistry


def check_pinout(source):
    source = re.sub(r"//[^\n]*|/\*.*?\*/", "", source, flags=re.DOTALL)
    block = re.search(r"\bnamespace\s+board\s*\{([^{}]*)\}", source)
    if not block:
        raise ValueError("Thiếu namespace board")

    pins = {}
    # shortcut: chỉ nhận constexpr int với literal thập phân/hex, mở rộng khi board dùng biểu thức.
    for declaration in block[1].strip().split(";")[:-1]:
        definition = re.fullmatch(r"\s*constexpr\s+int\s+(.+)", declaration, re.DOTALL)
        if not definition:
            raise ValueError(f"Khai báo GPIO không hỗ trợ: {declaration.strip()}")
        for assignment in definition[1].split(","):
            pin = re.fullmatch(r"\s*(\w+)\s*=\s*(0[xX][\da-fA-F]+|0|[1-9][0-9]*)\s*", assignment)
            if not pin:
                raise ValueError(f"Khai báo GPIO không hỗ trợ: {assignment.strip()}")
            name, literal = pin.groups()
            gpio = int(literal, 0)
            if 26 <= gpio <= 32:
                raise ValueError(f"{name}: GPIO {gpio} dành cho Flash/PSRAM")
            if gpio in pins:
                raise ValueError(f"{name} trùng GPIO {gpio} với {pins[gpio]}")
            pins[gpio] = name
    if not pins or block[1].rsplit(";", 1)[-1].strip():
        raise ValueError("Khai báo GPIO bị thiếu hoặc chưa kết thúc")
    return len(pins)


if __name__ == "__main__":
    try:
        board = FirmwareRegistry().firmware_path("kit_console") / "main" / "board.hpp"
        count = check_pinout(board.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise SystemExit(f"Pinout không hợp lệ: {error}") from None
    print(f"Pinout hợp lệ ({count} GPIO)")
