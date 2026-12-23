import mariadb, { type Connection } from "mariadb";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { databaseConfig } from "./db-config.ts";
async function requireMariaDB(client: Connection) {
  const version = String(
    (await client.query("SELECT VERSION() AS version"))[0].version,
  );
  const parts = version.match(/^(\d+)\.(\d+)/);
  if (
    !version.includes("MariaDB") ||
    !parts ||
    Number(parts[1]) < 10 ||
    (Number(parts[1]) === 10 && Number(parts[2]) < 6)
  )
    throw new Error("MARIADB_10_6_REQUIRED");
}
export async function applySchema(client: Connection) {
  await requireMariaDB(client);
  const tables = await client.query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()",
  );
  if (Number(tables[0]?.n) !== 0) throw new Error("TARGET_NOT_EMPTY");
  await client.query("SET SESSION time_zone='+00:00'");
  // Trusted checked-in migration only; DDL auto-commits on MariaDB.
  await client.query(
    readFileSync(
      new URL("../../../database/mariadb/001_initial.sql", import.meta.url),
      "utf8",
    ),
  );
  await applyUpgrade(client);
}
export async function applyUpgrade(client: Connection) {
  await requireMariaDB(client);
  // Dùng cùng named lock với runtime; không nâng schema lúc backend đang chạy.
  const lock = await client.query(
    "SELECT GET_LOCK(CONCAT('kit-console:',LEFT(SHA2(DATABASE(),256),32)),0) AS locked",
  );
  if (lock[0]?.locked !== 1) throw new Error("SERVER_ALREADY_RUNNING");
  try {
    const versions = await client.query(
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    const current = versions.map((v: { version: number }) => v.version);
    if (
      ![
        "1",
        "1,2",
        "1,2,3",
        "1,2,3,4",
        "1,2,3,4,5",
        "1,2,3,4,5,6",
        "1,2,3,4,5,6,7",
        "1,2,3,4,5,6,7,8",
        "1,2,3,4,5,6,7,8,9",
        "1,2,3,4,5,6,7,8,9,10",
        "1,2,3,4,5,6,7,8,9,10,11",
      ].includes(current.join(","))
    )
      throw new Error("SCHEMA_VERSION_MISMATCH");
    await client.query("SET SESSION time_zone='+00:00'");
    const remaining = [
      "002_mqtt_outbox.sql",
      "003_device_events.sql",
      "004_web_auth.sql",
      "005_ota.sql",
      "006_face_ai.sql",
      "007_door.sql",
      "008_face_multi_angle.sql",
      "009_face_auto_unlock.sql",
      "010_door_latch.sql",
      "011_ota_signing.sql",
      "012_admin_totp.sql",
    ].slice(current.length - 1);
    for (const filename of remaining)
      await client.query(
        readFileSync(
          new URL(`../../../database/mariadb/${filename}`, import.meta.url),
          "utf8",
        ),
      );
  } finally {
    await client.query(
      "SELECT RELEASE_LOCK(CONCAT('kit-console:',LEFT(SHA2(DATABASE(),256),32)))",
    );
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let client: Connection | undefined;
  try {
    client = await mariadb.createConnection({
      ...databaseConfig(
        process.env.KIT_MIGRATION_DATABASE_URL ?? process.env.KIT_DATABASE_URL,
      ),
      multipleStatements: true,
    });
    if (process.env.KIT_MIGRATION_UPGRADE === "1") await applyUpgrade(client);
    else await applySchema(client);
    console.log("Đã áp dụng schema MariaDB phiên bản 12.");
  } catch {
    console.error(
      "Migration thất bại. Kiểm tra MariaDB >=10.6, quyền và database đích (trống để tạo mới, phiên bản 1–11 để nâng cấp có chủ đích). DDL có thể đã tạo một phần; không tự xóa/chạy lại.",
    );
    process.exitCode = 1;
  } finally {
    await client?.end();
  }
}
