"""Kiểm tra bộ soát HTML báo cáo dùng cho hook PostToolUse."""

import io
import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scripts import check_report_html as crh


def levels(html):
    return [(level, msg.split(":")[0]) for level, _, msg in crh.check(html)]


def has(html, level, needle):
    return any(lv == level and needle in msg for lv, _, msg in crh.check(html))


class CheckTests(unittest.TestCase):
    def test_card_gop_voi_timeline_la_loi(self):
        self.assertTrue(has('<ol class="timeline card"><li>x</li></ol>', "LỖI", "mất lề"))

    def test_timeline_long_trong_card_khong_loi(self):
        self.assertEqual(crh.check('<div class="card"><ol class="timeline"><li>19/11</li></ol></div>'), [])

    def test_card_table_wrap_hop_le(self):
        self.assertEqual(crh.check('<div class="card table-wrap"><table></table></div>'), [])

    def test_gradient_tim(self):
        self.assertTrue(has("<style>a{background:linear-gradient(90deg,#6d28d9,#4f46e5)}</style>", "LỖI", "gradient"))
        self.assertTrue(has("<style>a{background:linear-gradient(red,indigo)}</style>", "LỖI", "gradient"))
        self.assertEqual(crh.check("<style>a{background:linear-gradient(#ffffff,#1f5f8b)}</style>"), [])

    def test_emoji_ten_gia_tai_ngoai(self):
        self.assertTrue(has("<p>Đạt 🚀</p>", "LỖI", "emoji"))
        self.assertTrue(has("<p>Người thử: Sarah Chen</p>", "LỖI", "tên giả"))
        self.assertTrue(has('<link rel="stylesheet" href="https://fonts.googleapis.com/x">', "LỖI", "tài nguyên ngoài"))

    def test_mui_ten_va_dau_cham_khong_la_emoji(self):
        self.assertEqual(crh.check("<p>Trước → sau · 19/11 ← quay lại</p>"), [])

    def test_glow_nhap_nhay_eyebrow(self):
        self.assertTrue(has("<style>h1{text-shadow:0 0 12px #fff;}</style>", "LỖI", "phát sáng"))
        self.assertTrue(has("<style>@keyframes pulse{}</style>", "LỖI", "nhấp nháy"))
        self.assertTrue(has('<p class="eyebrow">Mới</p><h1>X</h1>', "LỖI", "eyebrow"))

    def test_van_phong_may_chi_goi_y(self):
        self.assertTrue(has("<p>MQTT đóng vai trò quan trọng trong hệ thống.</p>", "NÊN SỬA", "văn phong"))
        self.assertTrue(has("<p>Xong rồi!</p>", "NÊN SỬA", "chấm than"))
        self.assertTrue(has("<p>" + "chữ " * 95 + "</p>", "NÊN SỬA", "đoạn văn"))

    def test_bo_qua_script_va_ma(self):
        self.assertEqual(crh.check("<p><code>drift != 0</code></p><script>if(a!b){}/* 🚀 hành trình */</script>"), [])


class HookTests(unittest.TestCase):
    def run_hook(self, root, name, content):
        path = Path(root) / "docs" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        stdin = io.StringIO(json.dumps({"tool_name": "Write", "tool_input": {"file_path": str(path)}}))
        out, err = io.StringIO(), io.StringIO()
        with patch.object(crh, "ROOT", Path(root).resolve()), patch("sys.stdin", stdin), \
                redirect_stdout(out), redirect_stderr(err):
            code = crh.main([])
        return code, out.getvalue(), err.getvalue()

    def test_loi_chan_bang_ma_2(self):
        with TemporaryDirectory() as root:
            code, _, err = self.run_hook(root, "a.html", '<ol class="timeline card"></ol>')
        self.assertEqual(code, 2)
        self.assertIn("mất lề", err)

    def test_goi_y_khong_chan(self):
        with TemporaryDirectory() as root:
            code, out, _ = self.run_hook(root, "a.html", "<p>Giải pháp mang tính đột phá.</p>")
        self.assertEqual(code, 0)
        self.assertIn("additionalContext", json.loads(out)["hookSpecificOutput"])

    def test_ngoai_pham_vi_bo_qua(self):
        with TemporaryDirectory() as root:
            code, out, err = self.run_hook(root, "a.md", '<ol class="timeline card"></ol>')
        self.assertEqual((code, out, err), (0, "", ""))


if __name__ == "__main__":
    unittest.main()
