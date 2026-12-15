import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mqttConfigFromEnv } from "../src/mqtt-config.ts";
import {
  mqttText, parseDoorCommand, parseDoorResult, parseMqttEvent, parsePresenceMessage, stamp,
} from "../src/mqtt-protocol.ts";

const now = Date.UTC(2026, 11, 8, 7);
const device = "kit-01", boot = "boot-abc";
const base = { v: 1, device_id: device, boot_id: boot, timestamp: stamp(now) };
const command = {
  v: 1, device_id: device, target_boot_id: boot, type: "door.unlock",
  command_id: "door-1", issued_at: stamp(now), command_expires_at: stamp(now + 10000), payload: {},
};
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const parse = (wire: Buffer, time = now) => parseDoorCommand(wire, device, boot, time);

test("MQTT-01 chỉ nhận hostname TLS", () => {
  const env = { KIT_MQTT_ENABLED: "1", KIT_MQTT_HOST: "localhost",
    KIT_MQTT_USERNAME: "test", KIT_MQTT_PASSWORD: "synthetic" };
  assert(mqttConfigFromEnv(env));
  for (const scheme of ["mqtt", "ws"])
    assert.throws(() => mqttConfigFromEnv({ ...env, KIT_MQTT_HOST: scheme + "://localhost" }));
});

test("MQTT-14/17/18 biên TTL, byte và dữ liệu lỗi dùng chung C++", () => {
  const wire = bytes(command);
  assert(parse(wire, now + 9999).ok);
  const expired = parse(wire, now + 10000);
  assert(!expired.ok && expired.error === "expired");
  for (const dt of [-1000, 0, 11000])
    assert(!parse(bytes({ ...command, command_expires_at: stamp(now + dt) })).ok);
  for (const size of [1024, 1025])
    assert.equal(parse(Buffer.from(wire.toString().padEnd(size))).ok, size === 1024);
  assert.equal(mqttText("á".repeat(64)).length, 64);
  assert.throws(() => mqttText("á".repeat(65)));
  const file = new URL("../../../tests/fixtures/mqtt-invalid.hex", import.meta.url);
  for (const line of readFileSync(file, "utf8").trim().split("\n")) {
    const [name, hex] = line.split(" ");
    assert(!parse(Buffer.from(hex!, "hex")).ok, name);
  }
});

test("MQTT-19/20/31 từ chối sai trường, sai kit và dữ liệu sinh trắc", () => {
  const payload = { user_id: "u01", template_id: 1, score: 0.9, margin: 0.3,
    store_epoch: 1, generation: 4, seq: 1 };
  const event = { ...base, event_id: "boot-abc-1", type: "face.recognized", payload };
  const cases: [Record<string, unknown>, (wire: Buffer, id: string) => unknown][] = [
    [command, wire => { if (!parse(wire).ok) throw Error("invalid"); }],
    [{ ...base, command_id: "door-1", type: "door.unlock", status: "triggered", error_code: null }, parseDoorResult],
    [event, parseMqttEvent],
    [{ ...base, status: "online" }, parsePresenceMessage],
  ];
  for (const [body, read] of cases) {
    read(bytes(body), device);
    const reject = (extra: object) => assert.throws(() => read(bytes({ ...body, ...extra }), device));
    reject({ v: 2 });
    reject({ extra: true });
    for (const id of ["kit-02", "KIT-01", "kit-01 "]) reject({ device_id: id });
    for (const [key, value] of Object.entries(body)) {
      reject({ [key]: undefined });
      if (value !== null && key !== "timestamp") reject({ [key]: null });
      reject({ [key]: typeof value === "number" ? String(value) : 1 });
    }
  }
  for (const key of ["image", "jpeg", "embedding", "template", "feature"])
    assert.throws(() => parseMqttEvent(bytes({ ...event, payload: { ...payload, [key]: "dummy" } }), device));
});
