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
    users: { insert: "id,display_name,status", update: "display_name,status" },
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
    device_users: {
      insert: "device_id,user_id,created_by_account_id,status",
      update: "status",
    },
    device_face_state: {
      insert:
        "device_id,last_known_epoch,last_known_generation,last_health,last_count,rollback_detected_at,rollback_observed_epoch,rollback_observed_generation,rollback_cleared_at,rollback_cleared_by_account_id,updated_at",
      update:
        "last_known_epoch,last_known_generation,last_health,last_count,rollback_detected_at,rollback_observed_epoch,rollback_observed_generation,rollback_cleared_at,rollback_cleared_by_account_id,updated_at",
    },
    face_templates: {
      insert:
        "device_id,store_epoch,template_id,user_id,status,enrolled_at,deleted_at,updated_at",
      update: "user_id,status,enrolled_at,deleted_at,updated_at",
    },
    face_commands: {
      insert:
        "id,device_id,account_id,user_id,template_id,command_type,target_boot_id,expected_epoch,expected_generation,capture_timeout_s,allow_recovery,cursor_value,status,issued_at,command_expires_at,result_expires_at",
      update:
        "status,error_code,result_template_id,result_removed,result_epoch,result_generation,dispatched_at,finished_at,updated_at",
    },
    face_events: {
      insert:
        "device_id,event_id,boot_id,event_type,user_id,template_id,score,margin,store_epoch,generation,seq,occurred_at,received_at",
    },
    event_dedup: {
      insert: "device_id,event_id,event_type,payload_sha256,received_at",
    },
    door_commands: {
      insert:
        "id,device_id,account_id,target_boot_id,duration_ms,status,issued_at,command_expires_at,result_expires_at",
      update: "status,error_code,dispatched_at,triggered_at,finished_at",
    },
    device_door_settings: {
      insert:
        "device_id,auto_unlock_enabled,auto_unlock_duration_ms,updated_by_account_id",
      update:
        "auto_unlock_enabled,auto_unlock_duration_ms,updated_by_account_id",
    },
    schema_migrations: {},
  };
  const v8Columns: Record<string, { insert?: string; update?: string }> = {
    face_templates: { insert: "pose_tag", update: "pose_tag" },
    face_commands: {
      insert: "enroll_mode",
      update: "result_template_count",
    },
  };
  const v9Columns: Record<string, { insert?: string; update?: string }> = {
    door_commands: { insert: "trigger_source,face_event_id" },
    access_events: { insert: "face_event_id,door_command_id,deny_reason" },
  };
  const versions = await client.query(
    "SELECT version FROM schema_migrations ORDER BY version",
  );
  const hasVersion = (version: number) =>
    versions.some((v: { version: number }) => v.version === version);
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
    if (
      [
        "device_users",
        "device_face_state",
        "face_templates",
        "face_commands",
        "face_events",
        "event_dedup",
      ].includes(table) &&
      !versions.some((v: { version: number }) => v.version === 6)
    )
      continue;
    if (
      table === "door_commands" &&
      !versions.some((v: { version: number }) => v.version === 7)
    )
      continue;
    if (table === "device_door_settings" && !hasVersion(9)) continue;
    const tableName = `${target}.${client.escapeId(table)}`;
    // Cột đa góc chỉ tồn tại từ schema 8; DB v6/v7 vẫn cấp được quyền cũ.
    const v8 = v8Columns[table] && hasVersion(8) ? v8Columns[table] : {};
    const v9 = v9Columns[table] && hasVersion(9) ? v9Columns[table] : {};
    const action = table === "door_commands" && hasVersion(10) ? "action" : "";
    const otaSigning =
      table === "ota_releases" && hasVersion(11)
        ? "profile,floor,signer_digest"
        : "";
    const totpStepCol =
      table === "admin_accounts" && hasVersion(12) ? "totp_last_step" : "";
    const insert = [permissions.insert, v8.insert, v9.insert, action, otaSigning]
      .filter(Boolean)
      .join(",");
    const update = [permissions.update, v8.update, v9.update, totpStepCol]
      .filter(Boolean)
      .join(",");
    await client.query(`GRANT SELECT ON ${tableName} TO ${account}`);
    if (insert)
      await client.query(
        `GRANT INSERT (${insert}) ON ${tableName} TO ${account}`,
      );
    if (update)
      await client.query(
        `GRANT UPDATE (${update}) ON ${tableName} TO ${account}`,
      );
  }
  if (hasVersion(12)) {
    // Chỉ cho đặt khóa lần đầu. Tài khoản đã bật 2FA nằm ngoài view.
    const view = target + ".admin_totp_enrollment";
    await client.query(
      `CREATE OR REPLACE SQL SECURITY DEFINER VIEW ${view} AS
       SELECT id,totp_secret FROM ${target}.admin_accounts
       WHERE status='active' AND totp_secret IS NULL`,
    );
    await client.query(`GRANT SELECT (id), UPDATE (totp_secret) ON ${view} TO ${account}`);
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
