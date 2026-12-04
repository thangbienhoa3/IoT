import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  eventAck,
  parseEventAck,
  parseFaceCommand,
  parseFaceResult,
  parseMqttEvent,
  parsePresenceMessage,
  serializeFaceCommand,
} from "../src/mqtt-protocol.ts";

interface FixtureEntry {
  name: string;
  wire: string;
  expect: string;
}

interface FixtureFile {
  now: string;
  device_id: string;
  boot_id: string;
  presence: FixtureEntry[];
  commands: FixtureEntry[];
  results: FixtureEntry[];
  events: FixtureEntry[];
  "event-acks": FixtureEntry[];
}

const fixture: FixtureFile = JSON.parse(
  readFileSync(
    new URL("../../../tests/fixtures/mqtt-face-v1.json", import.meta.url),
    "utf8",
  ),
);

const nowMs = Date.parse(fixture.now);

for (const errorCode of ["outbox_full", "cancelled", "counter_exhausted"]) {
  test(`B5.4 results chấp nhận từ chối sớm ${errorCode}`, () => {
    const message = {
      v: 1,
      device_id: fixture.device_id,
      boot_id: fixture.boot_id,
      command_id: "enroll-1",
      type: "face.enroll",
      status: "failed",
      error_code: errorCode,
      timestamp: null,
    };
    assert.deepEqual(
      parseFaceResult(Buffer.from(JSON.stringify(message)), fixture.device_id),
      message,
    );
  });
}

test("B5.3-PROTO-01 kiểm tra đủ 100% 49 vector hợp đồng trong tests/fixtures/mqtt-face-v1.json", () => {
  const total =
    fixture.presence.length +
    fixture.commands.length +
    fixture.results.length +
    fixture.events.length +
    fixture["event-acks"].length;
  assert.equal(total, 49, "Bộ fixture phải có đúng 49 vector");

  for (const entry of fixture.presence) {
    const raw = Buffer.from(entry.wire, "utf8");
    if (entry.expect === "accept") {
      const parsed = parsePresenceMessage(raw, fixture.device_id);
      assert.equal(parsed.device_id, fixture.device_id, entry.name);
      if (entry.name === "presence_0_2_2") {
        assert.equal(parsed.face, undefined);
      } else if (entry.name === "presence_b5") {
        assert.equal(parsed.face?.proto_v, 1);
        assert.equal(parsed.face?.epoch, 7);
        assert.equal(parsed.face?.generation, 5);
      }
    } else {
      assert.throws(() => parsePresenceMessage(raw, fixture.device_id), entry.name);
    }
  }

  for (const entry of fixture.commands) {
    const raw = Buffer.from(entry.wire, "utf8");
    const result = parseFaceCommand(
      raw,
      fixture.device_id,
      fixture.boot_id,
      nowMs,
    );
    if (entry.expect === "accept") {
      assert.equal(
        result.ok,
        true,
        `Vector command '${entry.name}' phải được chấp nhận, nhận lỗi: ${result.ok ? "" : result.error}`,
      );
    } else {
      assert.equal(
        result.ok,
        false,
        `Vector command '${entry.name}' phải bị từ chối với '${entry.expect}'`,
      );
      if (!result.ok) {
        assert.equal(
          result.error,
          entry.expect,
          `Vector command '${entry.name}' sai mã lỗi`,
        );
      }
    }
  }

  for (const entry of fixture.results) {
    const raw = Buffer.from(entry.wire, "utf8");
    if (entry.expect === "accept") {
      const parsed = parseFaceResult(raw, fixture.device_id);
      assert.equal(parsed.device_id, fixture.device_id, entry.name);
    } else {
      assert.throws(() => parseFaceResult(raw, fixture.device_id), entry.name);
    }
  }

  for (const entry of fixture.events) {
    const raw = Buffer.from(entry.wire, "utf8");
    if (entry.expect === "accept") {
      const parsed = parseMqttEvent(raw, fixture.device_id);
      assert.equal(parsed.device_id, fixture.device_id, entry.name);
    } else {
      assert.throws(() => parseMqttEvent(raw, fixture.device_id), entry.name);
    }
  }

  for (const entry of fixture["event-acks"]) {
    const raw = Buffer.from(entry.wire, "utf8");
    if (entry.expect === "accept") {
      const parsed = parseEventAck(raw, fixture.device_id);
      assert.equal(parsed.status, "accepted", entry.name);
    } else {
      assert.throws(() => parseEventAck(raw, fixture.device_id), entry.name);
    }
  }
});

test("B5.3-PROTO-02 serializer 5 lệnh face.* và event-acks hợp lệ, giới hạn byte UTF-8", () => {
  const issued = nowMs;
  const expires = nowMs + 30_000;
  const commands = [
    serializeFaceCommand({
      device_id: "kit-01",
      command_id: "cmd-1",
      target_boot_id: "boot-abc",
      issued_at: issued,
      command_expires_at: expires,
      type: "face.enroll",
      payload: {
        user_id: "u01",
        display_name: "Người thử",
        capture_timeout_s: 30,
        expected_epoch: 7,
        expected_generation: 5,
      },
    }),
    serializeFaceCommand({
      device_id: "kit-01",
      command_id: "cmd-2",
      target_boot_id: "boot-abc",
      issued_at: issued,
      command_expires_at: expires,
      type: "face.delete_template",
      payload: {
        template_id: 4,
        expected_epoch: 7,
        expected_generation: 6,
      },
    }),
    serializeFaceCommand({
      device_id: "kit-01",
      command_id: "cmd-3",
      target_boot_id: "boot-abc",
      issued_at: issued,
      command_expires_at: expires,
      type: "face.delete_user",
      payload: {
        user_id: "u01",
        expected_epoch: 7,
        expected_generation: 6,
      },
    }),
    serializeFaceCommand({
      device_id: "kit-01",
      command_id: "cmd-4",
      target_boot_id: "boot-abc",
      issued_at: issued,
      command_expires_at: expires,
      type: "face.wipe",
      payload: {
        expected_epoch: 7,
        expected_generation: 6,
        allow_recovery: false,
      },
    }),
    serializeFaceCommand({
      device_id: "kit-01",
      command_id: "cmd-5",
      target_boot_id: "boot-abc",
      issued_at: issued,
      command_expires_at: expires,
      type: "face.sync",
      payload: { cursor: 0 },
    }),
  ];

  for (const wire of commands) {
    const buf = Buffer.from(wire, "utf8");
    assert.ok(buf.length <= 1024);
    const parsed = parseFaceCommand(buf, "kit-01", "boot-abc", nowMs);
    assert.equal(parsed.ok, true);
  }

  const ackWire = eventAck("kit-01", "0123456789abcdef-12", nowMs);
  const ackBuf = Buffer.from(ackWire, "utf8");
  assert.ok(ackBuf.length <= 512);
  const parsedAck = parseEventAck(ackBuf, "kit-01");
  assert.equal(parsedAck.event_id, "0123456789abcdef-12");
});
