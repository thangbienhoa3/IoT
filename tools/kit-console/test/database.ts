import mariadb, { type Connection } from "mariadb";
import { randomUUID } from "node:crypto";
import { applySchema } from "../src/migrate.ts";
import { grantRuntime } from "../src/grant-runtime.ts";
export async function testDatabase(
  seed?: (client: Connection) => Promise<void>,
) {
  const socketPath = process.env.KIT_TEST_DB_SOCKET;
  if (!socketPath)
    throw new Error(
      "Chạy bash scripts/test-kit-mariadb.sh để dùng MariaDB tạm.",
    );
  const database = `kit_test_${randomUUID().replaceAll("-", "")}`;
  const client = await mariadb.createConnection({
    socketPath,
    user: "root",
    multipleStatements: true,
    bigIntAsNumber: true,
    checkNumberRange: true,
    timezone: "+00:00",
  });
  try {
    await client.query(
      `CREATE DATABASE ${client.escapeId(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    await client.query(`USE ${client.escapeId(database)}`);
    await applySchema(client);
    await grantRuntime(client, database, "kit_test_app");
    if (seed) await seed(client);
  } finally {
    await client.end();
  }
  const url = new URL(`mariadb://kit_test_app@localhost/${database}`);
  url.searchParams.set("socketPath", socketPath);
  return url.toString();
}
export function ownerUrl(database: string) {
  const url = new URL(database);
  url.username = "root";
  return url.toString();
}
