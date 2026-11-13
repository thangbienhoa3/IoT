import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
export async function testDatabase(
  beforeMigration?: (client: pg.Client) => Promise<void>,
) {
  const host = process.env.KIT_TEST_PGHOST;
  const user = process.env.KIT_TEST_PGUSER;
  if (!host || !user)
    throw new Error(
      "Chạy bash scripts/test-kit-postgresql.sh để dùng cụm PostgreSQL tạm.",
    );
  const database = `kit_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({
    host,
    user,
    database: "postgres",
    port: 55439,
  });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${database}" OWNER door_owner`);
  } finally {
    await admin.end();
  }
  const url = new URL(`postgresql://localhost/${database}`);
  url.searchParams.set("host", host);
  url.searchParams.set("user", user);
  url.searchParams.set("port", "55439");
  const connectionString = url.toString();
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("SET ROLE door_owner");
    await client.query(
      readFileSync(
        new URL(
          "../../../database/migrations/001_initial.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    if (beforeMigration) await beforeMigration(client);
    await client.query(
      readFileSync(
        new URL(
          "../../../database/migrations/002_server_devices.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await client.query(
      readFileSync(
        new URL("../../../database/grants.sql", import.meta.url),
        "utf8",
      ),
    );
  } finally {
    await client.end();
  }
  url.searchParams.set("options", "-c role=door_backend");
  return url.toString();
}
