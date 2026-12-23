import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import mariadb from "mariadb";
import mqtt, { type MqttClient } from "mqtt";
import { Store, StorageError } from "../src/store.ts";
import { FaceService } from "../src/face.ts";
import { databaseConfig } from "../src/db-config.ts";
import { applyUpgrade } from "../src/migrate.ts";
import { grantRuntime } from "../src/grant-runtime.ts";
import { createServer } from "../src/server.ts";
import { hash, secret } from "../src/protocol.ts";
import { stamp } from "../src/mqtt-protocol.ts";
import { simulateMqttFace } from "../src/simulate.ts";
import { testDatabase, ownerUrl } from "./database.ts";
import { testBroker } from "./mqtt-broker.ts";
import { login, openOwner, ownDevice, seedAccount } from "./admin-fixture.ts";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean | Promise<boolean>, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(15);
  }
  throw new Error("Hết thời gian chờ điều kiện kiểm thử Face Backend");
}

async function createFaceFixture(t: TestContext) {
  const broker = await testBroker();
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  let kitClient: MqttClient | undefined;
  t.after(async () => {
    await server?.app.close();
    kitClient?.end(true);
    await broker.close();
  });

  let now = Math.floor(Date.now() / 1000) * 1000;
  let mono = 1000;
  const database = await testDatabase(async (db) => {
    await seedAccount(db, "admin_a");
    await seedAccount(db, "admin_b");
  });

  kitClient = mqtt.connect({
    protocol: "mqtts",
    host: "localhost",
    port: broker.port,
    ca: broker.ca,
    rejectUnauthorized: true,
    clientId: "sim-face-kit",
    protocolVersion: 4,
    reconnectPeriod: 0,
  });
  const client = kitClient;
  const receivedCommands: { topic: string; body: Record<string, any> }[] = [];
  const receivedAcks: { topic: string; body: Record<string, any> }[] = [];
  client.on("message", (topic, bytes) => {
    const body = JSON.parse(bytes.toString("utf8"));
    if (topic.endsWith("/commands")) receivedCommands.push({ topic, body });
    if (topic.endsWith("/event-acks")) receivedAcks.push({ topic, body });
  });
  client.on("error", () => {});
  await new Promise<void>((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("error", reject);
  });
  await new Promise<void>((resolve, reject) =>
    client.subscribe(
      [
        "door/v1/devices/kit-face/commands",
        "door/v1/devices/kit-face/event-acks",
        "door/v1/devices/kit-legacy/commands",
        "door/v1/devices/kit-legacy/event-acks",
        "door/v1/devices/kit-b/commands",
        "door/v1/devices/kit-b/event-acks",
      ],
      { qos: 1 },
      (error) => (error ? reject(error) : resolve()),
    ),
  );

  server = await createServer({
    database,
    mqtt: {
      host: "localhost",
      port: broker.port,
      clientId: "backend-face-test",
      username: "backend-test",
      password: "synthetic-test-only",
      ca: broker.ca,
    },
    now: () => now,
    monotonic: () => mono,
  });

  const sessionA = await login(server.app, "admin_a");
  const sessionB = await login(server.app, "admin_b");

  const registerKit = async (deviceId: string, ownerAccountId: string) => {
    const owner = await openOwner(database);
    try {
      await owner.execute(
        "INSERT INTO devices(id,name,token_hash,paired) VALUES(?,?,?,1)",
        [deviceId, deviceId, hash(secret())],
      );
      await ownDevice(owner, ownerAccountId, deviceId);
    } finally {
      await owner.end();
    }
  };

  const publish = (topic: string, value: unknown, retain = false) =>
    new Promise<void>((resolve, reject) =>
      client.publish(
        topic,
        JSON.stringify(value),
        { qos: 1, retain },
        (error) => (error ? reject(error) : resolve()),
      ),
    );

  const sendPresence = (
    deviceId: string,
    bootId: string,
    face?: {
      epoch: number;
      generation: number;
      count?: number;
      health?: string;
      camera_ok?: boolean;
      proto_v?: number;
    },
    retain = false,
  ) => {
    const payload: Record<string, unknown> = {
      v: 1,
      device_id: deviceId,
      boot_id: bootId,
      status: "online",
      timestamp: stamp(now),
      running_partition: "ota_0",
      app_version: face ? "0.3.0" : "0.2.2",
      ota_state: "valid",
    };
    if (face) {
      payload.face = {
        proto_v: face.proto_v ?? 1,
        health: face.health ?? "healthy",
        count: face.count ?? 0,
        capacity: 32,
        epoch: face.epoch,
        generation: face.generation,
        camera_ok: face.camera_ok ?? true,
        outbox_pending: 0,
        outbox_dropped: 0,
      };
    }
    return publish(`door/v1/devices/${deviceId}/presence`, payload, retain);
  };

  // Chờ backend MQTT subscribe sẵn sàng.
  await until(async () => {
    await sendPresence("kit-probe", "boot-probe", undefined, false);
    return server!.service.mqtt!.state("kit-probe").online;
  });

  const api = (
    session: Awaited<ReturnType<typeof login>>,
    method: "GET" | "POST",
    url: string,
    payload?: object,
  ) =>
    server!.app.inject({
      method,
      url,
      headers: session.headers,
      payload,
    });

  return {
    database,
    server,
    simConfig: {
      host: "localhost",
      port: broker.port,
      username: "sim-face-kit",
      password: "synthetic-test-only",
      ca: broker.ca,
      clientId: "sim-face-kit",
    },
    sessionA,
    sessionB,
    registerKit,
    publish,
    sendPresence,
    receivedCommands,
    receivedAcks,
    api,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
      mono += ms;
    },
  };
}

test("FMA-BE-01 enroll 5 góc: mặc định multi_5 với proto_v 2, lưu 5 pose_tag, chặn sớm và sync giữ pose_tag", async (t) => {
  const f = await createFaceFixture(t);
  await f.registerKit("kit-face", f.sessionA.user.id);
  await f.registerKit("kit-legacy", f.sessionA.user.id);
  await f.sendPresence("kit-face", "boot-m1", {
    epoch: 7,
    generation: 5,
    count: 0,
    proto_v: 2,
  });
  await f.sendPresence("kit-legacy", "boot-l1", { epoch: 3, generation: 1 });
  await until(async () => {
    const a = await f.api(f.sessionA, "GET", "/api/kits/kit-face/face");
    const b = await f.api(f.sessionA, "GET", "/api/kits/kit-legacy/face");
    return (
      a.json().state?.last_known_epoch === 7 &&
      b.json().state?.last_known_epoch === 3
    );
  });
  const status = (
    await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")
  ).json();
  assert.equal(status.capability.supported, true);
  assert.equal(status.capability.proto_v, 2);
  const newUser = async (kit: string, name: string) => {
    const r = await f.api(f.sessionA, "POST", `/api/kits/${kit}/users`, {
      display_name: name,
    });
    assert.equal(r.statusCode, 201);
    return r.json().user_id as string;
  };
  const user = await newUser("kit-face", "Người năm góc");
  const enroll = (kit: string, body: Record<string, unknown>) =>
    f.api(f.sessionA, "POST", `/api/kits/${kit}/face/enroll`, body);

  for (const [body, error] of [
    [{ enroll_mode: "multi_5", capture_timeout_s: 91 }, "INVALID_REQUEST"],
    [{ enroll_mode: "single", capture_timeout_s: 61 }, "INVALID_REQUEST"],
    [{ enroll_mode: "multi_3" }, "INVALID_REQUEST"],
    [{ enroll_mode: "single" }, "MULTI_5_REQUIRED"],
  ] as const) {
    const r = await enroll("kit-face", {
      user_id: user,
      expected_epoch: 7,
      expected_generation: 5,
      ...body,
    });
    assert.equal(r.statusCode, 400, JSON.stringify(body));
    assert.equal(r.json().error, error);
  }

  const created = await enroll("kit-face", {
    user_id: user,
    expected_epoch: 7,
    expected_generation: 5,
  });
  assert.equal(created.statusCode, 202);
  assert.equal(created.json().enroll_mode, "multi_5");
  assert.equal(created.json().capture_timeout_s, 60);
  const commandId = created.json().id as string;
  await f.server.service.sweep();
  await until(() =>
    f.receivedCommands.some((c) => c.body.command_id === commandId),
  );
  const wire = f.receivedCommands.find(
    (c) => c.body.command_id === commandId,
  )!.body;
  assert.deepEqual(Object.keys(wire.payload).sort(), [
    "capture_timeout_s",
    "display_name",
    "enroll_mode",
    "expected_epoch",
    "expected_generation",
    "user_id",
  ]);
  assert.equal(wire.payload.enroll_mode, "multi_5");

  const poseTags = ["front", "left", "right", "up", "down"];
  await f.publish("door/v1/devices/kit-face/events", {
    v: 1,
    device_id: "kit-face",
    boot_id: "boot-m1",
    timestamp: stamp(f.now()),
    event_id: "boot-m1-1",
    type: "face.command_result",
    payload: {
      command_id: commandId,
      command_type: "face.enroll",
      outcome: "completed",
      error_code: null,
      template_id: 1,
      user_id: user,
      removed: null,
      store_health: "healthy",
      store_epoch: 7,
      generation: 6,
      count: 5,
      template_ids: [1, 2, 3, 4, 5],
      pose_tags: poseTags,
    },
  });
  await until(() =>
    f.receivedAcks.some((a) => a.body.event_id === "boot-m1-1"),
  );
  const enrolled = (
    await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")
  ).json();
  assert.deepEqual(
    enrolled.templates.map((x: { template_id: number; pose_tag: string }) => [
      x.template_id,
      x.pose_tag,
    ]),
    poseTags.map((tag, i) => [i + 1, tag]),
  );
  const done = enrolled.commands.find(
    (c: { id: string }) => c.id === commandId,
  );
  assert.equal(done.status, "completed");
  assert.equal(done.enroll_mode, "multi_5");
  assert.equal(done.result_template_id, 1);
  assert.equal(done.result_template_count, 5);

  // face.sync sau enroll 5 góc giữ pose_tag cũ; mẫu mới chỉ thấy qua catalog để NULL.
  const other = await newUser("kit-face", "Người một mẫu");
  const sync = await f.api(
    f.sessionA,
    "POST",
    "/api/kits/kit-face/face/sync",
    {},
  );
  assert.equal(sync.statusCode, 202);
  const syncId = sync.json().id as string;
  await f.server.service.sweep();
  await until(() =>
    f.receivedCommands.some((c) => c.body.command_id === syncId),
  );
  await f.publish("door/v1/devices/kit-face/events", {
    v: 1,
    device_id: "kit-face",
    boot_id: "boot-m1",
    timestamp: stamp(f.now()),
    event_id: "boot-m1-2",
    type: "face.catalog",
    payload: {
      command_id: syncId,
      store_health: "healthy",
      store_epoch: 7,
      generation: 7,
      next_template_id: 7,
      cursor: 0,
      next_cursor: null,
      items: [
        ...[1, 2, 3, 4, 5].map((id) => ({ template_id: id, user_id: user })),
        { template_id: 6, user_id: other },
      ],
    },
  });
  await until(() =>
    f.receivedAcks.some((a) => a.body.event_id === "boot-m1-2"),
  );
  const synced = (
    await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")
  ).json();
  assert.deepEqual(
    synced.templates.map((x: { pose_tag: string | null }) => x.pose_tag),
    [...poseTags, null],
  );

  // Chặn sớm theo số mẫu hiện có của người dùng và sức chứa kit.
  await f.sendPresence("kit-face", "boot-m1", {
    epoch: 7,
    generation: 7,
    count: 6,
    proto_v: 2,
  });
  const userLimit = await enroll("kit-face", {
    user_id: other,
    expected_epoch: 7,
    expected_generation: 7,
  });
  assert.equal(userLimit.statusCode, 409);
  assert.equal(userLimit.json().error, "USER_LIMIT");
  await f.sendPresence("kit-face", "boot-m1", {
    epoch: 7,
    generation: 7,
    count: 28,
    proto_v: 2,
  });
  const third = await newUser("kit-face", "Người thứ ba");
  await until(
    async () =>
      (await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")).json()
        .presence_face?.count === 28,
  );
  const full = await enroll("kit-face", {
    user_id: third,
    expected_epoch: 7,
    expected_generation: 7,
    enroll_mode: "multi_5",
  });
  assert.equal(full.statusCode, 409);
  assert.equal(full.json().error, "DATABASE_FULL");

  // Kit tự xóa kho (epoch 8): 5 dòng epoch 7 của `user` chưa được sync dọn
  // nhưng không còn trên kit, nên không được tính vào USER_LIMIT.
  await f.sendPresence("kit-face", "boot-m1", {
    epoch: 8,
    generation: 0,
    count: 0,
    proto_v: 2,
  });
  await until(
    async () =>
      (await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")).json()
        .presence_face?.epoch === 8,
  );
  const afterWipe = await enroll("kit-face", {
    user_id: user,
    expected_epoch: 8,
    expected_generation: 0,
  });
  assert.equal(afterWipe.statusCode, 202, afterWipe.body);

  // Kit proto_v 1: không hỗ trợ multi_5, mặc định single 5 khóa.
  const legacyUser = await newUser("kit-legacy", "Người kit cũ");
  const unsupported = await enroll("kit-legacy", {
    user_id: legacyUser,
    expected_epoch: 3,
    expected_generation: 1,
    enroll_mode: "multi_5",
  });
  assert.equal(unsupported.statusCode, 400);
  assert.equal(unsupported.json().error, "UNSUPPORTED_ENROLL_MODE");
  const single = await enroll("kit-legacy", {
    user_id: legacyUser,
    expected_epoch: 3,
    expected_generation: 1,
  });
  assert.equal(single.statusCode, 202);
  assert.equal(single.json().enroll_mode, "single");
  assert.equal(single.json().capture_timeout_s, 30);
  await f.server.service.sweep();
  await until(() =>
    f.receivedCommands.some((c) => c.body.command_id === single.json().id),
  );
  const legacyWire = f.receivedCommands.find(
    (c) => c.body.command_id === single.json().id,
  )!.body;
  assert.equal(Object.keys(legacyWire.payload).length, 5);
});

test("FMA-BE-03 simulator proto_v 2 nhận multi_5 và trả 5 ID kèm pose_tag đầu cuối", async (t) => {
  const f = await createFaceFixture(t);
  await f.registerKit("kit-sim", f.sessionA.user.id);
  const sim = simulateMqttFace(f.simConfig, "kit-sim", 2);
  t.after(() => sim.client.end(true));
  await until(
    () => f.server.service.mqtt!.state("kit-sim").face?.proto_v === 2,
  );
  const created = await f.api(f.sessionA, "POST", "/api/kits/kit-sim/users", {
    display_name: "Người mô phỏng",
  });
  const user = created.json().user_id as string;
  const enrolled = await f.api(f.sessionA, "POST", "/api/kits/kit-sim/face/enroll", {
    user_id: user,
    expected_epoch: 1,
    expected_generation: 0,
  });
  assert.equal(enrolled.statusCode, 202, enrolled.body);
  await f.server.service.sweep();
  await until(async () => {
    const r = (await f.api(f.sessionA, "GET", "/api/kits/kit-sim/face")).json();
    return r.templates.length === 5;
  });
  const status = (await f.api(f.sessionA, "GET", "/api/kits/kit-sim/face")).json();
  assert.deepEqual(
    status.templates.map((x: { pose_tag: string }) => x.pose_tag),
    ["front", "left", "right", "up", "down"],
  );
  assert.equal(status.commands[0].result_template_count, 5);
});

test("FMA-BE-02 DB v7 chưa chạy migration 008 → API Face fail-closed 503 FACE_SCHEMA_REQUIRED", async (t) => {
  const database = await testDatabase(
    async (db) => {
      await seedAccount(db, "v7_admin");
    },
    { schemaVersion: 7 },
  );
  await assert.rejects(createServer({ database }), /TOTP_SCHEMA_REQUIRED/);
  const store = await Store.open(database);
  t.after(() => store.close());
  const face = new FaceService(store, Date.now, () => {});
  await assert.rejects(
    face.getKitFaceStatus("v7_admin", "kit-v7", undefined),
    /FACE_SCHEMA_REQUIRED/,
  );
});

test("B5.3-DB-01 nâng cấp v5→v7 giữ dữ liệu cũ, chịu DDL bị ngắt giữa chừng và runtime không có quyền DELETE", async () => {
  const database = await testDatabase(
    async (db) => {
      await seedAccount(db, "upgrade_admin");
      await db.query(
        "INSERT INTO devices(id,name,token_hash,paired) VALUES('kit-v5','Kit v5',?,1)",
        [hash(secret())],
      );
      await db.query(
        `INSERT INTO device_events(device_id,event_id,boot_id,event_type,payload)
         VALUES('kit-v5','boot-old-1','boot-old','device.test','{"source":"portal","seq":1}')`,
      );
    },
    { schemaVersion: 5 },
  );

  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(database)),
    multipleStatements: true,
  });
  try {
    // Mô phỏng DDL nâng v6 bị ngắt giữa chừng sau khi tạo 1 bảng, chưa ghi schema_migrations=6.
    await owner.query(`
      CREATE TABLE IF NOT EXISTS device_face_state (
        device_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
        last_known_epoch BIGINT UNSIGNED NOT NULL DEFAULT 0,
        last_known_generation BIGINT UNSIGNED NOT NULL DEFAULT 0,
        last_health VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'healthy',
        last_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        rollback_detected_at DATETIME(3) NULL,
        rollback_observed_epoch BIGINT UNSIGNED NULL,
        rollback_observed_generation BIGINT UNSIGNED NULL,
        rollback_cleared_at DATETIME(3) NULL,
        rollback_cleared_by_account_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE RESTRICT,
        FOREIGN KEY(rollback_cleared_by_account_id) REFERENCES admin_accounts(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const oldEvents = await owner.query("SELECT * FROM device_events");
    await applyUpgrade(owner);
    await grantRuntime(
      owner,
      String(databaseConfig(database).database),
      "kit_test_app",
    );

    const versions = (
      await owner.query("SELECT version FROM schema_migrations ORDER BY version")
    ).map((r: { version: number }) => r.version);
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.deepEqual(
      await owner.query("SELECT * FROM device_events"),
      oldEvents,
    );
  } finally {
    await owner.end();
  }

  const store = await Store.open(database);
  try {
    assert.equal(store.schemaVersion, 12);
    // Tài khoản runtime có thể INSERT + soft-delete bằng UPDATE trên face_templates.
    await store.query(
      `INSERT INTO face_templates(device_id,store_epoch,template_id,user_id,status)
       VALUES('kit-v5',1,1,'00000000-0000-4000-8000-000000000001','active')`,
    );
    await store.query(
      `UPDATE face_templates SET status='deleted',deleted_at=CURRENT_TIMESTAMP(3)
       WHERE device_id='kit-v5' AND store_epoch=1 AND template_id=1`,
    );
    // Tuyệt đối không có quyền DELETE/TRUNCATE/DDL trên mọi bảng mới v6.
    for (const sql of [
      "DELETE FROM face_templates",
      "DELETE FROM device_users",
      "DELETE FROM device_face_state",
      "DELETE FROM face_commands",
      "DELETE FROM face_events",
      "DELETE FROM event_dedup",
      "TRUNCATE face_templates",
      "UPDATE event_dedup SET event_type='x'",
      "UPDATE face_events SET score=0",
    ]) {
      await assert.rejects(store.query(sql), /STORAGE_UNAVAILABLE/, sql);
    }
  } finally {
    await store.close();
  }
});

test("B5.3-ACID-02 lỗi DB trước COMMIT không ACK; mất ACK retry idempotent; xung đột payload ghi MQTT_EVENT_CONFLICT không ACK", async (t) => {
  const f = await createFaceFixture(t);
  await f.registerKit("kit-face", f.sessionA.user.id);
  await f.sendPresence("kit-face", "boot-face-1", { epoch: 1, generation: 1, count: 1 });
  await until(() => f.server.service.mqtt!.state("kit-face").online);

  const eventPayload = {
    v: 1,
    device_id: "kit-face",
    boot_id: "boot-face-1",
    timestamp: null,
    event_id: "boot-face-1-1",
    type: "face.recognized",
    payload: {
      user_id: "00000000-0000-4000-8000-000000000001",
      template_id: 1,
      score: 0.85,
      margin: 0.21,
      store_epoch: 1,
      generation: 1,
      seq: 1,
    },
  };

  // Presence đổi trong RAM trước khi transaction heartbeat kết thúc.
  await f.server.service.run(async () => {});

  // 1. Tiêm lỗi DB tạm thời trước COMMIT → tuyệt đối KHÔNG gửi event-acks.
  const origTx = f.server.service.store.transaction.bind(f.server.service.store);
  let failOnce = true;
  f.server.service.store.transaction = (async (op: () => Promise<any>) => {
    if (failOnce) {
      failOnce = false;
      throw new StorageError();
    }
    return origTx(op);
  }) as typeof f.server.service.store.transaction;

  await f.publish("door/v1/devices/kit-face/events", eventPayload);
  await until(() =>
    f.server.service.events.some((e) => e.event === "MQTT_STORAGE_ERROR"),
  );
  await delay(60);
  assert.equal(f.receivedAcks.length, 0, "Lỗi DB trước COMMIT không được phát ACK");

  // 2. Kit retry cùng event_id → COMMIT thành công và phát event-acks.
  await f.publish("door/v1/devices/kit-face/events", eventPayload);
  await until(() => f.receivedAcks.length === 1);
  assert.equal(f.receivedAcks[0]!.body.event_id, "boot-face-1-1");
  assert.equal(f.receivedAcks[0]!.body.status, "accepted");

  // 3. Mất ACK sau COMMIT → Kit gửi lại cùng event_id + cùng payload → không nhân đôi hàng và nhận lại ACK.
  await f.publish("door/v1/devices/kit-face/events", eventPayload);
  await until(() => f.receivedAcks.length === 2);
  const eventsCount = await f.server.service.store.query<{ n: number }>(
    "SELECT COUNT(*) AS n FROM face_events WHERE device_id='kit-face' AND event_id='boot-face-1-1'",
  );
  assert.equal(Number(eventsCount[0]?.n), 1);

  // 4. Cùng event_id nhưng payload khác → ghi MQTT_EVENT_CONFLICT, KHÔNG phát ACK.
  const conflicting = {
    ...eventPayload,
    payload: { ...eventPayload.payload, score: 0.99 },
  };
  await f.publish("door/v1/devices/kit-face/events", conflicting);
  await until(() =>
    f.server.service.events.some(
      (e) => e.device_id === "kit-face" && e.event === "MQTT_EVENT_CONFLICT",
    ),
  );
  await delay(60);
  assert.equal(f.receivedAcks.length, 2, "Xung đột event_id không được phát ACK");
});

test("B5.3-CONC-03 STALE_STATE, phát hiện lùi kho và tự đối soát 10 mẫu qua hai lệnh face.sync", async (t) => {
  const f = await createFaceFixture(t);
  await f.registerKit("kit-face", f.sessionA.user.id);
  await f.sendPresence("kit-face", "boot-f1", { epoch: 7, generation: 5, count: 1 });
  await until(async () => {
    const r = await f.api(f.sessionA, "GET", "/api/kits/kit-face/face");
    return r.statusCode === 200 && r.json().state?.last_known_epoch === 7;
  });

  // Tạo user thuộc kit-face.
  const createdUser = await f.api(f.sessionA, "POST", "/api/kits/kit-face/users", {
    display_name: "Nguyễn Văn A",
  });
  assert.equal(createdUser.statusCode, 201);
  const userId = createdUser.json().user_id as string;

  // 1. Tab cũ gửi expected_epoch/expected_generation lệch → HTTP 409 STALE_STATE.
  const stale = await f.api(f.sessionA, "POST", "/api/kits/kit-face/face/enroll", {
    user_id: userId,
    expected_epoch: 7,
    expected_generation: 4,
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error, "STALE_STATE");

  // 2. Kit báo generation lùi (7, 3) → STORE_ROLLBACK_DETECTED và khóa mọi lệnh sửa kho.
  await f.sendPresence("kit-face", "boot-f1", { epoch: 7, generation: 3, count: 1 });
  await until(() =>
    f.server.service.events.some(
      (e) => e.device_id === "kit-face" && e.event === "STORE_ROLLBACK_DETECTED",
    ),
  );
  const blockedByRollback = await f.api(
    f.sessionA,
    "POST",
    "/api/kits/kit-face/face/enroll",
    { user_id: userId, expected_epoch: 7, expected_generation: 5 },
  );
  assert.equal(blockedByRollback.statusCode, 409);
  assert.equal(blockedByRollback.json().error, "STORE_ROLLBACK_DETECTED");

  // Quản trị viên xác minh mở khóa rollback.
  const cleared = await f.api(
    f.sessionA,
    "POST",
    "/api/kits/kit-face/face/acknowledge-rollback",
    {},
  );
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json().last_known_epoch, 7);
  assert.equal(cleared.json().last_known_generation, 3);

  // 3. Gửi lệnh enroll hợp lệ ở (7, 3) → dispatcher gửi MQTT → quá hạn result_expires_at → unconfirmed.
  const enrollRes = await f.api(
    f.sessionA,
    "POST",
    "/api/kits/kit-face/face/enroll",
    {
      user_id: userId,
      expected_epoch: 7,
      expected_generation: 3,
      capture_timeout_s: 10,
    },
  );
  assert.equal(enrollRes.statusCode, 202);
  const enrollCmdId = enrollRes.json().id as string;
  await f.server.service.sweep();
  await until(() =>
    f.receivedCommands.some((c) => c.body.command_id === enrollCmdId),
  );

  // Tiến đồng hồ quá result_expires_at (10s + 30s = 40s) → chuyển unconfirmed, chặn gửi mù.
  f.advance(41_000);
  await f.sendPresence("kit-face", "boot-f1", { epoch: 7, generation: 3, count: 1 });
  await f.server.service.sweep();

  const statusAfterTimeout = await f.api(f.sessionA, "GET", "/api/kits/kit-face/face");
  assert.equal(statusAfterTimeout.json().sync_required, true);
  assert.equal(statusAfterTimeout.json().commands[0].status, "unconfirmed");

  const blockedByUnconfirmed = await f.api(
    f.sessionA,
    "POST",
    "/api/kits/kit-face/face/enroll",
    { user_id: userId, expected_epoch: 7, expected_generation: 3 },
  );
  assert.equal(blockedByUnconfirmed.statusCode, 409);
  assert.equal(blockedByUnconfirmed.json().error, "FACE_SYNC_REQUIRED");

  // 4. Chạy face.sync nhiều trang (2 trang) để đối soát face_templates và giải tỏa unconfirmed.
  await f.server.service.store.query(
    `INSERT INTO face_templates(device_id,store_epoch,template_id,user_id,status)
     VALUES('kit-face',7,99,?,'active')`,
    [userId],
  );
  const syncRes = await f.api(f.sessionA, "POST", "/api/kits/kit-face/face/sync", {});
  assert.equal(syncRes.statusCode, 202);
  const syncCmdId = syncRes.json().id as string;
  await f.server.service.sweep();
  await until(() =>
    f.receivedCommands.some((c) => c.body.command_id === syncCmdId),
  );

  const longUserId = "b".repeat(64);
  await f.publish("door/v1/devices/kit-face/events", {
    v: 1,
    device_id: "kit-face",
    boot_id: "boot-f1",
    timestamp: stamp(f.now()),
    event_id: "boot-f1-10",
    type: "face.catalog",
    payload: {
      command_id: syncCmdId,
      store_health: "healthy",
      store_epoch: 7,
      generation: 4,
      next_template_id: 11,
      cursor: 0,
      next_cursor: 8,
      items: Array.from({ length: 8 }, (_, i) => ({
        template_id: i + 1,
        user_id: userId,
      })),
    },
  });
  await until(() => f.receivedAcks.some((a) => a.body.event_id === "boot-f1-10"));
  await until(() => f.receivedCommands.some((c) =>
    c.body.type === "face.sync" && c.body.payload.cursor === 8,
  ));
  const next = f.receivedCommands.find((c) =>
    c.body.type === "face.sync" && c.body.payload.cursor === 8,
  )!.body;
  assert.notEqual(next.command_id, syncCmdId);
  assert.equal(next.target_boot_id, "boot-f1");
  const partial = (await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")).json();
  const firstPage = partial.commands.find((c: { id: string }) => c.id === syncCmdId);
  assert.equal(firstPage.status, "completed");
  assert.equal(firstPage.result_epoch, 7);
  assert.equal(firstPage.result_generation, 4);
  assert.ok(firstPage.finished_at);
  assert.equal(partial.sync_required, true);
  assert.equal(partial.templates[0].template_id, 99);

  await f.publish("door/v1/devices/kit-face/events", {
    v: 1,
    device_id: "kit-face",
    boot_id: "boot-f1",
    timestamp: stamp(f.now()),
    event_id: "boot-f1-11",
    type: "face.catalog",
    payload: {
      command_id: next.command_id,
      store_health: "healthy",
      store_epoch: 7,
      generation: 4,
      next_template_id: 11,
      cursor: 8,
      next_cursor: null,
      items: [
        { template_id: 9, user_id: userId },
        { template_id: 10, user_id: longUserId },
      ],
    },
  });

  await until(async () => {
    const r = await f.api(f.sessionA, "GET", "/api/kits/kit-face/face");
    return r.json().sync_required === false && r.json().templates.length === 10;
  });

  const synced = (await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")).json();
  assert.deepEqual(
    synced.templates.map((item: { template_id: number }) => item.template_id),
    Array.from({ length: 10 }, (_, i) => i + 1),
    "Chỉ còn 10 mẫu trong catalog sau khi bỏ mẫu 99 cũ",
  );
  assert.equal(synced.templates[0].display_name, "Nguyễn Văn A");
  assert.equal(synced.templates[9].user_id, longUserId);
  await f.publish("door/v1/devices/kit-face/events", {
    v: 1,
    device_id: "kit-face",
    boot_id: "boot-f1",
    event_id: "boot-f1-12",
    type: "face.recognized",
    timestamp: null,
    payload: {
      user_id: longUserId, template_id: 10, store_epoch: 7, generation: 4,
      score: 0.85, margin: null, seq: 12,
    },
  });
  await until(() => f.receivedAcks.some((a) => a.body.event_id === "boot-f1-12"));
  const feed = (await f.api(f.sessionA, "GET", "/api/kits/kit-face/face/events")).json();
  assert.equal(feed.events[0].user_id, longUserId);
  assert.equal(feed.events[0].occurred_at, null);
});

test("B5.4 xóa trắng cần đúng mã kit và stamp, nhận từ chối sớm qua MQTT results", async (t) => {
  const f = await createFaceFixture(t);
  const deviceId = "kit-face";
  const path = `/api/kits/${deviceId}/face`;
  await f.registerKit(deviceId, f.sessionA.user.id);
  await f.sendPresence(deviceId, "boot-wipe", {
    epoch: 7, generation: 3, count: 1, health: "legacy_migration_required",
  });
  await until(() => f.server.service.mqtt!.state(deviceId).face?.epoch === 7);

  const body = { expected_epoch: 7, expected_generation: 3, allow_recovery: true };
  const wrongId = await f.api(f.sessionA, "POST", `${path}/wipe`, { ...body, confirm: "KIT-FACE" });
  assert.equal(wrongId.statusCode, 400);
  assert.equal(wrongId.json().error, "WIPE_CONFIRMATION_REQUIRED");
  const stale = await f.api(f.sessionA, "POST", `${path}/wipe`, {
    ...body, confirm: deviceId, expected_generation: 2,
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error, "STALE_STATE");

  const queued = await f.api(f.sessionA, "POST", `${path}/wipe`, { ...body, confirm: deviceId });
  assert.equal(queued.statusCode, 202, queued.body);
  const commandId = queued.json().id;
  await until(() => f.receivedCommands.some((c) => c.body.command_id === commandId));
  const sent = f.receivedCommands.find((c) => c.body.command_id === commandId)!.body;
  assert.equal(sent.type, "face.wipe");
  assert.deepEqual(sent.payload, body);
  await f.publish(`door/v1/devices/${deviceId}/results`, {
    v: 1,
    device_id: deviceId,
    boot_id: "boot-wipe",
    command_id: commandId,
    type: "face.wipe",
    status: "failed",
    error_code: "outbox_full",
    timestamp: null,
  });
  await until(async () => {
    const snapshot = await f.api(f.sessionA, "GET", path);
    const command = snapshot.json().commands.find((c: { id: string }) => c.id === commandId);
    return command.status === "failed" && command.error_code === "outbox_full";
  });
});

test("B5.3-OWN-04 cách ly phạm vi danh bạ theo kit và thu hồi device_owners khi lệnh pending → OWNER_REVOKED không gửi MQTT", async (t) => {
  const f = await createFaceFixture(t);
  await f.registerKit("kit-face", f.sessionA.user.id);
  await f.registerKit("kit-b", f.sessionB.user.id);
  await f.sendPresence("kit-face", "boot-a1", { epoch: 2, generation: 1, count: 0 });
  await f.sendPresence("kit-b", "boot-b1", { epoch: 2, generation: 1, count: 0 });
  await until(
    () =>
      f.server.service.mqtt!.state("kit-face").online &&
      f.server.service.mqtt!.state("kit-b").online,
  );

  // Tài khoản A tạo user trên kit-face.
  const userARes = await f.api(f.sessionA, "POST", "/api/kits/kit-face/users", {
    display_name: "Người dùng Kit A",
  });
  assert.equal(userARes.statusCode, 201);
  const userAId = userARes.json().user_id as string;

  // Tài khoản B không thể xem danh bạ kit-face (403 FORBIDDEN).
  const forbiddenList = await f.api(f.sessionB, "GET", "/api/kits/kit-face/users");
  assert.equal(forbiddenList.statusCode, 403);

  // Tài khoản B không thể dùng userAId trên kit-b (404 USER_NOT_FOUND).
  const crossKitEnroll = await f.api(f.sessionB, "POST", "/api/kits/kit-b/face/enroll", {
    user_id: userAId,
    expected_epoch: 2,
    expected_generation: 1,
  });
  assert.equal(crossKitEnroll.statusCode, 404);
  assert.equal(crossKitEnroll.json().error, "USER_NOT_FOUND");

  // Tài khoản A tạo lệnh enroll (pending) rồi bị thu hồi quyền sở hữu device_owners trước khi dispatcher gửi.
  const pendingRes = await f.api(f.sessionA, "POST", "/api/kits/kit-face/face/enroll", {
    user_id: userAId,
    expected_epoch: 2,
    expected_generation: 1,
  });
  assert.equal(pendingRes.statusCode, 202);
  const pendingCmdId = pendingRes.json().id as string;

  const owner = await openOwner(f.database);
  try {
    await owner.execute(
      "DELETE FROM device_owners WHERE account_id=? AND device_id='kit-face'",
      [f.sessionA.user.id],
    );
  } finally {
    await owner.end();
  }

  // Chạy dispatcher → phải đánh dấu failed/OWNER_REVOKED và KHÔNG publish MQTT.
  await f.server.service.sweep();
  await delay(60);
  assert.equal(
    f.receivedCommands.some((c) => c.body.command_id === pendingCmdId),
    false,
    "Không được gửi MQTT sau khi thu hồi device_owners",
  );
  const [cmdRow] = await f.server.service.store.query(
    "SELECT status,error_code FROM face_commands WHERE id=?",
    [pendingCmdId],
  );
  assert.equal(cmdRow?.status, "failed");
  assert.equal(cmdRow?.error_code, "OWNER_REVOKED");
});

test("B5.3-COMPAT-05 tương thích ngược kit 0.2.2 và xóa capability ngay khi B5 rollback về presence thiếu face", async (t) => {
  const f = await createFaceFixture(t);
  await f.registerKit("kit-legacy", f.sessionA.user.id);
  await f.registerKit("kit-face", f.sessionA.user.id);

  // 1. Kit 0.2.2 không có object face.
  await f.sendPresence("kit-legacy", "boot-old-1", undefined);
  await until(() => f.server.service.mqtt!.state("kit-legacy").online);

  // LCD display.set vẫn hoạt động bình thường trên kit 0.2.2.
  const lcdRes = await f.sessionA.admin("devices/kit-legacy/display", {
    request_id: "lcd-compat-1",
    text: "Xin chào 0.2.2",
  });
  assert.equal(lcdRes.statusCode, 200);

  // device.test vẫn hoạt động bình thường và nhận ACK qua event_dedup.
  await f.publish("door/v1/devices/kit-legacy/events", {
    v: 1,
    event_id: "boot-old-1-1",
    device_id: "kit-legacy",
    boot_id: "boot-old-1",
    type: "device.test",
    timestamp: null,
    payload: { source: "portal", seq: 1 },
  });
  await until(() =>
    f.receivedAcks.some(
      (a) =>
        a.topic === "door/v1/devices/kit-legacy/event-acks" &&
        a.body.event_id === "boot-old-1-1",
    ),
  );

  // Lệnh Face trên kit 0.2.2 bị từ chối với 409 FACE_UNSUPPORTED.
  const legacySync = await f.api(f.sessionA, "POST", "/api/kits/kit-legacy/face/sync", {});
  assert.equal(legacySync.statusCode, 409);
  assert.equal(legacySync.json().error, "FACE_UNSUPPORTED");

  // 2. Kit B5 có capability Face, sau đó rollback về heartbeat 0.2.2 thiếu face → capability bị xóa ngay.
  await f.sendPresence("kit-face", "boot-b5-1", { epoch: 1, generation: 1, count: 0 });
  await until(() => f.server.service.mqtt!.state("kit-face").face?.proto_v === 1);
  const beforeRollback = (await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")).json();
  assert.equal(beforeRollback.capability.supported, true);

  await f.sendPresence("kit-face", "boot-b5-1", undefined);
  await until(() => f.server.service.mqtt!.state("kit-face").face === undefined);
  const afterRollback = (await f.api(f.sessionA, "GET", "/api/kits/kit-face/face")).json();
  assert.equal(afterRollback.capability.supported, false);

  const syncAfterRollback = await f.api(
    f.sessionA,
    "POST",
    "/api/kits/kit-face/face/sync",
    {},
  );
  assert.equal(syncAfterRollback.statusCode, 409);
  assert.equal(syncAfterRollback.json().error, "FACE_UNSUPPORTED");
});

async function enrollWithoutInterval(t: TestContext) {
  // Đóng băng riêng interval để sweep định kỳ không che lỗi thiếu onResponse.
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = await createFaceFixture(t);
  await f.registerKit("kit-face", f.sessionA.user.id);
  await f.sendPresence("kit-face", "boot-post", { epoch: 7, generation: 3 });
  const path = "/api/kits/kit-face";
  await until(async () =>
    (await f.api(f.sessionA, "GET", path + "/face")).json().state?.last_known_epoch === 7,
  );
  const user = await f.api(f.sessionA, "POST", path + "/users", {
    display_name: "Người thử",
  });
  assert.equal(user.statusCode, 201);
  const result = await f.api(f.sessionA, "POST", path + "/face/enroll", {
    user_id: user.json().user_id,
    expected_epoch: 7,
    expected_generation: 3,
    capture_timeout_s: 30,
  });
  assert.equal(result.statusCode, 202);
  return { f, id: result.json().id };
}

test("POST enroll gửi MQTT trong 500 ms khi chưa tới lượt sweep định kỳ", async (t) => {
  const { f, id } = await enrollWithoutInterval(t);
  await until(() => f.receivedCommands.some((c) => c.body.command_id === id), 500);
});

test("GET face status chỉ đọc: lệnh quá hạn chỉ đổi trạng thái khi sweep", async (t) => {
  const { f, id } = await enrollWithoutInterval(t);
  await until(() => f.receivedCommands.some((c) => c.body.command_id === id));
  const status = async () =>
    (
      await f.server.service.store.query<{ status: string }>(
        "SELECT status FROM face_commands WHERE id=?",
        [id],
      )
    )[0]?.status;
  // Kit nhận lệnh trước khi server ghi 'sent' (callback PUBACK chạy bất đồng bộ).
  await until(async () => (await status()) === "sent");
  const before = "sent";

  // capture_timeout_s 30 + 30 s chờ kết quả → quá result_expires_at.
  f.advance(61_000);
  const read = await f.api(f.sessionA, "GET", "/api/kits/kit-face/face");
  assert.equal(read.statusCode, 200);
  assert.equal(await status(), before);

  await f.server.service.sweep();
  assert.equal(await status(), "unconfirmed");
});
