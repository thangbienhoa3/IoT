import { readFileSync } from "node:fs";
import type { ConnectionConfig } from "mariadb";
export function databaseConfig(
  urlString = process.env.KIT_DATABASE_URL,
): ConnectionConfig {
  let url: URL | undefined;
  if (urlString) {
    url = new URL(urlString);
    if (!["mysql:", "mariadb:"].includes(url.protocol))
      throw new Error("INVALID_DATABASE_URL");
  }
  const database = url
    ? decodeURIComponent(url.pathname.slice(1))
    : process.env.KIT_DB_NAME;
  const user = url ? decodeURIComponent(url.username) : process.env.KIT_DB_USER;
  if (!database || !user) throw new Error("DATABASE_CONFIG_REQUIRED");
  const port = Number(url?.port || process.env.KIT_DB_PORT || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("INVALID_DATABASE_PORT");
  if (url && [...url.searchParams.keys()].some((key) => key !== "socketPath"))
    throw new Error("UNSUPPORTED_DATABASE_URL_OPTION");
  const hostname = url?.hostname || process.env.KIT_DB_HOST || "localhost";
  const socket =
    url?.searchParams.get("socketPath") || process.env.KIT_DB_SOCKET;
  if (
    !socket &&
    !["localhost", "127.0.0.1", "::1"].includes(hostname) &&
    process.env.KIT_DB_TLS !== "1"
  )
    throw new Error("DATABASE_TLS_REQUIRED");
  const caFile = process.env.KIT_DB_CA_FILE;
  const tls = process.env.KIT_DB_TLS === "1";
  return {
    host: url?.hostname || process.env.KIT_DB_HOST || "localhost",
    port,
    user,
    database,
    password: url
      ? decodeURIComponent(url.password)
      : process.env.KIT_DB_PASSWORD,
    socketPath:
      url?.searchParams.get("socketPath") ||
      process.env.KIT_DB_SOCKET ||
      undefined,
    ssl: tls
      ? {
          rejectUnauthorized: true,
          ...(caFile ? { ca: readFileSync(caFile, "utf8") } : {}),
        }
      : undefined,
    dateStrings: true,
    charset: "utf8mb4",
    timezone: "+00:00",
    connectTimeout: 5000,
    socketTimeout: 10000,
    bigIntAsNumber: true,
    decimalAsNumber: true,
    insertIdAsNumber: true,
    checkNumberRange: true,
    multipleStatements: false,
  };
}
