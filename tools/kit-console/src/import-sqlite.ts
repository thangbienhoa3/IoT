// Offline, explicit one-time migration only. The running server never opens SQLite.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { Store } from "./store.ts";
export async function importSqlite(path: string, connectionString?: string) {
  const source = new DatabaseSync(path, { readOnly: true });
  let target: Store | undefined;
  try {
    source.exec("BEGIN");
    const devices = source
      .prepare(
        "SELECT id,token_hash,paired,code_hash,expires,attempts,firmware,ip,last_seen FROM devices",
      )
      .all();
    const commands = source
      .prepare("SELECT device_id,request_id,text,status,created FROM commands")
      .all();
    // Do not run startup recovery on an import target: refuse nonempty targets unchanged.
    target = await Store.open(connectionString, { recoverPending: false });
    const store = target;
    return await store.transaction(async () => {
      await store.query(
        "LOCK TABLE door.devices, door.device_commands IN ACCESS EXCLUSIVE MODE",
      );
      const counts = await store.query(
        "SELECT (SELECT count(*) FROM door.devices) + (SELECT count(*) FROM door.device_commands) AS n",
      );
      if (Number(counts[0]?.n) !== 0) throw new Error("TARGET_NOT_EMPTY");
      for (const d of devices) {
        await store.query(
          "INSERT INTO door.devices(id,name,token_hash,paired,code_hash,expires,attempts,firmware,ip,last_seen_at) VALUES($1,$1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [
            d.id,
            d.token_hash,
            d.paired,
            d.code_hash,
            d.expires,
            d.attempts,
            d.firmware,
            d.ip,
            new Date(Number(d.last_seen)),
          ],
        );
      }
      for (const c of commands) {
        await store.insertDisplay(
          String(c.device_id),
          String(c.request_id),
          String(c.text),
          Number(c.created),
          5000,
          ["sent", "received"].includes(String(c.status))
            ? "interrupted"
            : String(c.status),
        );
      }
      const imported = await store.query(
        "SELECT (SELECT count(*) FROM door.devices) AS devices, (SELECT count(*) FROM door.device_commands) AS commands",
      );
      if (
        Number(imported[0]?.devices) !== devices.length ||
        Number(imported[0]?.commands) !== commands.length
      )
        throw new Error("COUNT_MISMATCH");
      return { devices: devices.length, commands: commands.length };
    });
  } finally {
    source.close();
    await target?.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const path = process.argv[2];
  if (
    !path ||
    (!process.env.KIT_IMPORT_DATABASE_URL &&
      !process.env.KIT_DATABASE_URL &&
      !process.env.PGDATABASE)
  ) {
    console.error(
      "Cần đường dẫn SQLite và cấu hình PostgreSQL cho tài khoản nhập dữ liệu có quyền owner; giữ cấu hình ngoài repository.",
    );
    process.exitCode = 1;
  } else {
    try {
      const counts = await importSqlite(
        path,
        process.env.KIT_IMPORT_DATABASE_URL ?? process.env.KIT_DATABASE_URL,
      );
      console.log(
        `Đã chuyển ${counts.devices} thiết bị, ${counts.commands} lệnh; nguồn SQLite được giữ nguyên.`,
      );
    } catch {
      console.error(
        "Chuyển dữ liệu thất bại; kiểm tra nguồn, PostgreSQL trống, migration và quyền. Không in dữ liệu/kết nối.",
      );
      process.exitCode = 1;
    }
  }
}
