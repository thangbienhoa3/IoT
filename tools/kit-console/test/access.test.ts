import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { MqttBackend } from "../src/mqtt-backend.ts";
import { type FaceRecognitionEvent, stamp } from "../src/mqtt-protocol.ts";
import { hash, secret } from "../src/protocol.ts";
import { createServer } from "../src/server.ts";
import { login, openOwner, ownDevice, seedAccount } from "./admin-fixture.ts";
import { testDatabase } from "./database.ts";

const device = "kit-access";
const boot = "boot-a";
const alice = "00000000-0000-4000-8000-0000000000a1";
const bob = "00000000-0000-4000-8000-0000000000b2";
// 2026-12-13 08:00 giờ VN.
const t0 = Date.parse("2026-12-13T01:00:00.000Z");
// Kết nối owner của test không ép UTC: tự ghi DATETIME dạng chuỗi UTC như Store.
const sql = (ms: number) => new Date(ms).toISOString().slice(0, 23).replace("T", " ");

async function fixture(t: TestContext) {
  let clock = t0;
  const database = await testDatabase(async (db) => {
    await seedAccount(db);
    await seedAccount(db, "other_admin");
    await db.query(
      "INSERT INTO devices(id,name,token_hash,paired) VALUES(?,?,?,1)",
      [device, "Kit ra vào", hash(secret())],
    );
    for (const [id, name] of [
      [alice, "Người dùng A"],
      [bob, "Người dùng B"],
    ])
      await db.query("INSERT INTO users(id,display_name) VALUES(?,?)", [id, name]);
    const [admin] = await db.query("SELECT id FROM admin_accounts WHERE username='test_admin'");
    for (const id of [alice, bob])
      await db.query(
        "INSERT INTO device_users(device_id,user_id,created_by_account_id) VALUES(?,?,?)",
        [device, id, admin.id],
      );
    await db.query(
      "INSERT INTO device_face_state(device_id,last_known_epoch,last_known_generation,last_health,last_count) VALUES(?,1,3,'healthy',2)",
      [device],
    );
  });
  const owner = await openOwner(database);
  const server = await createServer({ database, now: () => clock });
  t.after(async () => {
    await server.app.close();
    await owner.end();
  });
  const session = await login(server.app, "test_admin", { now: clock });
  await ownDevice(owner, session.user.id, device);
  const other = await login(server.app, "other_admin", { now: clock });
  const live = {
    online: true,
    boot_id: boot,
    door: { proto_v: 2, enabled: true, state: "locked" },
    ota: { ota_state: "idle" },
    face: { health: "healthy", epoch: 1, generation: 3 },
  } as Record<string, unknown>;
  const published: string[] = [];
  let publishOk = true;
  const mqtt = {
    state: () => live,
    publishDoor: (_d: string, _id: string, _b: string, _e: number, payload: string) => {
      published.push(payload);
      return publishOk ? null : "MQTT_OFFLINE";
    },
    doorBlock: () => null,
  } as unknown as MqttBackend;
  const api = (method: "GET" | "PUT", url: string, payload?: object, headers = session.headers) =>
    server.app.inject({ method, url: `/api/kits/${device}${url}`, headers, payload });
  // Giống MqttBackend: quyết định trong transaction, kiểm tra lại và publish sau COMMIT.
  // between mô phỏng thay đổi xảy ra sau COMMIT, trước khi publish.
  let between: (() => Promise<unknown> | unknown) | undefined;
  const evaluate = async (event: FaceRecognitionEvent) => {
    const door = server.service.door;
    const command = await server.service.store.transaction(() =>
      door.decideFaceRecognizedInTx(event, mqtt.state(event.device_id)),
    );
    if (command) {
      await between?.();
      await door.dispatchFaceCommand(event.device_id, command, mqtt);
    }
  };
  const recognize = async (
    user: string | null,
    extra: { type?: FaceRecognitionEvent["type"]; at?: number; ts?: number | null; epoch?: number } = {},
  ) => {
    const id = randomUUID();
    const at = extra.at ?? clock;
    const ts = extra.ts === undefined ? at - 200 : extra.ts;
    const event: FaceRecognitionEvent = {
      v: 1,
      event_id: id,
      device_id: device,
      boot_id: boot,
      type: extra.type ?? "face.recognized",
      timestamp: ts === null ? null : new Date(ts).toISOString(),
      payload: {
        user_id: user,
        template_id: user ? 1 : null,
        score: 0.8,
        margin: 0.2,
        store_epoch: extra.epoch ?? 1,
        generation: 3,
        seq: 1,
      },
    };
    await owner.query(
      `INSERT INTO face_events(device_id,event_id,boot_id,event_type,user_id,template_id,score,margin,store_epoch,generation,seq,occurred_at,received_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [device, id, boot, event.type, user, event.payload.template_id, 0.8, 0.2, 1, 3, 1,
        ts === null ? null : sql(ts), sql(at)],
    );
    await evaluate(event);
    return id;
  };
  const access = async (faceEvent: string) =>
    (await owner.query("SELECT * FROM access_events WHERE face_event_id=?", [faceEvent]))[0];
  return {
    api, session, other, live, published, mqtt, recognize, evaluate, access, owner, server,
    lock: () => server.service.door.command(session.user.id, device, "lock", {}, mqtt),
    history: () => server.service.door.history(session.user.id, device, undefined, mqtt),
    getClock: () => clock,
    setClock: (v: number) => (clock = v),
    failPublish: () => (publishOk = false),
    beforeDispatch: (fn?: () => Promise<unknown> | unknown) => (between = fn),
  };
}

test("AU01 mặc định tắt: nhận diện đúng chỉ ghi denied AUTO_UNLOCK_DISABLED, không publish", async (t) => {
  const f = await fixture(t);
  const id = await f.recognize(alice);
  const row = await f.access(id);
  assert.equal(row.result, "denied");
  assert.equal(row.deny_reason, "AUTO_UNLOCK_DISABLED");
  assert.equal(row.method, "face");
  assert.equal(f.published.length, 0);
  // Gọi lại cùng sự kiện không tạo dòng thứ hai.
  await f.evaluate(
    { v: 1, event_id: id, device_id: device, boot_id: boot, type: "face.recognized",
      timestamp: new Date(t0).toISOString(),
      payload: { user_id: alice, template_id: 1, score: 1, margin: 1, store_epoch: 1, generation: 3, seq: 1 } },
  );
  assert.equal((await f.owner.query("SELECT COUNT(*) AS n FROM access_events"))[0].n, 1);
});

test("AU02 cấu hình và quyền: kiểm biên, ownership, CSRF", async (t) => {
  const f = await fixture(t);
  assert.deepEqual((await f.api("GET", "/door/settings")).json(), {
    auto_unlock_enabled: false,
  });
  for (const body of [
    { auto_unlock_enabled: "yes" },
    { auto_unlock_enabled: true, auto_unlock_duration_ms: 499 },
    { auto_unlock_enabled: true, auto_unlock_duration_ms: 5001 },
  ])
    assert.equal((await f.api("PUT", "/door/settings", body)).statusCode, 400);
  assert.equal((await f.api("PUT", "/door/settings", { auto_unlock_enabled: true }, f.other.headers)).statusCode, 403);
  const noCsrf = { cookie: f.session.headers.cookie };
  assert.equal((await f.api("PUT", "/door/settings", { auto_unlock_enabled: true }, noCsrf as never)).statusCode, 403);
  const ok = await f.api("PUT", "/door/settings", { auto_unlock_enabled: true });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(ok.json(), { auto_unlock_enabled: true });

  const list = (await f.api("GET", "/permissions")).json().permissions;
  assert.deepEqual(list.map((p: { permission: string }) => p.permission), ["none", "none"]);
  assert.equal((await f.api("PUT", `/permissions/${randomUUID()}`, { status: "active" })).statusCode, 404);
  assert.equal((await f.api("PUT", `/permissions/${alice}`, { status: "maybe" })).statusCode, 400);
  assert.equal((await f.api("PUT", `/permissions/${alice}`, {
    status: "active", valid_from: "2026-12-13T02:00:00Z", valid_until: "2026-12-13T02:00:00Z",
  })).statusCode, 400);
  assert.equal((await f.api("PUT", `/permissions/${alice}`, { status: "active", valid_from: "13/12/2026" })).statusCode, 400);
  assert.equal((await f.api("PUT", `/permissions/${alice}`, { status: "active" }, f.other.headers)).statusCode, 403);
  const granted = await f.api("PUT", `/permissions/${alice}`, { status: "active", valid_until: "2026-12-14T00:00:00Z" });
  assert.equal(granted.statusCode, 200, granted.body);
  assert.equal(granted.json().permission, "active");
  assert.equal(granted.json().valid_until, "2026-12-14T00:00:00.000Z");
});

test("AU03 đủ điều kiện: tạo door_commands face_auto, granted, publish đúng payload", async (t) => {
  const f = await fixture(t);
  await f.api("PUT", "/door/settings", { auto_unlock_enabled: true });
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  const id = await f.recognize(alice);
  const row = await f.access(id);
  assert.equal(row.result, "granted");
  assert.equal(row.deny_reason, null);
  const [cmd] = await f.owner.query("SELECT * FROM door_commands WHERE id=?", [row.door_command_id]);
  assert.equal(cmd.trigger_source, "face_auto");
  assert.equal(cmd.account_id, null);
  assert.equal(cmd.face_event_id, id);
  assert.equal(cmd.duration_ms, null);
  assert.equal(cmd.target_boot_id, boot);
  assert.equal(f.published.length, 1);
  const payload = JSON.parse(f.published[0]!);
  assert.equal(payload.type, "door.unlock");
  assert.equal(payload.command_id, cmd.id);
  assert.deepEqual(payload.payload, {});
  // Lệnh đang chạy: lượt nhận diện kế tiếp bị DOOR_BUSY, không có lệnh thứ hai.
  const next = await f.recognize(alice);
  assert.equal((await f.access(next)).deny_reason, "DOOR_BUSY");
  assert.equal(f.published.length, 1);
  // UNIQUE(device_id, face_event_id) chặn lệnh trùng ở tầng DB.
  await assert.rejects(
    f.owner.query(
      "INSERT INTO door_commands(id,device_id,target_boot_id,duration_ms,issued_at,command_expires_at,result_expires_at,trigger_source,face_event_id) VALUES(UUID(),?,?,1500,NOW(3),NOW(3)+INTERVAL 1 SECOND,NOW(3)+INTERVAL 2 SECOND,'face_auto',?)",
      [device, boot, id],
    ),
    /Duplicate/,
  );
  // CHECK: lệnh thủ công phải có account_id.
  await assert.rejects(
    f.owner.query(
      "INSERT INTO door_commands(id,device_id,target_boot_id,duration_ms,issued_at,command_expires_at,result_expires_at) VALUES(UUID(),?,?,1500,NOW(3),NOW(3)+INTERVAL 1 SECOND,NOW(3)+INTERVAL 2 SECOND)",
      [device, boot],
    ),
    /CONSTRAINT|constraint/,
  );
});

test("AU04 từ chối đúng mã: chưa cấp quyền, thu hồi, hết hạn, xả outbox, kit offline, kho không tin cậy", async (t) => {
  const f = await fixture(t);
  await f.api("PUT", "/door/settings", { auto_unlock_enabled: true });
  const reason = async (user: string, extra = {}) => (await f.access(await f.recognize(user, extra))).deny_reason;
  assert.equal(await reason(alice), "PERMISSION_DENIED");
  await f.api("PUT", `/permissions/${alice}`, { status: "revoked" });
  assert.equal(await reason(alice), "PERMISSION_DENIED");
  await f.api("PUT", `/permissions/${alice}`, { status: "active", valid_until: "2026-12-13T00:59:59Z" });
  assert.equal(await reason(alice), "PERMISSION_EXPIRED");
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  assert.equal(await reason(alice, { ts: t0 - 15000 }), "EVENT_STALE");
  assert.equal(await reason(alice, { ts: null }), "CLOCK_UNSYNCED");
  assert.equal(await reason(alice, { epoch: 2 }), "FACE_STORE_UNTRUSTED");
  await f.owner.query("UPDATE device_users SET status='disabled' WHERE user_id=?", [bob]);
  await f.api("PUT", `/permissions/${bob}`, { status: "active" });
  assert.equal(await reason(bob), "USER_DISABLED");
  f.live.online = false;
  assert.equal(await reason(alice), "DEVICE_OFFLINE");
  f.live.online = true;
  f.live.ota = { ota_state: "pending_verify" };
  assert.equal(await reason(alice), "OTA_PENDING_VERIFY");
  assert.equal(f.published.length, 0);
  assert.equal((await f.owner.query("SELECT COUNT(*) AS n FROM door_commands"))[0].n, 0);
});

test("AU05 publish lỗi: lệnh face_auto thành failed MQTT_OFFLINE, không treo DOOR_BUSY", async (t) => {
  const f = await fixture(t);
  await f.api("PUT", "/door/settings", { auto_unlock_enabled: true });
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  f.failPublish();
  const row = await f.access(await f.recognize(alice));
  const [cmd] = await f.owner.query("SELECT status,error_code FROM door_commands WHERE id=?", [row.door_command_id]);
  assert.deepEqual({ ...cmd }, { status: "failed", error_code: "MQTT_OFFLINE" });
});

test("AU06 trước publish: kho mặt đổi thì hủy lệnh; dispatched_at chỉ có khi thật sự phát", async (t) => {
  const f = await fixture(t);
  await f.api("PUT", "/door/settings", { auto_unlock_enabled: true });
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  const command = async (faceEvent: string) => {
    const row = await f.access(faceEvent);
    assert.equal(row.result, "granted");
    return (await f.owner.query("SELECT status,error_code,dispatched_at FROM door_commands WHERE id=?", [row.door_command_id]))[0];
  };
  const face = f.live.face as Record<string, unknown>;
  // Presence mới báo generation 4 sau khi đã quyết định với generation 3.
  f.beforeDispatch(() => (f.live.face = { ...face, generation: 4 }));
  assert.deepEqual({ ...(await command(await f.recognize(alice))) },
    { status: "failed", error_code: "FACE_STORE_UNTRUSTED", dispatched_at: null });
  // device_face_state đổi (presence đã ghi DB) trong khi bộ nhớ còn cũ.
  f.live.face = face;
  f.beforeDispatch(() => f.owner.query("UPDATE device_face_state SET last_known_generation=4 WHERE device_id=?", [device]));
  assert.deepEqual({ ...(await command(await f.recognize(alice))) },
    { status: "failed", error_code: "FACE_STORE_UNTRUSTED", dispatched_at: null });
  await f.owner.query("UPDATE device_face_state SET last_known_generation=3 WHERE device_id=?", [device]);
  // Thu hồi quyền sau COMMIT: lệnh failed, không có dispatched_at.
  f.beforeDispatch(() => f.owner.query("UPDATE access_permissions SET status='revoked' WHERE user_id=?", [alice]));
  assert.deepEqual({ ...(await command(await f.recognize(alice))) },
    { status: "failed", error_code: "PERMISSION_DENIED", dispatched_at: null });
  // Rút ngắn valid_until sau COMMIT (quyền vẫn còn lúc publish) nhưng sớm hơn hạn lệnh đã tính.
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  f.beforeDispatch(() => f.owner.query("UPDATE access_permissions SET valid_until=? WHERE user_id=?", [sql(t0 + 2000), alice]));
  assert.deepEqual({ ...(await command(await f.recognize(alice))) },
    { status: "failed", error_code: "PERMISSION_EXPIRED", dispatched_at: null });
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  f.beforeDispatch(undefined);
  // Broker từ chối: không giữ dispatched_at.
  f.failPublish();
  assert.equal((await command(await f.recognize(alice))).dispatched_at, null);
  assert.equal(f.published.length, 1, "Chỉ lần này qua được kiểm tra lại và tới broker (mock ghi cả lần bị từ chối)");
});

test("AU07 hạn lệnh tự động không vượt valid_until, làm tròn xuống giây", async (t) => {
  const f = await fixture(t);
  await f.api("PUT", "/door/settings", { auto_unlock_enabled: true });
  // Quyền hết lúc t0+3.5s: lệnh phải hết hạn t0+3s (firmware từ chối khi time() >= hạn, theo giây).
  await f.api("PUT", `/permissions/${alice}`, { status: "active", valid_until: new Date(t0 + 3500).toISOString() });
  const row = await f.access(await f.recognize(alice));
  assert.equal(row.result, "granted");
  const [cmd] = await f.owner.query("SELECT command_expires_at,dispatched_at FROM door_commands WHERE id=?", [row.door_command_id]);
  assert.equal(cmd.command_expires_at, sql(t0 + 3000));
  assert.ok(cmd.dispatched_at);
  assert.equal(JSON.parse(f.published[0]!).command_expires_at, stamp(t0 + 3000));
  // Còn dưới 1 giây trước hạn quyền: sau làm tròn lệnh sẽ chết ngay, nên ghi từ chối, không tạo lệnh.
  await f.owner.query("UPDATE door_commands SET status='completed'");
  await f.api("PUT", `/permissions/${alice}`, { status: "active", valid_until: new Date(t0 + 500).toISOString() });
  const late = await f.access(await f.recognize(alice));
  assert.equal(late.deny_reason, "PERMISSION_EXPIRED");
  assert.equal(late.door_command_id, null);
  assert.equal(f.published.length, 1);
});

test("AH01 lịch sử gộp nhận diện và mở từ xa, lọc, phân trang, ownership", async (t) => {
  const f = await fixture(t);
  await f.api("PUT", "/door/settings", { auto_unlock_enabled: true });
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  f.setClock(t0 - 60000);
  const opened = await f.recognize(alice);
  await f.owner.query(
    "UPDATE door_commands SET status='completed',finished_at=NOW(3)",
  );
  f.setClock(t0 + 120000);
  await f.recognize(null, { type: "face.unknown" });
  f.setClock(t0 + 121000);
  await f.recognize(bob);
  const [admin] = await f.owner.query("SELECT id FROM admin_accounts WHERE username='test_admin'");
  await f.owner.query(
    `INSERT INTO door_commands(id,device_id,account_id,target_boot_id,duration_ms,status,error_code,issued_at,command_expires_at,result_expires_at)
     VALUES(UUID(),?,?,?,3000,'timed_out','DOOR_TIMEOUT',?,?,?)`,
    [device, admin.id, boot, sql(t0 + 60000), sql(t0 + 70000), sql(t0 + 80000)],
  );

  const all = (await f.api("GET", "/access/history")).json();
  assert.equal(all.has_more, false);
  assert.deepEqual(
    all.items.map((i: { type: string; result: string; reason: string | null }) => [i.type, i.result, i.reason]),
    [
      ["recognized", "denied", "PERMISSION_DENIED"],
      ["unknown", "rejected", null],
      ["remote", "failed", "DOOR_TIMEOUT"],
      ["recognized", "opened", null],
    ],
  );
  assert.deepEqual(all.items.map((i: { duration_ms: number | null }) => i.duration_ms),
    [null, null, 3000, null]);
  assert.equal(all.items[2].actor, "test_admin");
  assert.equal(all.items[3].display_name, "Người dùng A");
  assert.equal(all.items[3].ref_id, opened);

  const page = (await f.api("GET", "/access/history?limit=2")).json();
  assert.equal(page.items.length, 2);
  assert.equal(page.has_more, true);
  const page2 = (await f.api("GET", "/access/history?limit=2&offset=2")).json();
  assert.equal(page2.has_more, false);
  assert.equal(page2.items[1].ref_id, opened);

  assert.deepEqual((await f.api("GET", "/access/history?type=remote")).json().items.map((i: { type: string }) => i.type), ["remote"]);
  assert.equal((await f.api("GET", `/access/history?user_id=${alice}`)).json().items.length, 1);
  const range = await f.api("GET", `/access/history?from=${new Date(t0).toISOString()}&to=${new Date(t0 + 90000).toISOString()}`);
  assert.equal(range.statusCode, 200, range.body);
  const window = range.json();
  assert.deepEqual(window.items.map((i: { type: string }) => i.type), ["remote"]);

  for (const q of ["limit=0", "limit=201", "offset=-1", "type=pin", "from=2026-12-13", "user_id=x"])
    assert.equal((await f.api("GET", `/access/history?${q}`)).statusCode, 400, q);
  assert.equal((await f.api("GET", "/access/history", undefined, f.other.headers)).statusCode, 403);
});

test("AH02 thống kê theo giờ VN: ranh giới 0 giờ, khoảng trống bằng 0, top người dùng", async (t) => {
  const f = await fixture(t);
  // 23:59:59.999 ngày 12/12 giờ VN thuộc hôm qua; 00:00 ngày 13/12 thuộc hôm nay.
  const midnight = Date.parse("2026-12-12T17:00:00.000Z");
  await f.recognize(alice, { at: midnight - 1 });
  await f.recognize(alice, { at: midnight });
  await f.recognize(alice, { at: t0 });
  await f.recognize(bob, { at: t0 });
  await f.recognize(null, { type: "face.ambiguous", at: t0 });
  const before = await f.owner.query("SELECT COUNT(*) AS n FROM door_commands");

  const today = (await f.api("GET", "/access/stats?range=today")).json();
  assert.equal(today.bucket, "hour");
  assert.equal(today.series.length, 24);
  assert.equal(today.from, "2026-12-12T17:00:00.000Z");
  assert.equal(today.series[0].recognized, 1);
  assert.equal(today.series[8].recognized, 2);
  assert.equal(today.series[8].ambiguous, 1);
  assert.equal(today.series[5].recognized, 0);
  assert.deepEqual(today.totals, { recognized: 3, opened: 0, unknown: 0, ambiguous: 1, remote: 0 });
  assert.deepEqual(today.top_users.map((u: { display_name: string; count: number }) => [u.display_name, u.count]), [
    ["Người dùng A", 2],
    ["Người dùng B", 1],
  ]);

  const week = (await f.api("GET", "/access/stats?range=7d")).json();
  assert.equal(week.series.length, 7);
  assert.equal(week.series[5].recognized, 1);
  assert.equal(week.series[6].recognized, 3);
  assert.equal((await f.api("GET", "/access/stats?range=30d")).json().series.length, 30);
  assert.equal((await f.api("GET", "/access/stats?range=1y")).statusCode, 400);
  assert.equal((await f.api("GET", "/access/stats", undefined, f.other.headers)).statusCode, 403);
  // API chỉ đọc.
  assert.deepEqual(await f.owner.query("SELECT COUNT(*) AS n FROM door_commands"), before);
});

test("P1 hai phiên cùng đọc cấu hình, phiên cũ chỉ đổi thời lượng sau khi phiên kia tắt tự mở", async (t) => {
  const f = await fixture(t);
  const path = "/door/settings";
  const initial = { auto_unlock_enabled: true };
  assert.equal((await f.api("PUT", path, initial)).statusCode, 200);
  const second = await login(f.server.app, "test_admin", {
    now: f.getClock() + 30_000,
  });
  assert.deepEqual((await f.api("GET", path)).json(), initial);
  assert.deepEqual((await f.api("GET", path, undefined, second.headers)).json(), initial);

  const disable = await f.api("PUT", path, { auto_unlock_enabled: false });
  const afterDisable = (await f.api("GET", path)).json();
  const resize = await f.api("PUT", path, { auto_unlock_duration_ms: 1500 }, second.headers);
  const final = (await f.api("GET", path)).json();
  assert.deepEqual([disable.statusCode, afterDisable, resize.statusCode, final], [
    200, { ...initial, auto_unlock_enabled: false },
    400, { auto_unlock_enabled: false },
  ]);
});

test("P2 lịch sử mở từ xa lọc theo người trả danh sách rỗng", async (t) => {
  const f = await fixture(t);
  await f.recognize(alice);
  const response = await f.api("GET", `/access/history?type=remote&user_id=${alice}`);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { items: [], has_more: false });
});

test("P2 chỉ cộng triggered và completed vào số lần mở từ xa theo giờ và cả ngày", async (t) => {
  const f = await fixture(t);
  const [admin] = await f.owner.query("SELECT id FROM admin_accounts WHERE username='test_admin'");
  for (const status of ["triggered", "completed", "failed", "timed_out", "unconfirmed", "pending", "sent"]) {
    const at = ["triggered", "completed"].includes(status) ? t0 : t0 - 3600000;
    await f.owner.query(
      `INSERT INTO door_commands(id,device_id,account_id,target_boot_id,duration_ms,status,issued_at,command_expires_at,result_expires_at)
       VALUES(UUID(),?,?,?,3000,?,?,?,?)`,
      [device, admin.id, boot, status, sql(at), sql(at + 10000), sql(at + 20000)],
    );
  }
  await f.owner.query(
    `INSERT INTO door_commands(id,device_id,account_id,target_boot_id,action,status,issued_at,command_expires_at,result_expires_at)
     VALUES(UUID(),?,?,?,'lock','completed',?,?,?)`,
    [device, admin.id, boot, sql(t0), sql(t0 + 10000), sql(t0 + 20000)],
  );
  const response = await f.api("GET", "/access/stats?range=today");
  assert.equal(response.statusCode, 200, response.body);
  const { series, totals } = response.json();
  assert.deepEqual([series[7].remote, series[8].remote, totals.remote], [0, 2, 2]);
});

for (const field of ["valid_from", "valid_until"]) {
  test(`P2 từ chối 29/02/2026 ở ${field} và giữ nguyên quyền cũ`, async (t) => {
    const f = await fixture(t);
    const path = `/permissions/${alice}`;
    const valid = { status: "active", [field]: "2028-02-29T10:00:00.000Z" };
    const saved = await f.api("PUT", path, valid);
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json()[field], valid[field]);
    const invalid = await f.api("PUT", path, { ...valid, [field]: "2026-02-29T10:00:00Z" });
    const { permissions } = (await f.api("GET", "/permissions")).json();
    const person = permissions.find((p: { user_id: string }) => p.user_id === alice);
    assert.deepEqual([invalid.statusCode, person[field]], [400, valid[field]]);
  });
}

test("Mô phỏng khi ngõ ra tắt, không ghi lệnh hoặc phát MQTT", async (t) => {
  const f = await fixture(t);
  f.live.door = { proto_v: 2, enabled: false, state: "locked" };
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  await f.recognize(bob);
  await f.recognize(alice, { ts: t0 - 11000 });
  assert.equal((await f.history()).simulation, null);
  const id = await f.recognize(alice);
  assert.equal((await f.access(id)).deny_reason, "AUTO_UNLOCK_DISABLED");
  assert.equal((await f.history()).simulation?.opened_at, new Date(t0).toISOString());
  f.setClock(t0 + 3000);
  await f.api("PUT", `/permissions/${alice}`, { status: "revoked" });
  await f.recognize(alice);
  assert.equal((await f.history()).simulation?.opened_at, new Date(t0).toISOString());
  assert.equal((await f.lock()).status, "completed");
  assert.equal((await f.history()).simulation, null);
  await f.api("PUT", `/permissions/${alice}`, { status: "active" });
  await f.recognize(alice);
  assert.ok((await f.history()).simulation);
  f.live.boot_id = "boot-b";
  assert.equal((await f.history()).simulation, null);
  assert.equal((await f.history()).commands.length, 0);
  assert.deepEqual(f.published, []);
});
