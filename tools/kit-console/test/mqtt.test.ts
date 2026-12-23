import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import mqtt, { type MqttClient } from "mqtt";
import { createServer } from "../src/server.ts";
import { login, openOwner, ownDevice, seedAccount } from "./admin-fixture.ts";
import { hash, secret } from "../src/protocol.ts";
import { testDatabase, ownerUrl } from "./database.ts";
import { testBroker } from "./mqtt-broker.ts";
import mariadb from "mariadb";
import { databaseConfig } from "../src/db-config.ts";
// @ts-expect-error Simulator JavaScript D2.2 được dùng trực tiếp trong test.
import { createKit } from "../../mqtt-d22/kit.mjs";
import {
  mqttObject,
  mqttText,
  deviceTestEvent,
  eventAck,
  parseDoorCommand,
  parseEventAck,
} from "../src/mqtt-protocol.ts";
import { mqttConfigFromEnv } from "../src/mqtt-config.ts";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 300; ++i) {
    if (await check()) return;
    await delay(10);
  }
  throw new Error("Hết thời gian chờ kiểm thử MQTT");
}
async function fixture(t: TestContext, denySubscription = false) {
  const broker = await testBroker();
  if (denySubscription) broker.deny();
  let app: Awaited<ReturnType<typeof createServer>> | undefined;
  let kitClient: MqttClient | undefined;
  t.after(async () => {
    await app?.app.close();
    kitClient?.end(true);
    await broker.close();
  });
  let now = Math.floor(Date.now() / 1000) * 1000,
    mono = 0,
    flushes = 0,
    auto = false;
  const database = await testDatabase(seedAccount);
  const config = {
    host: "localhost",
    port: broker.port,
    clientId: "backend-worker-1",
    username: "backend-test",
    password: "SENTINEL-MQTT-PW-7f3a",
    ca: broker.ca,
  };
  kitClient = mqtt.connect({
    protocol: "mqtts",
    host: "localhost",
    port: broker.port,
    ca: broker.ca,
    rejectUnauthorized: true,
    clientId: "sim-kit-01",
    protocolVersion: 4,
    reconnectPeriod: 0,
  });
  const client = kitClient;
  const receivedEventAcks: Record<string, unknown>[] = [];
  client.on("message", (topic, bytes) => {
    if (topic === "door/v1/devices/kit-01/event-acks")
      receivedEventAcks.push(JSON.parse(bytes.toString()));
  });
  client.on("error", () => {});
  await new Promise<void>((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("error", reject);
  });
  await new Promise<void>((resolve, reject) =>
    client.subscribe(
      ["door/v1/devices/kit-01/commands", "door/v1/devices/kit-01/event-acks"],
      { qos: 1 },
      (error) => (error ? reject(error) : resolve()),
    ),
  );
  const kit = createKit({
    device: "kit-01",
    boot: "boot-a",
    now: () => now,
    synced: () => true,
    flush: () => {
      ++flushes;
    },
  });
  client.on("message", (topic, bytes) => {
    if (auto)
      void kit.receive(topic, bytes).then((result: unknown) => {
        if (result)
          client.publish(
            "door/v1/devices/kit-01/results",
            JSON.stringify(result),
            { qos: 1 },
          );
      });
  });
  const publish = (topic: string, value: unknown, retain = false) =>
    new Promise<void>((resolve, reject) =>
      client.publish(
        topic,
        JSON.stringify(value),
        { qos: 1, retain },
        (error) => (error ? reject(error) : resolve()),
      ),
    );
  const heartbeat = () =>
    publish("door/v1/devices/kit-01/presence", kit.presence("online"), true);
  await heartbeat(); // Retained tồn tại trước khi Backend subscribe.
  app = await createServer({
    database,
    mqtt: config,
    now: () => now,
    monotonic: () => mono,
  });
  const server = app;
  const { admin, user } = await login(server.app);
  const register = async (device = "kit-01", pair = true) => {
    const owner = await openOwner(database);
    try {
      await owner.execute(
        "INSERT INTO devices(id,name,token_hash,paired) VALUES(?,?,?,?)",
        [device, device, hash(secret()), Number(pair)],
      );
      await ownDevice(owner, user.id, device);
    } finally {
      await owner.end();
    }
  };
  await register();
  if (denySubscription)
    await until(() =>
      server.service.events.some(
        (e) => e.event === "MQTT_SUBSCRIPTION_REJECTED",
      ),
    );
  else
    await until(
      () => server.service.mqtt!.state("kit-01").boot_id === "boot-a",
    );
  const send = (
    request: string,
    text: unknown = "Xin chào Việt Nam",
    device = "kit-01",
  ) => admin(`devices/${device}/display`, { request_id: request, text });
  const command = (request: string) =>
    server.service.store.displayCommand("kit-01", request);
  const result = (
    id: string,
    extra: Record<string, unknown> = {},
    topicDevice = "kit-01",
  ) =>
    publish(`door/v1/devices/${topicDevice}/results`, {
      v: 1,
      device_id: "kit-01",
      boot_id: "boot-a",
      command_id: id,
      status: "flushed",
      error_code: null,
      timestamp: new Date(now).toISOString().replace(".000Z", "Z"),
      ...extra,
    });
  return {
    ...server,
    receivedEventAcks,
    broker,
    database,
    config,
    admin,
    send,
    command,
    result,
    publish,
    register,
    enableSimulator: () => {
      auto = true;
    },
    flushes: () => flushes,
    heartbeat: async () => {
      await heartbeat();
      await until(() => server.service.mqtt!.state("kit-01").online);
    },
    advance: (ms: number) => {
      now += ms;
      mono += ms;
    },
    now: () => now,
  };
}

test("MQB01 API → transaction/outbox → broker TLS/simulator D2.2 → flushed; PUBACK chỉ sent", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.send("retained-only")).statusCode, 409);
  await f.heartbeat();
  f.broker.hold(true);
  const response = await f.send("first", "Xin cha\u0300o Việt Nam");
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "pending");
  const id = response.json().command_id;
  await until(() => f.broker.commands.length === 1);
  assert.equal((await f.command("first"))?.status, "pending");
  assert.equal(f.broker.commands[0]!.qos, 1);
  assert.equal(f.broker.commands[0]!.retain, false);
  const outbox = (
    await f.service.store.query(
      "SELECT command_id,CAST(payload AS CHAR) AS payload FROM mqtt_command_outbox WHERE command_id=?",
      [id],
    )
  )[0]!;
  assert.equal(JSON.parse(outbox.payload).payload.text, "Xin chào Việt Nam");
  assert.equal(JSON.parse(outbox.payload).target_boot_id, "boot-a");
  assert.equal(
    Date.parse(JSON.parse(outbox.payload).expires_at) -
      Date.parse(JSON.parse(outbox.payload).issued_at),
    10000,
  );
  assert(Buffer.byteLength(outbox.payload) <= 1024);
  f.broker.release();
  await until(async () => (await f.command("first"))?.status === "sent");
  assert.equal(
    (
      await f.service.store.query(
        "SELECT acknowledged_at FROM device_commands WHERE id=?",
        [id],
      )
    )[0]!.acknowledged_at,
    null,
  );
  await f.result(id);
  await until(async () => (await f.command("first"))?.status === "flushed");
  assert.equal(
    (
      await f.service.store.query(
        "SELECT status FROM device_commands WHERE id=?",
        [id],
      )
    )[0]!.status,
    "acknowledged",
  );
  const status = await f.admin("devices/kit-01/commands/first");
  assert.equal(status.json().status, "flushed");
  assert(!status.body.includes("SENTINEL-MQTT-PW-7f3a"));
  f.broker.hold(false);
  f.enableSimulator();
  assert.equal((await f.send("simulated")).statusCode, 200);
  await until(async () => (await f.command("simulated"))?.status === "flushed");
  assert.equal(f.flushes(), 1);
  const rejected = await f.app.inject({
    method: "POST",
    url: "/api/v1/register",
    payload: { device_id: "unprovisioned" },
  });
  assert.equal(rejected.statusCode, 403);
  assert.equal(rejected.json().error, "MQTT_REGISTRATION_DISABLED");
  assert.equal(await f.service.store.get("unprovisioned"), undefined);
  const snapshot = (await f.admin("devices")).json();
  assert.equal(snapshot.devices[0].online, true);
  const body = JSON.stringify(snapshot);
  for (const credential of [
    f.config.username,
    f.config.password,
    f.config.clientId,
  ])
    assert(!body.includes(credential));
  assert.doesNotMatch(body, /token_hash|code_hash|password_hash|mqtts?:\/\//);
});

test("MQB02 results sai topic/boot/schema, failed, trùng và kết quả muộn không đảo trạng thái", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  const id = (await f.send("negative")).json().command_id;
  await until(async () => (await f.command("negative"))?.status === "sent");
  await f.result(id, { boot_id: "wrong-boot" });
  await f.result(id, {}, "kit-02");
  await f.result(id, { error_code: "not_valid" });
  await delay(50);
  assert.equal((await f.command("negative"))?.status, "sent");
  await f.result(id, { status: "failed", error_code: "display_error" });
  await until(async () => (await f.command("negative"))?.status === "failed");
  const failed = await f.admin("devices/kit-01/commands/negative");
  assert.equal(failed.json().error_code, "display_error");
  await f.result(id);
  await delay(40);
  assert.equal((await f.command("negative"))?.status, "failed");
  const timeoutId = (await f.send("deadline")).json().command_id;
  await until(async () => (await f.command("deadline"))?.status === "sent");
  f.advance(10000);
  await f.service.sweep();
  assert.equal((await f.command("deadline"))?.status, "timed_out");
  await f.result(timeoutId);
  await delay(40);
  assert.equal((await f.command("deadline"))?.status, "timed_out");
  assert.equal(
    (
      await f.service.store.query(
        "SELECT status FROM device_commands WHERE id=?",
        [timeoutId],
      )
    )[0]!.status,
    "expired",
  );
});

test("MQB03 retained/stale/offline, auth/claim/disabled và chuẩn hóa text", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.send("retained")).statusCode, 409);
  await f.heartbeat();
  assert.equal((await f.send("live")).statusCode, 200);
  f.advance(45000);
  assert.equal(f.service.mqtt!.state("kit-01").presence, "stale");
  assert.equal((await f.send("stale")).statusCode, 409);
  await f.heartbeat();
  await f.publish("door/v1/devices/kit-01/presence", {
    v: 1,
    device_id: "kit-01",
    boot_id: "old-boot",
    status: "offline",
    timestamp: null,
  });
  await delay(20);
  assert.equal(f.service.mqtt!.state("kit-01").online, true);
  await f.publish("door/v1/devices/kit-01/presence", {
    v: 1,
    device_id: "kit-01",
    boot_id: "boot-a",
    status: "offline",
    timestamp: null,
  });
  await until(() => !f.service.mqtt!.state("kit-01").online);
  assert.equal((await f.send("offline")).statusCode, 409);
  await f.heartbeat();
  for (const text of [
    "",
    "\u00a0\u3000",
    "x\n",
    "x\u007f",
    "\ud800",
    "ế".repeat(43),
  ])
    assert.equal((await f.send("bad-text", text)).statusCode, 400);
  assert.equal(
    (
      await f.app.inject({
        method: "POST",
        url: "/api/admin/devices/kit-01/display",
        payload: { request_id: "forbidden", text: "x" },
        headers: { cookie: "kit_admin_session=invalid" },
      })
    ).statusCode,
    401,
  );
  const foreign = await f.admin(
    "devices/kit-01/display",
    { request_id: "foreign", text: "x" },
    { host: "other.invalid", origin: "https://other.invalid" },
  );
  assert.equal(foreign.statusCode, 403);
  assert.equal(foreign.json().error, "ORIGIN_INVALID");
  await f.register("kit-02", false);
  assert.equal((await f.send("other", "x", "kit-02")).statusCode, 409);
  await f.service.store.query(
    "UPDATE devices SET status='disabled' WHERE id='kit-01'",
  );
  assert.equal((await f.send("disabled")).statusCode, 409);
  await f.service.store.query(
    "UPDATE devices SET status='active' WHERE id='kit-01'",
  );
  const revokedId = (await f.send("revoked-command")).json().command_id;
  assert.equal((await f.admin("devices/kit-01/reset", {})).statusCode, 200);
  assert.equal((await f.command("revoked-command"))?.status, "failed");
  assert.equal(
    (await f.admin("devices/kit-01/commands/revoked-command")).json().status,
    "failed",
  );
  assert.equal(
    (
      await f.service.store.query(
        "SELECT error_code FROM device_commands WHERE id=?",
        [revokedId],
      )
    )[0]!.error_code,
    "REVOKED",
  );
  await f.result(revokedId);
  await delay(40);
  assert.equal((await f.command("revoked-command"))?.status, "failed");
  assert.equal((await f.send("after-revoke")).statusCode, 409);
});

test("MQB04 rollback outbox lỗi giữ transaction nguyên tử; runtime không sửa payload", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  // DDL chỉ trên database fixture mới. Ép INSERT outbox thất bại để kiểm tra rollback.
  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(f.database)),
    multipleStatements: true,
  });
  t.after(() => owner.end());
  await owner.query(`CREATE TRIGGER reject_outbox BEFORE INSERT ON mqtt_command_outbox
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Lỗi giả lập test'`);
  assert.equal((await f.send("rollback")).statusCode, 503);
  assert.equal(
    (
      await f.service.store.query(
        "SELECT * FROM device_commands WHERE request_id='rollback'",
      )
    ).length,
    0,
  );
  assert.equal(
    (await f.service.store.query("SELECT * FROM mqtt_command_outbox")).length,
    0,
  );
  assert.equal(f.broker.commands.length, 0);
  await assert.rejects(
    f.service.store.query("UPDATE mqtt_command_outbox SET payload='{}'"),
    /STORAGE_UNAVAILABLE/,
  );
  await assert.rejects(
    f.service.store.query("DELETE FROM mqtt_command_outbox"),
    /STORAGE_UNAVAILABLE/,
  );
});

test("MQB05 restart không replay lệnh hết hạn hoặc đã phát; duplicate không thêm outbox", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  const first = await f.send("restart");
  await until(async () => (await f.command("restart"))?.status === "sent");
  const duplicate = await f.send("restart");
  assert.equal(duplicate.json().command_id, first.json().command_id);
  assert.equal((await f.send("restart", "Khác")).statusCode, 409);
  assert.equal(
    (await f.service.store.query("SELECT * FROM mqtt_command_outbox")).length,
    1,
  );
  f.advance(10000);
  await f.app.close();
  const restarted = await createServer({
    database: f.database,
    mqtt: f.config,
    now: f.now,
  });
  t.after(() => restarted.app.close());
  await until(
    () => restarted.service.mqtt!.state("kit-01").boot_id === "boot-a",
  );
  assert.equal(restarted.service.mqtt!.state("kit-01").online, false);
  await f.publish(
    "door/v1/devices/kit-01/presence",
    {
      v: 1,
      device_id: "kit-01",
      boot_id: "boot-a",
      status: "online",
      timestamp: null,
    },
    true,
  );
  await until(() => restarted.service.mqtt!.state("kit-01").online);
  await restarted.service.sweep();
  await delay(100);
  assert.equal(f.broker.commands.length, 1);
  assert.equal(
    (await restarted.service.store.displayCommand("kit-01", "restart"))?.status,
    "timed_out",
  );
});

test("MQB06 parser chặt, UTF-8 lỗi/khóa trùng và cấu hình TLS an toàn", () => {
  assert.throws(() => mqttObject(Buffer.from('{"v":1,"\\u0076":1}'), ["v"]));
  assert.throws(() => mqttObject(Buffer.from([0xff]), ["v"]));
  assert.throws(() => mqttObject(Buffer.from(" ".repeat(1025)), []));
  assert.equal(mqttText("a\u0300"), "à");
  assert.equal(mqttConfigFromEnv({}), undefined);
  assert.throws(() =>
    mqttConfigFromEnv({ KIT_MQTT_ENABLED: "1", KIT_MQTT_HOST: "mqtts://bad" }),
  );
});

test("MQB07 SUBACK QoS 0 bị từ chối, chưa cho gửi lệnh", async (t) => {
  const f = await fixture(t, true);
  await f.publish(
    "door/v1/devices/kit-01/presence",
    {
      v: 1,
      device_id: "kit-01",
      boot_id: "boot-a",
      status: "online",
      timestamp: null,
    },
    true,
  );
  assert.equal((await f.send("denied-subscription")).statusCode, 409);
  assert.equal(f.broker.commands.length, 0);
});

test("MQB08 TLS sai hostname hoặc không có CA bị từ chối", async (t) => {
  const broker = await testBroker();
  t.after(() => broker.close());
  for (const wrongHost of [false, true]) {
    const client = mqtt.connect({
      protocol: "mqtts",
      host: wrongHost ? broker.host : "localhost",
      port: broker.port,
      rejectUnauthorized: true,
      reconnectPeriod: 0,
      connectTimeout: 1000,
      ...(wrongHost ? { ca: broker.ca } : {}),
    });
    await new Promise<void>((resolve, reject) => {
      client.once("connect", () => {
        client.end(true);
        reject(new Error("TLS không được phép chấp nhận"));
      });
      client.once("error", (error: Error & { code?: string }) => {
        client.end(true);
        try {
          if (wrongHost)
            assert.equal(error.code, "ERR_TLS_CERT_ALTNAME_INVALID");
          else
            assert(
              [
                "DEPTH_ZERO_SELF_SIGNED_CERT",
                "SELF_SIGNED_CERT_IN_CHAIN",
              ].includes(error.code ?? ""),
            );
          resolve();
        } catch (failure) {
          reject(failure);
        }
      });
    });
  }
});

test("MQB09 timeout PUBACK đóng outbox MQTT.js, reconnect không phát lại lệnh hết hạn", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  f.broker.hold(true);
  const id = (await f.send("no-puback")).json().command_id;
  await until(() => f.broker.commands.length === 1);
  f.advance(10000);
  await f.service.sweep();
  assert.equal((await f.command("no-puback"))?.status, "timed_out");
  assert(f.service.events.some((e) => e.event === "MQTT_PUBACK_TIMEOUT"));
  await until(() => f.broker.backendIds.length >= 2 && f.broker.backendReady());
  await f.heartbeat();
  await f.service.sweep();
  assert.equal(f.broker.commands.length, 1);
  assert(f.broker.backendIds.every((id) => id === "backend-worker-1"));
  await f.result(id);
  await delay(40);
  assert.equal((await f.command("no-puback"))?.status, "timed_out");
});

test("MQB10 results tới trước PUBACK vẫn giữ flushed sau callback publish", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  f.broker.hold(true);
  const id = (await f.send("early-result")).json().command_id;
  await until(() => f.broker.commands.length === 1);
  await f.result(id);
  await until(
    async () => (await f.command("early-result"))?.status === "flushed",
  );
  f.broker.release();
  await until(
    async () =>
      !!(
        await f.service.store.query(
          "SELECT sent_at FROM device_commands WHERE id=?",
          [id],
        )
      )[0]!.sent_at,
  );
  assert.equal((await f.command("early-result"))?.status, "flushed");
});

test("MQB11 offline chặn ngay cả khi queue SQL đã đầy", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  const owner = await mariadb.createConnection(
    databaseConfig(ownerUrl(f.database)),
  );
  try {
    await owner.beginTransaction();
    await owner.query("SELECT id FROM devices WHERE id='kit-01' FOR UPDATE");
    for (let i = 0; i < 260; ++i)
      await f.publish("door/v1/devices/kit-01/presence", {
        v: 1,
        device_id: "kit-01",
        boot_id: "boot-a",
        status: "online",
        timestamp: null,
      });
    await until(() =>
      f.service.events.some((e) => e.event === "MQTT_QUEUE_FULL"),
    );
    await f.publish("door/v1/devices/kit-01/presence", {
      v: 1,
      device_id: "kit-01",
      boot_id: "boot-a",
      status: "offline",
      timestamp: null,
    });
    await until(() => f.service.mqtt!.state("kit-01").presence === "offline");
    assert.equal(f.service.mqtt!.state("kit-01").online, false);
  } finally {
    await owner.rollback();
    await owner.end();
  }
});

function testEvent(event_id: string, extra: Record<string, unknown> = {}) {
  return {
    v: 1,
    event_id,
    device_id: "kit-01",
    boot_id: "boot-a",
    type: "device.test",
    timestamp: null,
    payload: { source: "portal", seq: 1 },
    ...extra,
  };
}

test("MQE01 gửi cùng event_id 3 lần: một hàng DB, ACK sau commit và event feed có guard", async (t) => {
  const f = await fixture(t);
  // Không cần presence trực tiếp: sự kiện cũ có thể retry sau reconnect.
  assert.equal(f.service.mqtt!.state("kit-01").online, false);
  const owner = await mariadb.createConnection(
    databaseConfig(ownerUrl(f.database)),
  );
  try {
    for (let i = 1; i <= 3; ++i) {
      await f.publish("door/v1/devices/kit-01/events", testEvent("dedup-1"));
      await until(() => f.receivedEventAcks.length === i);
      assert.equal(
        (await owner.query("SELECT COUNT(*) AS n FROM device_events"))[0].n,
        1,
      );
    }
    assert.equal(f.broker.eventAcks.length, 3);
    const ack = f.broker.eventAcks[0]!;
    assert.equal(ack.qos, 1);
    assert.equal(ack.retain, false);
    assert.deepEqual(
      Object.keys(ack.body).sort(),
      ["v", "device_id", "event_id", "status", "timestamp"].sort(),
    );
    assert.equal(ack.body.status, "accepted");
    assert.equal(ack.body.event_id, "dedup-1");
    assert(Buffer.byteLength(JSON.stringify(ack.body)) <= 512);
    const feed = await f.admin("devices/kit-01/events");
    assert.equal(feed.statusCode, 200);
    assert.equal(feed.json().events.length, 1);
    assert.deepEqual(feed.json().events[0].payload, {
      source: "portal",
      seq: 1,
    });
    assert.equal((await f.admin("device-events")).json().events.length, 1);
    assert.equal(
      (await f.app.inject("/api/admin/device-events")).statusCode,
      401,
    );
  } finally {
    await owner.end();
  }
});

test("MQE02 lỗi INSERT DB không phát event-acks và không lưu hàng", async (t) => {
  const f = await fixture(t);
  const owner = await mariadb.createConnection(
    databaseConfig(ownerUrl(f.database)),
  );
  try {
    await owner.query(`CREATE TRIGGER fail_device_event BEFORE INSERT ON device_events
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Lỗi thử DB sự kiện'`);
    await f.publish("door/v1/devices/kit-01/events", testEvent("db-error"));
    await until(() =>
      f.service.events.some((e) => e.event === "MQTT_STORAGE_ERROR"),
    );
    assert.equal(f.broker.eventAcks.length, 0);
    assert.equal(f.receivedEventAcks.length, 0);
    assert.equal(
      (
        await f.service.store.query("SELECT COUNT(*) AS n FROM device_events")
      )[0]!.n,
      0,
    );
  } finally {
    await owner.end();
  }
});

test("MQE03 commit xong mất ACK rồi retry: ACK lại, không thêm hàng DB", async (t) => {
  const f = await fixture(t);
  f.broker.dropEventAcks(true);
  await f.publish("door/v1/devices/kit-01/events", testEvent("lost-ack"));
  await until(() => f.broker.eventAcks.length === 1);
  assert.equal(f.receivedEventAcks.length, 0);
  assert.equal(
    (await f.service.store.query("SELECT COUNT(*) AS n FROM device_events"))[0]!
      .n,
    1,
  );
  f.broker.dropEventAcks(false);
  await f.publish("door/v1/devices/kit-01/events", testEvent("lost-ack"));
  await until(() => f.receivedEventAcks.length === 1);
  assert.equal(
    (await f.service.store.query("SELECT COUNT(*) AS n FROM device_events"))[0]!
      .n,
    1,
  );
});

test("MQE04 trùng ID khác nội dung/boot, sai topic, chưa claim hoặc retained đều không ACK", async (t) => {
  const f = await fixture(t);
  await f.publish("door/v1/devices/kit-01/events", testEvent("conflict"));
  await until(() => f.receivedEventAcks.length === 1);
  for (const extra of [
    { boot_id: "boot-b" },
    { timestamp: "2026-11-23T10:00:00Z" },
    { payload: { source: "portal", seq: 2 } },
  ])
    await f.publish(
      "door/v1/devices/kit-01/events",
      testEvent("conflict", extra),
    );
  await f.publish("door/v1/devices/kit-02/events", testEvent("wrong-topic"));
  await f.register("kit-02", false);
  await f.publish(
    "door/v1/devices/kit-02/events",
    testEvent("unclaimed", { device_id: "kit-02" }),
  );
  f.broker.publish(
    "door/v1/devices/kit-01/events",
    testEvent("retained"),
    true,
  );
  await until(() =>
    f.service.events.some((e) => e.event === "MQTT_EVENT_REJECTED"),
  );
  await delay(60);
  assert.equal(f.broker.eventAcks.length, 1);
  assert.equal(
    (await f.service.store.query("SELECT COUNT(*) AS n FROM device_events"))[0]!
      .n,
    1,
  );
  await f.service.store.query(
    "UPDATE devices SET status='disabled' WHERE id='kit-01'",
  );
  await f.publish("door/v1/devices/kit-01/events", testEvent("disabled"));
  await delay(40);
  assert.equal(f.broker.eventAcks.length, 1);
});

test("MQE05 parser sự kiện chặt và ACK đúng hợp đồng giới hạn", () => {
  const parse = (value: unknown) =>
    deviceTestEvent(Buffer.from(JSON.stringify(value)), "kit-01");
  assert.equal(
    parse(testEvent("edge", { payload: { source: "uart", seq: 2147483647 } }))
      .payload.seq,
    2147483647,
  );
  for (const seq of [0, -1, 1.5, 2147483648, "1", null])
    assert.throws(() =>
      parse(testEvent("seq", { payload: { source: "portal", seq } })),
    );
  for (const source of ["face", ["portal"], null])
    assert.throws(() =>
      parse(testEvent("source", { payload: { source, seq: 1 } })),
    );
  for (const extra of [
    { v: 2 },
    { type: "access.granted" },
    { event_id: "bad\n" },
    { timestamp: "2026-02-30T10:00:00Z" },
    { payload: { source: "portal", seq: 1, other: true } },
  ])
    assert.throws(() => parse(testEvent("bad", extra)));
  const duplicate = JSON.stringify(testEvent("dup")).replace(
    '"seq":1',
    '"seq":1,"seq":1',
  );
  assert.throws(() => deviceTestEvent(Buffer.from(duplicate), "kit-01"));
  const ack = JSON.parse(
    eventAck("kit-01", "event-1", Date.parse("2026-11-23T10:00:00Z")),
  );
  assert.deepEqual(ack, {
    v: 1,
    device_id: "kit-01",
    event_id: "event-1",
    status: "accepted",
    timestamp: "2026-11-23T10:00:00Z",
  });
});

test("TB-E01..03 TLS 100 quyết định, mất kết nối 5 s, phát lại và kit cũ", async (t) => {
  const f = await fixture(t);
  const db = await openOwner(f.database);
  t.after(() => db.end());
  const user = "00000000-0000-4000-8000-000000000011";
  const [account] = await db.query("SELECT id FROM admin_accounts");
  await db.query("INSERT INTO users(id,display_name) VALUES(?,'Thử')", [user]);
  await db.query(
    "INSERT INTO device_users(device_id,user_id,created_by_account_id) VALUES('kit-01',?,?)",
    [user, account.id],
  );
  await db.query(
    "INSERT INTO face_templates(device_id,store_epoch,template_id,user_id) VALUES('kit-01',1,1,?)",
    [user],
  );
  await db.query(
    "INSERT INTO device_door_settings(device_id,auto_unlock_enabled) VALUES('kit-01',1)",
  );
  await db.query(
    "INSERT INTO access_permissions(device_id,user_id) VALUES('kit-01',?)",
    [user],
  );
  const base = () => ({
    v: 1,
    device_id: "kit-01",
    boot_id: "boot-a",
    timestamp: new Date(f.now()).toISOString().replace(".000Z", "Z"),
  });
  const send = (path: string, body: object) =>
    f.publish("door/v1/devices/kit-01/" + path, body);
  const announce = async (modern: boolean) => {
    await send("presence", {
      ...base(),
      status: "online",
      door: { proto_v: 2, enabled: true, state: "locked" },
      face: {
        proto_v: 2,
        health: "healthy",
        count: 1,
        capacity: 32,
        epoch: 1,
        generation: 4,
        camera_ok: true,
        outbox_pending: 0,
        outbox_dropped: 0,
        ...(modern ? { access_notice: 1 } : {}),
      },
    });
    await until(() => {
      const live = f.service.mqtt!.state("kit-01");
      return (
        live.online &&
        !!live.face &&
        live.face.access_notice === (modern ? 1 : undefined)
      );
    });
  };
  const latency: number[] = [];
  const acks = f.receivedEventAcks;
  const commands = f.broker.commands;
  for (let seq = 1; seq <= 102; seq++) {
    const modern = seq <= 100;
    const grant = seq % 2 === 1;
    f.advance(12000);
    await announce(modern);
    await db.query("UPDATE access_permissions SET status=?", [
      grant ? "active" : "revoked",
    ]);
    const event = {
      ...base(),
      event_id: "boot-a-" + seq,
      type: "face.recognized",
      payload: {
        user_id: user,
        template_id: 1,
        score: 0.9,
        margin: 0.3,
        store_epoch: 1,
        generation: 4,
        seq,
      },
    };
    const before = acks.length;
    const started = performance.now();
    await send("events", event);
    await until(() => acks.length > before);
    if (modern) latency.push(performance.now() - started);
    const ack = acks[before]!;
    assert.deepEqual(
      parseEventAck(Buffer.from(JSON.stringify(ack)), "kit-01"),
      ack,
    );
    assert.equal(ack.event_id, event.event_id);
    assert.equal(ack.status, "accepted");
    assert.equal(
      ack.access,
      modern ? (grant ? "granted" : "denied") : undefined,
    );
    assert.equal(
      ack.deny_reason,
      modern && !grant ? "PERMISSION_DENIED" : undefined,
    );
    assert.equal(commands.length, Math.ceil(seq / 2));
    if (grant) {
      const cmd = commands.at(-1)!.body;
      assert.equal(
        cmd.payload.face_event_id,
        modern ? event.event_id : undefined,
      );
      const parsed = parseDoorCommand(
        Buffer.from(JSON.stringify(cmd)),
        "kit-01",
        "boot-a",
        f.now(),
      );
      assert.ok(parsed.ok);
      assert.equal(parsed.faceEventId, modern ? event.event_id : undefined);
      await send("results", {
        ...base(),
        type: "door.unlock",
        command_id: cmd.command_id,
        status: "triggered",
        error_code: null,
      });
    }
    if (seq === 49) {
      await f.broker.disconnectBackend();
      for (let i = 0; i < 100 && !f.broker.backendReady(); i++)
        await delay(100);
      assert.ok(f.broker.backendReady());
      await announce(true);
      await send("events", event);
      await until(() => acks.length === before + 2);
      assert.deepEqual(acks.at(-1), ack);
      assert.equal(commands.length, 25);
    }
  }
  assert.equal(acks.length, 103);
  assert.equal((await db.query("SELECT id FROM door_commands")).length, 51);
  latency.sort((a, b) => a - b);
  assert.equal(latency.length, 100);
  console.log("TB-E01 p50=%d ms p95=%d ms", latency[49], latency[94]);
  assert.ok(latency[94]! < 1500);
});

test("MQTT-02/29 backend từ chối CA lạ, chứng chỉ hết hạn và CONNACK lỗi", async (t) => {
  for (const mode of [undefined, "expired", "deny-login"] as const) {
    const broker = await testBroker(mode);
    t.after(() => broker.close());
    const password = "SENTINEL-MQTT-PW-7f3a";
    const { app, service } = await createServer({
      database: await testDatabase(seedAccount),
      mqtt: { host: "localhost", port: broker.port, clientId: "backend-worker-1",
        username: "backend-test", password, ca: mode ? broker.ca : undefined },
    });
    try {
      await until(() => service.events.some(e => e.event === "MQTT_CONNECTION_ERROR"));
      assert.equal(broker.backendIds.length, mode === "deny-login" ? 1 : 0);
      assert.equal(broker.commands.length, 0);
      const { admin } = await login(app);
      const response = await admin("devices");
      assert.equal(response.statusCode, 200);
      assert(!JSON.stringify([response.body, service.events]).includes(password));
    } finally {
      await app.close();
    }
  }
});

test("MQTT-26 mất broker chặn API, nối lại cần heartbeat mới", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  const outage = f.broker.disconnectBackend();
  await until(() => !f.service.mqtt!.state("kit-01").online);
  assert.equal((await f.admin("devices")).json().devices[0].online, false);
  assert.equal((await f.send("during-outage")).statusCode, 409);
  await outage;
  await until(f.broker.backendReady);
  assert(!f.service.mqtt!.state("kit-01").online);
  await f.heartbeat();
  f.enableSimulator();
  assert.equal((await f.send("after-outage")).statusCode, 200);
  await until(async () => (await f.command("after-outage"))?.status === "flushed");
});

test("MQTT-27 restart trước PUBACK không phát lại command cũ", async (t) => {
  const f = await fixture(t);
  await f.heartbeat();
  f.broker.hold(true);
  await f.send("before-puback");
  await until(() => f.broker.commands.length === 1);
  await f.app.close();
  const restarted = await createServer({ database: f.database, mqtt: f.config, now: f.now });
  t.after(() => restarted.app.close());
  await until(() => restarted.service.mqtt!.state("kit-01").boot_id === "boot-a");
  await f.publish("door/v1/devices/kit-01/presence", {
    v: 1, device_id: "kit-01", boot_id: "boot-a", status: "online", timestamp: null,
  });
  await until(() => restarted.service.mqtt!.state("kit-01").online);
  await restarted.service.sweep();
  await delay(100);
  assert.equal(f.broker.commands.length, 1);
});

test("MQTT-20 sai kit không cập nhật presence, kết quả hoặc ACK", async (t) => {
  const f = await fixture(t);
  await f.register("kit-02");
  await f.heartbeat();
  const id = (await f.send("cross-device")).json().command_id;
  await until(async () => (await f.command("cross-device"))?.status === "sent");
  for (const device_id of ["kit-02", "KIT-01", "kit-01 "]) {
    await f.publish("door/v1/devices/kit-01/presence",
      { v: 1, device_id, status: "online", boot_id: "wrong", timestamp: null });
    await f.result(id, { device_id });
    await f.publish("door/v1/devices/kit-01/events", testEvent("other-event", { device_id }));
  }
  await f.publish("door/v1/devices/kit-01/events", testEvent("valid-event"));
  await until(() => f.broker.eventAcks.length > 0);
  assert.deepEqual(f.broker.eventAcks.map(a => a.body.event_id), ["valid-event"]);
  assert.equal(f.service.mqtt!.state("kit-01").boot_id, "boot-a");
  assert.equal(f.service.mqtt!.state("kit-02").boot_id, undefined);
  assert.equal((await f.command("cross-device"))?.status, "sent");
});
