import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import mariadb from "mariadb";
import { createServer } from "../src/server.ts";
import { databaseConfig } from "../src/db-config.ts";
import { grantRuntime } from "../src/grant-runtime.ts";
import { applyUpgrade } from "../src/migrate.ts";
import { hash } from "../src/protocol.ts";
import {
  fixturePassword,
  login,
  openOwner,
  ownDevice,
  seedAccount,
} from "./admin-fixture.ts";
import { ownerUrl, testDatabase } from "./database.ts";

for (const version of [1, 2, 3, 4] as const) {
  test(`D5 migration v${version}→v5 bảo toàn dữ liệu và giới hạn quyền runtime`, async (t) => {
    const database = await testDatabase(
      async (db) => {
        await db.query(`
        INSERT INTO users(id,display_name) VALUES('00000000-0000-4000-8000-000000000001','Người thử');
        INSERT INTO devices(id,name) VALUES('legacy-kit','Kit thử');
        INSERT INTO access_permissions(user_id,device_id) SELECT id,'legacy-kit' FROM users;
        INSERT INTO access_events(id,user_id,device_id,method,result) SELECT UUID(),id,'legacy-kit','face','denied' FROM users;
        INSERT INTO device_commands(device_id,command_type,request_id,display_text,created_at,expires_at)
          VALUES('legacy-kit','display_text','legacy-request','Chữ thử','2026-01-01','2026-01-02');
      `);
        if (version >= 2)
          await db.query(`
        INSERT INTO mqtt_command_outbox(command_id,target_boot_id,payload)
          SELECT id,'boot-old','{}' FROM device_commands
      `);
        if (version === 4) {
          await seedAccount(db, "preserved_d5");
          await db.query(
            "INSERT INTO device_owners(account_id,device_id) SELECT id,'legacy-kit' FROM admin_accounts",
          );
        }
        if (version >= 3)
          await db.query(`
        INSERT INTO device_events(device_id,event_id,boot_id,event_type,payload)
          VALUES('legacy-kit','event-old','boot-old','device.test','{}')
      `);
      },
      version === 1 ? { legacySchema: true } : { schemaVersion: version },
    );
    if (version < 4)
      await assert.rejects(
        createServer({ database }),
        /SCHEMA_VERSION_MISMATCH/,
      );
    else
      await assert.rejects(
        createServer({
          database,
          ota: {
            directory: "/tmp/unused-ota-fixture",
            origin: "https://kit.example.test",
          },
        }),
        /OTA_SCHEMA_UPGRADE_REQUIRED/,
      );
    const owner = await mariadb.createConnection({
      ...databaseConfig(ownerUrl(database)),
      multipleStatements: true,
    });
    t.after(() => owner.end());
    const tables = [
      "users",
      "devices",
      "access_permissions",
      "access_events",
      "device_commands",
    ];
    if (version >= 2) tables.push("mqtt_command_outbox");
    if (version >= 3) tables.push("device_events");
    if (version === 4) tables.push("admin_accounts", "device_owners");
    // 009 thêm cột vào access_events; so sánh trên các cột đã có trước nâng cấp.
    const read = (table: string) =>
      owner.query(
        table === "access_events"
          ? "SELECT id,device_id,user_id,method,result,occurred_at,received_at FROM access_events"
          : `SELECT * FROM ${table}`,
      );
    const before = await Promise.all(tables.map(read));
    await applyUpgrade(owner);
    const versions = await owner.query(
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    assert.deepEqual(
      versions.map((row: { version: number }) => row.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );
    assert.deepEqual(await Promise.all(tables.map(read)), before);
    await seedAccount(owner);
    const [{ id: accountId }] = await owner.query(
      "SELECT id FROM admin_accounts WHERE username='test_admin'",
    );
    await ownDevice(owner, accountId, "legacy-kit");
    await grantRuntime(
      owner,
      String(databaseConfig(database).database),
      "kit_test_app",
    );

    const runtime = await mariadb.createConnection(databaseConfig(database));
    t.after(() => runtime.end());
    assert.equal(
      (
        await runtime.query(
          "SELECT username FROM admin_accounts WHERE username='test_admin'",
        )
      )[0].username,
      "test_admin",
    );
    assert.equal(
      (await runtime.query("SELECT device_id FROM device_owners"))[0].device_id,
      "legacy-kit",
    );
    const tokenHash = hash("synthetic-session");
    await runtime.execute(
      `INSERT INTO admin_sessions(token_hash,account_id,csrf_token,expires_at,created_at)
       VALUES(?,?,?,CURRENT_TIMESTAMP(3)+INTERVAL 1 HOUR,CURRENT_TIMESTAMP(3))`,
      [tokenHash, accountId, hash("synthetic-csrf")],
    );
    await runtime.execute(
      "UPDATE admin_sessions SET revoked_at=CURRENT_TIMESTAMP(3) WHERE token_hash=?",
      [tokenHash],
    );
    assert(
      (await runtime.query("SELECT revoked_at FROM admin_sessions"))[0]
        .revoked_at,
    );
    for (const sql of [
      "INSERT INTO admin_accounts(username,password_hash) VALUES('blocked','blocked')",
      "UPDATE admin_accounts SET status='disabled'",
      "UPDATE admin_sessions SET expires_at=CURRENT_TIMESTAMP(3)",
      "UPDATE device_owners SET created_at=CURRENT_TIMESTAMP(3)",
      "INSERT INTO device_owners(account_id,device_id) SELECT id,'legacy-kit' FROM admin_accounts",
      ...["admin_accounts", "admin_sessions", "device_owners"].flatMap(
        (table) => [
          `DELETE FROM ${table} WHERE 1=0`,
          `ALTER TABLE ${table} ADD COLUMN blocked INT`,
          `DROP TABLE ${table}`,
        ],
      ),
    ])
      await assert.rejects(runtime.query(sql), /denied/i);
  });
}

test("D5 CLI tạo từ env/stdin, gán/gỡ kit, từ chối trùng và khóa runtime", async (t) => {
  const database = await testDatabase(async (db) => {
    await db.query("INSERT INTO devices(id,name) VALUES('cli-kit','Kit thử')");
  });
  const secret = randomBytes(24).toString("hex");
  function cli(args: string[], mode?: "env" | "stdin") {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/admin-cli.ts", ...args],
      {
        cwd: fileURLToPath(new URL("../", import.meta.url)),
        env: {
          ...process.env,
          KIT_ADMIN_DATABASE_URL: ownerUrl(database),
          KIT_ADMIN_PASSWORD: mode === "env" ? secret : undefined,
        },
        input: mode === "stdin" ? secret + "\n" : "",
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    assert.ifError(result.error);
    assert(
      !result.stdout.includes(secret) && !result.stderr.includes(secret),
      "CLI đã in mật khẩu",
    );
    return result;
  }
  assert.equal(cli(["create", "from_env"], "env").status, 0);
  assert.equal(cli(["create", "from_stdin"], "stdin").status, 0);
  assert.equal(cli(["create", "from_env"], "stdin").status, 1);
  assert.equal(cli(["grant", "from_env", "cli-kit"]).status, 0);
  assert.equal(cli(["grant", "from_env", "cli-kit"]).status, 0);
  assert.equal(cli(["grant", "unknown", "cli-kit"]).status, 1);
  const owner = await openOwner(database);
  t.after(() => owner.end());
  try {
    const { app } = await createServer({ database });
    try {
      const denied = cli(["revoke", "from_env", "cli-kit"]);
      assert.equal(denied.status, 1);
      assert.match(denied.stderr, /dừng backend/);
      for (const username of ["from_env", "from_stdin"]) {
        const response = await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { username, password: secret },
        });
        assert.equal(response.statusCode, 200);
      }
    } finally {
      await app.close();
    }
    assert.equal(
      (await owner.query("SELECT device_id FROM device_owners")).length,
      1,
    );
    assert.equal(cli(["revoke", "from_env", "cli-kit"]).status, 0);
    assert.equal(
      (await owner.query("SELECT device_id FROM device_owners")).length,
      0,
    );
  } finally {
    assert.equal(
      (await owner.query("SELECT username FROM admin_accounts")).length,
      2,
    );
  }
});

async function authFixture(
  t: TestContext,
  options: Partial<Parameters<typeof createServer>[0]> = {},
) {
  const database = await testDatabase(async (db) => {
    await seedAccount(db);
    await seedAccount(db, "other_admin");
  });
  const { app } = await createServer({ ...options, database });
  t.after(() => app.close());
  const owner = await openOwner(database);
  t.after(() => owner.end());
  return { app, owner };
}

test("D5 cookie HTTPS, no-store, CSRF/origin, logout, hạn phiên và tài khoản disabled", async (t) => {
  let now = Date.now();
  const origin = "https://console.example.test";
  const { app, owner } = await authFixture(t, {
    origin,
    now: () => now,
    sessionSeconds: 60,
  });
  const anonymous = await app.inject("/api/admin/devices");
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json().error, "UNAUTHORIZED");
  assert.equal(anonymous.headers["cache-control"], "no-store");
  assert.match(
    String(anonymous.headers["content-security-policy"]),
    /script-src 'self';.*frame-ancestors 'none'/,
  );
  assert.equal(anonymous.headers["x-content-type-options"], "nosniff");
  assert.equal((await app.inject("/api/auth/me")).statusCode, 401);
  const first = await login(app);
  for (const attr of [
    /HttpOnly/i,
    /SameSite=Lax/i,
    /Path=\//i,
    /Secure/i,
    /Max-Age=60/i,
  ])
    assert.match(String(first.response.headers["set-cookie"]), attr);
  assert.equal(first.response.headers["cache-control"], "no-store");
  const me = () => app.inject({ url: "/api/auth/me", headers: first.headers });
  const current = await me();
  assert.equal(current.statusCode, 200);
  assert.equal(current.headers["cache-control"], "no-store");
  assert.deepEqual(current.json(), first.response.json());
  const [stored] = await owner.query(
    "SELECT token_hash,csrf_token FROM admin_sessions",
  );
  assert.equal(
    stored.token_hash,
    hash(first.headers.cookie.slice("kit_admin_session=".length)),
  );
  assert.equal(stored.csrf_token, first.headers["x-csrf-token"]);
  assert.equal(current.body.includes(stored.token_hash), false);

  for (const [headers, error] of [
    [
      {
        ...first.headers,
        origin: "https://other.example.test",
        host: "other.example.test",
      },
      "ORIGIN_INVALID",
    ],
    [{ origin, cookie: first.headers.cookie }, "CSRF_INVALID"],
    [
      { ...first.headers, origin, "x-csrf-token": "0".repeat(64) },
      "CSRF_INVALID",
    ],
  ] as const) {
    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers,
    });
    assert.equal(logout.statusCode, 403);
    assert.equal(logout.json().error, error);
    assert.equal((await me()).statusCode, 200);
  }
  const logout = await app.inject({
    method: "POST",
    url: "/api/auth/logout",
    headers: { ...first.headers, origin },
  });
  assert.equal(logout.statusCode, 204);
  assert.match(String(logout.headers["set-cookie"]), /Max-Age=0/i);
  assert.equal(logout.headers["cache-control"], "no-store");
  assert.equal((await me()).statusCode, 401);
  assert(
    (await owner.query("SELECT revoked_at FROM admin_sessions"))[0].revoked_at,
  );

  const second = await login(app);
  now += 60_000;
  assert.equal(
    (await app.inject({ url: "/api/auth/me", headers: second.headers }))
      .statusCode,
    401,
  );
  const third = await login(app, "other_admin");
  await owner.query(
    "UPDATE admin_accounts SET status='disabled' WHERE username='other_admin'",
  );
  assert.equal(
    (await app.inject({ url: "/api/auth/me", headers: third.headers }))
      .statusCode,
    401,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "other_admin", password: fixturePassword },
      })
    ).statusCode,
    401,
  );
});

test("D5 giới hạn IP/user đếm sai mật khẩu, thành công xóa bucket user và mặc định bỏ qua forwarded IP", async (t) => {
  let now = Date.now();
  const { app } = await authFixture(t, { now: () => now });
  const attempt = (
    username: string,
    password: string,
    forwarded = "192.0.2.1",
  ) =>
    app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "x-forwarded-for": forwarded },
      payload: { username, password },
    });
  for (let i = 0; i < 4; i++)
    assert.equal((await attempt("test_admin", "wrong")).statusCode, 401);
  for (let i = 0; i < 6; i++)
    assert.equal(
      (await attempt("test_admin", fixturePassword)).statusCode,
      200,
    );
  for (let i = 0; i < 5; i++)
    assert.equal((await attempt("test_admin", "wrong")).statusCode, 401);
  const locked = await attempt("test_admin", fixturePassword, "192.0.2.2");
  assert.equal(locked.statusCode, 429);
  assert.equal(locked.json().error, "RATE_LIMITED");
  for (let i = 0; i < 14; i++)
    assert.equal((await attempt(`unknown_${i}`, "")).statusCode, 400);
  assert.equal((await attempt("other_admin", fixturePassword)).statusCode, 429);
  now += 15 * 60_000;
  assert.equal((await attempt("test_admin", fixturePassword)).statusCode, 200);
});

test("D5 proxy chỉ dùng IP chuyển tiếp khi trustProxy được bật", async (t) => {
  const { app } = await authFixture(t, { trustProxy: true });
  const attempt = (
    forwarded: string,
    password: string,
    remoteAddress = "127.0.0.1",
  ) =>
    app.inject({
      remoteAddress,
      method: "POST",
      url: "/api/auth/login",
      headers: { "x-forwarded-for": forwarded },
      payload: { username: "test_admin", password },
    });
  for (let i = 0; i < 5; i++)
    assert.equal((await attempt("192.0.2.1", "wrong")).statusCode, 401);
  assert.equal((await attempt("192.0.2.1", fixturePassword)).statusCode, 429);
  assert.equal(
    (await attempt("192.0.2.99, 192.0.2.1", fixturePassword)).statusCode,
    429,
  );
  assert.equal(
    (await attempt("192.0.2.1", fixturePassword, "192.0.2.3")).statusCode,
    200,
  );
  assert.equal((await attempt("192.0.2.2", fixturePassword)).statusCode, 200);
});

test("D5 hai tài khoản chỉ thấy kit, lệnh và sự kiện của mình", async (t) => {
  const { app, owner } = await authFixture(t);
  const a = await login(app);
  const b = await login(app, "other_admin");
  for (const [session, device] of [
    [a, "kit-a"],
    [b, "kit-b"],
  ] as const) {
    await owner.execute(
      "INSERT INTO devices(id,name,token_hash,paired) VALUES(?,?,?,1)",
      [device, device, hash(device)],
    );
    await ownDevice(owner, session.user.id, device);
    await owner.execute(
      `
      INSERT INTO device_commands(device_id,request_id,command_type,display_text,created_at,expires_at)
      VALUES(?,'request','display_text',?,'2026-11-01','2026-12-01')
    `,
      [device, device],
    );
    await owner.execute(
      `
      INSERT INTO device_events(device_id,event_id,boot_id,event_type,payload)
      VALUES(?,'event','boot','device.test','{"source":"portal","seq":1}')
    `,
      [device],
    );
  }
  for (const [session, own, other] of [
    [a, "kit-a", "kit-b"],
    [b, "kit-b", "kit-a"],
  ] as const) {
    const snapshot = await session.admin("devices");
    assert.equal(snapshot.statusCode, 200);
    const data = snapshot.json();
    assert.deepEqual(
      data.devices.map(({ id }: { id: string }) => id),
      [own],
    );
    assert.deepEqual(
      data.commands.map(({ device_id }: { device_id: string }) => device_id),
      [own],
    );
    for (const path of ["device-events", `devices/${own}/events`]) {
      const feed = await session.admin(path);
      assert.equal(feed.statusCode, 200);
      assert.deepEqual(
        feed
          .json()
          .events.map(({ device_id }: { device_id: string }) => device_id),
        [own],
      );
      assert.doesNotMatch(
        feed.body,
        /password_hash|token_hash|code_hash|mqtts?:\/\//,
      );
    }
    assert.doesNotMatch(
      snapshot.body,
      /password_hash|token_hash|code_hash|mqtts?:\/\//,
    );
    const command = await session.admin(`devices/${own}/commands/request`);
    assert.equal(command.statusCode, 200);
    for (const [path, body] of [
      [`devices/${other}/events`, undefined],
      [`devices/${other}/commands/request`, undefined],
      [`devices/${other}/display`, { request_id: "blocked", text: "blocked" }],
      [`devices/${other}/reset`, {}],
      ["pair", { device_id: other, code: "00000000" }],
    ] as const) {
      const denied = await session.admin(path, body);
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.json().error, "FORBIDDEN");
    }
    const csrf = await session.admin(
      `devices/${own}/reset`,
      {},
      { "x-csrf-token": "" },
    );
    assert.equal(csrf.statusCode, 403);
    assert.equal(csrf.json().error, "CSRF_INVALID");
  }
});

test("Web Console từ chối tài khoản A trên từng API của kit B", async (t) => {
  const { app, owner } = await authFixture(t);
  const a = await login(app);
  const b = await login(app, "other_admin");
  for (const [session, id] of [
    [a, "kit-a"],
    [b, "kit-b"],
  ] as const) {
    await owner.execute("INSERT INTO devices(id,name) VALUES(?,?)", [id, id]);
    await ownDevice(owner, session.user.id, id);
  }
  const created = await app.inject({
    method: "POST",
    url: "/api/kits/kit-b/users",
    headers: b.headers,
    payload: { display_name: "Người thử" },
  });
  assert.equal(created.statusCode, 201, created.body);
  const user = created.json().user_id;
  const state = { expected_epoch: 0, expected_generation: 0 };
  for (const [method, path, payload] of [
    ["GET", "users"],
    ["POST", "users", { display_name: "Thử" }],
    ["POST", "door/unlock", { confirm: "MO-CUA" }],
    ["POST", "door/lock", {}],
    ["GET", "door/commands"],
    ["GET", "door/settings"],
    ["PUT", "door/settings", { auto_unlock_enabled: true }],
    ["GET", "permissions"],
    ["PUT", `permissions/${user}`, { status: "active" }],
    ["GET", "access/history"],
    ["GET", "access/stats"],
    ["GET", "face"],
    ["POST", "face/enroll", { ...state, user_id: user }],
    ["POST", "face/templates/1/delete", state],
    ["POST", `face/users/${user}/delete`, state],
    [
      "POST",
      "face/wipe",
      { ...state, confirm: "kit-b", allow_recovery: false },
    ],
    ["POST", "face/sync", {}],
    ["POST", "face/acknowledge-rollback", {}],
    ["GET", "face/events"],
  ] as const) {
    const url = "/api/kits/kit-b/" + path;
    await t.test(method + " " + url, async () => {
      const response = await app.inject({
        method,
        url,
        headers: a.headers,
        payload,
      });
      assert.equal(response.statusCode, 403, response.body);
      assert.equal(response.json().error, "FORBIDDEN");
    });
  }
});

test("Web Console bảo vệ cả phản hồi thành công và lỗi, không trả stack", async (t) => {
  const { app } = await authFixture(t);
  app.get("/api/auth/test-error", async () => {
    throw new Error("Chi tiết nội bộ");
  });
  const session = await login(app);
  const failed = await app.inject("/api/auth/test-error");
  assert.deepEqual(failed.json(), {
    error: "INVALID_REQUEST",
    message: "Yêu cầu không hợp lệ.",
  });
  for (const { headers } of [session.response, failed]) {
    assert.equal(headers["cache-control"], "no-store");
    assert.equal(headers["x-content-type-options"], "nosniff");
    assert.equal(headers["referrer-policy"], "no-referrer");
    const directives = String(headers["content-security-policy"]).split(/;\s*/);
    for (const name of ["default", "script", "style", "connect"])
      assert(directives.includes(name + "-src 'self'"));
    for (const name of ["object-src", "base-uri", "frame-ancestors"])
      assert(directives.includes(name + " 'none'"));
    assert(directives.includes("form-action 'self'"));
  }
});

test("Web Console giới hạn body theo route, chỉ OTA nhận ảnh lớn", async (t) => {
  const { app } = await authFixture(t);
  const { headers } = await login(app);
  for (const [url, limit, type] of [
    ["/api/auth/login", 8192, "application/json"],
    ["/api/admin/pair", 4096, "application/json"],
    ["/api/admin/pair", 4096, "application/octet-stream"],
  ] as const) {
    await t.test(url + " " + type, async () => {
      const send = (size: number) =>
        app.inject({
          method: "POST",
          url,
          headers: { ...headers, "content-type": type },
          payload: "{}".padEnd(size),
        });
      assert.equal((await send(limit)).statusCode, 400);
      const oversized = await send(limit + 1);
      assert.equal(oversized.statusCode, 413);
      assert.equal(oversized.json().error, "BODY_TOO_LARGE");
    });
  }
});
