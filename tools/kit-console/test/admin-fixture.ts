import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import mariadb, { type Connection } from "mariadb";
import { randomBytes } from "node:crypto";
import { hashPassword } from "../src/auth.ts";
import { databaseConfig } from "../src/db-config.ts";
import { ownerUrl } from "./database.ts";

export const fixturePassword = randomBytes(24).toString("hex");
let fixtureHash: Promise<string> | undefined;
export async function seedAccount(db: Connection, username = "test_admin") {
  const passwordHash = await (fixtureHash ??= hashPassword(fixturePassword));
  await db.execute(
    "INSERT INTO admin_accounts(username,password_hash) VALUES(?,?)",
    [username, passwordHash],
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

export async function login(app: FastifyInstance, username = "test_admin") {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password: fixturePassword },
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
