import unittest

from check_pinout import check_pinout


class PinoutTest(unittest.TestCase):
    def test_valid(self):
        self.assertEqual(check_pinout("namespace board { /* test */ constexpr int a=0,b=33; }"), 2)

    def test_invalid(self):
        for declaration, error in (
            ("constexpr int a=1,b=0x1;", "trùng GPIO 1"),
            ("constexpr int a=26;", "GPIO 26"),
            ("constexpr int a=0x20;", "GPIO 32"),
            ("constexpr int a=1,b=a;", "không hỗ trợ"),
            ("constexpr int a=1; constexpr int b=2", "chưa kết thúc"),
        ):
            with self.subTest(declaration=declaration), self.assertRaisesRegex(ValueError, error):
                check_pinout(f"namespace board {{ {declaration} }}")
