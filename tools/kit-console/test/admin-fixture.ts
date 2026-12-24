import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import mariadb, { type Connection } from "mariadb";
import { randomBytes } from "node:crypto";
import { hashPassword } from "../src/auth.ts";
import { databaseConfig } from "../src/db-config.ts";
import {
  encryptTotpSecret,
  generateTotpSecret,
  totp,
} from "../src/totp.ts";
import { ownerUrl } from "./database.ts";

export const fixturePassword = randomBytes(24).toString("hex");
export const fixtureTotpKeyHex = randomBytes(32).toString("hex");
export const fixtureTotpKey = Buffer.from(fixtureTotpKeyHex, "hex");
if (process.env.KIT_TOTP_KEY === undefined) {
  process.env.KIT_TOTP_KEY = fixtureTotpKeyHex;
}
const fixtureSecrets = new Map<string, Buffer>();
export function fixtureTotpSecret(username = "test_admin") {
  let value = fixtureSecrets.get(username);
  if (!value) {
    value = generateTotpSecret();
    fixtureSecrets.set(username, value);
  }
  return value;
}
export function fixtureTotpCode(username = "test_admin", now = Date.now()) {
  return totp(fixtureTotpSecret(username), now);
}
let fixtureHash: Promise<string> | undefined;
export async function seedAccount(
  db: Connection,
  username = "test_admin",
  options: { enrollTotp?: boolean; totpSecret?: Buffer } = {},
) {
  const passwordHash = await (fixtureHash ??= hashPassword(fixturePassword));
  const [column] = await db.query(
    "SELECT 1 AS ok FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_accounts' AND COLUMN_NAME='totp_secret'",
  );
  if (!column || options.enrollTotp === false) {
    await db.execute(
      "INSERT INTO admin_accounts(username,password_hash) VALUES(?,?)",
      [username, passwordHash],
    );
    return;
  }
  const totpSecret = options.totpSecret ?? fixtureTotpSecret(username);
  if (options.totpSecret) fixtureSecrets.set(username, options.totpSecret);
  await db.execute(
    "INSERT INTO admin_accounts(username,password_hash,totp_secret) VALUES(?,?,?)",
    [username, passwordHash, encryptTotpSecret(totpSecret, fixtureTotpKey)],
  );
}

export const openOwner = (database: string) =>
  mariadb.createConnection(databaseConfig(ownerUrl(database)));

export async function ownDevice(
  db: Connection,
  accountId: string,
  deviceId: string,
) {
  await db.execute(
    "INSERT INTO device_owners(account_id,device_id) VALUES(?,?) ON DUPLICATE KEY UPDATE created_at=created_at",
    [accountId, deviceId],
  );
}

export async function login(
  app: FastifyInstance,
  username = "test_admin",
  options: { code?: string; now?: number } = {},
) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: {
      username,
      password: fixturePassword,
      code: options.code ?? fixtureTotpCode(username, options.now),
    },
  });
  assert.equal(response.statusCode, 200, response.body);
  const { user, csrf_token } = response.json<{
    user: { id: string; username: string };
    csrf_token: string;
  }>();
  const cookie = response.cookies.find(
    ({ name }) => name === "kit_admin_session",
  );
  assert(cookie);
  const headers = {
    cookie: `${cookie.name}=${cookie.value}`,
    "x-csrf-token": csrf_token,
  };
  return {
    user,
    headers,
    response,
    admin: (
      path: string,
      payload?: object,
      extraHeaders?: Record<string, string>,
    ) =>
      app.inject({
        method: payload === undefined ? "GET" : "POST",
        url: `/api/admin/${path}`,
        headers: { ...headers, ...extraHeaders },
        payload,
      }),
  };
}
