import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import mqtt from "mqtt";
import {
  parseDoorCommand,
  parseDoorResult,
  parsePresenceMessage,
  stamp,
} from "../src/mqtt-protocol.ts";
import { hash, secret } from "../src/protocol.ts";
import { createServer } from "../src/server.ts";
import { simulateMqttDoor } from "../src/simulate.ts";
import { login, openOwner, ownDevice, seedAccount } from "./admin-fixture.ts";
import { testDatabase } from "./database.ts";
import { testBroker } from "./mqtt-broker.ts";

const device = "kit-door";
const prefix = `door/v1/devices/${device}`;
const route = `/api/kits/${device}/door`;
const boot = "boot-door";
const body = { confirm: "MO-CUA" };

async function until(check: () => unknown | Promise<unknown>) {
  for (let i = 0; i < 300; ++i) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail("Hết thời gian chờ MQTT hoặc trạng thái lệnh cửa");
}

async function fixture(t: TestContext) {
  const database = await testDatabase(async (db) => {
    await seedAccount(db);
    await seedAccount(db, "other_admin");
    await db.query(
      "INSERT INTO devices(id,name,token_hash,paired) VALUES(?,?,?,1)",
      [device, "Kit cửa thử", hash(secret())],
    );
  });
  const owner = await openOwner(database);
  const broker = await testBroker();
  const config = {
    host: "localhost",
    port: broker.port,
    ca: broker.ca,
    clientId: "backend-worker-1",
    username: "backend-test",
    password: secret(),
  };
  const retained = mqtt.connect({
    ...config,
    clientId: "retained-test",
    protocol: "mqtts",
    reconnectPeriod: 0,
  });
  const now = () => Date.now() + wallOffset;
  let wallOffset = 0,
    mono = 0;
  const presence = (extra: Record<string, unknown> = {}) => ({
    v: 1,
    device_id: device,
    boot_id: boot,
    status: "online",
    timestamp: stamp(now()),
    door: { proto_v: 2, enabled: true, state: "locked" },
    ...extra,
  });
  const tlsServer = await new Promise<Awaited<ReturnType<typeof createServer>>>(
    (resolve, reject) => {
      retained.once("error", reject);
      retained.on("connect", () => {
        retained.publish(
          prefix + "/presence",
          JSON.stringify(presence()),
          { qos: 1, retain: true },
          (error) => {
            if (error) reject(error);
            else
              resolve(
                createServer({
                  database,
                  mqtt: config,
                  now,
                  monotonic: () => mono,
                }),
              );
          },
        );
      });
    },
  );
  const { app, service } = tlsServer;
  t.after(async () => {
    retained.end(true);
    await app.close();
    await owner.end();
    await broker.close();
  });
  const session = await login(app);
  await ownDevice(owner, session.user.id, device);
  const headers = session.headers;
  await until(() => service.mqtt?.state(device).boot_id === boot);
  const heartbeat = async (extra: Record<string, unknown> = {}) => {
    const msg = presence(extra);
    await new Promise<void>((resolve, reject) =>
      retained.publish(
        prefix + "/presence",
        JSON.stringify(msg),
        { qos: 1, retain: true },
        (error) => (error ? reject(error) : resolve()),
      ),
    );
    await until(() => {
      const state = service.mqtt?.state(device);
      return (
        state?.online &&
        state.boot_id === msg.boot_id &&
        JSON.stringify(state.door) === JSON.stringify(msg.door) &&
        state.ota?.ota_state === extra.ota_state
      );
    });
  };
  const unlock = (
    payload: { duration_ms?: number; confirm: string } = body,
    sessionHeaders = headers,
  ) =>
    app.inject({
      method: "POST",
      url: route + "/unlock",
      headers: sessionHeaders,
      payload,
    });
  const history = (query = "", sessionHeaders = headers) =>
    app.inject({ url: route + "/commands" + query, headers: sessionHeaders });
  const row = async (id: string) =>
    (
      await service.store.query("SELECT * FROM door_commands WHERE id=?", [id])
    )[0];
  const result = (
    id: string,
    status: string,
    bid = boot,
    error_code: string | null = null,
  ) =>
    broker.publish(prefix + "/results", {
      v: 1,
      device_id: device,
      boot_id: bid,
      command_id: id,
      status,
      type: "door.unlock",
      timestamp: stamp(now()),
      error_code,
    });
  return {
    ...tlsServer,
    owner,
    broker,
    config,
    now,
    unlock,
    lock: (sessionHeaders = headers) => app.inject({
      method: "POST", url: route + "/lock", headers: sessionHeaders, payload: {},
    }),
    history,
    headers,
    account: session.user.id,
    heartbeat,
    result,
    row,
    moveClock: (ms: number) => {
      wallOffset += ms;
    },
    stale: () => (mono += 45000),
  };
}

function rejection(
  response: { statusCode: number; json(): { error: string } },
  status: number,
  code: string,
) {
  assert.equal(response.statusCode, status, JSON.stringify(response.json()));
  assert.equal(response.json().error, code);
}

test("Door v2 từ chối kết quả thành công sai hành động", () => {
  const result = {
    v: 1, device_id: device, boot_id: boot, command_id: "door-1",
    timestamp: stamp(Date.now()), error_code: null,
  };
  for (const [type, status] of [["door.unlock", "completed"], ["door.lock", "triggered"]]) {
    const bytes = Buffer.from(JSON.stringify({ ...result, type, status }));
    assert.throws(() => parseDoorResult(bytes, device), /MQTT_INVALID_MESSAGE/);
  }
});

test("Door dùng chung fixture MQTT v1 với C++", () => {
  type Vector = {
    name: string;
    wire: string;
    expect: string;
    synced?: boolean;
  };
  const fixture = JSON.parse(
    readFileSync(
      new URL("../../../tests/fixtures/mqtt-door-v1.json", import.meta.url),
      "utf8",
    ),
  ) as {
    device_id: string;
    boot_id: string;
    now: string;
    commands: Vector[];
    results: Vector[];
  };
  for (const vector of fixture.commands) {
    const parsed = parseDoorCommand(
      Buffer.from(vector.wire),
      fixture.device_id,
      fixture.boot_id,
      Date.parse(fixture.now),
      vector.synced,
    );
    assert.equal(
      parsed.ok ? "accept" : parsed.error,
      vector.expect,
      vector.name,
    );
  }
  for (const vector of fixture.results) {
    const parse = () =>
      parseDoorResult(Buffer.from(vector.wire), fixture.device_id);
    if (vector.expect === "drop") assert.throws(parse);
    else
      assert.equal(parse().status, JSON.parse(vector.wire).status, vector.name);
  }
  const presence = {
    v: 1,
    device_id: device,
    boot_id: boot,
    status: "online",
    timestamp: fixture.now,
    door: { proto_v: 2, enabled: true, state: "locked" },
  };
  const parse = (value: object) =>
    parsePresenceMessage(Buffer.from(JSON.stringify(value)), device);
  assert.deepEqual(parse(presence).door, presence.door);
  assert.throws(() =>
    parse({ ...presence, door: { ...presence.door, state: "open" } }),
  );
  assert.throws(() =>
    parse({ ...presence, door: { ...presence.door, extra: true } }),
  );
});

test("Door API chặn xác thực, CSRF, ownership, heartbeat, capability, OTA và đồng thời", async (t) => {
  const f = await fixture(t);
  rejection(
    await f.app.inject({
      method: "POST",
      url: route + "/unlock",
      payload: body,
    }),
    401,
    "UNAUTHORIZED",
  );
  rejection(
    await f.app.inject({
      method: "POST",
      url: route + "/unlock",
      payload: body,
      headers: { cookie: f.headers.cookie },
    }),
    403,
    "CSRF_INVALID",
  );
  const other = await login(f.app, "other_admin");
  rejection(await f.unlock(body, other.headers), 403, "FORBIDDEN");
  rejection(await f.history("", other.headers), 403, "FORBIDDEN");
  rejection(await f.unlock(), 409, "MQTT_OFFLINE"); // Retained.
  rejection(await f.lock(other.headers), 403, "FORBIDDEN");
  await f.heartbeat({ door: { proto_v: 1, enabled: true, state: "locked" } });
  rejection(await f.unlock(), 409, "DOOR_FIRMWARE_REQUIRED");
  rejection(await f.lock(), 409, "DOOR_FIRMWARE_REQUIRED");
  await f.heartbeat({ door: undefined });
  rejection(await f.unlock(), 409, "DOOR_DISABLED");
  await f.heartbeat({ door: { proto_v: 2, enabled: false, state: "locked" } });
  rejection(await f.unlock(), 409, "DOOR_DISABLED");
  await f.heartbeat();
  f.stale();
  rejection(await f.unlock(), 409, "MQTT_OFFLINE");
  await f.heartbeat({
    running_partition: "ota_0",
    app_version: "0.1.0",
    ota_state: "pending_verify",
  });
  rejection(await f.unlock(), 409, "OTA_PENDING_VERIFY");
  await f.heartbeat();
  const release = randomUUID(),
    job = randomUUID(),
    now = new Date(f.now());
  await f.owner.query(
    "INSERT INTO ota_releases(id,account_id,version,sha256,size) VALUES(?,?,'sim',?,304)",
    [release, f.account, "0".repeat(64)],
  );
  await f.owner.query(
    "INSERT INTO ota_jobs(id,release_id,device_id,boot_id,target_partition,issued_at,command_expires_at,expires_at) VALUES(?,?,?,?,'ota_1',?,?,?)",
    [
      job,
      release,
      device,
      boot,
      now,
      new Date(+now + 60000),
      new Date(+now + 360000),
    ],
  );
  rejection(await f.unlock(), 409, "OTA_BUSY");
  await f.owner.query("UPDATE ota_jobs SET status='failed' WHERE id=?", [job]);
  rejection(
    await f.unlock({ ...body, confirm: "mở" }),
    400,
    "DOOR_CONFIRMATION_REQUIRED",
  );
  rejection(
    await f.unlock({ ...body, duration_ms: 5001 }),
    400,
    "DOOR_DURATION_INVALID",
  );
  assert.equal(f.broker.commands.length, 0);
  const [accepted, busy] = await Promise.all([f.unlock(), f.unlock()]);
  assert.equal(accepted.statusCode, 202, accepted.body);
  rejection(busy, 409, "DOOR_BUSY");
  const id = accepted.json().id;
  await until(
    () =>
      f.broker.commands.length === 1 &&
      f.row(id).then((row) => row?.status === "sent"),
  );
  const [{ qos, retain, body: command }] = f.broker.commands as [
    (typeof f.broker.commands)[number],
  ];
  assert.equal(qos, 1);
  assert.equal(retain, false);
  assert.equal(command.command_id, id);
  assert.deepEqual(command.payload, {});
  assert.equal((await f.row(id))?.target_boot_id, boot);
  assert((await f.row(id))?.dispatched_at);
});

test("DL-07 Lệnh khóa cần CSRF và vẫn gửi được trong OTA", async (t) => {
  const f = await fixture(t);
  await f.heartbeat({
    running_partition: "ota_0", app_version: "0.1.0", ota_state: "busy",
    door: { proto_v: 2, enabled: true, state: "unlocked" },
  });
  rejection(await f.app.inject({
    method: "POST", url: route + "/lock", payload: {}, headers: { cookie: f.headers.cookie },
  }), 403, "CSRF_INVALID");
  const accepted = await f.lock();
  assert.equal(accepted.statusCode, 202, accepted.body);
  await until(() => f.broker.commands.length === 1);
  assert.equal(f.broker.commands[0]?.body.type, "door.lock");
  assert.deepEqual(f.broker.commands[0]?.body.payload, {});
});

test("Door API giới hạn 6 lệnh/phút và DB rollback trước publish", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  await f.owner
    .query(`CREATE TRIGGER reject_door_dispatch BEFORE UPDATE ON door_commands
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='lỗi dispatch thử'`);
  rejection(await f.unlock(), 503, "STORAGE_UNAVAILABLE");
  assert.deepEqual(
    await f.service.store.query("SELECT id FROM door_commands"),
    [],
  );
  assert.equal(f.broker.commands.length, 0);
  await f.owner.query("DROP TRIGGER reject_door_dispatch");
  for (let i = 0; i < 6; ++i) {
    const accepted = await f.unlock();
    assert.equal(accepted.statusCode, 202, accepted.body);
    const id = accepted.json().id;
    f.result(id, "triggered");
    await until(async () => (await f.row(id))?.status === "triggered");
  }
  rejection(await f.unlock(), 429, "DOOR_RATE_LIMITED");
  const first = (await f.history("?limit=5&offset=0")).json();
  const last = (await f.history("?limit=5&offset=5")).json();
  assert.equal(first.commands.length, 5);
  assert.equal(first.has_more, true);
  assert.equal(last.commands.length, 1);
  assert.equal(last.has_more, false);
  assert.deepEqual([...first.commands, ...last.commands], (await f.history()).json().commands);
  rejection(await f.history("?offset=-1"), 400, "INVALID_REQUEST");
  rejection(await f.history("?limit=101"), 400, "INVALID_REQUEST");
  f.moveClock(60001);
  assert.equal((await f.unlock({ confirm: "MO-CUA" })).statusCode, 202);
  await until(() => f.broker.commands.length === 7);
  assert.deepEqual(f.broker.commands[6]?.body.payload, {});
});

test("Door kết quả khớp boot và ID, quá hạn thành unconfirmed, không phát lại", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  const created = await f.unlock();
  assert.equal(created.statusCode, 202, created.body);
  const id = created.json().id;
  await until(async () => (await f.row(id))?.status === "sent");
  f.result(id, "completed", "old-boot");
  f.result(randomUUID(), "completed");
  f.result(id, "triggered");
  await until(async () => (await f.row(id))?.status === "triggered");
  const audit = await f.row(id);
  assert.equal(audit?.account_id, f.account);
  assert.equal(audit?.error_code, null);
  assert(audit?.issued_at && audit.dispatched_at && audit.finished_at && audit.triggered_at);
  await f.heartbeat({ door: { proto_v: 2, enabled: true, state: "unlocked" } });
  const second = await f.unlock();
  assert.equal(second.statusCode, 202);
  const next = second.json().id;
  await until(async () => (await f.row(next))?.status === "sent");
  f.moveClock(21000);
  await f.history();
  assert.equal((await f.row(next))?.status, "unconfirmed");
  assert.equal((await f.row(id))?.status, "triggered");
  f.result(next, "triggered");
  await until(async () => (await f.row(next))?.status === "triggered");
  assert.equal(f.broker.commands.length, 2);
});

test("Simulator MQTT phát triggered, completed và mã lỗi giả lập", async (t) => {
  const f = await fixture(t);
  for (const result of [undefined, "DOOR_DISABLED"] as const) {
    const sim = simulateMqttDoor(f.config, device, result);
    t.after(() => sim.client.end(true));
    await until(
      () =>
        f.service.mqtt?.state(device).online &&
        f.service.mqtt.state(device).boot_id === sim.boot,
    );
    const created = await f.unlock();
    assert.equal(created.statusCode, 202, created.body);
    const id = created.json().id;
    await until(async () => (await f.row(id))?.status === (result ? "failed" : "triggered"));
    assert.equal((await f.row(id))?.error_code, result ?? null);
    if (!result) {
      await until(() => f.service.mqtt?.state(device).door?.state === "unlocked");
      const history = (await f.history()).json();
      assert.equal(history.opened_by, "test_admin");
      assert.equal(history.commands[0].duration_ms, null);
      const locked = await f.lock();
      assert.equal(locked.statusCode, 202);
      await until(async () => (await f.row(locked.json().id))?.status === "completed");
      assert.equal((await f.row(locked.json().id))?.action, "lock");
      await until(() => f.service.mqtt?.state(device).door?.state === "locked");
      assert.equal((await f.history()).json().block_reason, "DOOR_COOLDOWN");
      assert.equal((await f.history("?offset=5")).json().block_reason, "DOOR_COOLDOWN");
    }
    sim.stop();
    await until(() => !sim.client.connected);
  }
});

test("MQTT-22 simulator nhận bản tin retained hợp lệ nhưng không kích cửa", async (t) => {
  const f = await fixture(t);
  const sim = simulateMqttDoor(f.config, device);
  t.after(() => sim.client.end(true));
  const topic = prefix + "/commands";
  const cmd = { v: 1, type: "door.unlock", command_id: "retained-1", device_id: device,
    target_boot_id: sim.boot, issued_at: stamp(Date.now()), command_expires_at: stamp(Date.now() + 9000), payload: {} };
  f.broker.retainCommand(topic, cmd);
  let seen = false;
  sim.client.on("message", (_, __, packet) => { seen ||= packet.retain; });
  await until(() => seen);
  f.broker.publish(topic, { ...cmd, command_id: "fresh-1" });
  await until(() => f.broker.results.some(r => r.command_id === "fresh-1"));
  assert.deepEqual(f.broker.results.map(r => [r.command_id, r.status]), [["fresh-1", "triggered"]]);
});

test("MQTT-16 giao lại lệnh sau hạn hoặc sang boot mới", async (t) => {
  const f = await fixture(t);
  const sim = simulateMqttDoor(f.config, device);
  t.after(() => sim.client.end(true));
  await until(() => f.service.mqtt?.state(device).boot_id === sim.boot);
  await new Promise<void>((resolve, reject) =>
    sim.client.end(false, {}, error => error ? reject(error) : resolve()),
  );
  const response = await f.unlock();
  assert.equal(response.statusCode, 202, response.body);
  const id = response.json().id;
  await until(() => f.broker.commands.length === 1);
  const { body: cmd, topic } = f.broker.commands[0]!;
  const rebooted = simulateMqttDoor(f.config, device);
  t.after(() => rebooted.client.end(true));
  await until(() => f.service.mqtt?.state(device).boot_id === rebooted.boot);
  f.broker.publish(topic, cmd);
  await until(() => f.broker.results.length === 1);
  assert.equal(f.broker.results[0]?.error_code, "wrong_boot_id");
  await new Promise<void>((resolve, reject) =>
    rebooted.client.end(false, {}, error => error ? reject(error) : resolve()),
  );
  await delay(Math.max(0, Date.parse(cmd.command_expires_at) - Date.now() + 50));
  sim.client.reconnect();
  await until(() => f.service.mqtt?.state(device).boot_id === sim.boot);
  f.broker.publish(topic, cmd);
  await until(() => f.broker.results.length === 2);
  assert.equal(f.broker.results[1]?.error_code, "expired");
  assert(f.broker.results.every(r => r.status === "failed"));
  await until(async () => (await f.row(id))?.status === "failed");
});
