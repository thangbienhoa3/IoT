#!/usr/bin/env python3
"""Đánh thức Mac đang ngủ bằng gói Wake-on-LAN. Chỉ có tác dụng khi chạy trong cùng mạng LAN.

Cách dùng: python3 wake-mac.py AA:BB:CC:DD:EE:FF [địa-chỉ-broadcast]
Tự kiểm tra: python3 wake-mac.py --self-test
"""
import socket
import sys


def magic_packet(mac):
    raw = bytes.fromhex(mac.replace(":", "").replace("-", ""))
    if len(raw) != 6:
        raise ValueError("MAC phải có 6 byte")
    return b"\xff" * 6 + raw * 16


def main(argv):
    if argv == ["--self-test"]:
        packet = magic_packet("01:02:03:04:05:06")
        assert len(packet) == 102 and packet[:6] == b"\xff" * 6
        assert packet[-6:] == bytes(range(1, 7))
        print("OK")
        return
    if len(argv) not in (1, 2):
        sys.exit(__doc__)
    broadcast = argv[1] if len(argv) == 2 else "255.255.255.255"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.sendto(magic_packet(argv[0]), (broadcast, 9))
    print("Đã gửi gói đánh thức. Đợi vài giây rồi kiểm tra lại máy.")


if __name__ == "__main__":
    main(sys.argv[1:])
