"""MQTT-04/08/21/30/31. Không in dòng có thể chứa bí mật."""
import re
import subprocess
import sys
from pathlib import Path

kit = Path(sys.argv[1])
transport = (kit / "main/mqtt_transport.cpp").read_text()
assert "cfg.broker.verification.crt_bundle_attach = esp_crt_bundle_attach" in transport
assert "e->qos != 1" in transport
for path in (kit / "main").rglob("*"):
    if path.suffix not in {".c", ".cpp", ".h", ".hpp"}:
        continue
    source = path.read_text()
    assert "skip_cert_common_name_check" not in source, path
    for call in re.findall(r"\b(?:ESP_LOG\w+|printf|puts|publish|esp_mqtt_client_\w*publish)\s*\([^;]+;", source):
        assert not re.search(r"password|username|cfg\.credentials|\b(?:result_)?route\b", call, re.I), path
        if "publish" in call:
            assert not re.search(r"camera|face_store|embedding|jpeg|fb->", call, re.I), path
for path in kit.glob("sdkconfig*"):
    if path.is_file():
        assert not re.search(r"^CONFIG_ESP_TLS_(?:INSECURE|SKIP_SERVER_CERT_VERIFY)=y", path.read_text(), re.M), path
pattern = r'(^|[[:space:]])(KIT_)?MQTT_PASSWORD=[[:alnum:]_./+!-]+|mqtts?://[^/@[:space:]]+:[^/@[:space:]]+@'
patch = subprocess.check_output(
    ["git", "log", "--all", "--format=", "--no-color", "-U0", "-G", pattern, "-p"],
    cwd=kit.parents[1],
).decode(errors="replace")
fixture = "  for (const error of [new Error('mqtts://" + "sample-user:synthetic-secret@broker.example.com'),"
matcher = re.compile(pattern.replace("[[:space:]]", r"\s").replace("[:space:]", r"\s").replace("[:alnum:]", "a-zA-Z0-9"))
filename = ""
for line in patch.splitlines():
    if line.startswith("diff --git "):
        filename = line
    elif line.startswith(("+", "-")) and matcher.search(line[1:]):
        assert filename == "diff --git a/tools/mqtt-d22/measure-board.test.mjs b/tools/mqtt-d22/measure-board.test.mjs" and line[1:] == fixture, "Rà soát credential MQTT trong lịch sử Git"
print("MQTT-04/08/21/30/31 kiểm tra tĩnh PASS")
