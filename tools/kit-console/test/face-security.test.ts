import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import mqtt from "mqtt";
import { stamp } from "../src/mqtt-protocol.ts";
import { hash, secret } from "../src/protocol.ts";
import { KitService } from "../src/service.ts";
import { Store } from "../src/store.ts";
import { openOwner, ownDevice, seedAccount } from "./admin-fixture.ts";
import { testDatabase } from "./database.ts";

const start = Date.parse("2026-12-13T01:00:00Z");
const device = "kit-security";
const boot = "boot-sec";
const user = "00000000-0000-4000-8000-000000000011";
const base = {
  v: 1,
  device_id: device,
  boot_id: boot,
  timestamp: stamp(start),
};
const recognized = {
  ...base,
  event_id: boot + "-1",
  type: "face.recognized",
  payload: {
    user_id: user,
    template_id: 1,
    score: 0.89,
    margin: 0.2,
    store_epoch: 1,
    generation: 4,
    seq: 1,
  },
};
const topic = "door/v1/devices/" + device;

// Chỉ thay lớp truyền MQTT. Vẫn chạy parser, hàng đợi, transaction và quyền SQL runtime.
async function fixture(t: TestContext) {
  let clock = start;
  const database = await testDatabase(async (db) => {
    await seedAccount(db);
    await db.query(
      "INSERT INTO devices(id,name,token_hash,paired) VALUES(?,?,?,1)",
      [device, "Kit thử", hash(secret())],
    );
    await db.query("INSERT INTO users(id,display_name) VALUES(?,?)", [
      user,
      "Người thử",
    ]);
    const [a] = await db.query("SELECT id FROM admin_accounts");
    await ownDevice(db, a.id, device);
    await db.query(
      "INSERT INTO device_users(device_id,user_id,created_by_account_id) VALUES(?,?,?)",
      [device, user, a.id],
    );
    await db.query(
      "INSERT INTO face_templates(device_id,store_epoch,template_id,user_id) VALUES(?,1,1,?)",
      [device, user],
    );
    await db.query(
      "INSERT INTO device_door_settings(device_id,auto_unlock_enabled) VALUES(?,1)",
      [device],
    );
    await db.query(
      "INSERT INTO access_permissions(device_id,user_id) VALUES(?,?)",
      [device, user],
    );
  });
  const db = await openOwner(database);
  t.after(async () => {
    await db.end();
  });
  const [account] = await db.query("SELECT id FROM admin_accounts");
  const now = () => clock;
  const store = await Store.open(database, { now });
  t.after(async () => {
    await store.close();
  });
  const packets: {
    path: string;
    wire: string;
    body: Record<string, unknown>;
    options: unknown;
  }[] = [];
  type Puback = (error?: Error) => void;
  let deferred: Puback | undefined;
  let hold = false;
  const client = Object.assign(new EventEmitter(), {
    connected: true,
    end() {},
    subscribe(filters: string[], options: unknown, done: Function) {
      done(
        null,
        filters.map((topic) => ({ topic, qos: 1 })),
      );
    },
    publish(path: string, body: string, options: unknown, done: Puback) {
      packets.push({ path, wire: body, body: JSON.parse(body), options });
      if (hold && path === topic + "/commands") deferred = done;
      else done();
    },
  });
  t.mock.method(mqtt, "connect", () => client);
  const service = new KitService(
    store,
    now,
    5000,
    {
      host: "localhost",
      port: 0,
      username: "",
      password: "",
      clientId: "fake",
    },
    now,
  );
  t.after(() => service.mqtt!.close());
  client.emit("connect");
  function emit(kind: string, body: unknown, retain = false) {
    client.emit(
      "message",
      topic + "/" + kind,
      Buffer.from(JSON.stringify(body)),
      { qos: 1, retain },
    );
  }
  async function receive(kind: string, body: unknown, retain = false) {
    emit(kind, body, retain);
    // Callback publish có thể xếp thêm tác vụ ghi trạng thái vào hàng đợi.
    await service.run(async () => {});
    await service.run(async () => {});
  }
  const presence = {
    ...base,
    status: "online",
    door: { proto_v: 2, enabled: true, state: "locked" },
    face: {
      proto_v: 1,
      health: "healthy",
      count: 1,
      capacity: 32,
      epoch: 1,
      generation: 4,
      camera_ok: true,
      outbox_pending: 0,
      outbox_dropped: 0,
    },
  };
  await receive("presence", presence);
  assert.equal(service.mqtt!.state(device).online, true);
  const send = (body: unknown = recognized, retain = false) =>
    receive("events", body, retain);
  const commands = () => packets.filter((p) => p.path === topic + "/commands");
  const acks = () => packets.filter((p) => p.path === topic + "/event-acks");
  async function audit() {
    const rows = await db.query(
      "SELECT result,deny_reason,door_command_id FROM access_events WHERE device_id=? AND face_event_id=?",
      [device, recognized.event_id],
    );
    assert.equal(rows.length, 1, "Phải có đúng một quyết định cho sự kiện");
    return rows[0];
  }
  async function denied(reason: string) {
    assert.equal(commands().length, 0, "Không được phát lệnh mở cửa");
    assert.equal((await db.query("SELECT id FROM door_commands")).length, 0);
    const row = await audit();
    assert.equal(row.result, "denied");
    assert.equal(row.deny_reason, reason);
    assert.equal(row.door_command_id, null);
    assert.equal(acks().length, 1);
  }
  async function granted() {
    const sent = commands();
    assert.equal(sent.length, 1);
    const row = await audit();
    assert.equal(row.result, "granted");
    assert.equal((await db.query("SELECT id FROM door_commands")).length, 1);
    assert.equal(sent[0]!.body.command_id, row.door_command_id);
    assert.equal(sent[0]!.body.type, "door.unlock");
    assert.equal(sent[0]!.body.target_boot_id, boot);
    assert.deepEqual(sent[0]!.options, { qos: 1, retain: false });
  }
  async function command() {
    const rows = await db.query("SELECT * FROM door_commands");
    assert.equal(rows.length, 1);
    const decision = await audit();
    assert.equal(rows[0].id, decision.door_command_id);
    assert.equal(rows[0].trigger_source, "face_auto");
    assert.equal(rows[0].face_event_id, recognized.event_id);
    return rows[0];
  }
  return {
    db,
    command,
    presence,
    emit,
    receive,
    holdPuback: () => {
      hold = true;
    },
    async finishPublish(error?: Error) {
      assert.ok(deferred, "Chưa nhận được lệnh để phản hồi");
      const done = deferred;
      deferred = undefined;
      done(error);
      await service.run(async () => {});
    },
    async result(
      status: "triggered" | "completed" | "failed",
      overrides = {},
      retain = false,
    ) {
      const cmd = await command();
      await receive(
        "results",
        {
          ...base,
          type: "door.unlock",
          command_id: cmd.id,
          status,
          error_code: status === "failed" ? "DOOR_BUSY" : null,
          ...overrides,
        },
        retain,
      );
    },
    store,
    service,
    account: account.id,
    send,
    commands,
    acks,
    packets,
    denied,
    granted,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test("FS01 Cùng sự kiện gửi lại chỉ mở một lần, ACK cả hai lần", async (t) => {
  const f = await fixture(t);
  await f.send();
  await f.send();
  await f.granted();
  assert.equal(f.acks().length, 2);
  for (const ack of f.acks())
    assert.equal(ack.body.event_id, recognized.event_id);
});

for (const generation of [3, 5]) {
  test(
    "FS02 Từ chối generation " + generation + " khi kho đang ở 4",
    async (t) => {
      const f = await fixture(t);
      await f.send({
        ...recognized,
        payload: { ...recognized.payload, generation },
      });
      await f.denied("FACE_STORE_UNTRUSTED");
    },
  );
}

for (const [name, ms, reason] of [
  ["đúng lúc hết quyền", 1000, "PERMISSION_EXPIRED"],
  ["quá hạn quyền 500 ms", 1500, "PERMISSION_EXPIRED"],
  ["sự kiện quá 10 giây", 10001, "EVENT_STALE"],
  ["sát trước hạn quyền", 999, null],
  ["đúng 10 giây", 10000, null],
] as const) {
  test("FS03 SQL chậm, " + name, async (t) => {
    const f = await fixture(t);
    if (ms < 10000)
      await f.db.query(
        "UPDATE access_permissions SET valid_until='2026-12-13 01:00:01.000'",
      );
    const query = f.store.query.bind(f.store);
    let advanced = false;
    f.store.query = async <T>(sql: string, args?: unknown[]) => {
      const rows = await query<T>(sql, args);
      if (!advanced && /\baccess_permissions\b/i.test(sql)) {
        advanced = true;
        f.advance(ms);
      }
      return rows;
    };
    await f.send();
    assert.ok(advanced, "Chưa mô phỏng được độ trễ truy vấn quyền");
    if (reason) await f.denied(reason);
    else await f.granted();
  });
}

test("FS04 Lỗi ghi kiểm toán phải rollback, giữ ACK và xử lý được khi gửi lại", async (t) => {
  const f = await fixture(t);
  // Trigger chỉ tồn tại trong DB ngẫu nhiên của ca này.
  await f.db.query(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON access_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='FS04'",
  );
  await f.send();
  const first = {
    acks: f.acks().length,
    commands: f.commands().length,
    saved: (await f.db.query("SELECT id FROM door_commands")).length,
    decisions: (await f.db.query("SELECT id FROM access_events")).length,
  };
  await f.db.query("DROP TRIGGER fail_audit");
  await f.send();
  assert.deepEqual(first, { acks: 0, commands: 0, saved: 0, decisions: 0 });
  assert.equal(f.acks().length, 1);
  await f.granted();
});

test("FS05 Lệnh đã kích khóa giữ nguyên kết quả sau hạn", async (t) => {
  const f = await fixture(t);
  await f.send();
  await f.granted();
  await f.db.query(
    "UPDATE door_commands SET status='triggered',triggered_at=issued_at",
  );
  f.advance(21000);
  await f.service.door.expire();
  const [cmd] = await f.db.query("SELECT status FROM door_commands");
  assert.equal(cmd.status, "triggered");
  const history = await f.service.access.history(f.account, device, {});
  assert.equal(history.items.length, 1);
  assert.equal(history.items[0]!.result, "opened");
});

test("FS06 Quyền hết trong lúc COMMIT, không được phát lệnh đã lưu", async (t) => {
  const f = await fixture(t);
  await f.db.query(
    "UPDATE access_permissions SET valid_until='2026-12-13 01:00:01.000'",
  );
  // Đọc qua phiên độc lập để chắc chắn lệnh đã COMMIT trước khi tăng giờ.
  await f.receive("presence", {
    ...f.presence,
    face: { ...f.presence.face, access_notice: 1 },
  });
  const transaction = f.store.transaction.bind(f.store);
  let advanced = false;
  f.store.transaction = async <T>(operation: () => Promise<T>) => {
    const value = await transaction(operation);
    if (
      !advanced &&
      (await f.db.query("SELECT id FROM door_commands")).length
    ) {
      advanced = true;
      f.advance(1000);
    }
    return value;
  };
  await f.send();
  await f.send();
  assert.equal(f.acks().length, 2);
  for (const ack of f.acks()) {
    assert.equal(ack.body.access, "denied");
    assert.equal(ack.body.deny_reason, "COMMAND_EXPIRED");
  }
  assert.ok(advanced, "Chưa mô phỏng được COMMIT chậm");
  assert.equal(f.commands().length, 0, "Quyền hết trước khi publish");
  const [cmd] = await f.db.query("SELECT status FROM door_commands");
  assert.ok(
    ["failed", "timed_out"].includes(cmd.status),
    "Lệnh chưa gửi không được treo ở pending",
  );
});

test("FS07 Đã thu hồi quyền, gửi lại sau khi cấp lại cũng không mở", async (t) => {
  const f = await fixture(t);
  await f.db.query("UPDATE access_permissions SET status='revoked'");
  await f.send();
  await f.denied("PERMISSION_DENIED");
  await f.db.query("UPDATE access_permissions SET status='active'");
  await f.send();
  assert.equal(f.commands().length, 0);
  assert.equal(f.acks().length, 2);
  assert.equal((await f.db.query("SELECT id FROM door_commands")).length, 0);
  assert.equal((await f.db.query("SELECT id FROM access_events")).length, 1);
});

test("FS08 Bản tin retained, sai kit hoặc trùng ID khác nội dung không được ACK hay mở lại", async (t) => {
  const f = await fixture(t);
  await f.send(recognized, true);
  await f.send({ ...recognized, device_id: "kit-other" });
  assert.equal(f.acks().length, 0);
  assert.equal(f.commands().length, 0);
  assert.equal(
    (await f.db.query("SELECT event_id FROM face_events")).length,
    0,
  );
  await f.send();
  await f.send({
    ...recognized,
    payload: { ...recognized.payload, score: 0.95 },
  });
  assert.equal(f.acks().length, 1);
  await f.granted();
});

test("FS09 Gửi lại sau sự cố ghi nhật ký khi sự kiện đã cũ phải ghi từ chối", async (t) => {
  const f = await fixture(t);
  await f.db.query(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON access_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='FS09'",
  );
  await f.send();
  await f.db.query("DROP TRIGGER fail_audit");
  f.advance(10001);
  await f.send();
  await f.denied("EVENT_STALE");
});

type Fixture = Awaited<ReturnType<typeof fixture>>;

// Tiêm thay đổi sau khi MariaDB xử lý UPDATE nhưng trước khi await trả về.
// emit cập nhật presence ngay trong RAM. Không đợi hàng đợi đang xử lý chính sự kiện này.
async function duringDispatch(
  f: Fixture,
  change: () => void,
  event: unknown = recognized,
) {
  const query = f.store.query.bind(f.store);
  let hits = 0;
  f.store.query = async <T>(sql: string, args?: unknown[]) => {
    const rows = await query<T>(sql, args);
    if (/UPDATE\s+door_commands\s+SET\s+dispatched_at\s*=\s*\?/i.test(sql)) {
      hits++;
      change();
    }
    return rows;
  };
  await f.send(event);
  assert.equal(
    hits,
    1,
    "Phải đi qua lần ghi dispatched_at, kiểm tra lại điểm tiêm nếu đổi SQL",
  );
  assert.ok(
    !f.service.events.some((e) => e.event === "MQTT_MESSAGE_REJECTED"),
    "Bản tin mô phỏng phải hợp lệ",
  );
}

async function cancelled(
  f: Fixture,
  reason?: string,
  original: unknown = recognized,
) {
  assert.equal(
    f.commands().length,
    0,
    "Không được publish khi điều kiện đã thay đổi",
  );
  const row = await f.command();
  assert.equal(row.dispatched_at, null);
  assert.ok(["failed", "timed_out"].includes(row.status), row.status);
  assert.ok(row.finished_at);
  assert.ok(row.error_code);
  if (reason) assert.equal(row.error_code, reason);
  assert.equal(f.acks().length, 1);
  await f.send(original);
  assert.equal(
    f.commands().length,
    0,
    "Giao lại không được làm sống lại lệnh đã hủy",
  );
  assert.equal(f.acks().length, 2);
  await f.command();
}

for (const [label, patch] of [
  ["generation tăng", { generation: 5 }],
  ["generation lùi", { generation: 3 }],
  ["epoch mới", { epoch: 2 }],
  ["kho hỏng", { health: "corrupt" }],
  ["đang xóa kho", { health: "wipe_pending" }],
  ["chưa biết kết quả ghi kho", { health: "commit_unknown" }],
  ["thiếu face", null],
] as const) {
  test("AU08 Trong lúc ghi dispatch, " + label, async (t) => {
    const f = await fixture(t);
    await duringDispatch(f, () =>
      f.emit("presence", {
        ...f.presence,
        face: patch ? { ...f.presence.face, ...patch } : undefined,
      }),
    );
    await cancelled(f, "FACE_STORE_UNTRUSTED");
  });
}

for (const ms of [0, 1, 50]) {
  test(
    "AU09 Sự kiện đủ 10 giây, ghi dispatch thêm " + ms + " ms",
    async (t) => {
      const f = await fixture(t);
      const event = { ...recognized, timestamp: stamp(start - 10000) };
      await duringDispatch(f, () => f.advance(ms), event);
      if (ms === 0) await f.granted();
      else await cancelled(f, "EVENT_STALE", event);
    },
  );
}

test("AU09 Quyền hết đúng lúc ghi dispatch xong", async (t) => {
  const f = await fixture(t);
  await f.db.query(
    "UPDATE access_permissions SET valid_until='2026-12-13 01:00:01.000'",
  );
  await duringDispatch(f, () => f.advance(1000));
  await cancelled(f);
});

test("AU10 Callback báo lỗi phải để lại dấu vết, không suy đoán cửa đã đóng", async (t) => {
  const f = await fixture(t);
  f.holdPuback();
  await f.send();
  await f.granted();
  const before = f.service.events.length;
  await f.finishPublish(new Error("Mất kết nối khi chờ PUBACK"));
  const row = await f.command();
  assert.ok(["pending", "unconfirmed"].includes(row.status), row.status);
  assert.ok(row.dispatched_at);
  assert.ok(
    row.status === "unconfirmed" ||
      row.error_code ||
      f.service.events.slice(before).some((e) => /DOOR|MQTT/.test(e.event)),
    "Callback lỗi bị bỏ qua, không có trạng thái hay thông báo lỗi",
  );
});

for (const status of ["triggered", "failed"] as const) {
  for (const error of [false, true]) {
    test(
      "AU10 Kit báo " +
        status +
        " trước callback " +
        (error ? "lỗi" : "thành công"),
      async (t) => {
        const f = await fixture(t);
        f.holdPuback();
        await f.send();
        await f.result(status);
        assert.equal((await f.command()).status, status);
        await f.finishPublish(error ? new Error("Mất PUBACK") : undefined);
        await f.send();
        const row = await f.command();
        assert.equal(row.status, status);
        assert.equal(row.error_code, status === "failed" ? "DOOR_BUSY" : null);
        assert.equal(f.commands().length, 1);
        assert.equal(f.acks().length, 2);
      },
    );
  }
}

for (const callback of ["lỗi", "mất", "trễ"]) {
  test(
    "AU10 PUBACK " + callback + ", kết quả đến sau timeout vẫn đối soát được",
    async (t) => {
      const f = await fixture(t);
      f.holdPuback();
      await f.send();
      if (callback === "lỗi") await f.finishPublish(new Error("Mất PUBACK"));
      f.advance(21000);
      await f.service.door.expire();
      if (callback === "trễ") await f.finishPublish();
      assert.equal((await f.command()).status, "unconfirmed");
      await f.result("triggered");
      await f.result("triggered");
      await f.result("failed");
      assert.equal((await f.command()).status, "triggered");
      assert.equal(f.commands().length, 1);
    },
  );
}

for (const [name, patch, reason] of [
  ["mất kết nối", { status: "offline" }, "MQTT_OFFLINE"],
  ["khởi động lại", { boot_id: "boot-new" }, "BOOT_MISMATCH"],
  [
    "tắt ngõ ra",
    { door: { proto_v: 2, enabled: false, state: "locked" } },
    "DOOR_DISABLED",
  ],
  [
    "cửa đã mở",
    { door: { proto_v: 2, enabled: true, state: "unlocked" } },
    "DOOR_BUSY",
  ],
  [
    "đang OTA",
    { running_partition: "ota_0", app_version: "1.0", ota_state: "busy" },
    "OTA_BUSY",
  ],
  [
    "chờ xác minh OTA",
    {
      running_partition: "ota_1",
      app_version: "1.0",
      ota_state: "pending_verify",
    },
    "OTA_PENDING_VERIFY",
  ],
] as const) {
  test("AU11 Đổi presence khi ghi dispatch, " + name, async (t) => {
    const f = await fixture(t);
    await duringDispatch(f, () =>
      f.emit("presence", { ...f.presence, ...patch }),
    );
    // Lịch sử phải ghi đúng nguyên nhân, không gộp chung thành MQTT_OFFLINE.
    await cancelled(f, reason);
  });
}

test("AU11 Presence retained cũ không được thay thế trạng thái trực tiếp", async (t) => {
  const f = await fixture(t);
  await duringDispatch(f, () =>
    f.emit(
      "presence",
      {
        ...f.presence,
        boot_id: "boot-old",
        face: { ...f.presence.face, generation: 3 },
      },
      true,
    ),
  );
  await f.granted();
});

test("AU12 Kết quả sai boot, sai ID hoặc retained không được đổi trạng thái", async (t) => {
  const f = await fixture(t);
  await f.send();
  assert.equal((await f.command()).status, "sent");
  for (const [patch, retain] of [
    [{ boot_id: "boot-old" }, false],
    [{ command_id: "other" }, false],
    [{}, true],
  ] as const) {
    await f.result("triggered", patch, retain);
    assert.equal((await f.command()).status, "sent");
  }
  await f.result("triggered");
  assert.equal((await f.command()).status, "triggered");
});

test("AU12 Nhiều bản tin cùng lượt, một lệnh và một quyết định mỗi sự kiện", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 8; i++) f.emit("events", recognized);
  await f.send({
    ...recognized,
    event_id: boot + "-2",
    payload: { ...recognized.payload, seq: 2 },
  });
  await f.granted();
  const rows = await f.db.query(
    "SELECT face_event_id,deny_reason,door_command_id FROM access_events ORDER BY face_event_id",
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[1].face_event_id, boot + "-2");
  assert.equal(rows[1].deny_reason, "DOOR_BUSY");
  assert.equal(rows[1].door_command_id, null);
  assert.equal(f.acks().length, 9);
});

for (const [name, sql, reason] of [
  ["tài khoản bị khóa", "UPDATE users SET status='disabled'", "USER_DISABLED"],
  [
    "thành viên bị khóa",
    "UPDATE device_users SET status='disabled'",
    "USER_DISABLED",
  ],
  [
    "quyền chưa bắt đầu",
    "UPDATE access_permissions SET valid_from='2026-12-13 01:00:00.001'",
    "PERMISSION_EXPIRED",
  ],
  [
    "rollback chưa xử lý",
    "UPDATE device_face_state SET rollback_detected_at=NOW()",
    "FACE_STORE_UNTRUSTED",
  ],
  [
    "kho DB lỗi trong khi presence healthy",
    "UPDATE device_face_state SET last_health='corrupt'",
    "FACE_STORE_UNTRUSTED",
  ],
] as const) {
  test("AU13 Kiểm tra qua MQTT và SQL, " + name, async (t) => {
    const f = await fixture(t);
    await f.db.query(sql);
    await f.send();
    await f.denied(reason);
  });
}

for (const type of ["face.unknown", "face.ambiguous"]) {
  test("AU14 " + type + " phải vào lịch sử nhưng không mở cửa", async (t) => {
    const f = await fixture(t);
    await f.receive("presence", {
      ...f.presence,
      face: { ...f.presence.face, access_notice: 1 },
    });
    const event = {
      ...recognized,
      type,
      payload: { ...recognized.payload, user_id: null, template_id: null },
    };
    await f.send(event);
    await f.send(event);
    assert.equal(f.acks().length, 2);
    for (const { body } of f.acks())
      assert.ok(!("access" in body) && !("deny_reason" in body));
    assert.equal(f.commands().length, 0);
    assert.equal((await f.db.query("SELECT id FROM door_commands")).length, 0);
    const history = await f.service.access.history(f.account, device, {});
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0]!.result, "rejected");
    assert.equal(history.items[0]!.type, type.slice(5));
  });
}

for (const [name, patch] of [
  ["thiếu danh tính", { user_id: null }],
  ["template không hợp lệ", { template_id: 0 }],
  ["seq lệch event_id", { seq: 2 }],
  ["generation âm", { generation: -1 }],
] as const) {
  test("AU14 Bản tin không hợp lệ, " + name, async (t) => {
    const f = await fixture(t);
    await f.send({
      ...recognized,
      payload: { ...recognized.payload, ...patch },
    });
    assert.equal(f.acks().length, 0);
    assert.equal(f.commands().length, 0);
    assert.equal(
      (await f.db.query("SELECT event_id FROM face_events")).length,
      0,
    );
    assert.equal((await f.db.query("SELECT id FROM access_events")).length, 0);
    // ID chưa bị chiếm, bản tin hợp lệ tiếp theo vẫn được xử lý.
    await f.send();
    await f.granted();
    assert.equal(f.acks().length, 1);
  });
}

for (const n of [5, 6]) {
  test("AU15 Đã có " + n + " lệnh thủ công trong phút hiện tại", async (t) => {
    const f = await fixture(t);
    await f.receive("presence", {
      ...f.presence,
      face: { ...f.presence.face, access_notice: 1 },
    });
    for (let i = 0; i < n; i++)
      await f.db.query(
        `INSERT INTO door_commands(id,device_id,account_id,target_boot_id,duration_ms,status,issued_at,command_expires_at,result_expires_at,finished_at)
        VALUES(UUID(),?,?,?,500,'completed','2026-12-13 00:59:30','2026-12-13 00:59:40','2026-12-13 00:59:50','2026-12-13 00:59:31')`,
        [device, f.account, boot],
      );
    await f.send();
    const allowed = n === 5;
    assert.equal(f.commands().length, allowed ? 1 : 0);
    assert.equal(f.acks().length, 1);
    const rows = await f.db.query(
      "SELECT result,deny_reason FROM access_events",
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].result, allowed ? "granted" : "denied");
    assert.equal(rows[0].deny_reason, allowed ? null : "DOOR_RATE_LIMITED");
    assert.equal(f.acks()[0]!.body.access, allowed ? "granted" : "denied");
    assert.equal(
      f.acks()[0]!.body.deny_reason,
      allowed ? undefined : "DOOR_RATE_LIMITED",
    );
    assert.equal((await f.db.query("SELECT id FROM door_commands")).length, 6);
  });
}

for (const [end, allow] of [
  ["00.999", false],
  ["01.000", true],
] as const) {
  test("AU15 Đúng valid_from, quyền còn " + end + " giây", async (t) => {
    const f = await fixture(t);
    await f.db.query(
      "UPDATE access_permissions SET valid_from='2026-12-13 01:00:00',valid_until=?",
      ["2026-12-13 01:00:" + end],
    );
    await f.send();
    if (!allow) return f.denied("PERMISSION_EXPIRED");
    await f.granted();
    assert.equal(f.commands()[0]!.body.command_expires_at, stamp(start + 1000));
  });
}

test("AU16 Lỗi tạo lệnh rollback cả sự kiện, retry chỉ phát một lần", async (t) => {
  const f = await fixture(t);
  await f.db.query(
    "CREATE TRIGGER fail_auto BEFORE INSERT ON door_commands FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='AU16'",
  );
  await f.send();
  assert.equal(f.acks().length, 0);
  assert.equal(f.commands().length, 0);
  for (const table of [
    "event_dedup",
    "face_events",
    "access_events",
    "door_commands",
  ])
    assert.equal((await f.db.query("SELECT 1 FROM " + table)).length, 0, table);
  await f.db.query("DROP TRIGGER fail_auto");
  await f.send();
  await f.send();
  await f.granted();
  assert.equal(f.acks().length, 2);
});

test("AU16 Presence đúng 45 giây đã mất hiệu lực dù nhận diện mới", async (t) => {
  const f = await fixture(t);
  f.advance(45000);
  await f.send({ ...recognized, timestamp: stamp(start + 45000) });
  await f.denied("DEVICE_OFFLINE");
});

test("AU16 Kit khởi động lại, sự kiện từ boot cũ vẫn còn mới", async (t) => {
  const f = await fixture(t);
  await f.receive("presence", { ...f.presence, boot_id: "boot-next" });
  assert.equal(f.service.mqtt!.state(device).boot_id, "boot-next");
  await f.send();
  await f.denied("BOOT_MISMATCH");
});

// Lỗi SQL sau COMMIT, trước publish: lệnh chắc chắn chưa gửi nên phải thành failed ngay,
// không treo pending (chặn DOOR_BUSY) rồi hết hạn thành unconfirmed như thể kit có thể đã nhận.
async function failAfterCommit(f: Fixture, fail: RegExp) {
  const query = f.store.query.bind(f.store);
  let permissionReads = 0;
  f.store.query = async <T>(sql: string, args?: unknown[]) => {
    // Lần đọc quyền thứ 2 là bước kiểm tra lại trong dispatch (lần 1 nằm trong transaction).
    if (/FROM access_permissions/i.test(sql) && ++permissionReads === 2)
      throw new Error("Mất kết nối MariaDB");
    if (permissionReads >= 2 && fail.test(sql))
      throw new Error("MariaDB chưa phục hồi");
    return query<T>(sql, args);
  };
  await f.send();
  assert.equal(permissionReads >= 2, true, "Chưa đi tới bước kiểm tra lại");
  f.store.query = query;
}

test("AU17 Lỗi SQL sau COMMIT: lệnh chưa gửi thành failed ngay, không chặn DOOR_BUSY", async (t) => {
  const f = await fixture(t);
  await failAfterCommit(f, /^$/);
  assert.equal(f.commands().length, 0);
  assert.equal(
    f.acks().length,
    1,
    "Sự kiện và quyết định đã COMMIT nên vẫn ACK",
  );
  const row = await f.command();
  assert.equal(row.status, "failed");
  assert.equal(row.error_code, "DISPATCH_ERROR");
  assert.equal(row.dispatched_at, null);
  assert.ok(row.finished_at);
  assert.ok(
    f.service.events.some(
      (e) => e.event === "DOOR_AUTO_ERROR" && e.device_id === device,
    ),
  );
});

test("AU17 DB chưa phục hồi khi đánh failed: hết hạn vẫn là failed, không phải unconfirmed", async (t) => {
  const f = await fixture(t);
  await failAfterCommit(f, /^UPDATE door_commands/i);
  assert.equal(f.commands().length, 0);
  assert.equal((await f.command()).status, "pending");
  f.advance(21000);
  await f.service.door.expire();
  const row = await f.command();
  assert.equal(
    row.status,
    "failed",
    "Lệnh chưa từng gửi không được là unconfirmed",
  );
  assert.equal(row.error_code, "DISPATCH_ERROR");
  assert.ok(row.finished_at);
});

test("AU18 Chủ kit thấy DOOR_PUBLISH_FAILED qua API, tài khoản khác không thấy", async (t) => {
  const f = await fixture(t);
  await seedAccount(f.db, "other_admin");
  const [other] = await f.db.query(
    "SELECT id FROM admin_accounts WHERE username='other_admin'",
  );
  f.holdPuback();
  await f.send();
  await f.finishPublish(new Error("Mất PUBACK"));
  const owned = (await f.service.snapshot(f.account)).events;
  assert.ok(
    owned.some(
      (e) => e.event === "DOOR_PUBLISH_FAILED" && e.device_id === device,
    ),
    "Chủ kit phải xem được lỗi gửi lệnh",
  );
  assert.deepEqual(
    (await f.service.snapshot(other.id)).events.filter((e) =>
      e.event.startsWith("DOOR_"),
    ),
    [],
  );
  // Vẫn giữ đối soát kết quả đến muộn.
  assert.equal((await f.command()).status, "pending");
  await f.result("triggered");
  assert.equal((await f.command()).status, "triggered");
});

test("TB-S01/S02/S09 ACK theo năng lực, gửi sau lệnh, duplicate không mở lại", async (t) => {
  const f = await fixture(t);
  await f.send();
  const legacy = {
    v: 1,
    device_id: device,
    event_id: recognized.event_id,
    status: "accepted",
    timestamp: stamp(start),
  };
  assert.equal(f.acks()[0]!.wire, JSON.stringify(legacy));
  await f.receive("presence", {
    ...f.presence,
    face: { ...f.presence.face, access_notice: 1 },
  });
  await f.send();
  assert.deepEqual(f.acks()[1]!.body, { ...legacy, access: "granted" });
  await f.granted();
});

test("TB-S02 lệnh có đúng mã sự kiện và đến trước ACK", async (t) => {
  const f = await fixture(t);
  await f.receive("presence", {
    ...f.presence,
    face: { ...f.presence.face, access_notice: 1 },
  });
  await f.send();
  await f.granted();
  assert.deepEqual(
    f.packets.map((p) => p.path),
    [topic + "/commands", topic + "/event-acks"],
  );
  assert.equal(
    (f.commands()[0]!.body.payload as any).face_event_id,
    recognized.event_id,
  );
  assert.equal(f.acks()[0]!.body.access, "granted");
});

for (const [reason, sql] of Object.entries({
  PERMISSION_DENIED: "UPDATE access_permissions SET status='revoked'",
  PERMISSION_EXPIRED:
    "UPDATE access_permissions SET valid_until='2026-12-13 01:00:00.000'",
  USER_DISABLED: "UPDATE users SET status='disabled'",
  AUTO_UNLOCK_DISABLED: "UPDATE device_door_settings SET auto_unlock_enabled=0",
  DOOR_DISABLED: "",

}))
  test("TB-S13 ACK khớp audit cả khi gửi lại " + reason, async (t) => {
    const f = await fixture(t);
    await f.receive("presence", {
      ...f.presence,
      face: { ...f.presence.face, access_notice: 1 },
      door: {
        proto_v: 2,
        enabled: reason !== "DOOR_DISABLED",
        state: "locked",
      },
    });
    if (sql) await f.db.query(sql);
    await f.send();
    await f.denied(reason);
    await f.send();
    assert.equal(f.acks().length, 2);
    for (const { body } of f.acks()) {
      assert.equal(body.access, "denied");
      assert.equal(body.deny_reason, reason);
    }
    assert.equal(f.commands().length, 0);
  });

test("DL-15 Cửa đang mở vẫn ghi granted và gửi ACK, không tạo thêm lệnh", async (t) => {
  const f = await fixture(t);
  await f.receive("presence", {
    ...f.presence,
    face: { ...f.presence.face, access_notice: 1 },
    door: { proto_v: 2, enabled: true, state: "unlocked" },
  });
  await f.send();
  await f.send();
  assert.equal(f.commands().length, 0);
  assert.deepEqual(f.acks().map(p => p.body.access), ["granted", "granted"]);
  assert.deepEqual(await f.db.query("SELECT result,door_command_id FROM access_events"),
    [{ result: "granted", door_command_id: null }]);
});

test("MH-S01 epoch mới rỗng giữ dấu mẫu cũ và chặn sự kiện cũ", async (t) => {
  const f = await fixture(t);
  await f.receive("presence", {
    ...f.presence,
    face: {
      ...f.presence.face,
      access_notice: 1,
      epoch: 2,
      count: 0,
      generation: 0,
    },
  });
  const snapshot = await f.service.face.getKitFaceStatus(
    f.account,
    device,
    f.service.mqtt!.state(device),
  );
  assert.equal(snapshot.state?.last_known_epoch, 2);
  assert.equal(snapshot.presence_face?.count, 0);
  assert.deepEqual(
    snapshot.templates.map((x) => x.store_epoch),
    [1],
  );
  await f.send();
  await f.denied("FACE_STORE_UNTRUSTED");
  assert.equal(f.acks()[0]!.body.deny_reason, "FACE_STORE_UNTRUSTED");
});

test("TB-S10 thu hồi quyền giữa COMMIT và phát lệnh", async (t) => {
  const f = await fixture(t);
  await f.receive("presence", {
    ...f.presence,
    face: { ...f.presence.face, access_notice: 1 },
  });
  const dispatch = f.service.door.dispatchFaceCommand.bind(f.service.door);
  t.mock.method(
    f.service.door,
    "dispatchFaceCommand",
    async (...args: Parameters<typeof dispatch>) => {
      await f.db.query("UPDATE access_permissions SET status='revoked'");
      return dispatch(...args);
    },
  );
  await f.send();
  await f.send();
  assert.equal(f.commands().length, 0);
  assert.equal(f.acks().length, 2);
  for (const { body } of f.acks()) {
    assert.equal(body.access, "denied");
    assert.equal(body.deny_reason, "PERMISSION_DENIED");
  }
  assert.equal((await f.command()).error_code, "PERMISSION_DENIED");
});

test("TB-S05 còn 1 ms mới tới valid_from", async (t) => {
  const f = await fixture(t);
  await f.receive("presence", {
    ...f.presence,
    face: { ...f.presence.face, access_notice: 1 },
  });
  await f.db.query(
    "UPDATE access_permissions SET valid_from='2026-12-13 01:00:00.001'",
  );
  await f.send();
  await f.denied("PERMISSION_EXPIRED");
  assert.equal(f.acks()[0]!.body.access, "denied");
  assert.equal(f.acks()[0]!.body.deny_reason, "PERMISSION_EXPIRED");
});
