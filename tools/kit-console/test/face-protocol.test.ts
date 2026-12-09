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

const loadFixture = (name: string): FixtureFile =>
  JSON.parse(
    readFileSync(
      new URL(`../../../tests/fixtures/${name}`, import.meta.url),
      "utf8",
    ),
  );
const fixture = loadFixture("mqtt-face-v1.json");
const fixtureV2 = loadFixture("mqtt-face-v2.json");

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
  runFixture(fixture);
});

test("FMA-PROTO-01 kiểm tra mọi vector v1.2 trong tests/fixtures/mqtt-face-v2.json", () => {
  const total =
    fixtureV2.presence.length +
    fixtureV2.commands.length +
    fixtureV2.events.length;
  assert.ok(total >= 20, "Bộ fixture v2 phải có ít nhất 20 vector");
  runFixture(fixtureV2);
});

function runFixture(fixture: FixtureFile) {
  const nowMs = Date.parse(fixture.now);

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
}

test("FMA-PROTO-02 presence proto_v 1|2, enroll multi_5 và kết quả 5 ID", () => {
  const presence = (protoV: number) =>
    Buffer.from(
      JSON.stringify({
        v: 1,
        device_id: "kit-01",
        boot_id: "boot-abc",
        timestamp: null,
        status: "online",
        running_partition: "ota_0",
        app_version: "0.3.0",
        ota_state: "valid",
        face: {
          proto_v: protoV,
          health: "healthy",
          count: 3,
          capacity: 32,
          epoch: 7,
          generation: 5,
          camera_ok: true,
          outbox_pending: 0,
          outbox_dropped: 0,
        },
      }),
    );
  assert.equal(parsePresenceMessage(presence(1), "kit-01").face?.proto_v, 1);
  assert.equal(parsePresenceMessage(presence(2), "kit-01").face?.proto_v, 2);
  assert.throws(() => parsePresenceMessage(presence(3), "kit-01"));

  const enroll = (payload: Record<string, unknown>) =>
    serializeFaceCommand({
      device_id: "kit-01",
      command_id: "cmd-m5",
      target_boot_id: "boot-abc",
      issued_at: nowMs,
      command_expires_at: nowMs + 30_000,
      type: "face.enroll",
      payload: {
        user_id: "u01",
        display_name: "Người thử",
        capture_timeout_s: 60,
        expected_epoch: 7,
        expected_generation: 5,
        ...payload,
      } as never,
    });
  const multi = JSON.parse(
    enroll({ enroll_mode: "multi_5", capture_timeout_s: 90 }),
  );
  assert.deepEqual(Object.keys(multi.payload).length, 6);
  const parsed = parseFaceCommand(
    Buffer.from(JSON.stringify(multi)),
    "kit-01",
    "boot-abc",
    nowMs,
  );
  assert.ok(parsed.ok && parsed.command.type === "face.enroll");
  assert.equal(
    parsed.ok && parsed.command.type === "face.enroll"
      ? parsed.command.payload.enroll_mode
      : undefined,
    "multi_5",
  );
  assert.equal(Object.keys(JSON.parse(enroll({})).payload).length, 5);
  for (const bad of [
    { enroll_mode: "multi_5", capture_timeout_s: 91 },
    { enroll_mode: "single" },
    { capture_timeout_s: 61 },
  ])
    assert.throws(() => enroll(bad), JSON.stringify(bad));

  const result = (extra: Record<string, unknown>, outcome = "completed") =>
    Buffer.from(
      JSON.stringify({
        v: 1,
        event_id: "boot-abc-9",
        device_id: "kit-01",
        boot_id: "boot-abc",
        type: "face.command_result",
        timestamp: null,
        payload: {
          command_id: "cmd-m5",
          command_type: "face.enroll",
          outcome,
          error_code: outcome === "completed" ? null : "capture_timeout",
          template_id: outcome === "completed" ? 11 : null,
          user_id: "u01",
          removed: null,
          store_health: "healthy",
          store_epoch: 7,
          generation: 6,
          count: 8,
          ...extra,
        },
      }),
    );
  const poseTags = ["front", "left", "right", "up", "down"];
  const ok = parseMqttEvent(
    result({ template_ids: [11, 12, 13, 14, 15], pose_tags: poseTags }),
    "kit-01",
  );
  assert.ok(ok.type === "face.command_result");
  assert.deepEqual(
    ok.type === "face.command_result" ? ok.payload.template_ids : null,
    [11, 12, 13, 14, 15],
  );
  assert.deepEqual(
    ok.type === "face.command_result" ? ok.payload.pose_tags : null,
    poseTags,
  );
  for (const [extra, outcome] of [
    [{ template_ids: [11, 11, 12, 13, 14], pose_tags: poseTags }, "completed"],
    [
      { template_ids: [11, 12, 13, 14], pose_tags: poseTags.slice(0, 4) },
      "completed",
    ],
    [{ template_ids: [10, 12, 13, 14, 15], pose_tags: poseTags }, "completed"],
    [
      {
        template_ids: [11, 12, 13, 14, 15],
        pose_tags: ["front", "left", "right", "up", "diagonal"],
      },
      "completed",
    ],
    [{ template_ids: [11, 12, 13, 14, 15] }, "completed"],
    [{ template_ids: [11, 12, 13, 14, 15], pose_tags: poseTags }, "failed"],
  ] as const)
    assert.throws(
      () => parseMqttEvent(result(extra, outcome), "kit-01"),
      JSON.stringify(extra),
    );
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
