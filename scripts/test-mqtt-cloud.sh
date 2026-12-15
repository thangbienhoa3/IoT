#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Chỉ lấy hostname, không nạp tài khoản backend đang vận hành.
host=$(node -e '
  const fs = require("node:fs");
  const file = ".local/kit-console/mqtt-backend.env";
  const host = process.env.MQTT_TEST_HOST ||
    (fs.existsSync(file) && require("node:util").parseEnv(fs.readFileSync(file, "utf8")).KIT_MQTT_HOST);
  if (!host || !/^[a-z0-9.-]+\.emqxsl\.com$/i.test(host)) {
    console.error("BLOCKED: cần MQTT_TEST_HOST của EMQX Serverless");
    process.exit(2);
  }
  process.stdout.write(host);
')
if [[ -z "${MQTT_TEST_PASSWORD:-}" && -t 0 && -z "${MQTT_TEST_A_PASSWORD:-}" ]]; then
  read -rs -p "Mật khẩu chung của ba tài khoản thử: " MQTT_TEST_PASSWORD
  echo
fi
out=$(mktemp -d .local/mqtt-cloud.XXXXXXXX)
echo "Báo cáo: $out/acl.log"
unset MQTT_CA_FILE NODE_TLS_REJECT_UNAUTHORIZED
export MQTT_HOST="$host" MQTT_BACKEND_USERNAME=backend-test \
  MQTT_KIT_USERNAME=kit-test-a MQTT_KIT02_USERNAME=kit-test-b \
  MQTT_BACKEND_PASSWORD="${MQTT_TEST_BACKEND_PASSWORD:-${MQTT_TEST_PASSWORD:-}}" \
  MQTT_KIT_PASSWORD="${MQTT_TEST_A_PASSWORD:-${MQTT_TEST_PASSWORD:-}}" \
  MQTT_KIT02_PASSWORD="${MQTT_TEST_B_PASSWORD:-${MQTT_TEST_PASSWORD:-}}"
node tools/mqtt-d22/cloud.mjs --acl | tee "$out/acl.log"
