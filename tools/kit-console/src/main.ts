import { resolve } from "node:path";
import { mqttConfigFromEnv } from "./mqtt-config.ts";
import { loadOtaAllowedSigners } from "./ota.ts";
import { createServer } from "./server.ts";
if (!process.env.KIT_DATABASE_URL && !process.env.KIT_DB_NAME) {
  console.error(
    "Cần cấu hình KIT_DATABASE_URL hoặc KIT_DB_NAME và các biến KIT_DB_* bên ngoài repository.",
  );
  process.exit(1);
}
try {
  const skipPresencePrecheck =
    process.env.KIT_OTA_SKIP_PRESENCE_PRECHECK === "1";
  if (skipPresencePrecheck && process.env.NODE_ENV === "production")
    throw new Error("OTA_SKIP_PRECHECK_FORBIDDEN_IN_PRODUCTION");
  const mqtt = mqttConfigFromEnv();
  const port = Number(process.env.KIT_PORT ?? 8080);
  const origin =
    process.env.KIT_WEB_ORIGIN ?? new URL(`http://localhost:${port}`).origin;
  const { app } = await createServer({
    database: process.env.KIT_DATABASE_URL,
    mqtt,
    ota: process.env.KIT_OTA_ORIGIN
      ? {
          origin: process.env.KIT_OTA_ORIGIN,
          directory:
            process.env.KIT_OTA_RELEASE_DIR ??
            resolve(import.meta.dirname, "../../../.local/ota-releases"),
          allowedSigners: loadOtaAllowedSigners(
            process.env.KIT_OTA_SIGNING_CONFIG || undefined,
          ),
          skipPresencePrecheck,
        }
      : undefined,
    origin,
    trustProxy: /^(1|true)$/i.test(process.env.KIT_TRUST_PROXY ?? ""),
    sessionSeconds: Number(process.env.KIT_SESSION_TTL_SECONDS ?? 43200),
    totpKey: process.env.KIT_TOTP_KEY,
  });
  try {
    await app.listen({
      host: process.env.KIT_HOST ?? "0.0.0.0",
      port,
    });
  } catch (error) {
    await app.close();
    throw error;
  }
  console.log(
    mqtt
      ? `Kit Console: mở ${origin}. Kit nhận lệnh qua MQTT/TLS.`
      : `Kit Console: mở ${origin}. Kit dùng IP LAN của máy chủ.`,
  );
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      void app.close();
    });
} catch {
  // Never log a connection URL/password or raw driver diagnostics.
  console.error(
    "Không khởi động được Kit Console. Kiểm tra schema MariaDB (v12), KIT_TOTP_KEY, config/ota-signing.json, KIT_OTA_SKIP_PRESENCE_PRECHECK, quyền, cấu hình web/MQTT và backend đang chạy.",
  );
  process.exitCode = 1;
}
