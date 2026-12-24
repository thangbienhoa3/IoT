import { readFileSync } from "node:fs";
import mariadb, { type Connection } from "mariadb";
import { randomUUID } from "node:crypto";
import { applySchema } from "../src/migrate.ts";
import { grantRuntime } from "../src/grant-runtime.ts";
export async function testDatabase(
  seed?: (client: Connection) => Promise<void>,
  options: {
    legacySchema?: boolean;
    schemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
    socketPath?: string;
  } = {},
) {
  const socketPath = options.socketPath ?? process.env.KIT_TEST_DB_SOCKET;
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
    await client.query("SET SESSION time_zone='+00:00'");
    if (options.legacySchema || options.schemaVersion) {
      await client.query(
        readFileSync(
          new URL("../../../database/mariadb/001_initial.sql", import.meta.url),
          "utf8",
        ),
      );
      if (options.schemaVersion)
        await client.query(
          readFileSync(
            new URL(
              "../../../database/mariadb/002_mqtt_outbox.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 3)
        await client.query(
          readFileSync(
            new URL(
              "../../../database/mariadb/003_device_events.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 4)
        await client.query(
          readFileSync(
            new URL(
              "../../../database/mariadb/004_web_auth.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 5)
        await client.query(
          readFileSync(
            new URL("../../../database/mariadb/005_ota.sql", import.meta.url),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 6)
        await client.query(
          readFileSync(
            new URL(
              "../../../database/mariadb/006_face_ai.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 7)
        await client.query(
          readFileSync(
            new URL("../../../database/mariadb/007_door.sql", import.meta.url),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 8)
        await client.query(
          readFileSync(
            new URL(
              "../../../database/mariadb/008_face_multi_angle.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 9)
        await client.query(
          readFileSync(
            new URL(
              "../../../database/mariadb/009_face_auto_unlock.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 10)
        await client.query(
          readFileSync(
            new URL(
              "../../../database/mariadb/010_door_latch.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      if (options.schemaVersion && options.schemaVersion >= 11)
        await client.query(
          readFileSync(
            new URL(
              "../../../database/mariadb/011_ota_signing.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
    } else await applySchema(client);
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
