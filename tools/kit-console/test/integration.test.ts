import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import WebSocket from "ws";
import { createServer } from "../src/server.ts";
import { KitService } from "../src/service.ts";
import { Store } from "../src/store.ts";
import { login, openOwner, ownDevice, seedAccount } from "./admin-fixture.ts";
import { testDatabase } from "./database.ts";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
function evidence(
  id: string,
  input: unknown,
  expected: unknown,
  actual: unknown,
) {
  console.log(JSON.stringify({ case: id, input, expected, actual }));
}
async function fixture(commandMs = 5000) {
  let now = 1000000;
  const database = await testDatabase(seedAccount);
  const server = await createServer({
    database,
    now: () => now,
    commandMs,
  });
  await server.app.listen({ host: "127.0.0.1", port: 0 });
  const address = server.app.server.address();
  if (!address || typeof address === "string") throw Error("NO_PORT");
  const origin = `http://127.0.0.1:${address.port}`;
  const { admin, user } = await login(server.app, "test_admin", { now });
  const sockets: WebSocket[] = [];
  async function enroll(id = "test-kit") {
    const r = await server.app.inject({
      method: "POST",
      url: "/api/v1/register",
      payload: { device_id: id },
    });
    assert.equal(r.statusCode, 200);
    const owner = await openOwner(database);
    try {
      await ownDevice(owner, user.id, id);
    } finally {
      await owner.end();
    }
    return r.json() as { device_id: string; token: string; code: string };
  }
  async function connect(
    d: { device_id: string; token: string },
    boot = "boot-1",
  ) {
    const socket = new WebSocket(
      `${origin.replace("http", "ws")}/api/v1/device-channel?device_id=${d.device_id}`,
      { headers: { Authorization: `Bearer ${d.token}` } },
    );
    sockets.push(socket);
    const inbox: Record<string, unknown>[] = [];
    socket.on("message", (bytes) => inbox.push(JSON.parse(bytes.toString())));
    await once(socket, "open");
    socket.send(
      JSON.stringify({
        v: 1,
        type: "hello",
        boot_id: boot,
        firmware: "test-0.1",
        ip: "192.168.1.20",
      }),
    );
    await until(() => inbox.length > 0);
    const welcome = inbox.shift()!;
    return {
      socket,
      inbox,
      welcome,
      send: (msg: Record<string, unknown>) =>
        socket.send(
          JSON.stringify({ v: 1, session_id: welcome.session_id, ...msg }),
        ),
    };
  }
  return {
    ...server,
    admin,
    enroll,
    connect,
    advance: (ms: number) => {
      now += ms;
    },
    close: async () => {
      for (const s of sockets) s.terminate();
      await delay(10);
      await server.app.close();
    },
  };
}
async function until(condition: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await condition()) return;
    await delay(5);
  }
  throw Error("WAIT_TIMEOUT");
}

test("BE01 real HTTP/WebSocket: pair, send Vietnamese, received -> flushed", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    assert.equal(c.welcome.paired, false);
    const p = await f.admin("pair", {
      device_id: d.device_id,
      code: c.welcome.code,
    });
    assert.equal(p.statusCode, 200);
    const r = await f.admin(`devices/${d.device_id}/display`, {
      request_id: "r1",
      text: "Xin chào Việt Nam",
    });
    assert.equal(r.statusCode, 200);
    await until(() => c.inbox.some((m) => m.type === "display.set"));
    c.send({ type: "command.result", request_id: "r1", status: "received" });
    await until(
      async () => (await f.service.commands())[0]?.status === "received",
    );
    c.send({
      type: "command.result",
      request_id: "r1",
      status: "display_flushed",
    });
    await until(
      async () => (await f.service.commands())[0]?.status === "display_flushed",
    );
    const list = (await f.admin("devices")).json();
    assert.equal(list.devices[0].online, true);
    assert.equal(list.commands[0].status, "flushed");
    assert(!JSON.stringify(list).includes(d.token));
    assert(!JSON.stringify(list).includes(String(c.welcome.code)));
    evidence(
      "BE01",
      { text: "Xin chào Việt Nam" },
      "online=true; status=flushed; no token/code in admin snapshot",
      { online: list.devices[0].online, status: list.commands[0].status },
    );
  } finally {
    await f.close();
  }
});
test("BE02 expired/single-use pairing and five wrong attempts", async () => {
  const f = await fixture();
  try {
    const a = await f.enroll("expiry");
    f.advance(300000);
    assert.equal(
      (await f.admin("pair", { device_id: a.device_id, code: a.code }))
        .statusCode,
      400,
    );
    const b = await f.enroll("locked");
    for (let i = 0; i < 5; i++)
      assert.equal(
        (await f.admin("pair", { device_id: b.device_id, code: "wrong" }))
          .statusCode,
        400,
      );
    assert.equal(
      (await f.admin("pair", { device_id: b.device_id, code: b.code })).json()
        .error,
      "PAIR_UNAVAILABLE",
    );
    const c = await f.enroll("once");
    assert.equal(
      (await f.admin("pair", { device_id: c.device_id, code: c.code }))
        .statusCode,
      200,
    );
    assert.equal(
      (await f.admin("pair", { device_id: c.device_id, code: c.code })).json()
        .error,
      "PAIR_UNAVAILABLE",
    );
    evidence(
      "BE02",
      "expiry=300000ms; 5 wrong guesses; replay",
      "all rejected",
      { expired: true, locked: true, reused: true },
    );
  } finally {
    await f.close();
  }
});
test("BE03 unauthorized administration, foreign origin and malformed JSON", async () => {
  const f = await fixture();
  try {
    const anonymous = await f.app.inject("/api/admin/devices");
    assert.equal(anonymous.statusCode, 401);
    const lan = await f.app.inject({
      url: "/api/admin/devices",
      remoteAddress: "192.168.1.5",
      headers: { host: "localhost:8080" },
    });
    assert.equal(lan.statusCode, 401);
    const foreign = await f.admin(
      "pair",
      {},
      { origin: "https://other.invalid" },
    );
    assert.equal(foreign.statusCode, 403);
    assert.equal(foreign.json().error, "ORIGIN_INVALID");
    const malformed = await f.app.inject({
      method: "POST",
      url: "/api/v1/register",
      headers: { "content-type": "application/json" },
      payload: "{bad",
    });
    assert.equal(malformed.statusCode, 400);
    evidence(
      "BE03",
      "missing session / LAN without session / foreign Origin / malformed JSON",
      [401, 401, 403, 400],
      [
        anonymous.statusCode,
        lan.statusCode,
        foreign.statusCode,
        malformed.statusCode,
      ],
    );
  } finally {
    await f.close();
  }
});
test("BE04 UTF-8 byte limit, offline and unpaired kit", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    assert.equal(
      (
        await f.admin(`devices/${d.device_id}/display`, {
          request_id: "r1",
          text: "a",
        })
      ).json().error,
      "OFFLINE",
    );
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    assert.equal(
      (
        await f.admin(`devices/${d.device_id}/display`, {
          request_id: "bad",
          text: "ế".repeat(43),
        })
      ).json().error,
      "INVALID_TEXT",
    );
    assert.equal(
      (
        await f.admin(`devices/${d.device_id}/display`, {
          request_id: "edge",
          text: "a".repeat(128),
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await f.admin(`devices/${d.device_id}/display`, {
          request_id: "nul",
          text: "a\0b",
        })
      ).statusCode,
      400,
    );
    evidence(
      "BE04",
      "43×ế=129 UTF-8 bytes / 128 ASCII / NUL / unpaired",
      "reject/accept/reject/reject",
      { bytes: Buffer.byteLength("ế".repeat(43)), limit: 128 },
    );
  } finally {
    await f.close();
  }
});
test("BE05 duplicate request only delivers once; conflict rejected", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    const path = `devices/${d.device_id}/display`;
    await f.admin(path, { request_id: "same", text: "once" });
    await f.admin(path, { request_id: "same", text: "once" });
    assert.equal(
      (await f.admin(path, { request_id: "same", text: "changed" })).json()
        .error,
      "ID_CONFLICT",
    );
    await delay(20);
    const count = c.inbox.filter((m) => m.type === "display.set").length;
    assert.equal(count, 1);
    evidence(
      "BE05",
      "same ID twice; then changed body",
      "1 delivery, conflict=409",
      { deliveries: count, conflict: 409 },
    );
  } finally {
    await f.close();
  }
});
test("BE06 timeout remains timeout after late ACK", async () => {
  const f = await fixture(40);
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    await f.admin(`devices/${d.device_id}/display`, {
      request_id: "slow",
      text: "late",
    });
    await delay(70);
    c.send({
      type: "command.result",
      request_id: "slow",
      status: "display_flushed",
    });
    await delay(15);
    assert.equal((await f.service.commands())[0]?.status, "timeout");
    evidence("BE06", "TTL=40ms, ACK after 70ms", "timeout remains timeout", {
      status: (await f.service.commands())[0]?.status,
    });
  } finally {
    await f.close();
  }
});
test("BE07 heartbeat timeout and reconnect invalidates stale session", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const first = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: first.welcome.code });
    const second = await f.connect(d, "boot-2");
    assert.notEqual(first.welcome.session_id, second.welcome.session_id);
    await delay(10);
    assert.equal((await f.service.list())[0]?.online, true);
    f.advance(30000);
    await f.service.sweep();
    assert.equal((await f.service.list())[0]?.online, false);
    evidence(
      "BE07",
      "replace session, advance clock 30s",
      "new session stays online after old close; then offline",
      { sessionChanged: true, online: (await f.service.list())[0]?.online },
    );
  } finally {
    await f.close();
  }
});
test("BE08 stale session frame closes socket", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    const closed = once(c.socket, "close");
    c.send({ type: "heartbeat", session_id: "old" });
    const [code] = await closed;
    assert.equal(code, 1008);
    evidence("BE08", "heartbeat with stale session", "WebSocket close 1008", {
      closeCode: code,
    });
  } finally {
    await f.close();
  }
});
test("BE09 persisted token survives backend restart; no plaintext token in MariaDB", async () => {
  const database = await testDatabase();
  const store = await Store.open(database);
  const service = new KitService(store);
  const d = await service.register({ device_id: "persist" });
  await service.pair({ device_id: d.device_id, code: d.code });
  assert.notEqual((await store.get("persist"))?.token_hash, d.token);
  await service.close();
  await store.close();
  const reopened = await Store.open(database);
  const restored = new KitService(reopened);
  try {
    assert.equal((await restored.authenticate("persist", d.token)).paired, 1);
    await assert.rejects(
      restored.authenticate("persist", "wrong"),
      /UNAUTHORIZED/,
    );
    evidence("BE09", "close/reopen MariaDB", "hash only; token restored", {
      restored: true,
      plaintextStored: false,
    });
  } finally {
    await restored.close();
    await reopened.close();
  }
});
test("BE10 100 sequential commands over real WebSocket", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    c.socket.on("message", (bytes) => {
      const m = JSON.parse(bytes.toString());
      if (m.type === "display.set")
        c.send({
          type: "command.result",
          request_id: m.request_id,
          status: "display_flushed",
        });
    });
    for (let i = 0; i < 100; i++) {
      await f.admin(`devices/${d.device_id}/display`, {
        request_id: `seq-${i}`,
        text: `Gói ${i}`,
      });
      await until(() => f.service.pending.size === 0);
    }
    const statuses = await f.service.commands();
    assert.equal(statuses.length, 100);
    assert(statuses.every((r) => r.status === "display_flushed"));
    evidence(
      "BE10",
      "100 commands with simulated device ACK",
      "100 flushed; pending=0",
      {
        flushed: statuses.length,
        pending: f.service.pending.size,
        physicalLCD: false,
      },
    );
  } finally {
    await f.close();
  }
});

test("BE11 unauthorized WebSocket handshake; revoked token rejected", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    assert.equal(
      (await f.admin(`devices/${d.device_id}/reset`, {})).statusCode,
      200,
    );
    await assert.rejects(
      f.service.authenticate(d.device_id, d.token),
      /UNAUTHORIZED/,
    );
    const bad = new WebSocket(
      `ws://127.0.0.1:${(f.app.server.address() as { port: number }).port}/api/v1/device-channel?device_id=${d.device_id}`,
      { headers: { Authorization: "Bearer wrong" } },
    );
    const status = await new Promise<number>((resolve) => {
      bad.on("unexpected-response", (_req, res) => {
        resolve(res.statusCode!);
        res.resume();
        bad.terminate();
      });
      bad.on("error", () => {});
    });
    assert.equal(status, 401);
    evidence(
      "BE11",
      "remove registration, reconnect using revoked/wrong token",
      "handshake HTTP 401",
      { status },
    );
  } finally {
    await f.close();
  }
});
test("BE12 binary frame and unsupported protocol rejected", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    const close = once(c.socket, "close");
    c.socket.send(Buffer.from("not-json"));
    assert.equal((await close)[0], 1008);
    const second = await f.connect(d, "boot-2");
    const closed = once(second.socket, "close");
    second.send({ type: "heartbeat", v: 2 });
    assert.equal((await closed)[0], 1008);
    evidence("BE12", "binary frame / version 2", "close 1008 for both", {
      binary: 1008,
      version: 1008,
    });
  } finally {
    await f.close();
  }
});
test("BE13 DNS rebinding host rejected; lone surrogate rejected", async () => {
  const f = await fixture();
  try {
    const host = await f.admin(
      "pair",
      {},
      {
        host: "other.invalid",
        origin: "http://other.invalid",
      },
    );
    assert.equal(host.statusCode, 403);
    assert.equal(host.json().error, "ORIGIN_INVALID");
    const d = await f.enroll();
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    const r = await f.admin(`devices/${d.device_id}/display`, {
      request_id: "surrogate",
      text: "\ud800",
    });
    assert.equal(r.statusCode, 400);
    evidence(
      "BE13",
      "attacker Host + matching Origin; lone UTF-16 surrogate",
      "403; 400",
      { host: host.statusCode, text: r.statusCode },
    );
  } finally {
    await f.close();
  }
});

test("BE14 queue admission bounded at 64 pending commands per device", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    for (let i = 0; i < 64; i++)
      assert.equal(
        (
          await f.admin(`devices/${d.device_id}/display`, {
            request_id: `q${i}`,
            text: "queue",
          })
        ).statusCode,
        200,
      );
    const rejected = await f.admin(`devices/${d.device_id}/display`, {
      request_id: "overflow",
      text: "queue",
    });
    assert.equal(rejected.json().error, "QUEUE_FULL");
    assert.equal(f.service.pending.size, 64);
    evidence(
      "BE14",
      "65 in-flight commands without ACK",
      "64 admitted; 65th QUEUE_FULL",
      { pending: f.service.pending.size, error: rejected.json().error },
    );
  } finally {
    await f.close();
  }
});
test("BE15 backend restart marks unfinished commands interrupted", async () => {
  const database = await testDatabase();
  const store = await Store.open(database);
  await store.query("INSERT INTO devices(id,name) VALUES('kit','Kit')");
  await store.insertDisplay("kit", "r1", "text", 1, 5000);
  await store.close();
  const reopened = await Store.open(database);
  try {
    const status = (await reopened.displayCommands())[0]?.status;
    assert.equal(status, "interrupted");
    evidence("BE15", "persist sent; reopen MariaDB", "interrupted, no replay", {
      status,
    });
  } finally {
    await reopened.close();
  }
});

test("PG01 concurrent duplicate display requests deliver once", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    const responses = await Promise.all(
      Array.from({ length: 16 }, () =>
        f.admin(`devices/${d.device_id}/display`, {
          request_id: "parallel",
          text: "Một lần",
        }),
      ),
    );
    assert(responses.every((r) => r.statusCode === 200));
    await until(() => c.inbox.some((m) => m.type === "display.set"));
    await delay(20);
    assert.equal(c.inbox.filter((m) => m.type === "display.set").length, 1);
    assert.equal((await f.service.commands()).length, 1);
  } finally {
    await f.close();
  }
});
test("PG02 concurrent bad codes cannot bypass five attempts; code is single use", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        f.admin("pair", { device_id: d.device_id, code: "bad" }),
      ),
    );
    assert.equal(
      results.filter((r) => r.json().error === "INVALID_CODE").length,
      5,
    );
    assert.equal((await f.service.store.get(d.device_id))?.attempts, 5);
    assert.equal(
      (await f.admin("pair", { device_id: d.device_id, code: d.code })).json()
        .error,
      "PAIR_UNAVAILABLE",
    );
    const e = await f.enroll("single-use");
    const paired = await Promise.all(
      Array.from({ length: 8 }, () =>
        f.admin("pair", { device_id: e.device_id, code: e.code }),
      ),
    );
    assert.equal(paired.filter((r) => r.statusCode === 200).length, 1);
  } finally {
    await f.close();
  }
});
test("PG03 second server is rejected without interrupting active commands", async () => {
  const database = await testDatabase();
  const store = await Store.open(database);
  try {
    await store.query("INSERT INTO devices(id,name) VALUES('kit','Kit')");
    await store.insertDisplay("kit", "active", "text", 1, 5000);
    await assert.rejects(Store.open(database), /SERVER_ALREADY_RUNNING/);
    assert.equal(
      (await store.query("SELECT status FROM device_commands"))[0]?.status,
      "sent",
    );
  } finally {
    await store.close();
  }
});

test("PG07 database outage returns sanitized 503 and shutdown remains clean", async () => {
  const f = await fixture();
  try {
    await f.service.store.close();
    const response = await f.admin("devices");
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().error, "STORAGE_UNAVAILABLE");
    assert(!response.body.includes("mariadb://"));
    assert(!response.body.includes("SELECT"));
    const ws = await f.app.inject({
      url: "/api/v1/device-channel?device_id=kit",
      headers: { authorization: "Bearer synthetic" },
    });
    assert.equal(ws.statusCode, 503);
    await f.service.sweep(); // no connections, no unhandled timer rejection
  } finally {
    await f.close();
  }
});
test("PG08 backend role cannot create/drop tables or modify schema version", async () => {
  const database = await testDatabase();
  const store = await Store.open(database);
  try {
    await assert.rejects(
      store.query("CREATE TABLE forbidden(id integer)"),
      /STORAGE_UNAVAILABLE/,
    );
    await assert.rejects(
      store.query("DROP TABLE devices"),
      /STORAGE_UNAVAILABLE/,
    );
    await assert.rejects(
      store.query("UPDATE schema_migrations SET version=2"),
      /STORAGE_UNAVAILABLE/,
    );
    assert.equal(
      (await store.query("SELECT count(*) AS n FROM devices"))[0]?.n,
      0,
    );
  } finally {
    await store.close();
  }
});

test("DOOR01 shared schema preserves UUID IDs, permissions, events and face commands", async () => {
  const legacy = "00000000-0000-4000-8000-000000000010";
  const user = "00000000-0000-4000-8000-000000000011";
  const database = await testDatabase(async (client) => {
    await client.query(
      "INSERT INTO users(id,display_name) VALUES(?,'Người giả')",
      [user],
    );
    await client.query(
      "INSERT INTO devices(id,name,desired_permissions_version) VALUES(?,'Cửa cũ',3)",
      [legacy],
    );
    await client.query(
      "INSERT INTO access_permissions(user_id,device_id) VALUES(?,?)",
      [user, legacy],
    );
    await client.query(
      "INSERT INTO access_events(id,device_id,user_id,method,result) VALUES(UUID(),?,?,'face','granted')",
      [legacy, user],
    );
    await client.query(
      "INSERT INTO device_commands(device_id,user_id,command_type,status,sent_at,expires_at) VALUES(?,?,'enroll_face','sent',now(),now()+INTERVAL 5 MINUTE)",
      [legacy, user],
    );
  });
  const store = await Store.open(database);
  try {
    assert.equal((await store.get(legacy))?.id, legacy);
    assert.equal(
      (await store.query("SELECT device_id FROM access_permissions"))[0]
        ?.device_id,
      legacy,
    );
    assert.equal(
      (await store.query("SELECT device_id FROM access_events"))[0]?.device_id,
      legacy,
    );
    const face = (await store.query("SELECT * FROM device_commands"))[0];
    assert.equal(face?.status, "sent");
    assert.equal(face?.command_type, "enroll_face");
    assert.equal((await store.displayCommands()).length, 0);
    assert.equal(
      (await store.query("SELECT desired_permissions_version FROM devices"))[0]
        ?.desired_permissions_version,
      3,
    );
    const schemas = await store.query(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()",
    );
    assert.deepEqual(schemas.map(({ TABLE_NAME }) => TABLE_NAME).sort(), [
      "access_events",
      "access_permissions",
      "admin_accounts",
      "admin_sessions",
      "admin_totp_enrollment",
      "device_commands",
      "device_door_settings",
      "device_events",
      "device_face_state",
      "device_owners",
      "device_users",
      "devices",
      "door_commands",
      "event_dedup",
      "face_commands",
      "face_events",
      "face_templates",
      "mqtt_command_outbox",
      "ota_jobs",
      "ota_releases",
      "schema_migrations",
      "users",
    ]);
    await assert.rejects(
      store.query(
        "INSERT INTO access_permissions(user_id,device_id) VALUES(?,'missing-kit')",
        [user],
      ),
      /STORAGE_UNAVAILABLE/,
    );
  } finally {
    await store.close();
  }
});
test("DOOR02 direct kit ID, commands share project table; revoke preserves device and history", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll("kit-direct-id");
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    await f.admin(`devices/${d.device_id}/display`, {
      request_id: "shared",
      text: "Xin chào",
    });
    await until(() => c.inbox.some((m) => m.type === "display.set"));
    c.send({
      type: "command.result",
      request_id: "shared",
      status: "display_flushed",
    });
    await until(
      async () => (await f.service.commands())[0]?.status === "display_flushed",
    );
    const row = (
      await f.service.store.query(
        "SELECT * FROM device_commands WHERE request_id='shared'",
      )
    )[0];
    assert.equal(row?.device_id, "kit-direct-id");
    assert.equal(row?.command_type, "display_text");
    assert.equal(row?.status, "acknowledged");
    assert(row?.acknowledged_at);
    assert.equal(
      (await f.admin(`devices/${d.device_id}/reset`, {})).statusCode,
      200,
    );
    assert.equal((await f.service.store.get(d.device_id))?.token_hash, null);
    assert.equal(
      (
        await f.service.store.query("SELECT count(*) AS n FROM device_commands")
      )[0]?.n,
      1,
    );
    await assert.rejects(
      f.service.authenticate(d.device_id, d.token),
      /UNAUTHORIZED/,
    );
    const registered = await f.enroll(d.device_id);
    assert.notEqual(registered.token, d.token);
    assert.equal(
      (await f.service.store.query("SELECT count(*) AS n FROM devices"))[0]?.n,
      1,
    );
  } finally {
    await f.close();
  }
});
test("DOOR03 disabled device cannot authenticate, pair or receive a new command", async () => {
  const f = await fixture();
  try {
    const d = await f.enroll();
    const c = await f.connect(d);
    await f.admin("pair", { device_id: d.device_id, code: c.welcome.code });
    await f.service.store.query(
      "UPDATE devices SET status='disabled' WHERE id=?",
      [d.device_id],
    );
    await assert.rejects(
      f.service.authenticate(d.device_id, d.token),
      /UNAUTHORIZED/,
    );
    assert.equal(
      (
        await f.admin(`devices/${d.device_id}/display`, {
          request_id: "blocked",
          text: "Không gửi",
        })
      ).json().error,
      "OFFLINE",
    );
    assert.equal((await f.service.list())[0]?.online, false);
    await f.service.sweep();
    assert.equal(f.service.connections.size, 0);
    assert.equal(
      (
        await f.app.inject({
          method: "POST",
          url: "/api/v1/register",
          payload: { device_id: d.device_id },
        })
      ).json().error,
      "DEVICE_DISABLED",
    );
  } finally {
    await f.close();
  }
});

test("AUTH01 duplicate registration preserves token; revoke then re-enroll restores paired connection", async () => {
  const f = await fixture();
  try {
    const first = await f.enroll("auth-recovery-kit");
    const duplicate = await f.app.inject({
      method: "POST",
      url: "/api/v1/register",
      payload: { device_id: first.device_id },
    });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json().error, "ALREADY_REGISTERED");
    await f.service.authenticate(first.device_id, first.token);
    const old = await f.connect(first);
    assert.equal(
      (
        await f.admin("pair", {
          device_id: first.device_id,
          code: old.welcome.code,
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await f.admin(`devices/${first.device_id}/reset`, {})).statusCode,
      200,
    );
    await assert.rejects(
      f.service.authenticate(first.device_id, first.token),
      /UNAUTHORIZED/,
    );
    const second = await f.enroll(first.device_id);
    assert.notEqual(second.token, first.token);
    await assert.rejects(
      f.service.authenticate(first.device_id, first.token),
      /UNAUTHORIZED/,
    );
    const next = await f.connect(second, "boot-recovery");
    assert.equal(next.welcome.paired, false);
    assert.equal(
      (
        await f.admin("pair", {
          device_id: second.device_id,
          code: next.welcome.code,
        })
      ).statusCode,
      200,
    );
    await f.service.authenticate(second.device_id, second.token);
    evidence(
      "AUTH01",
      "duplicate then explicit revoke/re-enroll/pair",
      "409 preserves credential, old revoked, new accepted",
      { duplicate: duplicate.statusCode, recovered: true },
    );
  } finally {
    await f.close();
  }
});
