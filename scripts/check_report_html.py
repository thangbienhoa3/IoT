#!/usr/bin/env python3
"""Soát trang HTML báo cáo: lỗi bố cục, giao diện "AI slop" và văn phong máy.

Dùng hai cách:
  python3 scripts/check_report_html.py <file.html>...   # thoát 1 nếu có LỖI
  (hook PostToolUse) nhận JSON từ stdin, chỉ xét .html trong docs/ hoặc .local/;
  LỖI thì thoát 2 để Claude phải sửa, NÊN SỬA thì báo lại mà không chặn.
"""

from __future__ import annotations

import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCOPES = ("docs", ".local")

# Class tự đặt padding: 0; gộp với .card trên cùng thẻ thì chữ dính sát mép thẻ.
PADDING_RESET = {"timeline", "plain"}
EYEBROW = re.compile(r"\b(eyebrow|kicker|overline|pretitle|supertitle)\b", re.I)
FAKE_NAMES = re.compile(
    r"\b(Sarah Chen|Marcus Chen|John Doe|Jane Doe|Alex Johnson|Lorem ipsum)\b|Nguyễn Văn A\b", re.I
)
EMOJI = re.compile("[\U0001F300-\U0001FAFF\U00002600-\U000027BF\U0001F000-\U0001F2FF\uFE0F]")
EXTERNAL = re.compile(
    r"""(<link[^>]+href=["']https?://|<script[^>]+src=["']https?://|@import\s+url\(\s*["']?https?://"""
    r"""|fonts\.googleapis|cdn\.jsdelivr|unpkg\.com|cdnjs\.)""",
    re.I,
)
GRADIENT = re.compile(r"(?:linear|radial|conic)-gradient\(([^;{}]*)\)", re.I)
HEX = re.compile(r"#([0-9a-f]{6}|[0-9a-f]{3})\b", re.I)
GLOW = re.compile(r"text-shadow\s*:\s*(?!none)[^;]*\d+px[^;]*;", re.I)
BLINK = re.compile(r"@keyframes\s+[\w-]*(blink|pulse|glow|flash)|animation[^;]*\b(blink|pulse|glow)\b", re.I)
WALL_WORDS = 90
EXCLAIM = re.compile(r"\w!(\s|$)")  # "Xong!" nhưng không bắt "!=" trong mã

# Cụm từ hay gặp ở văn bản máy viết: chung chung, phóng đại, đệm câu.
AI_PHRASES = [
    "đóng vai trò quan trọng", "đóng vai trò then chốt", "vô cùng quan trọng", "không thể phủ nhận",
    "mang tính cách mạng", "mang tính đột phá", "giải pháp đột phá", "nâng tầm", "liền mạch",
    "toàn diện và", "một cách hiệu quả", "một cách toàn diện", "đa dạng và phong phú",
    "trong bối cảnh hiện nay", "trong thời đại", "hành trình", "bức tranh toàn cảnh", "khai phá",
    "hãy cùng", "cần lưu ý rằng", "điều đáng chú ý là", "điều này cho thấy", "có thể nói",
    "tóm lại,", "nhìn chung,", "tối ưu hóa trải nghiệm", "vượt trội", "tuyệt vời",
    "delve", "seamless", "robust", "leverage", "game-changer", "cutting-edge", "in conclusion",
    "it's worth noting", "tapestry", "testament to", "unlock the",
]
AI_PATTERN = re.compile("|".join(re.escape(p) for p in AI_PHRASES), re.I)


def _hue(hex_color: str) -> float | None:
    h = hex_color if len(hex_color) == 6 else "".join(c * 2 for c in hex_color)
    r, g, b = (int(h[i : i + 2], 16) / 255 for i in (0, 2, 4))
    hi, lo = max(r, g, b), min(r, g, b)
    if hi - lo < 0.15:  # xám, không có sắc
        return None
    d = hi - lo
    if hi == r:
        hue = ((g - b) / d) % 6
    elif hi == g:
        hue = (b - r) / d + 2
    else:
        hue = (r - g) / d + 4
    return hue * 60


class _Scan(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.findings: list[tuple[str, int, str]] = []
        self.skip = 0  # đang trong <script>/<style>
        self.para: list[str] | None = None
        self.para_line = 0
        self.text: list[tuple[int, str]] = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        line = self.getpos()[0]
        classes = set((a.get("class") or "").split())
        if "card" in classes and classes & PADDING_RESET:
            self.findings.append(("LỖI", line, f'<{tag} class="{a["class"]}">: tách thành <div class="card"><{tag} class="{" ".join(classes - {"card"})}">, nếu không thẻ mất lề và chữ dính sát mép'))
        if EYEBROW.search(a.get("class") or ""):
            self.findings.append(("LỖI", line, f'class "{a["class"]}": dòng chữ nhỏ phía trên tiêu đề (eyebrow) bị cấm'))
        if tag in ("script", "style"):
            self.skip += 1
        elif tag == "p" and not self.skip:
            self.para, self.para_line = [], line

    def handle_endtag(self, tag):
        if tag in ("script", "style") and self.skip:
            self.skip -= 1
        elif tag == "p" and self.para is not None:
            words = len(" ".join(self.para).split())
            if words > WALL_WORDS:
                self.findings.append(("NÊN SỬA", self.para_line, f"đoạn văn {words} từ (> {WALL_WORDS}): tách đoạn hoặc chuyển thành bảng, danh sách"))
            self.para = None

    def handle_data(self, data):
        if self.skip:
            return
        if self.para is not None:
            self.para.append(data)
        self.text.append((self.getpos()[0], data))


def check(html: str) -> list[tuple[str, int, str]]:
    scan = _Scan()
    scan.feed(html)
    found = scan.findings

    def line_of(pos: int) -> int:
        return html.count("\n", 0, pos) + 1

    for m in EXTERNAL.finditer(html):
        found.append(("LỖI", line_of(m.start()), f"tải tài nguyên ngoài ({m.group(0)[:40]}…): trang phải tự chứa, mở được khi không có mạng"))
    for m in GRADIENT.finditer(html):
        hues = [h for h in (_hue(c) for c in HEX.findall(m.group(1))) if h is not None]
        named = re.search(r"\b(purple|indigo|violet|blueviolet|mediumpurple|rebeccapurple)\b", m.group(1), re.I)
        if named or any(240 <= h <= 300 for h in hues):
            found.append(("LỖI", line_of(m.start()), "gradient tím/indigo bị cấm"))
    for m in GLOW.finditer(html):
        found.append(("LỖI", line_of(m.start()), "text-shadow tạo chữ phát sáng bị cấm"))
    for m in BLINK.finditer(html):
        found.append(("LỖI", line_of(m.start()), "hiệu ứng nhấp nháy/pulse/glow bị cấm"))

    for line, data in scan.text:
        if (m := EMOJI.search(data)):
            found.append(("LỖI", line, f"emoji {m.group(0)!r} trong nội dung: bỏ đi, dùng chữ hoặc nhãn màu"))
        if (m := FAKE_NAMES.search(data)):
            found.append(("LỖI", line, f'tên giả "{m.group(0)}": dùng dữ liệu thật của dự án'))
        for m in AI_PATTERN.finditer(data):
            found.append(("NÊN SỬA", line, f'văn phong máy "{m.group(0)}": nói thẳng sự việc, số liệu'))
        if EXCLAIM.search(data):
            found.append(("NÊN SỬA", line, "dấu chấm than trong báo cáo kỹ thuật: dùng câu trần thuật"))
    return sorted(found, key=lambda f: (f[0] != "LỖI", f[1]))


def _report(path: Path, found) -> str:
    return "\n".join(f"{path}:{line}: [{level}] {msg}" for level, line, msg in found)


def _in_scope(path: Path) -> bool:
    try:
        rel = path.resolve().relative_to(ROOT)
    except ValueError:
        return False
    return path.suffix == ".html" and rel.parts[0] in SCOPES


def main(argv: list[str]) -> int:
    if argv:  # chạy tay hoặc trong CI
        bad = False
        for name in argv:
            found = check(Path(name).read_text(encoding="utf-8"))
            if found:
                print(_report(Path(name), found))
            bad |= any(level == "LỖI" for level, _, _ in found)
        return 1 if bad else 0

    try:  # hook: JSON của Claude Code trên stdin
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return 0
    name = (payload.get("tool_input") or {}).get("file_path") or ""
    path = Path(name)
    if not name or not _in_scope(path) or not path.is_file():
        return 0
    found = check(path.read_text(encoding="utf-8"))
    if not found:
        return 0
    text = _report(path.resolve().relative_to(ROOT), found)
    if any(level == "LỖI" for level, _, _ in found):
        print(f"Soát báo cáo HTML (scripts/check_report_html.py) phát hiện lỗi, sửa trước khi làm tiếp:\n{text}", file=sys.stderr)
        return 2
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
          "additionalContext": f"Soát báo cáo HTML, gợi ý nên sửa (không chặn):\n{text}"}}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
