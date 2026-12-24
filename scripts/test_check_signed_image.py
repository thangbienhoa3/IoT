import unittest

from scripts.check_signed_image import IDF_SIGNED_APP_LOG, needs_signature, signature_valid


class CheckSignedImageTests(unittest.TestCase):
    def test_nhan_biet_anh_can_chu_ky(self):
        prefix = b"\xe9" + bytes(287)
        self.assertTrue(needs_signature(prefix + b"KITOTA2\0" + bytes(64)))
        self.assertTrue(needs_signature(prefix + bytes(64) + IDF_SIGNED_APP_LOG))
        self.assertFalse(needs_signature(prefix + b"KITOTA-MQTT-RB1\0" + bytes(64)))

    def test_khong_tin_ma_thoat_cua_espsecure(self):
        valid = "Signature block 0 is valid (RSA).\n"
        self.assertTrue(signature_valid(0, valid))
        self.assertFalse(signature_valid(0, "Signature block 0 absent/invalid.\n"))
        self.assertFalse(signature_valid(2, valid + "Digest in signature block 0 doesn't match\n"))


if __name__ == "__main__":
    unittest.main()
