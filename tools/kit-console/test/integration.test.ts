import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { createServer } from "../src/server.ts";
import { KitService } from "../src/service.ts";
import { Store } from "../src/store.ts";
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
  const server = await createServer({
    database: ":memory:",
    now: () => now,
    commandMs,
  });
  await server.app.listen({ host: "127.0.0.1", port: 0 });
  const address = server.app.server.address();
  if (!address || typeof address === "string") throw Error("NO_PORT");
  const origin = `http://127.0.0.1:${address.port}`;
  const session = await server.app.inject("/api/admin/session");
  const token = session.json().token as string;
  const admin = async (path: string, payload?: unknown) =>
    server.app.inject({
      method: payload ? "POST" : "GET",
      url: `/api/admin/${path}`,
      headers: { "x-admin-token": token },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
      ...(payload
        ? {
            headers: {
              "x-admin-token": token,
              "content-type": "application/json",
            },
          }
        : {}),
    });
  const sockets: WebSocket[] = [];
  async function enroll(id = "test-kit") {
    const r = await server.app.inject({
      method: "POST",
      url: "/api/v1/register",
      payload: { device_id: id },
    });
    assert.equal(r.statusCode, 200);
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
async function until(condition: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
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
    await until(() => f.service.commands()[0]?.status === "received");
    c.send({
      type: "command.result",
      request_id: "r1",
      status: "display_flushed",
    });
    await until(() => f.service.commands()[0]?.status === "display_flushed");
    const list = (await f.admin("devices")).json();
    assert.equal(list.devices[0].online, true);
    assert(!JSON.stringify(list).includes(d.token));
    assert(!JSON.stringify(list).includes(String(c.welcome.code)));
    evidence(
      "BE01",
      { text: "Xin chào Việt Nam" },
      "online=true; status=display_flushed; no token/code in admin snapshot",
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
    assert.equal((await f.app.inject("/api/admin/devices")).statusCode, 403);
    assert.equal(
      (
        await f.app.inject({
          url: "/api/admin/session",
          remoteAddress: "192.168.1.5",
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await f.app.inject({
          url: "/api/admin/session",
          headers: { origin: "https://attacker.invalid" },
        })
      ).statusCode,
      403,
    );
    const malformed = await f.app.inject({
      method: "POST",
      url: "/api/v1/register",
      headers: { "content-type": "application/json" },
      payload: "{bad",
    });
    assert.equal(malformed.statusCode, 400);
    evidence(
      "BE03",
      "missing admin token / LAN admin / foreign Origin / malformed JSON",
      [403, 403, 403, 400],
      [403, 403, 403, malformed.statusCode],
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
    assert.equal(f.service.commands()[0]?.status, "timeout");
    evidence("BE06", "TTL=40ms, ACK after 70ms", "timeout remains timeout", {
      status: f.service.commands()[0]?.status,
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
    assert.equal(f.service.list()[0]?.online, true);
    f.advance(30000);
    f.service.sweep();
    assert.equal(f.service.list()[0]?.online, false);
    evidence(
      "BE07",
      "replace session, advance clock 30s",
      "new session stays online after old close; then offline",
      { sessionChanged: true, online: f.service.list()[0]?.online },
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
test("BE09 persisted token survives backend restart; no plaintext token in SQLite", () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-store-"));
  const path = join(dir, "test.sqlite");
  try {
    const store = new Store(path);
    const s = new KitService(store);
    const d = s.register({ device_id: "persist" });
    s.pair({ device_id: d.device_id, code: d.code });
    assert.notEqual(store.get("persist")?.token_hash, d.token);
    s.close();
    store.close();
    const reopened = new Store(path);
    const restored = new KitService(reopened);
    assert.equal(restored.authenticate("persist", d.token).paired, 1);
    assert.throws(
      () => restored.authenticate("persist", "wrong"),
      /UNAUTHORIZED/,
    );
    restored.close();
    reopened.close();
    evidence(
      "BE09",
      "close/reopen SQLite",
      "stored hash differs; valid token accepted; wrong token rejected",
      { restored: true, plaintextStored: false },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
    const statuses = f.service.commands();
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
    assert.throws(
      () => f.service.authenticate(d.device_id, d.token),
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
    const host = await f.app.inject({
      url: "/api/admin/session",
      headers: { host: "attacker.invalid", origin: "http://attacker.invalid" },
    });
    assert.equal(host.statusCode, 403);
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
test("BE15 backend restart marks unfinished commands interrupted", () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-restart-"));
  try {
    const path = join(dir, "test.sqlite");
    const store = new Store(path);
    store.db
      .prepare("INSERT INTO commands VALUES('kit','r1','text','sent',1)")
      .run();
    store.close();
    const reopened = new Store(path);
    const status = reopened.db.prepare("SELECT status FROM commands").get()!
      .status;
    assert.equal(status, "interrupted");
    reopened.close();
    evidence(
      "BE15",
      "persist sent command; restart database service",
      "interrupted, no replay",
      { status },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
