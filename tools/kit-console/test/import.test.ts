import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "../src/protocol.ts";
import { Store } from "../src/store.ts";
import { importSqlite } from "../src/import-sqlite.ts";
import { testDatabase } from "./database.ts";
async function importInto(path: string, database: string) {
  const owner = new URL(database);
  owner.searchParams.set("options", "-c role=door_owner");
  return importSqlite(path, owner.toString());
}
function source(invalid = false) {
  const path = join(
    mkdtempSync(join(tmpdir(), "kit-import-test-")),
    "synthetic.sqlite",
  );
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE devices(id,token_hash,paired,code_hash,expires,attempts,firmware,ip,last_seen);
    CREATE TABLE commands(device_id,request_id,text,status,created);`);
  db.prepare(
    "INSERT INTO devices VALUES(?,?,1,'',0,0,'synthetic','127.0.0.1',123)",
  ).run("import-kit", hash("synthetic-test-token"));
  db.prepare(
    "INSERT INTO commands VALUES('import-kit','r1','Xin chào',?,123)",
  ).run(invalid ? "invalid-status" : "received");
  db.close();
  return path;
}
test("PG04 import preserves source/hash/paired state; pending becomes interrupted; repeat refuses unchanged", async () => {
  const path = source();
  const before = readFileSync(path);
  const database = await testDatabase();
  assert.deepEqual(await importInto(path, database), {
    devices: 1,
    commands: 1,
  });
  assert.deepEqual(readFileSync(path), before);
  const store = await Store.open(database);
  try {
    const d = await store.get("import-kit");
    assert.equal(d?.token_hash, hash("synthetic-test-token"));
    assert.equal(d?.paired, 1);
    assert.equal(d?.last_seen, 123);
    const c = (await store.displayCommands())[0];
    assert.equal(c?.status, "interrupted");
    assert.equal(c?.text, "Xin chào");
    assert.equal(c?.created, 123);
  } finally {
    await store.close();
  }
  await assert.rejects(importInto(path, database), /TARGET_NOT_EMPTY/);
  assert.deepEqual(readFileSync(path), before);
  const reopened = await Store.open(database);
  try {
    assert.equal(
      (
        await reopened.query("SELECT count(*) AS n FROM door.device_commands")
      )[0]?.n,
      1,
    );
  } finally {
    await reopened.close();
  }
});
test("PG05 invalid import rolls back all inserted devices and commands", async () => {
  const path = source(true);
  const database = await testDatabase();
  await assert.rejects(importInto(path, database), /STORAGE_UNAVAILABLE/);
  const store = await Store.open(database);
  try {
    assert.equal(
      (await store.query("SELECT count(*) AS n FROM door.devices"))[0]?.n,
      0,
    );
    assert.equal(
      (await store.query("SELECT count(*) AS n FROM door.device_commands"))[0]
        ?.n,
      0,
    );
  } finally {
    await store.close();
  }
});
test("PG06 refusing nonempty target does not rewrite pending status", async () => {
  const database = await testDatabase();
  const store = await Store.open(database);
  await store.query(
    "INSERT INTO door.devices(id,name) VALUES('existing','Kit')",
  );
  await store.insertDisplay("existing", "pending", "text", 1, 5000);
  await store.close();
  await assert.rejects(importInto(source(), database), /TARGET_NOT_EMPTY/);
  const check = await Store.open(database, { recoverPending: false });
  try {
    assert.equal(
      (await check.query("SELECT status FROM door.device_commands"))[0]?.status,
      "sent",
    );
  } finally {
    await check.close();
  }
});

test("PG09 reapplying initial migration refuses and preserves imported data", async () => {
  const database = await testDatabase();
  await importInto(source(), database);
  const { default: pg } = await import("pg");
  const ownerUrl = new URL(database);
  ownerUrl.searchParams.set("options", "-c role=door_owner");
  const owner = new pg.Client({ connectionString: ownerUrl.toString() });
  await owner.connect();
  try {
    await assert.rejects(
      owner.query(
        readFileSync(
          new URL(
            "../../../database/migrations/002_server_devices.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
      /already exists|cannot be cast|does not exist/,
    );
    await owner.query("ROLLBACK");
    assert.equal(
      (await owner.query("SELECT count(*) AS n FROM door.devices")).rows[0]?.n,
      "1",
    );
    assert.equal(
      (await owner.query("SELECT status FROM door.device_commands")).rows[0]
        ?.status,
      "failed",
    );
  } finally {
    await owner.end();
  }
});
