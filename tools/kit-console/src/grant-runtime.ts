import type { Connection } from "mariadb";
// Administrative setup helper, never called by the runtime server.
export async function grantRuntime(
  client: Connection,
  database: string,
  user: string,
) {
  const target = client.escapeId(database);
  const account = client.escape(user) + "@'localhost'";
  const grants: Record<
    string,
    { insert?: string; update?: string; select?: string }
  > = {
    users: { insert: "display_name,status", update: "display_name,status" },
    devices: {
      insert:
        "id,name,status,token_hash,paired,code_hash,expires,attempts,firmware,ip,last_seen_at",
      update:
        "name,status,last_seen_at,desired_permissions_version,acknowledged_permissions_version,token_hash,paired,code_hash,expires,attempts,firmware,ip",
    },
    access_permissions: {
      insert: "user_id,device_id,status,valid_from,valid_until",
      update: "status,valid_from,valid_until",
    },
    access_events: { insert: "id,device_id,user_id,method,result,occurred_at" },
    device_commands: {
      insert:
        "device_id,user_id,command_type,target_version,expires_at,request_id,display_text,created_at,sent_at,status,acknowledged_at,error_code",
      update: "status,sent_at,acknowledged_at,error_code",
    },
    mqtt_command_outbox: {
      insert: "command_id,target_boot_id,payload",
      update: "dispatched_at,broker_acked_at",
    },
    device_events: {
      insert:
        "device_id,event_id,boot_id,event_type,occurred_at,received_at,payload",
    },
    admin_accounts: {},
    admin_sessions: {
      insert: "token_hash,account_id,csrf_token,expires_at,created_at",
      update: "revoked_at",
    },
    device_owners: {},
    ota_releases: { insert: "id,account_id,version,sha256,size" },
    ota_jobs: {
      insert:
        "id,release_id,device_id,boot_id,target_partition,issued_at,command_expires_at,expires_at",
      update:
        "status,progress,error_code,dispatched_at,download_hash,download_expires_at,download_used_at",
    },
    schema_migrations: {},
  };
  const versions = await client.query(
    "SELECT version FROM schema_migrations ORDER BY version",
  );
  for (const [table, permissions] of Object.entries(grants)) {
    if (
      (table === "mqtt_command_outbox" &&
        !versions.some((v: { version: number }) => v.version === 2)) ||
      (table === "device_events" &&
        !versions.some((v: { version: number }) => v.version === 3))
    )
      continue;
    if (
      ["admin_accounts", "admin_sessions", "device_owners"].includes(table) &&
      !versions.some((v: { version: number }) => v.version === 4)
    )
      continue;
    if (
      table.startsWith("ota_") &&
      !versions.some((v: { version: number }) => v.version === 5)
    )
      continue;
    const tableName = `${target}.${client.escapeId(table)}`;
    await client.query(`GRANT SELECT ON ${tableName} TO ${account}`);
    if (permissions.insert)
      await client.query(
        `GRANT INSERT (${permissions.insert}) ON ${tableName} TO ${account}`,
      );
    if (permissions.update)
      await client.query(
        `GRANT UPDATE (${permissions.update}) ON ${tableName} TO ${account}`,
      );
  }
}

export async function grantReader(
  client: Connection,
  database: string,
  user: string,
) {
  const target = client.escapeId(database);
  const account = client.escape(user) + "@'localhost'";
  for (const table of [
    "users",
    "access_permissions",
    "access_events",
    "device_commands",
  ])
    await client.query(
      `GRANT SELECT ON ${target}.${client.escapeId(table)} TO ${account}`,
    );
  await client.query(
    `GRANT SELECT (id,name,status,last_seen_at,desired_permissions_version,acknowledged_permissions_version,created_at,updated_at,firmware,ip) ON ${target}.devices TO ${account}`,
  );
}

if (
  process.argv[1] &&
  import.meta.url ===
    (await import("node:url")).pathToFileURL(process.argv[1]).href
) {
  const { default: mariadb } = await import("mariadb");
  const { databaseConfig } = await import("./db-config.ts");
  let client: Connection | undefined;
  try {
    const config = databaseConfig();
    const database = String(config.database);
    const user = process.env.KIT_DB_APP_USER;
    if (!user) throw new Error("APP_USER_REQUIRED");
    client = await mariadb.createConnection(config);
    await grantRuntime(client, database, user);
    console.log(
      "Đã cấp quyền cột cho tài khoản ứng dụng, không cấp DELETE/TRUNCATE/DDL.",
    );
  } catch {
    console.error(
      "Không cấp được quyền; cần tài khoản quản trị và KIT_DB_APP_USER hợp lệ.",
    );
    process.exitCode = 1;
  } finally {
    await client?.end();
  }
}
