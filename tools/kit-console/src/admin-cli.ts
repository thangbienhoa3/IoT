import mariadb, { type Connection } from "mariadb";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import QRCode from "qrcode";
import { databaseConfig } from "./db-config.ts";
import { hashPassword } from "./auth.ts";
import { identifier } from "./protocol.ts";
import {
  base32Encode,
  encryptTotpSecret,
  generateTotpSecret,
  parseTotpKey,
  totpUri,
  verifyTotp,
} from "./totp.ts";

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

function utcNow(nowMs: number) {
  return new Date(nowMs).toISOString().slice(0, 23).replace("T", " ");
}

export type EnrollIo = {
  isTTY: boolean;
  print: (text: string) => void;
  prompt: (question: string) => Promise<string>;
  now?: () => number;
  generateSecret?: () => Buffer;
};

export async function enrollTotp(
  client: Connection,
  username: string,
  totpKey: Buffer,
  io: EnrollIo,
) {
  if (!io.isTTY) throw new Error("TTY_REQUIRED");
  const [account] = await client.execute<{ id: string }[]>(
    "SELECT id FROM admin_accounts WHERE username=? AND status='active'",
    [username],
  );
  if (!account) throw new Error("ADMIN_NOT_FOUND");
  const totpSecret = (io.generateSecret ?? generateTotpSecret)();
  const base32 = base32Encode(totpSecret);
  const uri = totpUri(username, totpSecret);
  const qr = await QRCode.toString(uri, { type: "terminal", small: true });
  io.print(qr);
  io.print(`Khóa thiết lập (Base32): ${base32}`);
  io.print(`URI otpauth: ${uri}`);
  const code = (
    await io.prompt("Nhập mã 6 chữ số từ ứng dụng xác thực để xác nhận: ")
  ).trim();
  const nowMs = (io.now ?? Date.now)();
  const matchedStep = verifyTotp(totpSecret, code, nowMs);
  if (matchedStep === null) throw new Error("INVALID_TOTP_CODE");
  const encrypted = encryptTotpSecret(totpSecret, totpKey);
  await client.query("START TRANSACTION");
  try {
    await client.execute(
      "UPDATE admin_accounts SET totp_secret=?, totp_last_step=? WHERE id=?",
      [encrypted, matchedStep, account.id],
    );
    await client.execute(
      "UPDATE admin_sessions SET revoked_at=? WHERE account_id=? AND revoked_at IS NULL",
      [utcNow(nowMs), account.id],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

export async function resetTotp(
  client: Connection,
  username: string,
  nowMs = Date.now(),
) {
  const [account] = await client.execute<{ id: string }[]>(
    "SELECT id FROM admin_accounts WHERE username=?",
    [username],
  );
  if (!account) throw new Error("ADMIN_NOT_FOUND");
  await client.query("START TRANSACTION");
  try {
    await client.execute(
      "UPDATE admin_accounts SET totp_secret=NULL, totp_last_step=NULL WHERE id=?",
      [account.id],
    );
    await client.execute(
      "UPDATE admin_sessions SET revoked_at=? WHERE account_id=? AND revoked_at IS NULL",
      [utcNow(nowMs), account.id],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function main() {
  let client: Connection | undefined;
  try {
    const [operation, usernameArg, deviceArg, ...extra] = process.argv.slice(2);
    const noDeviceOps = ["create", "totp-enroll", "totp-reset"];
    if (
      extra.length ||
      (noDeviceOps.includes(operation ?? "")
        ? deviceArg !== undefined
        : !["grant", "revoke"].includes(operation ?? "") || !deviceArg)
    )
      throw new Error("INVALID_ARGUMENTS");
    const username = identifier(usernameArg);
    const device = deviceArg === undefined ? undefined : identifier(deviceArg);
    if (operation === "totp-enroll" && (!process.stdin.isTTY || !process.stdout.isTTY))
      throw new Error("TTY_REQUIRED");
    const totpKey =
      operation === "totp-enroll"
        ? parseTotpKey(process.env.KIT_TOTP_KEY)
        : undefined;
    const passwordHash =
      operation === "create"
        ? await hashPassword(await readPassword())
        : undefined;
    client = await mariadb.createConnection(
      databaseConfig(process.env.KIT_ADMIN_DATABASE_URL),
    );
    await client.query("SET SESSION time_zone='+00:00'");
    // Chia sẻ khóa với backend/migration để thay đổi ownership/TOTP giữa các phiên chạy.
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
    } else if (operation === "totp-enroll") {
      const rl = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        await enrollTotp(client, username, totpKey!, {
          isTTY: Boolean(process.stdin.isTTY),
          print: (text) => console.log(text),
          prompt: (question) => rl.question(question),
        });
      } finally {
        rl.close();
      }
      console.log(
        "Đã bật 2FA TOTP và thu hồi mọi phiên đăng nhập của tài khoản.",
      );
    } else if (operation === "totp-reset") {
      await resetTotp(client, username);
      console.log(
        "Đã xóa khóa TOTP và thu hồi mọi phiên đăng nhập của tài khoản.",
      );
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
        "Cách dùng: admin -- create|totp-enroll|totp-reset <username> hoặc admin -- grant|revoke <username> <device_id>.",
      INVALID_ID:
        "Tên tài khoản và mã kit chỉ chứa 1–64 chữ ASCII, chữ số, dấu gạch ngang hoặc gạch dưới.",
      PASSWORD_INPUT_REQUIRED:
        "Cần cấp mật khẩu qua stdin hoặc KIT_ADMIN_PASSWORD.",
      INVALID_PASSWORD: "Mật khẩu phải dài từ 1 đến 1024 byte UTF-8.",
      TTY_REQUIRED:
        "totp-enroll chỉ chạy được trên terminal tương tác (TTY).",
      INVALID_TOTP_KEY:
        "Cần đặt KIT_TOTP_KEY hợp lệ (64 ký tự hex, tương đương 32 byte) ngoài repository.",
      INVALID_TOTP_CODE:
        "Mã xác thực không đúng. Chưa lưu khóa TOTP và chưa thu hồi phiên.",
      ADMIN_NOT_FOUND: "Không tìm thấy tài khoản quản trị phù hợp.",
      SERVER_ALREADY_RUNNING:
        "Hãy dừng backend hoặc đợi migration hoàn tất trước khi đổi tài khoản/quyền.",
      ADMIN_OR_DEVICE_NOT_FOUND: "Không tìm thấy tài khoản hoặc kit.",
    };
    const code = error instanceof Error ? error.message : "";
    console.error(
      messages[code] ??
        "Thao tác thất bại. Kiểm tra schema 12, quyền MariaDB và tên tài khoản có bị trùng hay không.",
    );
    process.exitCode = 1;
  } finally {
    await client?.end().catch(() => {});
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main();
}
