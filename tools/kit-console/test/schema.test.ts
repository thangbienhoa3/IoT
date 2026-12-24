import { test } from "node:test";
import assert from "node:assert/strict";
import mariadb from "mariadb";
import { Store } from "../src/store.ts";
import { databaseConfig } from "../src/db-config.ts";
import { applySchema, applyUpgrade } from "../src/migrate.ts";
import { grantRuntime } from "../src/grant-runtime.ts";
import { createServer } from "../src/server.ts";
import { testDatabase, ownerUrl } from "./database.ts";

test("MA01 project constraints, append-only events and immutable command/device fields", async () => {
  const database = await testDatabase(async (db) => {
    await db.query(
      "INSERT INTO users(id,display_name) VALUES('00000000-0000-4000-8000-000000000001','Người giả')",
    );
    await db.query("INSERT INTO devices(id,name) VALUES('kit-schema','Kit')");
  });
  const store = await Store.open(database);
  try {
    const user = "00000000-0000-4000-8000-000000000001";
    await store.query(
      "INSERT INTO access_permissions(user_id,device_id) VALUES(?,'kit-schema')",
      [user],
    );
    await assert.rejects(
      store.query(
        "INSERT INTO access_permissions(user_id,device_id) VALUES(?,'kit-schema')",
        [user],
      ),
      /STORAGE_UNAVAILABLE/,
    );
    await assert.rejects(
      store.query(
        "UPDATE access_permissions SET valid_from='2026-11-14',valid_until='2026-11-13'",
      ),
      /STORAGE_UNAVAILABLE/,
    );
    await store.query(
      "INSERT INTO access_events(id,device_id,method,result) VALUES(UUID(),'kit-schema','face','denied')",
    );
    for (const sql of [
      "DELETE FROM devices",
      "TRUNCATE device_commands",
      "UPDATE devices SET id='other'",
      "UPDATE access_events SET result='granted'",
      "DELETE FROM access_events",
    ])
      await assert.rejects(store.query(sql), /STORAGE_UNAVAILABLE/);
    await assert.rejects(
      store.query(
        "INSERT INTO device_commands(device_id,command_type,expires_at) VALUES('kit-schema','enroll_face',CURRENT_TIMESTAMP(3)+INTERVAL 5 MINUTE)",
      ),
      /STORAGE_UNAVAILABLE/,
    );
    await assert.rejects(
      store.query(
        "INSERT INTO device_commands(device_id,command_type,expires_at) VALUES('kit-schema','display_text',CURRENT_TIMESTAMP(3)+INTERVAL 5 MINUTE)",
      ),
      /STORAGE_UNAVAILABLE/,
    );
    await store.insertDisplay("kit-schema", "edge", "a".repeat(128), 123, 5000);
    await assert.rejects(
      store.insertDisplay("kit-schema", "large", "ế".repeat(43), 123, 5000),
      /STORAGE_UNAVAILABLE/,
    );
    await assert.rejects(
      store.query("UPDATE device_commands SET display_text='changed'"),
      /STORAGE_UNAVAILABLE/,
    );
    await assert.rejects(
      store.query("UPDATE device_commands SET created_at=CURRENT_TIMESTAMP(3)"),
      /STORAGE_UNAVAILABLE/,
    );
  } finally {
    await store.close();
  }
});
test("MA02 kit/request IDs remain case-sensitive and epoch milliseconds round-trip UTC", async () => {
  const database = await testDatabase();
  const store = await Store.open(database);
  try {
    await store.query(
      "INSERT INTO devices(id,name,last_seen_at) VALUES('kit-A','A',?),('kit-a','a',?)",
      [new Date(123), new Date(123)],
    );
    assert.equal((await store.get("kit-A"))?.name, "A");
    assert.equal((await store.get("kit-a"))?.name, "a");
    assert.equal((await store.get("kit-A"))?.last_seen, 123);
    await store.insertDisplay("kit-A", "R", "Chữ Việt", 123, 5000);
    await store.insertDisplay("kit-A", "r", "Khác", 124, 5000);
    assert.equal((await store.displayCommand("kit-A", "R"))?.created, 123);
    assert.equal((await store.displayCommands()).length, 2);
  } finally {
    await store.close();
  }
});
test("MA05 reader can read public device columns but not token or pairing hashes", async () => {
  const database = await testDatabase();
  const admin = await mariadb.createConnection(
    databaseConfig(ownerUrl(database)),
  );
  const { grantReader } = await import("../src/grant-runtime.ts");
  await grantReader(
    admin,
    String(databaseConfig(database).database),
    "kit_test_reader",
  );
  await admin.end();
  const readerUrl = new URL(database);
  readerUrl.username = "kit_test_reader";
  const reader = await mariadb.createConnection(
    databaseConfig(readerUrl.toString()),
  );
  try {
    await reader.query("SELECT id,name,status FROM devices");
    await assert.rejects(reader.query("SELECT token_hash FROM devices"));
    await assert.rejects(reader.query("SELECT code_hash FROM devices"));
    await assert.rejects(
      reader.query("INSERT INTO users(display_name) VALUES('blocked')"),
    );
  } finally {
    await reader.end();
  }
});
test("MA06 database config rejects PostgreSQL URLs and remote plaintext connections", () => {
  const prior = process.env.KIT_DB_TLS;
  try {
    delete process.env.KIT_DB_TLS;
    assert.throws(
      () => databaseConfig("postgresql://synthetic@localhost/test"),
      /INVALID_DATABASE_URL/,
    );
    assert.throws(
      () => databaseConfig("mariadb://synthetic@database.example.test/test"),
      /DATABASE_TLS_REQUIRED/,
    );
    assert.throws(
      () => databaseConfig("mysql://synthetic@localhost/test?ssl=false"),
      /UNSUPPORTED_DATABASE_URL_OPTION/,
    );
    process.env.KIT_DB_TLS = "1";
    const config = databaseConfig(
      "mariadb://synthetic@database.example.test/test",
    );
    assert.equal(
      (config.ssl as { rejectUnauthorized: boolean }).rejectUnauthorized,
      true,
    );
  } finally {
    if (prior === undefined) delete process.env.KIT_DB_TLS;
    else process.env.KIT_DB_TLS = prior;
  }
});

test("MA07 migration refuses nonempty database and preserves devices and commands", async () => {
  const database = await testDatabase(async (db) => {
    await db.query("INSERT INTO devices(id,name) VALUES('existing','Kit')");
  });
  const store = await Store.open(database);
  try {
    await store.insertDisplay("existing", "pending", "Chữ Việt", 123, 5000);
  } finally {
    await store.close();
  }
  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(database)),
    multipleStatements: true,
  });
  try {
    const devices = await owner.query("SELECT * FROM devices");
    const commands = await owner.query("SELECT * FROM device_commands");
    await assert.rejects(applySchema(owner), /TARGET_NOT_EMPTY/);
    assert.deepEqual(await owner.query("SELECT * FROM devices"), devices);
    assert.deepEqual(
      await owner.query("SELECT * FROM device_commands"),
      commands,
    );
  } finally {
    await owner.end();
  }
});

test("MA08 nâng v1→v8 giữ dữ liệu và constraints, từ chối khi runtime giữ lock", async () => {
  const database = await testDatabase(
    async (db) => {
      await db.query(
        "INSERT INTO devices(id,name) VALUES('legacy-mqtt','Kit cũ')",
      );
    },
    { legacySchema: true },
  );
  await assert.rejects(createServer({ database }), /SCHEMA_VERSION_MISMATCH/);
  const store = await Store.open(database);
  await store.insertDisplay(
    "legacy-mqtt",
    "history",
    "Chữ Việt",
    123,
    5000,
    "display_flushed",
  );
  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(database)),
    multipleStatements: true,
  });
  try {
    await assert.rejects(applyUpgrade(owner), /SERVER_ALREADY_RUNNING/);
    await store.close();
    const devices = await owner.query("SELECT * FROM devices");
    const commands = await owner.query("SELECT * FROM device_commands");
    await applyUpgrade(owner);
    assert.deepEqual(await owner.query("SELECT * FROM devices"), devices);
    assert.deepEqual(
      await owner.query("SELECT * FROM device_commands"),
      commands,
    );
    assert.deepEqual(
      (
        await owner.query(
          "SELECT version FROM schema_migrations ORDER BY version",
        )
      ).map((v: { version: number }) => v.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    );
    await assert.rejects(applyUpgrade(owner), /SCHEMA_VERSION_MISMATCH/);
    await assert.rejects(
      owner.query(`INSERT INTO device_commands(device_id,command_type,request_id,display_text,status,created_at,expires_at)
      VALUES('legacy-mqtt','display_text','invalid','x','flushed','2026-01-01','2026-01-02')`),
    );
  } finally {
    await store.close();
    await owner.end();
  }
});

test("MA09 nâng v2→v8 giữ outbox/lịch sử, runtime chỉ SELECT/INSERT device_events", async () => {
  const database = await testDatabase(
    async (db) => {
      await db.query(
        "INSERT INTO devices(id,name) VALUES('upgrade-event','Kit thử')",
      );
      await db.query(`INSERT INTO device_commands(device_id,request_id,command_type,display_text,status,created_at,expires_at)
      VALUES('upgrade-event','old-command','display_text','Chữ thử','pending','2026-01-01','2026-01-02')`);
      await db.query(`INSERT INTO mqtt_command_outbox(command_id,target_boot_id,payload)
      SELECT id,'old-boot','{}' FROM device_commands WHERE device_id='upgrade-event'`);
    },
    { schemaVersion: 2 },
  );
  const v2 = await Store.open(database);
  assert.equal(v2.schemaVersion, 2);
  assert.deepEqual(await v2.deviceEvents(), []);
  await v2.close();
  await assert.rejects(
    createServer({
      database,
      mqtt: {
        host: "localhost",
        port: 8883,
        username: "synthetic",
        password: "synthetic-test-only",
        clientId: "backend-worker-1",
      },
    }),
    /SCHEMA_VERSION_MISMATCH/,
  );
  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(database)),
    multipleStatements: true,
  });
  try {
    const before = await owner.query("SELECT * FROM mqtt_command_outbox");
    const history = await owner.query("SELECT * FROM device_commands");
    await applyUpgrade(owner);
    assert.deepEqual(
      await owner.query("SELECT * FROM mqtt_command_outbox"),
      before,
    );
    assert.deepEqual(
      await owner.query("SELECT * FROM device_commands"),
      history,
    );
    await grantRuntime(
      owner,
      String(databaseConfig(database).database),
      "kit_test_app",
    );
    const v7 = await Store.open(database);
    try {
      assert.equal(v7.schemaVersion, 12);
      await v7.query(`INSERT INTO device_events(device_id,event_id,boot_id,event_type,payload)
        VALUES('upgrade-event','evt-1','boot-1','device.test','{"source":"uart","seq":1}')`);
      await assert.rejects(
        v7.query("UPDATE device_events SET payload='{}'"),
        /STORAGE_UNAVAILABLE/,
      );
      await assert.rejects(
        v7.query("DELETE FROM device_events"),
        /STORAGE_UNAVAILABLE/,
      );
      await assert.rejects(
        v7.query(`INSERT INTO device_events(device_id,event_id,boot_id,event_type,payload)
        VALUES('upgrade-event','evt-1','boot-1','device.test','{}')`),
        /STORAGE_UNAVAILABLE/,
      );
      await assert.rejects(
        v7.query(`INSERT INTO device_events(device_id,event_id,boot_id,event_type,payload)
        VALUES('upgrade-event','evt-2','boot-1','access.granted','{}')`),
        /STORAGE_UNAVAILABLE/,
      );
    } finally {
      await v7.close();
    }
  } finally {
    await owner.end();
  }
});

test("MA10 migration 007 giữ dữ liệu v6, ràng buộc và phân quyền nhật ký cửa", async () => {
  const account = "00000000-0000-4000-8000-000000000007";
  const database = await testDatabase(
    async (db) => {
      await db.query(
        "INSERT INTO devices(id,name) VALUES('door-schema','Kit')",
      );
      await db.query(
        "INSERT INTO admin_accounts(id,username,password_hash) VALUES(?,'door-schema','synthetic')",
        [account],
      );
    },
    { schemaVersion: 6 },
  );
  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(database)),
    multipleStatements: true,
  });
  try {
    const before = await owner.query("SELECT * FROM devices");
    const columns = await owner.query("SHOW COLUMNS FROM access_events");
    await applyUpgrade(owner);
    assert.deepEqual(await owner.query("SELECT * FROM devices"), before);
    // 009 chỉ thêm cột vào cuối access_events; cột cũ giữ nguyên.
    assert.deepEqual(
      (await owner.query("SHOW COLUMNS FROM access_events")).slice(
        0,
        columns.length,
      ),
      [...columns],
    );
    await grantRuntime(
      owner,
      String(databaseConfig(database).database),
      "kit_test_app",
    );
    const store = await Store.open(database);
    try {
      assert.equal(store.schemaVersion, 12);
      const insert = `INSERT INTO door_commands
        (id,device_id,account_id,target_boot_id,duration_ms,issued_at,command_expires_at,result_expires_at)
        VALUES('door-schema',?,?,?,?,'2026-12-08 07:00:00','2026-12-08 07:00:10','2026-12-08 07:00:20')`;
      for (const args of [
        ["door-schema", account, "boot-1", 499],
        ["door-schema", account, "boot-1", 5001],
        ["missing", account, "boot-1", 500],
        ["door-schema", "missing", "boot-1", 500],
        ["door-schema", account, "boot 1", 500],
        ["door-schema", account, "boot-1\n", 500],
      ])
        await assert.rejects(store.query(insert, args), /STORAGE_UNAVAILABLE/);
      await store.query(insert, ["door-schema", account, "boot-1", 500]);
      await store.query(
        "UPDATE door_commands SET status='triggered' WHERE id='door-schema'",
      );
      await assert.rejects(
        store.query("UPDATE door_commands SET duration_ms=600"),
        /STORAGE_UNAVAILABLE/,
      );
      await assert.rejects(
        store.query("DELETE FROM door_commands"),
        /STORAGE_UNAVAILABLE/,
      );
      assert.deepEqual(
        await store.query("SELECT status,duration_ms FROM door_commands"),
        [{ status: "triggered", duration_ms: 500 }],
      );
    } finally {
      await store.close();
    }
  } finally {
    await owner.end();
  }
});

test("MA11 migration 008 thêm pose_tag/enroll_mode, nới timeout 90 s và giữ dữ liệu v7", async () => {
  const account = "00000000-0000-4000-8000-000000000008";
  const user = "00000000-0000-4000-8000-000000000018";
  const database = await testDatabase(
    async (db) => {
      await db.query("INSERT INTO devices(id,name) VALUES('face-v8','Kit')");
      await db.query(
        "INSERT INTO admin_accounts(id,username,password_hash) VALUES(?,'face-v8','synthetic')",
        [account],
      );
      await db.query(
        "INSERT INTO face_templates(device_id,store_epoch,template_id,user_id) VALUES('face-v8',1,1,?)",
        [user],
      );
      await db.query(
        `INSERT INTO face_commands(id,device_id,account_id,user_id,command_type,target_boot_id,capture_timeout_s,issued_at,command_expires_at,result_expires_at)
        VALUES('00000000-0000-4000-8000-0000000000a8','face-v8',?,?,'face.enroll','boot-1',60,'2026-12-09 07:00:00','2026-12-09 07:01:00','2026-12-09 07:05:00')`,
        [account, user],
      );
    },
    { schemaVersion: 7 },
  );
  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(database)),
    multipleStatements: true,
  });
  try {
    const templates = await owner.query("SELECT * FROM face_templates");
    const commands = await owner.query("SELECT * FROM face_commands");
    await applyUpgrade(owner);
    assert.deepEqual(
      (
        await owner.query(
          "SELECT version FROM schema_migrations ORDER BY version",
        )
      ).map((v: { version: number }) => v.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    );
    assert.deepEqual(
      await owner.query(
        "SELECT device_id,store_epoch,template_id,user_id,status,pose_tag FROM face_templates",
      ),
      templates.map((t: Record<string, unknown>) => ({
        device_id: t.device_id,
        store_epoch: t.store_epoch,
        template_id: t.template_id,
        user_id: t.user_id,
        status: t.status,
        pose_tag: null,
      })),
    );
    assert.deepEqual(
      await owner.query(
        "SELECT id,capture_timeout_s,enroll_mode,result_template_count FROM face_commands",
      ),
      commands.map((c: Record<string, unknown>) => ({
        id: c.id,
        capture_timeout_s: c.capture_timeout_s,
        enroll_mode: null,
        result_template_count: null,
      })),
    );
    await assert.rejects(applyUpgrade(owner), /SCHEMA_VERSION_MISMATCH/);
    await grantRuntime(
      owner,
      String(databaseConfig(database).database),
      "kit_test_app",
    );
    const store = await Store.open(database);
    try {
      assert.equal(store.schemaVersion, 12);
      const command = `INSERT INTO face_commands(id,device_id,account_id,user_id,command_type,target_boot_id,capture_timeout_s,enroll_mode,issued_at,command_expires_at,result_expires_at)
        VALUES(?,'face-v8',?,?,'face.enroll','boot-1',?,?,'2026-12-09 07:00:00','2026-12-09 07:01:00','2026-12-09 07:05:00')`;
      for (const [id, timeout, mode] of [
        ["00000000-0000-4000-8000-0000000000b1", 91, "multi_5"],
        ["00000000-0000-4000-8000-0000000000b2", 9, "multi_5"],
        ["00000000-0000-4000-8000-0000000000b3", 60, "multi_3"],
      ] as const)
        await assert.rejects(
          store.query(command, [id, account, user, timeout, mode]),
          /STORAGE_UNAVAILABLE/,
        );
      await store.query(command, [
        "00000000-0000-4000-8000-0000000000b4",
        account,
        user,
        90,
        "multi_5",
      ]);
      await store.query(
        "UPDATE face_commands SET status='completed',result_template_id=2,result_template_count=5 WHERE id='00000000-0000-4000-8000-0000000000b4'",
      );
      await assert.rejects(
        store.query(
          "UPDATE face_commands SET result_template_count=6 WHERE id='00000000-0000-4000-8000-0000000000b4'",
        ),
        /STORAGE_UNAVAILABLE/,
      );
      const template = `INSERT INTO face_templates(device_id,store_epoch,template_id,user_id,pose_tag) VALUES('face-v8',1,?,?,?)`;
      await assert.rejects(
        store.query(template, [3, user, "diagonal"]),
        /STORAGE_UNAVAILABLE/,
      );
      await store.query(template, [2, user, "up"]);
      await store.query(
        "UPDATE face_templates SET pose_tag='front' WHERE template_id=1",
      );
      for (const sql of [
        "DELETE FROM face_templates",
        "TRUNCATE face_commands",
        "ALTER TABLE face_templates DROP COLUMN pose_tag",
        "DROP TABLE face_commands",
      ])
        await assert.rejects(store.query(sql), /STORAGE_UNAVAILABLE/);
      assert.deepEqual(
        await store.query(
          "SELECT template_id,pose_tag FROM face_templates ORDER BY template_id",
        ),
        [
          { template_id: 1, pose_tag: "front" },
          { template_id: 2, pose_tag: "up" },
        ],
      );
    } finally {
      await store.close();
    }
  } finally {
    await owner.end();
  }
});

test("MA12 migration 009 giữ lệnh cửa v8 thành manual, cấp quyền cột tự mở cửa", async () => {
  const account = "00000000-0000-4000-8000-000000000009";
  const database = await testDatabase(
    async (db) => {
      await db.query("INSERT INTO devices(id,name) VALUES('door-v9','Kit')");
      await db.query(
        "INSERT INTO admin_accounts(id,username,password_hash) VALUES(?,'door-v9','synthetic')",
        [account],
      );
      await db.query(
        `INSERT INTO door_commands(id,device_id,account_id,target_boot_id,duration_ms,status,issued_at,command_expires_at,result_expires_at)
         VALUES('door-old','door-v9',?,'boot-1',500,'completed','2026-12-08 07:00:00','2026-12-08 07:00:10','2026-12-08 07:00:20')`,
        [account],
      );
    },
    { schemaVersion: 8 },
  );
  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(database)),
    multipleStatements: true,
  });
  try {
    await applyUpgrade(owner);
    assert.deepEqual(
      await owner.query(
        "SELECT id,account_id,status,trigger_source,action,duration_ms,face_event_id FROM door_commands",
      ),
      [
        {
          id: "door-old",
          account_id: account,
          status: "completed",
          trigger_source: "manual", action: "unlock", duration_ms: 500,
          face_event_id: null,
        },
      ],
    );
    await assert.rejects(applyUpgrade(owner), /SCHEMA_VERSION_MISMATCH/);
    await grantRuntime(
      owner,
      String(databaseConfig(database).database),
      "kit_test_app",
    );
    const store = await Store.open(database);
    try {
      assert.equal(store.schemaVersion, 12);
      await store.query(
        "INSERT INTO device_door_settings(device_id,auto_unlock_enabled,auto_unlock_duration_ms,updated_by_account_id) VALUES('door-v9',1,1500,?)",
        [account],
      );
      for (const sql of [
        "UPDATE device_door_settings SET auto_unlock_duration_ms=499",
        "UPDATE device_door_settings SET auto_unlock_enabled=2",
        "UPDATE device_door_settings SET device_id='x'",
        "DELETE FROM device_door_settings",
        "UPDATE door_commands SET trigger_source='face_auto'",
        "UPDATE access_events SET deny_reason='x'",
      ])
        await assert.rejects(store.query(sql), /STORAGE_UNAVAILABLE/, sql);
      await store.query(
        "INSERT INTO access_events(id,device_id,method,result,face_event_id,door_command_id,deny_reason) VALUES(UUID(),'door-v9','face','granted','ev-1','door-old',NULL)",
      );
      await assert.rejects(
        store.query(
          "INSERT INTO access_events(id,device_id,method,result,face_event_id) VALUES(UUID(),'door-v9','face','denied','ev-1')",
        ),
        /STORAGE_UNAVAILABLE/,
      );
    } finally {
      await store.close();
    }
  } finally {
    await owner.end();
  }
});

test("MA13 migration 011+012 chỉ ADD COLUMN, giữ dữ liệu v10 và cấp đúng quyền runtime", async () => {
  const account = "00000000-0000-4000-8000-000000000011";
  const oldRelease = "00000000-0000-4000-8000-000000000012";
  const newRelease = "00000000-0000-4000-8000-000000000013";
  const database = await testDatabase(
    async (db) => {
      await db.query(
        "INSERT INTO admin_accounts(id,username,password_hash) VALUES(?,'v10-admin','synthetic')",
        [account],
      );
      await db.query(
        "INSERT INTO ota_releases(id,account_id,version,sha256,size) VALUES(?,?,'0.2.0',?,384)",
        [oldRelease, account, "a".repeat(64)],
      );
    },
    { schemaVersion: 10 },
  );
  const owner = await mariadb.createConnection({
    ...databaseConfig(ownerUrl(database)),
    multipleStatements: true,
  });
  try {
    await applyUpgrade(owner);
    assert.deepEqual(
      (
        await owner.query(
          "SELECT version FROM schema_migrations ORDER BY version",
        )
      ).map((v: { version: number }) => v.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    );
    assert.deepEqual(
      await owner.query(
        "SELECT id,version,profile,floor,signer_digest FROM ota_releases",
      ),
      [
        {
          id: oldRelease,
          version: "0.2.0",
          profile: null,
          floor: null,
          signer_digest: null,
        },
      ],
    );
    assert.deepEqual(
      await owner.query(
        "SELECT id,username,totp_secret,totp_last_step FROM admin_accounts",
      ),
      [
        {
          id: account,
          username: "v10-admin",
          totp_secret: null,
          totp_last_step: null,
        },
      ],
    );
    await assert.rejects(applyUpgrade(owner), /SCHEMA_VERSION_MISMATCH/);
    await grantRuntime(
      owner,
      String(databaseConfig(database).database),
      "kit_test_app",
    );
    const store = await Store.open(database);
    try {
      assert.equal(store.schemaVersion, 12);
      await store.query(
        "INSERT INTO ota_releases(id,account_id,version,sha256,size,profile,floor,signer_digest) VALUES(?,?,'0.3.0',?,8192,'secure',2,?)",
        [newRelease, account, "b".repeat(64), "c".repeat(64)],
      );
      for (const [profile, floor] of [
        ["invalid", 1],
        ["secure", 0],
        ["secure", 256],
      ] as const)
        await assert.rejects(
          store.query(
            "INSERT INTO ota_releases(id,account_id,version,sha256,size,profile,floor,signer_digest) VALUES(UUID(),?,'0.3.1',?,8192,?,?,?)",
            [account, "d".repeat(64), profile, floor, "e".repeat(64)],
          ),
          /STORAGE_UNAVAILABLE/,
        );
      await store.query(
        "UPDATE admin_accounts SET totp_last_step=42 WHERE id=?",
        [account],
      );
      await assert.rejects(
        store.query(
          "UPDATE admin_accounts SET totp_secret=UNHEX('00') WHERE id=?",
          [account],
        ),
        /STORAGE_UNAVAILABLE/,
      );
      for (const sql of [
        "DELETE FROM ota_releases",
        "DELETE FROM admin_accounts",
        "ALTER TABLE ota_releases DROP COLUMN signer_digest",
      ])
        await assert.rejects(store.query(sql), /STORAGE_UNAVAILABLE/, sql);
    } finally {
      await store.close();
    }
  } finally {
    await owner.end();
  }
});
