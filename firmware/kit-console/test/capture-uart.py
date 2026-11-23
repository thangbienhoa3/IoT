"""Ghi UART liên tục ngoài Git; không chủ động đổi DTR/RTS hay reset bo."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import tempfile
from time import monotonic


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', required=True, help='Cổng serial đã xác minh của Kit')
    parser.add_argument('--seconds', type=int, default=600, help='Thời gian ghi, 10–3600 giây')
    parser.add_argument('--no-reset', action='store_true', required=True,
                        help='Chỉ quan sát; không gửi tín hiệu reset')
    args = parser.parse_args()
    if not 10 <= args.seconds <= 3600:
        parser.error('--seconds phải từ 10 đến 3600')
    import serial

    os.umask(0o077)
    root = Path(__file__).resolve().parents[3] / '.local' / 'kit-console'
    root.mkdir(parents=True, exist_ok=True)
    session = Path(tempfile.mkdtemp(prefix='d3-uart-', dir=root))
    connection = serial.Serial(baudrate=115200, timeout=0.25, exclusive=True)
    connection.port = args.port
    # Đặt trước open; driver/bridge vẫn có thể tạo xung khi mở cổng.
    connection.dtr = False
    connection.rts = False
    counts = dict(rom=0, poweron=0, sta_ip=0, brownout=0, panic=0)
    start = monotonic()

    def record(log, line):
        counts['rom'] += b'ESP-ROM:esp32s3' in line
        counts['poweron'] += bool(re.search(rb'rst:0x1\s+\(POWERON', line))
        counts['sta_ip'] += b'esp_netif_handlers: sta ip:' in line
        counts['brownout'] += b'brownout' in line.lower()
        counts['panic'] += bool(re.search(
            rb'Guru Meditation|abort\(\) was called|assert failed|watchdog.*triggered', line, re.I))
        log.write(json.dumps(dict(at=datetime.now(timezone.utc).isoformat(),
                                  elapsed_ms=round((monotonic() - start) * 1000),
                                  line=line.decode('utf-8', errors='replace')), ensure_ascii=False) + '\n')

    try:
        with session.joinpath('uart.jsonl').open('x', buffering=1) as log, connection:
            print('Đang ghi UART, không bấm nút hoặc chạm cáp. Dừng bằng Ctrl-C.', flush=True)
            pending = b''
            try:
                while monotonic() - start < args.seconds:
                    lines = (pending + connection.read(512)).split(b'\n')
                    pending = lines.pop()
                    if len(pending) > 4096:
                        record(log, pending)
                        pending = b''
                    for line in lines:
                        record(log, line)
            except KeyboardInterrupt:
                pass
            if pending:
                record(log, pending)
    finally:
        print('Thống kê UART:', json.dumps(counts, ensure_ascii=False))
        print('Log cục bộ (có thể chứa dữ liệu riêng, cần che trước khi chia sẻ):', session)


if __name__ == '__main__':
    main()
