import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import mariadb, { type Connection } from "mariadb";
import { test } from "node:test";
import { createServer } from "../src/server.ts";
import { StorageError, Store } from "../src/store.ts";
import { openOwner } from "./admin-fixture.ts";
import { testDatabase } from "./database.ts";

const lockName = "CONCAT('kit-console:',LEFT(SHA2(DATABASE(),256),32))";

async function connectionId(store: Store) {
  const [row] = await store.query<{ id: number }>(
    "SELECT CONNECTION_ID() AS id",
  );
  return row!.id;
}

async function killConnection(owner: Connection, id: number) {
  await owner.query("KILL CONNECTION ?", [id]);
  // KILL can return before MariaDB rolls back and releases the session lock.
  await waitForReleasedLock(owner);
}

async function waitForReleasedLock(owner: Connection) {
  const expiry = Date.now() + 5000;
  while (
    (await owner.query(`SELECT IS_USED_LOCK(${lockName}) AS holder`))[0]
      .holder !== null
  ) {
    assert(Date.now() < expiry, "MariaDB vẫn giữ khóa của phiên đã ngắt");
    await delay(25);
  }
}

test("Store nối lại sau KILL và API đăng ký vẫn chạy trên cùng backend", async (t) => {
  const database = await testDatabase();
  const owner = await openOwner(database);
  t.after(() => owner.end());
  const {
    app,
    service: { store },
  } = await createServer({ database });
  t.after(() => app.close());

  const prior = await connectionId(store);
  await killConnection(owner, prior);
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/register",
    payload: { device_id: "recovered-kit" },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().device_id, "recovered-kit");
  const id = await connectionId(store);
  assert.notEqual(id, prior);
  assert.equal(
    (await owner.query(`SELECT IS_USED_LOCK(${lockName}) AS holder`))[0].holder,
    id,
  );
});

test("Các truy vấn đồng thời dùng chung một phiên phục hồi sau idle timeout", async (t) => {
  const database = await testDatabase();
  const owner = await openOwner(database);
  t.after(() => owner.end());
  const store = await Store.open(database);
  t.after(() => store.close());

  const prior = await connectionId(store);
  await store.query("SET SESSION wait_timeout=1");
  await waitForReleasedLock(owner);
  const results = await Promise.all(
    Array.from({ length: 12 }, () =>
      store.query<{ id: number; tz: string }>(
        "SELECT CONNECTION_ID() AS id, @@session.time_zone AS tz",
      ),
    ),
  );
  assert.equal(new Set(results.map(([row]) => row!.id)).size, 1);
  assert.notEqual(results[0]![0]!.id, prior);
  assert(results.every(([row]) => row!.tz === "+00:00"));
});

test("Mất phiên giữa transaction rollback dữ liệu và truy vấn bên ngoài chạy trên phiên mới", async (t) => {
  const database = await testDatabase();
  const owner = await openOwner(database);
  t.after(() => owner.end());
  const store = await Store.open(database);
  t.after(() => store.close());
  const prior = await connectionId(store);

  const progress = new EventEmitter();
  const inserted = once(progress, "inserted");
  const disconnected = once(progress, "disconnected");
  const operation = store.transaction(async () => {
    await store.query(
      "INSERT INTO devices(id,name) VALUES('partial','Kit thử')",
    );
    progress.emit("inserted");
    await disconnected;
    await store.query(
      "INSERT INTO devices(id,name) VALUES('after-drop','Kit thử')",
    );
  });
  const rejected = assert.rejects(operation, StorageError);
  await Promise.race([inserted, operation]);
  try {
    const outside = store.query(
      "INSERT INTO devices(id,name) VALUES('outside','Kit thử')",
    );
    await killConnection(owner, prior);
    progress.emit("disconnected");
    await rejected;
    await outside;
  } finally {
    progress.emit("disconnected");
  }
  assert.notEqual(await connectionId(store), prior);
  const rows: { id: string }[] = await owner.query("SELECT id FROM devices");
  assert.deepEqual(
    rows.map(({ id }) => id),
    ["outside"],
  );
});

test("Phiên phục hồi chờ nhả khóa và health báo đúng tình trạng DB", async (t) => {
  const database = await testDatabase();
  const owner = await openOwner(database);
  t.after(() => owner.end());
  const {
    app,
    service: { store },
  } = await createServer({ database });
  t.after(() => app.close());
  const prior = await connectionId(store);
  await killConnection(owner, prior);
  assert.equal(
    (await owner.query(`SELECT GET_LOCK(${lockName}, 2) AS locked`))[0].locked,
    1,
  );
  try {
    const checks = await Promise.all(
      Array.from({ length: 8 }, () => app.inject({ url: "/api/health" })),
    );
    for (const response of checks) {
      assert.equal(response.statusCode, 503);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.deepEqual(response.json(), {
        ok: false,
        error: "STORAGE_UNAVAILABLE",
      });
    }
  } finally {
    await owner.query(`SELECT RELEASE_LOCK(${lockName})`);
  }
  const response = await app.inject({ url: "/api/health" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(response.json(), { ok: true });
  assert.notEqual(await connectionId(store), prior);
});

test("close chặn truy vấn đang chờ và mọi lần mở lại", async (t) => {
  const database = await testDatabase();
  const owner = await openOwner(database);
  t.after(() => owner.end());
  const store = await Store.open(database);
  t.after(() => store.close());
  await killConnection(owner, await connectionId(store));
  const pending = connectionId(store);
  const closed = store.close();
  assert.equal(store.close(), closed);
  await assert.rejects(pending, StorageError);
  await closed;
  await assert.rejects(connectionId(store), StorageError);
  assert.equal(
    (await owner.query(`SELECT IS_USED_LOCK(${lockName}) AS holder`))[0].holder,
    null,
  );

  const next = await Store.open(database);
  t.after(() => next.close());
  await assert.rejects(
    next.transaction(() => next.close()),
    StorageError,
  );
  await next.close();
  await assert.rejects(connectionId(next), StorageError);
});

test("Health trả 503 khi MariaDB dừng thật và 200 sau khi MariaDB bật lại", async (t) => {
  const installDb = process.env.KIT_TEST_MARIADB_INSTALL_DB;
  const mariadbd = process.env.KIT_TEST_MARIADBD;
  assert(
    installDb && mariadbd,
    "Chạy bash scripts/test-kit-mariadb.sh để kiểm tra MariaDB restart.",
  );
  const directory = await mkdtemp("/tmp/kit-recovery.");
  const socketPath = `${directory}/db.sock`;
  const datadir = `--datadir=${directory}/data`;
  const openRoot = () =>
    mariadb.createConnection({
      socketPath,
      user: "root",
      connectTimeout: 500,
      socketTimeout: 1000,
    });
  let daemon: ChildProcess | undefined;
  let stopped: Promise<void> | undefined;
  const stop = async () => {
    daemon?.kill("SIGTERM");
    await stopped;
  };
  const start = async () => {
    daemon = spawn(
      mariadbd,
      [
        "--no-defaults",
        datadir,
        `--socket=${socketPath}`,
        `--pid-file=${directory}/db.pid`,
        "--skip-networking",
        `--log-error=${directory}/server.log`,
        "--innodb-buffer-pool-size=64M",
      ],
      { stdio: "ignore" },
    );
    stopped = new Promise<void>((resolve, reject) => {
      daemon!.once("close", () => resolve());
      daemon!.once("error", reject);
    });
    const ready = async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          return await openRoot();
        } catch {
          await delay(50);
        }
      }
      throw new Error("MariaDB tạm chưa sẵn sàng");
    };
    return Promise.race([
      ready(),
      stopped.then(() => {
        throw new Error("MariaDB tạm đã dừng");
      }),
    ]);
  };
  let app: Awaited<ReturnType<typeof createServer>>["app"] | undefined;
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      await stop();
      await rm(directory, { recursive: true, force: true });
    }
  });

  await promisify(execFile)(installDb, [
    "--no-defaults",
    datadir,
    "--auth-root-authentication-method=normal",
    "--skip-test-db",
  ]);
  const root = await start();
  try {
    await root.query("CREATE USER 'kit_test_app'@'localhost'");
  } finally {
    await root.end();
  }
  const database = await testDatabase(undefined, { socketPath });
  ({ app } = await createServer({ database }));
  const healthy = await app.inject({ url: "/api/health" });
  assert.equal(healthy.statusCode, 200);
  await stop();
  const unavailable = await app.inject({ url: "/api/health" });
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.headers["cache-control"], "no-store");
  assert.deepEqual(unavailable.json(), {
    ok: false,
    error: "STORAGE_UNAVAILABLE",
  });
  await (await start()).end();
  const recovered = await app.inject({ url: "/api/health" });
  assert.equal(recovered.statusCode, 200);
  assert.deepEqual(recovered.json(), { ok: true });
});

for (const prepared of [false, true]) {
  test(`Store giới hạn SLEEP qua ${prepared ? "execute" : "query"} và vẫn đọc được`, async (t) => {
    const database = await testDatabase();
    const { app, service: { store } } = await createServer({ database });
    t.after(() => app.close());

    // MariaDB kiểm tra timeout giữa các hàng, có thể chậm ngắt một SLEEP dài.
    const sql = `WITH RECURSIVE ticks(n) AS (
      SELECT 1 UNION ALL SELECT n + 1 FROM ticks WHERE n < 80
    ) SELECT SUM(SLEEP(${prepared ? "?" : "0.1"})) AS s FROM ticks`;
    const start = performance.now();
    await assert.rejects(store.query(sql, prepared ? [0.1] : []), StorageError);
    const elapsed = performance.now() - start;
    assert(elapsed >= 4500 && elapsed < 6500, `Timeout sau ${elapsed} ms`);
    const [row] = await store.query<{ n: number }>("SELECT 1 AS n");
    assert.equal(row?.n, 1);
  });
}
