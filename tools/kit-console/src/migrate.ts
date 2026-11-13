import mariadb, { type Connection } from "mariadb";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { databaseConfig } from "./db-config.ts";
export async function applySchema(client: Connection) {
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
    await applySchema(client);
    console.log("Đã tạo schema MariaDB phiên bản 1 trong database trống.");
  } catch {
    console.error(
      "Migration thất bại. Kiểm tra MariaDB >=10.6, quyền và database đích trống. DDL có thể đã tạo một phần; không tự xóa/chạy lại.",
    );
    process.exitCode = 1;
  } finally {
    await client?.end();
  }
}
