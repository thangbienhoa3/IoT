import mariadb, { type Connection } from "mariadb";
import { databaseConfig } from "./db-config.ts";
import { hashPassword } from "./auth.ts";
import { identifier } from "./protocol.ts";

async function readPassword() {
  if (process.env.KIT_ADMIN_PASSWORD !== undefined)
    return process.env.KIT_ADMIN_PASSWORD;
  if (process.stdin.isTTY) throw new Error("PASSWORD_INPUT_REQUIRED");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 1026) throw new Error("INVALID_PASSWORD");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
}

let client: Connection | undefined;
try {
  const [operation, usernameArg, deviceArg, ...extra] = process.argv.slice(2);
  if (
    extra.length ||
    (operation === "create"
      ? deviceArg !== undefined
      : !["grant", "revoke"].includes(operation ?? "") || !deviceArg)
  )
    throw new Error("INVALID_ARGUMENTS");
  const username = identifier(usernameArg);
  const device = deviceArg === undefined ? undefined : identifier(deviceArg);
  const passwordHash =
    operation === "create"
      ? await hashPassword(await readPassword())
      : undefined;
  client = await mariadb.createConnection(
    databaseConfig(process.env.KIT_ADMIN_DATABASE_URL),
  );
  await client.query("SET SESSION time_zone='+00:00'");
  // Chia sẻ khóa với backend/migration để thay đổi ownership giữa các phiên chạy.
  const [lock] = await client.query(
    "SELECT GET_LOCK(CONCAT('kit-console:',LEFT(SHA2(DATABASE(),256),32)),0) AS locked",
  );
  if (lock?.locked !== 1) throw new Error("SERVER_ALREADY_RUNNING");
  if (operation === "create") {
    await client.execute(
      "INSERT INTO admin_accounts(username,password_hash) VALUES(?,?)",
      [username, passwordHash],
    );
    console.log("Đã tạo tài khoản quản trị.");
  } else {
    const [account] = await client.execute(
      "SELECT id FROM admin_accounts WHERE username=?",
      [username],
    );
    const [kit] = await client.execute("SELECT id FROM devices WHERE id=?", [
      device,
    ]);
    if (!account || !kit) throw new Error("ADMIN_OR_DEVICE_NOT_FOUND");
    if (operation === "grant") {
      await client.execute(
        "INSERT INTO device_owners(account_id,device_id) VALUES(?,?) ON DUPLICATE KEY UPDATE created_at=created_at",
        [account.id, kit.id],
      );
      console.log("Đã gán quyền sở hữu kit.");
    } else {
      await client.execute(
        "DELETE FROM device_owners WHERE account_id=? AND device_id=?",
        [account.id, kit.id],
      );
      console.log("Đã gỡ quyền sở hữu kit.");
    }
  }
} catch (error) {
  const messages: Record<string, string> = {
    INVALID_ARGUMENTS:
      "Cách dùng: admin -- create <username> hoặc admin -- grant|revoke <username> <device_id>.",
    INVALID_ID:
      "Tên tài khoản và mã kit chỉ chứa 1–64 chữ ASCII, chữ số, dấu gạch ngang hoặc gạch dưới.",
    PASSWORD_INPUT_REQUIRED:
      "Cần cấp mật khẩu qua stdin hoặc KIT_ADMIN_PASSWORD.",
    INVALID_PASSWORD: "Mật khẩu phải dài từ 1 đến 1024 byte UTF-8.",
    SERVER_ALREADY_RUNNING:
      "Hãy dừng backend hoặc đợi migration hoàn tất trước khi đổi tài khoản/quyền.",
    ADMIN_OR_DEVICE_NOT_FOUND: "Không tìm thấy tài khoản hoặc kit.",
  };
  const code = error instanceof Error ? error.message : "";
  console.error(
    messages[code] ??
      "Thao tác thất bại. Kiểm tra schema 4, quyền MariaDB và tên tài khoản có bị trùng hay không.",
  );
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}
